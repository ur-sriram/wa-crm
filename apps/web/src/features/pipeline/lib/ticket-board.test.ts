import { describe, expect, it } from "vitest"
import {
  TICKET_COLUMNS,
  TICKET_NUMBER_PATTERN,
  TICKET_STATUSES,
  conversationTicketKey,
  eventWorkspaceId,
  isTicketStatus,
  makeTicketNumber,
  normalizeTicketRow,
  pipelineBoardKey,
  ticketCapabilities,
  ticketCountsKey,
  ticketSummaryExcerpt,
} from "./ticket-board"

describe("support ticket board helpers", () => {
  it("has exactly the three fixed Kanban statuses", () => {
    expect(TICKET_STATUSES).toEqual(["issue", "progress", "completed"])
    expect(TICKET_COLUMNS.map((c) => c.status)).toEqual([...TICKET_STATUSES])
    expect(isTicketStatus("progress")).toBe(true)
    expect(isTicketStatus("pending")).toBe(false)
    expect(isTicketStatus("resolved")).toBe(false)
    expect(isTicketStatus(null)).toBe(false)
  })

  it("generates readable TKT-YYYYMMDD-XXXX numbers", () => {
    const id = makeTicketNumber(new Date("2026-12-07T10:00:00Z"), 0.0421)
    expect(id).toBe("TKT-20261207-0421")
    expect(TICKET_NUMBER_PATTERN.test(id)).toBe(true)
    expect(TICKET_NUMBER_PATTERN.test("pending-123")).toBe(false)
  })

  it("accepts worker hex suffixes and legacy migrated ticket numbers", () => {
    expect(TICKET_NUMBER_PATTERN.test("TKT-20261208-AB12")).toBe(true)
    expect(TICKET_NUMBER_PATTERN.test("TKT-20261208-0421")).toBe(true)
    // Pre-ticket-number rows were migrated as 'TKT-' + first 8 UUID hex chars.
    expect(TICKET_NUMBER_PATTERN.test("TKT-4F9A2C10")).toBe(true)
    expect(TICKET_NUMBER_PATTERN.test("TKT-20261208-ab12")).toBe(false)
    expect(TICKET_NUMBER_PATTERN.test("TKT-20261208-AB1")).toBe(false)
    expect(TICKET_NUMBER_PATTERN.test("TKT-20261208-AB12X")).toBe(false)
    expect(TICKET_NUMBER_PATTERN.test("TKT-4f9a2c10")).toBe(false)
    expect(TICKET_NUMBER_PATTERN.test("TKT-")).toBe(false)
    expect(TICKET_NUMBER_PATTERN.test("TKT-20261208-")).toBe(false)
  })

  it("derives ticket-control capabilities from the same role/permissions the UI receives", () => {
    expect(ticketCapabilities({ role: "Owner", permissions: [] })).toEqual({
      canManageTickets: true,
      canViewInbox: true,
    })
    expect(
      ticketCapabilities({
        role: "Viewer",
        permissions: ["view_inbox", "view_pipeline"],
      })
    ).toEqual({ canManageTickets: false, canViewInbox: true })
    expect(
      ticketCapabilities({ role: "PipelineViewer", permissions: ["view_pipeline"] })
    ).toEqual({ canManageTickets: false, canViewInbox: false })
    expect(
      ticketCapabilities({
        role: "Agent",
        permissions: ["manage_tickets", "view_pipeline"],
      })
    ).toEqual({ canManageTickets: true, canViewInbox: false })
  })

  it("falls back to the listener workspace when a realtime event omits one", () => {
    expect(eventWorkspaceId(undefined, "ws1")).toBe("ws1")
    expect(eventWorkspaceId("", "ws1")).toBe("ws1")
    expect(eventWorkspaceId("ws2", "ws1")).toBe("ws2")
  })

  it("produces concise, bounded summaries", () => {
    expect(ticketSummaryExcerpt("  Need a refund  ")).toBe("Need a refund")
    expect(ticketSummaryExcerpt(null)).toBe("No summary provided")
    const long = ticketSummaryExcerpt("x".repeat(200), 20)
    expect(long).toHaveLength(20)
    expect(long.endsWith("…")).toBe(true)
  })

  it("normalizes D1 timestamp rows into epoch seconds", () => {
    const row = normalizeTicketRow({
      id: "t1",
      ticketNumber: "TKT-20261207-0001",
      status: "issue",
      conversationId: "c1",
      customerName: null,
      customerPhone: "+919999999999",
      reason: "escalation",
      summary: "Payment link failed",
      createdAt: new Date("2026-12-07T10:00:00Z"),
      updatedAt: null,
    })
    expect(row.createdAt).toBe(Math.floor(new Date("2026-12-07T10:00:00Z").getTime() / 1000))
    expect(row.updatedAt).toBeNull()
    expect(row.customerName).toBeNull()
    expect(row.customerPhone).toBe("+919999999999")
  })

  it("uses stable React Query cache keys shared across pipeline, inbox and realtime", () => {
    expect(pipelineBoardKey("ws1")).toEqual(["pipeline", "ws1"])
    expect(ticketCountsKey("ws1")).toEqual(["ticket-counts", "ws1"])
    expect(conversationTicketKey("ws1", "c1")).toEqual(["conversation-ticket", "ws1", "c1"])
  })
})
