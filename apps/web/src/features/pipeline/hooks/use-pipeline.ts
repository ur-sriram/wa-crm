import { createServerFn } from "@tanstack/react-start"
import { env } from "cloudflare:workers"
import {
  createDb,
  eq,
  and,
  desc,
  sql,
  inArray,
  agentEscalations,
  conversations,
  contacts,
  waSessions,
} from "@workspace/db"
import {
  requirePermission,
  requireAnyPermission,
  requireCurrentWorkspaceId,
} from "@/lib/auth"
import { withSafeErrors } from "@/lib/errors"
import { cursorLimit, decodeCursor, epochOf, toCursorPage } from "@/lib/cursor"
import { COUNTER, countOf, readCounts } from "@/lib/counts"
import { assertOneOf, assertShortText } from "@/lib/validate"
import { readEngineJson } from "@/lib/wa-engine"
import type { TicketCardData, TicketStatus } from "../lib/ticket-board"
import {
  TICKET_STATUSES,
  makeTicketNumber,
  normalizeTicketRow,
} from "../lib/ticket-board"

function getDb() {
  return createDb(env.DB)
}

/** Reads need view access; an owner of manage_tickets can also see the board. */
async function requireBoardAccess(workspaceId: string) {
  const current = await requireCurrentWorkspaceId()
  if (current !== workspaceId) throw new Error("Unauthorized")
  await requireAnyPermission(workspaceId, ["view_pipeline", "manage_tickets"])
  return current
}

/** Moving/raising tickets is a write: manage_tickets only. */
async function requireTicketWriteAccess(workspaceId: string) {
  const current = await requireCurrentWorkspaceId()
  if (current !== workspaceId) throw new Error("Unauthorized")
  await requirePermission(workspaceId, "manage_tickets")
  return current
}

const TICKETS_PER_COLUMN = 25

const ticketSelect = {
  id: agentEscalations.id,
  ticketNumber: agentEscalations.ticketNumber,
  conversationId: agentEscalations.conversationId,
  customerName: agentEscalations.customerName,
  customerPhone: agentEscalations.customerPhone,
  reason: agentEscalations.reason,
  summary: agentEscalations.summary,
  status: agentEscalations.status,
  createdAt: agentEscalations.createdAt,
  updatedAt: agentEscalations.updatedAt,
}

function searchWhere(q: string) {
  if (!q) return undefined
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
  return sql`(${agentEscalations.ticketNumber} LIKE ${like} ESCAPE '\\' OR ${agentEscalations.customerName} LIKE ${like} ESCAPE '\\' OR ${agentEscalations.customerPhone} LIKE ${like} ESCAPE '\\' OR ${agentEscalations.summary} LIKE ${like} ESCAPE '\\' OR ${agentEscalations.reason} LIKE ${like} ESCAPE '\\')`
}

/** Keyset seek on agent_escalations_board_idx (workspace_id, status,
 *  created_at DESC, id DESC). The residual search filter never turns it into
 *  an unbounded scan. */
function stageTicketsQuery(
  db: ReturnType<typeof getDb>,
  workspaceId: string,
  status: TicketStatus,
  cursor: readonly [number, string] | null,
  q: string,
  limit: number
) {
  return db
    .select(ticketSelect)
    .from(agentEscalations)
    .where(
      and(
        eq(agentEscalations.workspaceId, workspaceId),
        eq(agentEscalations.status, status),
        searchWhere(q),
        cursor
          ? sql`(${agentEscalations.createdAt}, ${agentEscalations.id}) < (${cursor[0]}, ${cursor[1]})`
          : undefined
      )
    )
    .orderBy(desc(agentEscalations.createdAt), desc(agentEscalations.id))
    .limit(limit + 1)
}

function counterForStatus(status: TicketStatus) {
  return status === "issue"
    ? COUNTER.ticketsIssue
    : status === "progress"
      ? COUNTER.ticketsProgress
      : COUNTER.ticketsCompleted
}

/** Best-effort DO broadcast so other open tabs (and the sidebar bubble) stay
 *  live. The engine already exposes POST /session/:id/broadcast-event, which
 *  fans the event out over every workspace WebSocket; failure must never make
 *  a successful status change look like it failed. */
async function broadcastTicketUpdate(
  workspaceId: string,
  conversationId: string | null,
  ticketId: string,
  status: TicketStatus
) {
  try {
    const db = getDb()
    const session = conversationId
      ? await db
          .select({ id: conversations.waSessionId })
          .from(conversations)
          .where(
            and(eq(conversations.id, conversationId), eq(conversations.workspaceId, workspaceId))
          )
          .get()
      : undefined
    const target =
      session ??
      (await db
        .select({ id: waSessions.id })
        .from(waSessions)
        .where(eq(waSessions.workspaceId, workspaceId))
        .limit(1)
        .get())
    if (!target) return

    await readEngineJson(
      `/session/${encodeURIComponent(target.id)}/broadcast-event`,
      workspaceId,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "ticket-update",
          ticketId,
          conversationId: conversationId ?? "",
          status,
          workspaceId,
        }),
      }
    )
  } catch {
    // Realtime is a convenience, not the source of truth -- the caller's own
    // query invalidation still updates this tab.
  }
}

/**
 * The whole board in one round trip: first page of each of the three fixed
 * columns (one indexed seek each, batched) plus exact column/pending totals
 * from trigger-maintained entity_counts -- never count(*).
 */
export const getTicketsBoard = createServerFn()
  .validator((data: { workspaceId: string; query?: string }) => data)
  .handler(
    withSafeErrors(async ({ data }) => {
      const ws = await requireBoardAccess(data.workspaceId)
      const q = (data.query ?? "").trim().slice(0, 100)
      const db = getDb()

      const [pages, counts] = await Promise.all([
        db.batch(
          TICKET_STATUSES.map((status) =>
            stageTicketsQuery(db, ws, status, null, q, TICKETS_PER_COLUMN)
          ) as [
            ReturnType<typeof stageTicketsQuery>,
            ...ReturnType<typeof stageTicketsQuery>[],
          ]
        ),
        readCounts(db, [ws], [
          COUNTER.ticketsPending,
          COUNTER.ticketsIssue,
          COUNTER.ticketsProgress,
          COUNTER.ticketsCompleted,
        ]),
      ])

      const tickets: TicketCardData[] = []
      const columns = TICKET_STATUSES.map((status, i) => {
        const page = toCursorPage(pages[i], TICKETS_PER_COLUMN, (t) => [epochOf(t.createdAt), t.id])
        tickets.push(...page.items.map(normalizeTicketRow))
        return {
          status,
          total: countOf(counts, ws, counterForStatus(status)),
          hasMore: page.hasMore,
          nextCursor: page.nextCursor,
        }
      })
      return {
        tickets,
        columns,
        pending: countOf(counts, ws, COUNTER.ticketsPending),
        query: q,
      }
    })
  )

/** "Load more" for one column, keyset on (created_at, id). */
export const getStageTickets = createServerFn()
  .validator(
    (data: {
      workspaceId: string
      status: TicketStatus
      cursor: string
      query?: string
      limit?: number
    }) => data
  )
  .handler(
    withSafeErrors(async ({ data }) => {
      const ws = await requireBoardAccess(data.workspaceId)
      assertOneOf(data.status, TICKET_STATUSES, "status")
      const db = getDb()
      const limit = cursorLimit(data.limit, TICKETS_PER_COLUMN)
      const cursor = decodeCursor(data.cursor, ["n", "s"] as const)
      const q = (data.query ?? "").trim().slice(0, 100)
      const rows = await stageTicketsQuery(db, ws, data.status, cursor, q, limit).all()
      const page = toCursorPage(rows, limit, (t) => [epochOf(t.createdAt), t.id])
      return { ...page, items: page.items.map(normalizeTicketRow) }
    })
  )

/** Status change from the Kanban drag/drop, the card menu or the inbox header. */
export const updateTicketStatus = createServerFn({ method: "POST" })
  .validator(
    (data: { workspaceId: string; ticketId: string; status: TicketStatus }) => data
  )
  .handler(
    withSafeErrors(async ({ data }) => {
      const ws = await requireTicketWriteAccess(data.workspaceId)
      assertOneOf(data.status, TICKET_STATUSES, "status")
      const db = getDb()
      const existing = await db
        .select({ id: agentEscalations.id, conversationId: agentEscalations.conversationId })
        .from(agentEscalations)
        .where(and(eq(agentEscalations.id, data.ticketId), eq(agentEscalations.workspaceId, ws)))
        .get()
      if (!existing) throw new Error("Ticket not found.")

      await db
        .update(agentEscalations)
        .set({
          status: data.status,
          updatedAt: new Date(),
          resolvedAt: data.status === "completed" ? new Date() : null,
        })
        .where(and(eq(agentEscalations.id, data.ticketId), eq(agentEscalations.workspaceId, ws)))

      await broadcastTicketUpdate(ws, existing.conversationId, data.ticketId, data.status)
      return { ok: true as const, ticketId: data.ticketId, status: data.status }
    }, "Couldn't update the ticket. Please try again.")
  )

/** Manual escalation from the inbox's contact panel (or a fresh board card).
 *  Active tickets are deduplicated per conversation, same as the worker's
 *  automatic escalation path. */
export const createManualTicket = createServerFn({ method: "POST" })
  .validator(
    (data: {
      workspaceId: string
      conversationId?: string | null
      customerName?: string | null
      customerPhone?: string | null
      summary?: string | null
    }) => data
  )
  .handler(
    withSafeErrors(async ({ data }) => {
      const ws = await requireTicketWriteAccess(data.workspaceId)
      const name = data.customerName ?? null
      const phone = data.customerPhone ?? null
      const summary = data.summary ?? null
      if (name !== null) assertShortText(name, "customer name", 120)
      if (phone !== null) assertShortText(phone, "customer phone", 40)
      if (summary !== null) assertShortText(summary, "summary", 2000)

      const db = getDb()
      let conv: { contactId: string | null; contactName: string | null; contactPhone: string | null } | undefined
      if (data.conversationId) {
        conv = await db
          .select({
            contactId: conversations.contactId,
            contactName: contacts.name,
            contactPhone: contacts.phoneNumber,
          })
          .from(conversations)
          .leftJoin(
            contacts,
            and(eq(conversations.contactId, contacts.id), eq(contacts.workspaceId, ws))
          )
          .where(
            and(eq(conversations.id, data.conversationId), eq(conversations.workspaceId, ws))
          )
          .get()
        if (!conv) return { ok: false as const, reason: "not_found" as const }

        const active = await db
          .select({ id: agentEscalations.id, ticketNumber: agentEscalations.ticketNumber })
          .from(agentEscalations)
          .where(
            and(
              eq(agentEscalations.workspaceId, ws),
              eq(agentEscalations.conversationId, data.conversationId),
              inArray(agentEscalations.status, ["issue", "progress"])
            )
          )
          .limit(1)
          .get()
        if (active)
          return {
            ok: false as const,
            reason: "already_ticket" as const,
            ticketNumber: active.ticketNumber,
          }
      }

      const created = await db
        .insert(agentEscalations)
        .values({
          workspaceId: ws,
          ticketNumber: makeTicketNumber(new Date(), Math.random()),
          conversationId: data.conversationId ?? null,
          contactId: conv?.contactId ?? null,
          customerName: name ?? conv?.contactName ?? null,
          customerPhone: phone ?? conv?.contactPhone ?? null,
          reason: "manual",
          summary,
          status: "issue",
          createdAt: new Date(),
          updatedAt: new Date(),
        })
        .returning()
        .get()

      await broadcastTicketUpdate(ws, created.conversationId, created.id, "issue")
      return { ok: true as const, ticket: normalizeTicketRow(created) }
    }, "Couldn't raise a support ticket. Please try again.")
  )

/** The inbox header only shows its status dropdown when a ticket exists.
 *  Prefer an active (issue/progress) ticket over an older completed one. */
export const getConversationTicket = createServerFn()
  .validator((data: { workspaceId: string; conversationId: string }) => data)
  .handler(
    withSafeErrors(async ({ data }) => {
      // The inbox header reads this for agents who may only have inbox access,
      // not full pipeline access.
      const current = await requireCurrentWorkspaceId()
      if (current !== data.workspaceId) throw new Error("Unauthorized")
      await requireAnyPermission(data.workspaceId, [
        "view_inbox",
        "view_pipeline",
        "manage_tickets",
      ])
      const ws = current
      const db = getDb()
      const row = await db
        .select(ticketSelect)
        .from(agentEscalations)
        .where(
          and(
            eq(agentEscalations.workspaceId, ws),
            eq(agentEscalations.conversationId, data.conversationId)
          )
        )
        .orderBy(
          sql`CASE WHEN ${agentEscalations.status} IN ('issue', 'progress') THEN 0 ELSE 1 END`,
          desc(agentEscalations.createdAt),
          desc(agentEscalations.id)
        )
        .limit(1)
        .get()
      return row ? normalizeTicketRow(row) : null
    })
  )

