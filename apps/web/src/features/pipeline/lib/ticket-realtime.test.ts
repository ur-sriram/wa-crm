import { describe, expect, it } from "vitest"
import { QueryClient } from "@tanstack/react-query"
import { applyRealtimeEvent } from "@/features/realtime/lib/apply-event"
import {
  conversationTicketKey,
  pipelineBoardKey,
  ticketCountsKey,
} from "./ticket-board"

describe("ticket-update realtime cache routing", () => {
  it("invalidates the board, the counts bubble and the open chat's ticket cache", () => {
    const queryClient = new QueryClient()
    const keys = [
      pipelineBoardKey("ws1"),
      ticketCountsKey("ws1"),
      conversationTicketKey("ws1", "c1"),
    ]
    for (const key of keys) queryClient.setQueryData(key, { cached: true })

    applyRealtimeEvent(queryClient, "ws1", {
      type: "ticket-update",
      ticketId: "t1",
      conversationId: "c1",
      status: "progress",
      workspaceId: "ws1",
    })

    for (const key of keys) {
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true)
    }
  })

  it("refreshes the bubble for a ticket-update event without a workspaceId", () => {
    const queryClient = new QueryClient()
    const ownKey = ticketCountsKey("ws1")
    const foreignKey = ticketCountsKey("ws2")
    queryClient.setQueryData(ownKey, { cached: true })
    queryClient.setQueryData(foreignKey, { cached: true })

    applyRealtimeEvent(queryClient, "ws1", {
      type: "ticket-update",
      ticketId: "t1",
      conversationId: "c1",
      status: "issue",
    } as unknown as Parameters<typeof applyRealtimeEvent>[2])

    expect(queryClient.getQueryState(ownKey)?.isInvalidated).toBe(true)
    expect(queryClient.getQueryState(foreignKey)?.isInvalidated).toBe(false)
  })

  it("scopes invalidation to the workspace in the event payload", () => {
    const queryClient = new QueryClient()
    const otherWorkspaceKey = ticketCountsKey("ws2")
    queryClient.setQueryData(otherWorkspaceKey, { cached: true })

    applyRealtimeEvent(queryClient, "ws1", {
      type: "ticket-update",
      ticketId: "t1",
      conversationId: "c1",
      status: "completed",
      workspaceId: "ws2",
    })

    expect(queryClient.getQueryState(otherWorkspaceKey)?.isInvalidated).toBe(true)
  })
})
