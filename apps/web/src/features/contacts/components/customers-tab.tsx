import { useState } from "react"
import { useInfiniteQuery } from "@tanstack/react-query"
import { formatMoney } from "@workspace/db"
import { Button } from "@workspace/ui/components/button"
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
import { PlusIcon, SearchIcon } from "lucide-react"
import { LoadMoreButton } from "@/components/load-more-button"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { shownOf, totalOf } from "@/lib/format-count"
import { getCustomersPage  } from "../hooks/use-customers"
import type {CustomerDto} from "../hooks/use-customers";
import { CustomerDetailSheet } from "./customer-detail-sheet"

export function CustomersTab({ workspaceId }: { workspaceId: string }) {
  const [search, setSearch] = useState("")
  const [sort, setSort] = useState<"newest" | "last_order">("newest")
  const debouncedSearch = useDebouncedValue(search, 250)

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)

  const query = useInfiniteQuery({
    queryKey: ["customers", workspaceId, debouncedSearch, sort],
    queryFn: ({ pageParam }) =>
      getCustomersPage({
        data: {
          workspaceId,
          q: debouncedSearch,
          sort,
          cursor: pageParam,
        },
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  })

  const items: CustomerDto[] = query.data?.pages.flatMap((p) => p.items) ?? []

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-64">
            <SearchIcon className="absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, phone, city, address…"
              className="ps-8"
            />
          </div>
          <Select value={sort} onValueChange={(v) => setSort(v as typeof sort)}>
            <SelectTrigger className="w-40">
              <SelectValue>
                {sort === "last_order" ? "Recent order" : "Newest customers"}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="newest">Newest customers</SelectItem>
              <SelectItem value="last_order">Recent order</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <Button
          size="sm"
          onClick={() => {
            setSelectedId(null)
            setSheetOpen(true)
          }}
        >
          <PlusIcon className="me-1.5 size-4" />
          Add Customer
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto rounded-2xl border border-border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Customer</TableHead>
              <TableHead>Phone</TableHead>
              <TableHead>Delivery Address</TableHead>
              <TableHead className="text-right">Orders</TableHead>
              <TableHead className="text-right">Total Spend</TableHead>
              <TableHead>Last Order</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {query.isError ? (
              <TableRow>
                <TableCell colSpan={6} className="py-10 text-center text-sm text-destructive">
                  Failed to load customers. Ensure database migrations are applied and try again.
                </TableCell>
              </TableRow>
            ) : items.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="py-10 text-center text-sm text-muted-foreground">
                  {query.isLoading ? "Loading customers…" : "No customers match your filter."}
                </TableCell>
              </TableRow>
            ) : (
              items.map((c) => (
                <TableRow
                  key={c.id}
                  className="cursor-pointer hover:bg-muted/40"
                  onClick={() => {
                    setSelectedId(c.id)
                    setSheetOpen(true)
                  }}
                >
                  <TableCell>
                    <div className="font-medium">{c.name ?? "Unnamed customer"}</div>
                    <div className="text-xs text-muted-foreground">
                      Joined {new Date(c.createdAt * 1000).toLocaleDateString()}
                    </div>
                  </TableCell>
                  <TableCell className="font-mono text-xs">{c.phoneNumber}</TableCell>
                  <TableCell className="max-w-xs truncate text-xs text-muted-foreground">
                    {[c.deliveryAddress, c.city, c.state, c.pincode].filter(Boolean).join(", ") ||
                      "No address saved"}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{c.totalOrders}</TableCell>
                  <TableCell className="text-right font-medium tabular-nums">
                    {formatMoney(c.totalSpendCents)}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {c.lastOrderAt ? new Date(c.lastOrderAt * 1000).toLocaleDateString() : "—"}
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
        label="Load more customers"
      />

      <CustomerDetailSheet
        workspaceId={workspaceId}
        customerId={selectedId}
        open={sheetOpen}
        onOpenChange={setSheetOpen}
      />
    </div>
  )
}
