import { useDroppable } from "@dnd-kit/core"
import { cn } from "@workspace/ui/lib/utils"
import { LoadMoreButton } from "@/components/load-more-button"
import { TicketCard } from "./ticket-card"
import type { TicketCardData, TicketStatus } from "../lib/ticket-board"

export interface TicketColumn {
  status: TicketStatus
  label: string
  color: string
  /** Exact total from entity_counts (the whole column, not just loaded cards). */
  total: number
  hasMore: boolean
  nextCursor: string | null
}

export function PipelineColumn({
  column,
  tickets,
  loadingMore = false,
  onLoadMore,
  onMove,
  showTotal = true,
}: {
  column: TicketColumn
  tickets: TicketCardData[]
  loadingMore?: boolean
  onLoadMore?: () => void
  onMove: (ticket: TicketCardData, status: TicketStatus) => void
  /** Counter totals are unfiltered; hide the "of N" while searching. */
  showTotal?: boolean
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: column.status,
    data: { status: column.status },
  })

  return (
    <div className="flex w-72 shrink-0 flex-col rounded-lg bg-muted/40">
      <div className="flex items-center justify-between px-3 py-2.5">
        <div className="flex items-center gap-2">
          <span
            className="size-2 rounded-full"
            style={{ backgroundColor: column.color }}
          />
          <span className="text-sm font-medium">{column.label}</span>
          <span className="text-xs text-muted-foreground">{column.total}</span>
        </div>
      </div>
      <div
        ref={setNodeRef}
        className={cn(
          "flex min-h-24 flex-1 flex-col gap-2 overflow-y-auto rounded-lg p-2 transition-colors",
          isOver && "bg-primary/5 ring-2 ring-primary/30 ring-inset"
        )}
      >
        {tickets.map((ticket) => (
          <TicketCard key={ticket.id} ticket={ticket} onMove={onMove} />
        ))}
        {onLoadMore && (
          <LoadMoreButton
            hasMore={column.hasMore}
            loading={loadingMore}
            onLoadMore={onLoadMore}
            shown={tickets.length}
            total={showTotal ? { total: column.total, capped: false } : null}
            label="Load more tickets"
          />
        )}
        {tickets.length === 0 && (
          <div className="flex flex-1 items-center justify-center rounded-md border border-dashed p-4 text-center text-xs text-muted-foreground">
            Drop a ticket here
          </div>
        )}
      </div>
    </div>
  )
}
