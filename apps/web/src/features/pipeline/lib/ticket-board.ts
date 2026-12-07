// Shared, framework-free vocabulary for the support-ticket board. Imported by
// the pipeline UI, the inbox header and the realtime cache patcher so all three
// agree on statuses, cache keys and the shape of a ticket card.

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

export const TICKET_NUMBER_PATTERN = /^TKT-\d{8}-\d{4}$/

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
