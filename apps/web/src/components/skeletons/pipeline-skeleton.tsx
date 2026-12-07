import { Skeleton } from "@workspace/ui/components/skeleton"

/**
 * Support-ticket Kanban loading state — the three fixed columns (Issue,
 * Progress, Completed), each with a header bar and a few card placeholders,
 * mirroring PipelineColumn/TicketCard's real shape.
 */
export function PipelineBoardSkeleton({
  columns = 3,
  cardsPerColumn = 3,
}: {
  columns?: number
  cardsPerColumn?: number
}) {
  return (
    <div className="flex flex-1 gap-3 overflow-hidden">
      {Array.from({ length: columns }).map((_col, c) => (
        <div
          key={c}
          className="flex w-72 shrink-0 flex-col gap-2 rounded-lg bg-muted/40 p-2"
        >
          <div className="flex items-center gap-2 px-1 py-1.5">
            <Skeleton className="size-2 rounded-full" />
            <Skeleton className="h-3 w-20" />
            <Skeleton className="h-3 w-5" />
          </div>
          {Array.from({ length: cardsPerColumn }).map((_, i) => (
            <div key={i} className="flex flex-col gap-2 rounded-lg border p-3">
              <Skeleton className="h-3 w-24" />
              <Skeleton className="h-3 w-32" />
              <Skeleton className="h-3 w-full" />
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}
