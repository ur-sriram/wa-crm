import { useDraggable } from "@dnd-kit/core"
import { CSS } from "@dnd-kit/utilities"
import { Button } from "@workspace/ui/components/button"
import { Badge } from "@workspace/ui/components/badge"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu"
import { Link, useRouteContext } from "@tanstack/react-router"
import {
  GripVerticalIcon,
  MoreHorizontalIcon,
  MessageSquareIcon,
} from "lucide-react"
import { cn } from "@workspace/ui/lib/utils"
import type { TicketCardData, TicketStatus } from "../lib/ticket-board"
import {
  TICKET_COLUMNS,
  ticketCapabilities,
  ticketSummaryExcerpt,
} from "../lib/ticket-board"

export type { TicketCardData, TicketStatus }

function labelOf(status: TicketStatus) {
  return TICKET_COLUMNS.find((c) => c.status === status)?.label ?? status
}

export function TicketCard({
  ticket,
  dragging,
  onMove,
}: {
  ticket: TicketCardData
  dragging?: boolean
  onMove: (ticket: TicketCardData, status: TicketStatus) => void
}) {
  const { attributes, listeners, setNodeRef, transform, isDragging } =
    useDraggable({ id: ticket.id, data: { ticket } })
  const { role, permissions } = useRouteContext({ from: "/_app" })
  // Moving a ticket is a manage_tickets write; /inbox needs view_inbox.
  const { canManageTickets, canViewInbox } = ticketCapabilities({ role, permissions })
  const canOpenChat = canViewInbox && !!ticket.conversationId
  const hasActions = canManageTickets || canOpenChat

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform) }}
      className={cn(
        "group rounded-lg border bg-card p-3 shadow-xs transition-colors hover:border-foreground/15",
        (isDragging || dragging) && "opacity-50"
      )}
    >
      <div className="flex items-start gap-1.5">
        {canManageTickets && (
          <button
            type="button"
            {...attributes}
            {...listeners}
            aria-label="Drag to move ticket"
            className="mt-0.5 flex size-5 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring active:cursor-grabbing"
          >
            <GripVerticalIcon className="size-3.5" />
          </button>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-[11px] tracking-tight text-muted-foreground">
              {ticket.ticketNumber ?? "Unnumbered"}
            </span>
            <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
              {labelOf(ticket.status)}
            </Badge>
          </div>
          <p className="mt-0.5 truncate text-sm font-medium">
            {ticket.customerName ?? "Unknown customer"}
          </p>
          <p className="truncate text-[11px] text-muted-foreground">
            {ticket.customerPhone ?? "WhatsApp contact"}
          </p>
        </div>
        {hasActions && (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Actions for ${ticket.ticketNumber ?? "ticket"}`}
                  className="-mr-1 -mt-1 size-7 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                />
              }
            >
              <MoreHorizontalIcon className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {canManageTickets &&
                TICKET_COLUMNS.filter((c) => c.status !== ticket.status).map((column) => (
                  <DropdownMenuItem
                    key={column.status}
                    onClick={() => onMove(ticket, column.status)}
                  >
                    Move to {column.label}
                  </DropdownMenuItem>
                ))}
              {canOpenChat && (
                <DropdownMenuItem
                  nativeButton={false}
                  render={
                    <Link
                      to="/inbox"
                      search={{ conversationId: ticket.conversationId! }}
                    />
                  }
                >
                  <MessageSquareIcon />
                  Open chat
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      <p
        className={cn(
          "mt-2 line-clamp-2 text-xs leading-relaxed text-muted-foreground",
          canManageTickets && "pl-6"
        )}
      >
        {ticketSummaryExcerpt(ticket.summary)}
      </p>

      {canOpenChat && (
        <Button
          variant="ghost"
          size="sm"
          nativeButton={false}
          render={
            <Link to="/inbox" search={{ conversationId: ticket.conversationId! }} />
          }
          className={cn("mt-2 h-7 gap-1.5 text-xs", canManageTickets && "pl-6")}
        >
          <MessageSquareIcon className="size-3.5" />
          Open chat
        </Button>
      )}
    </div>
  )
}
