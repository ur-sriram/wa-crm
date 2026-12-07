import { createServerFn } from "@tanstack/react-start"
import { env } from "cloudflare:workers"
import { createDb } from "@workspace/db"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  requireAnyPermission,
  requireCurrentWorkspaceId,
} from "@/lib/auth"
import { COUNTER, countOf, readCount, readCounts } from "@/lib/counts"
import { withSafeErrors } from "@/lib/errors"
import { useRealtimeEvent } from "@/features/realtime/hooks/use-realtime-event"
import { eventWorkspaceId, ticketCountsKey } from "../lib/ticket-board"

/** Kept for existing callers: exact pending count, one counter lookup. */
export const getPendingTicketCount = createServerFn()
  .validator((data: { workspaceId: string }) => data)
  .handler(
    withSafeErrors(async ({ data }) => {
      await requireAnyPermission(data.workspaceId, ["view_pipeline", "manage_tickets"])
      const db = createDb(env.DB)
      const count = await readCount(db, data.workspaceId, COUNTER.ticketsPending)
      return { pending: count.total }
    })
  )

/** All four board totals in one D1 read (trigger-maintained entity_counts). */
export const getTicketCounts = createServerFn()
  .validator((data: { workspaceId: string }) => data)
  .handler(
    withSafeErrors(async ({ data }) => {
      const current = await requireCurrentWorkspaceId()
      if (current !== data.workspaceId) throw new Error("Unauthorized")
      // Also allowed for inbox-only agents: the sidebar bubble is rendered
      // app-wide and this is a non-sensitive aggregate.
      await requireAnyPermission(data.workspaceId, [
        "view_pipeline",
        "manage_tickets",
        "view_inbox",
      ])
      const db = createDb(env.DB)
      const counts = await readCounts(db, [data.workspaceId], [
        COUNTER.ticketsPending,
        COUNTER.ticketsIssue,
        COUNTER.ticketsProgress,
        COUNTER.ticketsCompleted,
      ])
      const ws = data.workspaceId
      return {
        pending: countOf(counts, ws, COUNTER.ticketsPending),
        issue: countOf(counts, ws, COUNTER.ticketsIssue),
        progress: countOf(counts, ws, COUNTER.ticketsProgress),
        completed: countOf(counts, ws, COUNTER.ticketsCompleted),
      }
    })
  )

/**
 * Cross-agent contract: the sidebar's pending bubble and the pipeline board
 * both read this. No polling -- freshness comes from the `ticket-update`
 * WebSocket event (also patched app-wide by realtime/lib/apply-event.ts).
 */
export function useTicketCounts(workspaceId: string) {
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: ticketCountsKey(workspaceId),
    queryFn: () => getTicketCounts({ data: { workspaceId } }),
    staleTime: 30_000,
  })

  useRealtimeEvent((event) => {
    if (
      event.type === "ticket-update" &&
      eventWorkspaceId(event.workspaceId, workspaceId) === workspaceId
    ) {
      queryClient.invalidateQueries({ queryKey: ticketCountsKey(workspaceId) })
    }
  })

  return {
    pending: query.data?.pending ?? 0,
    issue: query.data?.issue ?? 0,
    progress: query.data?.progress ?? 0,
    completed: query.data?.completed ?? 0,
    isLoading: query.isLoading,
  }
}
