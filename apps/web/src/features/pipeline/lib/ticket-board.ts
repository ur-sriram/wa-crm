// Shared, framework-free vocabulary for the support-ticket board. Imported by
// the pipeline UI, the inbox header and the realtime cache patcher so all three
// agree on statuses, cache keys and the shape of a ticket card.

import { hasPermission } from "@workspace/db"

export const TICKET_STATUSES = ["issue", "progress", "completed"] as const
export type TicketStatus = (typeof TICKET_STATUSES)[number]

export const TICKET_COLUMNS = [
  { status: "issue", label: "Issue", color: "#ef4444" },
  { status: "progress", label: "Progress", color: "#f59e0b" },
  { status: "completed", label: "Completed", color: "#22c55e" },
] as const satisfies ReadonlyArray<{
  status: TicketStatus
  label: string
  color: string
}>

/** Worker escalations and manual tickets use TKT-YYYYMMDD-XXXX, where the
 *  suffix is uppercase alphanumeric (the engine derives it from CSPRNG bytes).
 *  Rows migrated before ticket numbers existed carry TKT-XXXXXXXX (the first
 *  eight UUID hex chars). Both are real ticket IDs; lowercase/garbage is not. */
export const TICKET_NUMBER_PATTERN = /^(?:TKT-\d{8}-[A-Z0-9]{4}|TKT-[A-Z0-9]{8})$/

/**
 * Capabilities for the ticket controls, derived from the same role/permissions
 * that the `/_app` route context exposes. Mirrors the server functions'
 * `requirePermission(..., "manage_tickets")` and the `/inbox` route's
 * `view_inbox` guard, so the UI never offers an action the server will deny.
 */
export function ticketCapabilities(access: {
  role: string | null | undefined
  permissions: readonly string[]
}) {
  return {
    canManageTickets: hasPermission(access.role, "manage_tickets", [...access.permissions]),
    canViewInbox: hasPermission(access.role, "view_inbox", [...access.permissions]),
  }
}

/** Engine-sent ticket events sometimes omit `workspaceId`; like apply-event.ts,
 *  consumers fall back to the workspace their own socket/query is scoped to. */
export function eventWorkspaceId(fromEvent: string | undefined, workspaceId: string): string {
  return fromEvent || workspaceId
}

export function isTicketStatus(value: unknown): value is TicketStatus {
  return typeof value === "string" && (TICKET_STATUSES as readonly string[]).includes(value)
}

/** `TKT-YYYYMMDD-XXXX`. `random` is injected so the format is testable. */
export function makeTicketNumber(date: Date, random: number): string {
  const y = date.getUTCFullYear()
  const m = String(date.getUTCMonth() + 1).padStart(2, "0")
  const d = String(date.getUTCDate()).padStart(2, "0")
  const seq = String(Math.min(9999, Math.max(0, Math.floor(random * 10_000)))).padStart(4, "0")
  return `TKT-${y}${m}${d}-${seq}`
}

export function ticketSummaryExcerpt(summary: string | null | undefined, max = 160): string {
  const text = (summary ?? "").trim()
  if (!text) return "No summary provided"
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

export interface TicketCardData {
  id: string
  ticketNumber: string | null
  status: TicketStatus
  conversationId: string | null
  customerName: string | null
  customerPhone: string | null
  summary: string | null
  reason: string | null
  createdAt: number
  updatedAt: number | null
}

/** D1 timestamp columns arrive as Date objects via drizzle; the client wants
 *  epoch seconds (same unit as the rest of the CRM). */
export function normalizeTicketRow(row: {
  id: string
  ticketNumber: string | null
  status: TicketStatus
  conversationId: string | null
  customerName: string | null
  customerPhone: string | null
  summary: string | null
  reason: string | null
  createdAt: Date | number
  updatedAt: Date | number | null
}): TicketCardData {
  const toSeconds = (value: Date | number | null): number | null => {
    if (value === null) return null
    if (value instanceof Date) return Math.floor(value.getTime() / 1000)
    return Math.floor(value)
  }
  return {
    id: row.id,
    ticketNumber: row.ticketNumber,
    status: row.status,
    conversationId: row.conversationId,
    customerName: row.customerName,
    customerPhone: row.customerPhone,
    summary: row.summary,
    reason: row.reason,
    createdAt: toSeconds(row.createdAt)!,
    updatedAt: toSeconds(row.updatedAt),
  }
}

export function pipelineBoardKey(workspaceId: string): readonly ["pipeline", string] {
  return ["pipeline", workspaceId]
}

export function ticketCountsKey(workspaceId: string): readonly ["ticket-counts", string] {
  return ["ticket-counts", workspaceId]
}

export function conversationTicketKey(
  workspaceId: string,
  conversationId: string | null
): readonly ["conversation-ticket", string, string | null] {
  return ["conversation-ticket", workspaceId, conversationId]
}
