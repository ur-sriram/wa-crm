import { useState } from "react"
import { useInfiniteQuery } from "@tanstack/react-query"
import { Panel } from "@workspace/ui/components/panel"
import { Button } from "@workspace/ui/components/button"
import { Input } from "@workspace/ui/components/input"
import { Badge } from "@workspace/ui/components/badge"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@workspace/ui/components/tabs"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui/components/table"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@workspace/ui/components/empty"
import { AlertTriangleIcon, BoxesIcon, HistoryIcon, SearchIcon, SlidersHorizontalIcon } from "lucide-react"
import { TableSkeleton } from "@/components/skeletons"
import { LoadMoreButton } from "@/components/load-more-button"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { shownOf } from "@/lib/format-count"
import { getInventoryMovementsPage, getInventoryOverview } from "../hooks/use-inventory"
import type { InventoryRowDto } from "../hooks/use-inventory"
import { StockAdjustSheet } from "./stock-adjust-sheet"

export function InventoryTable({ workspaceId }: { workspaceId: string }) {
  const [tab, setTab] = useState<"stock" | "movements">("stock")
  const [search, setSearch] = useState("")
  const q = useDebouncedValue(search.trim(), 300)
  const [onlyLowStock, setOnlyLowStock] = useState(false)
  const [adjusting, setAdjusting] = useState<InventoryRowDto | null>(null)

  const stockQuery = useInfiniteQuery({
    queryKey: ["inventory", workspaceId, q, onlyLowStock],
    queryFn: ({ pageParam }) =>
      getInventoryOverview({
        data: { workspaceId, q, onlyLowStock, cursor: pageParam, limit: 25 },
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 15_000,
  })

  const movementsQuery = useInfiniteQuery({
    queryKey: ["inventory-movements", workspaceId],
    queryFn: ({ pageParam }) =>
      getInventoryMovementsPage({
        data: { workspaceId, cursor: pageParam, limit: 25 },
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 15_000,
    enabled: tab === "movements",
  })

  const items = stockQuery.data?.pages.flatMap((p) => p.items) ?? []
  const movements = movementsQuery.data?.pages.flatMap((p) => p.items) ?? []
  const lowStockTotal = stockQuery.data?.pages[0]?.lowStockTotal ?? 0

  return (
    <Tabs
      value={tab}
      onValueChange={(v) => setTab(v as typeof tab)}
      className="flex min-h-0 flex-1 flex-col gap-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <TabsList>
          <TabsTrigger value="stock">Stock Levels</TabsTrigger>
          <TabsTrigger value="movements">
            <HistoryIcon className="me-1.5 size-3.5" />
            Movement History
          </TabsTrigger>
        </TabsList>

        {lowStockTotal > 0 && (
          <Button
            variant={onlyLowStock ? "default" : "outline"}
            size="sm"
            onClick={() => {
              setTab("stock")
              setOnlyLowStock((v) => !v)
            }}
          >
            <AlertTriangleIcon className="text-amber-500" />
            {lowStockTotal} low-stock product{lowStockTotal === 1 ? "" : "s"}
          </Button>
        )}
      </div>

      <TabsContent value="stock" className="flex min-h-0 flex-1 flex-col gap-4">
        <div className="flex items-center gap-2">
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder="Search SKU or product..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-8 w-64 ps-8"
            />
          </div>
        </div>

        {stockQuery.isLoading ? (
          <Panel className="p-4">
            <TableSkeleton rows={6} columns={5} />
          </Panel>
        ) : items.length === 0 ? (
          <Panel className="py-12">
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <BoxesIcon />
                </EmptyMedia>
                <EmptyTitle>No inventory records</EmptyTitle>
                <EmptyDescription>
                  {onlyLowStock ? "All active products are above low-stock thresholds." : "Add products to track stock."}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </Panel>
        ) : (
          <Panel className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <Table containerClassName="min-h-0 flex-1 overflow-auto">
              <TableHeader className="sticky top-0 z-10 bg-muted">
                <TableRow>
                  <TableHead>Product / Variant</TableHead>
                  <TableHead>SKU</TableHead>
                  <TableHead>Stock</TableHead>
                  <TableHead>Alert At</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((row) => (
                  <TableRow key={row.key}>
                    <TableCell className="max-w-xs">
                      <div className="truncate font-medium">{row.productName}</div>
                      {row.variantName && (
                        <div className="text-xs text-muted-foreground">{row.variantName}</div>
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-xs">{row.sku}</TableCell>
                    <TableCell className="font-semibold tabular-nums">{row.stockQuantity}</TableCell>
                    <TableCell className="tabular-nums text-muted-foreground">{row.lowStockThreshold}</TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          row.stockStatus === "out_of_stock"
                            ? "destructive"
                            : row.stockStatus === "low_stock"
                              ? "secondary"
                              : row.stockStatus === "in_stock"
                                ? "default"
                                : "outline"
                        }
                      >
                        {row.stockStatus.replace(/_/g, " ")}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button variant="outline" size="sm" onClick={() => setAdjusting(row)}>
                        <SlidersHorizontalIcon />
                        Adjust
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <div className="border-t border-border p-3">
              <LoadMoreButton
                hasMore={!!stockQuery.hasNextPage}
                loading={stockQuery.isFetchingNextPage}
                onLoadMore={() => stockQuery.fetchNextPage()}
                label="Load more inventory"
                shown={shownOf(stockQuery.data)}
              />
            </div>
          </Panel>
        )}
      </TabsContent>

      <TabsContent value="movements" className="flex min-h-0 flex-1 flex-col">
        {movementsQuery.isLoading ? (
          <Panel className="p-4">
            <TableSkeleton rows={6} columns={5} />
          </Panel>
        ) : movements.length === 0 ? (
          <Panel className="py-12">
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <HistoryIcon />
                </EmptyMedia>
                <EmptyTitle>No stock movements yet</EmptyTitle>
                <EmptyDescription>
                  Order reservations, cancellation releases, and manual adjustments appear here.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </Panel>
        ) : (
          <Panel className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <Table containerClassName="min-h-0 flex-1 overflow-auto">
              <TableHeader className="sticky top-0 z-10 bg-muted">
                <TableRow>
                  <TableHead>Time</TableHead>
                  <TableHead>Product / SKU</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Delta</TableHead>
                  <TableHead>Balance</TableHead>
                  <TableHead>Reason</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {movements.map((m) => (
                  <TableRow key={m.id}>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                      {new Date(m.createdAt * 1000).toLocaleString()}
                    </TableCell>
                    <TableCell>
                      <div className="font-medium">{m.productName}</div>
                      <div className="font-mono text-xs text-muted-foreground">
                        {m.sku}
                        {m.variantName ? ` · ${m.variantName}` : ""}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className="capitalize">
                        {m.type.replace("_", " ")}
                      </Badge>
                    </TableCell>
                    <TableCell
                      className={`font-mono font-semibold ${
                        m.quantityDelta > 0 ? "text-emerald-600" : m.quantityDelta < 0 ? "text-destructive" : ""
                      }`}
                    >
                      {m.quantityDelta > 0 ? `+${m.quantityDelta}` : m.quantityDelta}
                    </TableCell>
                    <TableCell className="tabular-nums">{m.balanceAfter}</TableCell>
                    <TableCell className="max-w-xs truncate text-sm text-muted-foreground">
                      {m.reason ?? "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <div className="border-t border-border p-3">
              <LoadMoreButton
                hasMore={!!movementsQuery.hasNextPage}
                loading={movementsQuery.isFetchingNextPage}
                onLoadMore={() => movementsQuery.fetchNextPage()}
                label="Load older movements"
                shown={shownOf(movementsQuery.data)}
              />
            </div>
          </Panel>
        )}
      </TabsContent>

      <StockAdjustSheet
        workspaceId={workspaceId}
        item={adjusting}
        onOpenChange={(o) => !o && setAdjusting(null)}
      />
    </Tabs>
  )
}
