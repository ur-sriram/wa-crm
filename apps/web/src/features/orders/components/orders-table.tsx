import { useEffect, useState } from "react"
import { useInfiniteQuery, useMutation } from "@tanstack/react-query"
import {
  formatMoney,
  ORDER_STATUS_LABELS,
  ORDER_STATUSES,
  PAYMENT_STATUS_LABELS,
  PAYMENT_STATUSES,
} from "@workspace/db"
import { Badge } from "@workspace/ui/components/badge"
import { Button } from "@workspace/ui/components/button"
import { Card, CardContent } from "@workspace/ui/components/card"
import { Input } from "@workspace/ui/components/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui/components/table"
import { DownloadIcon, ExternalLinkIcon, SearchIcon } from "lucide-react"
import { toast } from "sonner"
import { LoadMoreButton } from "@/components/load-more-button"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { shownOf, totalOf } from "@/lib/format-count"
import {
  exportOrdersCsvFn,
  getOrdersPage
  
} from "../hooks/use-orders"
import type {OrderSummaryDto} from "../hooks/use-orders";
import { OrderDetailSheet } from "./order-detail-sheet"

export function OrdersTable({
  workspaceId,
  initialOrderId,
}: {
  workspaceId: string
  initialOrderId?: string
}) {
  const [search, setSearch] = useState("")
  const [statusFilter, setStatusFilter] = useState("all")
  const [paymentFilter, setPaymentFilter] = useState("all")
  const debouncedSearch = useDebouncedValue(search, 250)

  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(initialOrderId ?? null)
  const [sheetOpen, setSheetOpen] = useState(!!initialOrderId)

  useEffect(() => {
    if (initialOrderId) {
      setSelectedOrderId(initialOrderId)
      setSheetOpen(true)
    }
  }, [initialOrderId])

  const query = useInfiniteQuery({
    queryKey: ["orders", workspaceId, debouncedSearch, statusFilter, paymentFilter],
    queryFn: ({ pageParam }) =>
      getOrdersPage({
        data: {
          workspaceId,
          q: debouncedSearch,
          status: statusFilter,
          paymentStatus: paymentFilter,
          cursor: pageParam,
        },
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  })

  const items: OrderSummaryDto[] = query.data?.pages.flatMap((p) => p.items) ?? []
  const counts = query.data?.pages[0]?.counts

  const exportMutation = useMutation({
    mutationFn: () =>
      exportOrdersCsvFn({
        data: { workspaceId, status: statusFilter, paymentStatus: paymentFilter },
      }),
    onSuccess: (res) => {
      const blob = new Blob([res.csv], { type: "text/csv;charset=utf-8" })
      const url = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = url
      a.download = `orders-${new Date().toISOString().slice(0, 10)}.csv`
      a.click()
      URL.revokeObjectURL(url)
      toast.success(`Exported ${res.count} orders`)
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "CSV export failed"),
  })

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      {counts && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <Card>
            <CardContent className="p-3">
              <div className="text-xs text-muted-foreground">Total Orders</div>
              <div className="text-xl font-semibold tabular-nums">{counts.total}</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3">
              <div className="text-xs text-muted-foreground">Pending Payment</div>
              <div className="text-xl font-semibold tabular-nums">{counts.pendingPayment}</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3">
              <div className="text-xs text-muted-foreground">Paid / Processing</div>
              <div className="text-xl font-semibold tabular-nums">{counts.processing}</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3">
              <div className="text-xs text-muted-foreground">Delivered</div>
              <div className="text-xl font-semibold tabular-nums">{counts.delivered}</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3">
              <div className="text-xs text-muted-foreground">Cancelled / Refunded</div>
              <div className="text-xl font-semibold tabular-nums">{counts.cancelled}</div>
            </CardContent>
          </Card>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-64">
            <SearchIcon className="absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search order ID, customer, phone…"
              className="ps-8"
            />
          </div>

          <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v ?? "all")}>
            <SelectTrigger className="w-44">
              <SelectValue>
                {statusFilter === "all"
                  ? "All Order Statuses"
                  : (ORDER_STATUS_LABELS as Record<string, string>)[statusFilter] ?? statusFilter}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Order Statuses</SelectItem>
              {ORDER_STATUSES.map((s) => (
                <SelectItem key={s} value={s}>
                  {ORDER_STATUS_LABELS[s]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select value={paymentFilter} onValueChange={(v) => setPaymentFilter(v ?? "all")}>
            <SelectTrigger className="w-44">
              <SelectValue>
                {paymentFilter === "all"
                  ? "All Payments"
                  : (PAYMENT_STATUS_LABELS as Record<string, string>)[paymentFilter] ?? paymentFilter}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Payments</SelectItem>
              {PAYMENT_STATUSES.map((s) => (
                <SelectItem key={s} value={s}>
                  {PAYMENT_STATUS_LABELS[s]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <Button
          variant="outline"
          size="sm"
          disabled={exportMutation.isPending}
          onClick={() => exportMutation.mutate()}
        >
          <DownloadIcon className="me-1.5 size-4" />
          Export CSV
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto rounded-2xl border border-border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Order ID</TableHead>
              <TableHead>Customer</TableHead>
              <TableHead>Order Status</TableHead>
              <TableHead>Payment</TableHead>
              <TableHead>Tracking</TableHead>
              <TableHead className="text-right">Total</TableHead>
              <TableHead>Date</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {query.isError ? (
              <TableRow>
                <TableCell colSpan={7} className="py-10 text-center text-sm text-destructive">
                  Failed to load orders. Ensure database migrations are applied and try again.
                </TableCell>
              </TableRow>
            ) : items.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="py-10 text-center text-sm text-muted-foreground">
                  {query.isLoading ? "Loading orders…" : "No orders found."}
                </TableCell>
              </TableRow>
            ) : (
              items.map((ord) => (
                <TableRow
                  key={ord.id}
                  className="cursor-pointer hover:bg-muted/40"
                  onClick={() => {
                    setSelectedOrderId(ord.id)
                    setSheetOpen(true)
                  }}
                >
                  <TableCell className="font-mono text-xs font-medium">{ord.orderNumber}</TableCell>
                  <TableCell>
                    <div className="font-medium">{ord.customerNameSnapshot}</div>
                    <div className="text-xs text-muted-foreground">{ord.customerPhoneSnapshot}</div>
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline">
                      {ORDER_STATUS_LABELS[ord.status]}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <Badge variant="secondary">
                      {PAYMENT_STATUS_LABELS[ord.paymentStatus]}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {ord.trackingId && ord.trackingUrl ? (
                      <div className="flex flex-col gap-0.5">
                        <a
                          href={ord.trackingUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="inline-flex items-center gap-1 font-mono font-medium text-primary underline underline-offset-2 hover:text-primary/80"
                        >
                          {ord.courierName ? `${ord.courierName}: ` : ""}
                          {ord.trackingId}
                          <ExternalLinkIcon className="size-3 shrink-0" />
                        </a>
                        <span className="capitalize">{ord.deliveryStatus.replace(/_/g, " ")}</span>
                      </div>
                    ) : ord.trackingId ? (
                      <span>
                        {ord.courierName ? `${ord.courierName}: ` : ""}
                        {ord.trackingId}
                      </span>
                    ) : (
                      <span className="capitalize">{ord.deliveryStatus.replace(/_/g, " ")}</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right font-semibold tabular-nums">
                    {formatMoney(ord.totalCents, ord.currency)}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {new Date(ord.createdAt * 1000).toLocaleDateString()}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <LoadMoreButton
        hasMore={!!query.hasNextPage}
        shown={shownOf(query.data)}
        total={totalOf(query.data)}
        loading={query.isFetchingNextPage}
        onLoadMore={() => query.fetchNextPage()}
        label="Load more orders"
      />

      <OrderDetailSheet
        workspaceId={workspaceId}
        orderId={selectedOrderId}
        open={sheetOpen}
        onOpenChange={setSheetOpen}
      />
    </div>
  )
}
