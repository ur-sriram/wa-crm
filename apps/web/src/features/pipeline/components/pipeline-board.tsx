import { useState } from "react"
import { useRouteContext } from "@tanstack/react-router"
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core"
import type { DragEndEvent, DragStartEvent } from "@dnd-kit/core"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Button } from "@workspace/ui/components/button"
import { Input } from "@workspace/ui/components/input"
import { Label } from "@workspace/ui/components/label"
import { Textarea } from "@workspace/ui/components/textarea"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@workspace/ui/components/sheet"
import { Panel } from "@workspace/ui/components/panel"
import { Loader2Icon, PlusIcon, SearchIcon } from "lucide-react"
import { toast } from "sonner"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { PipelineBoardSkeleton } from "@/components/skeletons"
import {
  getTicketsBoard,
  getStageTickets,
  createManualTicket,
  updateTicketStatus,
} from "../hooks/use-pipeline"
import { PipelineColumn } from "./pipeline-column"
import type { TicketColumn } from "./pipeline-column"
import { TicketCard } from "./ticket-card"
import type { TicketCardData, TicketStatus } from "../lib/ticket-board"
import {
  TICKET_COLUMNS,
  isTicketStatus,
  pipelineBoardKey,
  ticketCapabilities,
  ticketCountsKey,
} from "../lib/ticket-board"

interface BoardData {
  tickets: TicketCardData[]
  columns: Array<{
    status: TicketStatus
    total: number
    hasMore: boolean
    nextCursor: string | null
  }>
  pending: number
  query: string
}

export function PipelineBoard({ workspaceId }: { workspaceId: string }) {
  const queryClient = useQueryClient()
  const { role, permissions } = useRouteContext({ from: "/_app" })
  // The board is readable with view_pipeline, but raising/moving tickets is
  // a manage_tickets write on the server -- hide those controls for viewers.
  const { canManageTickets } = ticketCapabilities({ role, permissions })
  const [search, setSearch] = useState("")
  const q = useDebouncedValue(search.trim(), 300)
  const queryKey = [...pipelineBoardKey(workspaceId), q] as const
  const [activeTicket, setActiveTicket] = useState<TicketCardData | null>(null)
  // Must stay above the isLoading early return (Rules of Hooks).
  const [loadingStatus, setLoadingStatus] = useState<TicketStatus | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [newName, setNewName] = useState("")
  const [newPhone, setNewPhone] = useState("")
  const [newSummary, setNewSummary] = useState("")

  const { data, isLoading } = useQuery<BoardData>({
    queryKey,
    queryFn: () => getTicketsBoard({ data: { workspaceId, query: q } }),
    staleTime: 15_000,
  })

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } })
  )

  const moveMutation = useMutation({
    mutationFn: (vars: { ticketId: string; status: TicketStatus }) =>
      updateTicketStatus({ data: { workspaceId, ...vars } }),
    onMutate: async (vars) => {
      await queryClient.cancelQueries({ queryKey })
      const previous = queryClient.getQueryData<BoardData>(queryKey)
      queryClient.setQueryData<BoardData>(queryKey, (old) =>
        old
          ? {
              ...old,
              tickets: old.tickets.map((t) =>
                t.id === vars.ticketId ? { ...t, status: vars.status } : t
              ),
            }
          : old
      )
      return { previous }
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(queryKey, context.previous)
      toast.error("Couldn't move the ticket. Please try again.")
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: pipelineBoardKey(workspaceId) })
      queryClient.invalidateQueries({ queryKey: ticketCountsKey(workspaceId) })
    },
  })

  const createMutation = useMutation({
    mutationFn: () =>
      createManualTicket({
        data: {
          workspaceId,
          customerName: newName.trim() || null,
          customerPhone: newPhone.trim() || null,
          summary: newSummary.trim() || null,
        },
      }),
    onSuccess: (result) => {
      if (!result.ok) {
        toast.error("Couldn't raise a support ticket. Please try again.")
        return
      }
      setSheetOpen(false)
      setNewName("")
      setNewPhone("")
      setNewSummary("")
      queryClient.invalidateQueries({ queryKey: pipelineBoardKey(workspaceId) })
      queryClient.invalidateQueries({ queryKey: ticketCountsKey(workspaceId) })
      toast.success(`Ticket ${result.ticket.ticketNumber ?? "raised"} added to Issue`)
    },
  })

  function handleDragStart(event: DragStartEvent) {
    const ticket = event.active.data.current?.ticket as TicketCardData | undefined
    if (ticket) setActiveTicket(ticket)
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveTicket(null)
    if (!canManageTickets) return
    const ticketId = event.active.id as string
    const status = event.over?.id
    if (!isTicketStatus(status)) return
    const ticket = data?.tickets.find((t) => t.id === ticketId)
    if (!ticket || ticket.status === status) return
    moveMutation.mutate({ ticketId, status })
  }

  async function loadMoreForColumn(status: TicketStatus) {
    const column = data?.columns.find((c) => c.status === status)
    if (!column?.nextCursor || loadingStatus) return
    setLoadingStatus(status)
    try {
      const page = await getStageTickets({
        data: { workspaceId, status, cursor: column.nextCursor, query: q },
      })
      queryClient.setQueryData<BoardData>(queryKey, (old) =>
        old
          ? {
              ...old,
              columns: old.columns.map((c) =>
                c.status === status
                  ? { ...c, nextCursor: page.nextCursor, hasMore: page.hasMore }
                  : c
              ),
              tickets: [
                ...old.tickets,
                ...page.items.filter((t) => !old.tickets.some((x) => x.id === t.id)),
              ],
            }
          : old
      )
    } catch {
      toast.error("Couldn't load more tickets.")
    } finally {
      setLoadingStatus(null)
    }
  }

  if (isLoading) {
    return (
      <div className="flex flex-1 flex-col gap-4 overflow-hidden">
        <div>
          <h2 className="text-lg font-semibold">Support tickets</h2>
          <p className="text-sm text-muted-foreground">
            Escalations move from Issue to Progress to Completed.
          </p>
        </div>
        <Panel className="flex flex-1 flex-col overflow-hidden p-3">
          <PipelineBoardSkeleton columns={3} />
        </Panel>
      </div>
    )
  }

  const byStatus = new Map<TicketStatus, TicketCardData[]>()
  for (const status of TICKET_COLUMNS.map((c) => c.status)) byStatus.set(status, [])
  for (const ticket of data?.tickets ?? []) {
    byStatus.get(ticket.status)?.push(ticket)
  }
  const columns: TicketColumn[] = TICKET_COLUMNS.map((column) => {
    const server = data?.columns.find((c) => c.status === column.status)
    return {
      ...column,
      total: server?.total ?? 0,
      hasMore: !!server?.hasMore,
      nextCursor: server?.nextCursor ?? null,
    }
  })

  return (
    <div className="flex flex-1 flex-col gap-4 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Support tickets</h2>
          <p className="text-sm text-muted-foreground">
            Escalations move from Issue to Progress to Completed. AI replies are
            paused while a ticket is active.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <SearchIcon className="absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search tickets"
              aria-label="Search support tickets"
              className="h-9 w-56 pl-8"
            />
          </div>
          {canManageTickets && (
            <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
              <SheetTrigger render={<Button variant="outline" />}>
                <PlusIcon />
                New ticket
              </SheetTrigger>
              <SheetContent side="right">
                <SheetHeader>
                  <SheetTitle>Raise a support ticket</SheetTitle>
                  <SheetDescription>
                    Adds a ticket to the Issue column. AI replies pause for this
                    customer once the ticket is linked to a chat.
                  </SheetDescription>
                </SheetHeader>
                <div className="flex flex-col gap-4 px-6 py-4">
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="ticket-customer">Customer name</Label>
                    <Input
                      id="ticket-customer"
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      placeholder="Optional"
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="ticket-phone">Phone number</Label>
                    <Input
                      id="ticket-phone"
                      value={newPhone}
                      onChange={(e) => setNewPhone(e.target.value)}
                      placeholder="Optional"
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="ticket-summary">Issue summary</Label>
                    <Textarea
                      id="ticket-summary"
                      value={newSummary}
                      onChange={(e) => setNewSummary(e.target.value)}
                      placeholder="What does the customer need?"
                      className="min-h-24"
                    />
                  </div>
                </div>
                <SheetFooter>
                  <Button
                    onClick={() => createMutation.mutate()}
                    disabled={createMutation.isPending}
                  >
                    {createMutation.isPending && (
                      <Loader2Icon className="size-4 animate-spin" />
                    )}
                    Raise ticket
                  </Button>
                </SheetFooter>
              </SheetContent>
            </Sheet>
          )}
        </div>
      </div>

      <Panel className="flex flex-1 flex-col overflow-hidden p-3">
        <DndContext
          sensors={sensors}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
        >
          <div className="flex flex-1 gap-3 overflow-x-auto pb-2">
            {columns.map((column) => (
              <PipelineColumn
                key={column.status}
                column={column}
                tickets={byStatus.get(column.status) ?? []}
                showTotal={!q}
                loadingMore={loadingStatus === column.status}
                onLoadMore={() => loadMoreForColumn(column.status)}
                onMove={(ticket, status) => {
                  if (!canManageTickets) return
                  moveMutation.mutate({ ticketId: ticket.id, status })
                }}
              />
            ))}
          </div>
          <DragOverlay>
            {activeTicket && (
              <TicketCard ticket={activeTicket} dragging onMove={() => {}} />
            )}
          </DragOverlay>
        </DndContext>
      </Panel>
    </div>
  )
}
