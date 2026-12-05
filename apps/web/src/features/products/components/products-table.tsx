import { useState } from "react"
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { formatMoney } from "@workspace/db"
import { Panel } from "@workspace/ui/components/panel"
import { Button } from "@workspace/ui/components/button"
import { Input } from "@workspace/ui/components/input"
import { Badge } from "@workspace/ui/components/badge"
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@workspace/ui/components/alert-dialog"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@workspace/ui/components/empty"
import {
  ArchiveIcon,
  EllipsisVerticalIcon,
  PackageIcon,
  PencilIcon,
  PlusIcon,
  PowerIcon,
  SearchIcon,
  XIcon,
} from "lucide-react"
import { TableSkeleton } from "@/components/skeletons"
import { LoadMoreButton } from "@/components/load-more-button"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { shownOf, totalOf } from "@/lib/format-count"
import { waApi } from "@/lib/wa-api"
import {
  deleteOrArchiveProduct,
  getProductCategories,
  getProductsPage,
  setProductStatus,
} from "../hooks/use-products"
import type { ProductDto } from "../hooks/use-products"
import { ProductFormSheet } from "./product-form-sheet"

const STOCK_BADGE: Record<ProductDto["stockStatus"], { label: string; variant: "default" | "secondary" | "destructive" | "outline" }> = {
  in_stock: { label: "In stock", variant: "default" },
  low_stock: { label: "Low stock", variant: "secondary" },
  out_of_stock: { label: "Out of stock", variant: "destructive" },
  inactive: { label: "Inactive", variant: "outline" },
}

export function ProductsTable({ workspaceId }: { workspaceId: string }) {
  const queryClient = useQueryClient()
  const [search, setSearch] = useState("")
  const q = useDebouncedValue(search.trim(), 300)
  const [category, setCategory] = useState("all")
  const [status, setStatus] = useState<"all" | "active" | "inactive" | "unavailable" | "archived" | "low_stock">("all")
  const [sheetOpen, setSheetOpen] = useState(false)
  const [editing, setEditing] = useState<ProductDto | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<ProductDto | null>(null)

  const categoriesQuery = useQuery({
    queryKey: ["product-categories", workspaceId],
    queryFn: () => getProductCategories({ data: { workspaceId } }),
    staleTime: 60_000,
  })

  const productsQuery = useInfiniteQuery({
    queryKey: ["products", workspaceId, q, category, status],
    queryFn: ({ pageParam }) =>
      getProductsPage({
        data: {
          workspaceId,
          q,
          category: category === "all" ? "" : category,
          status,
          cursor: pageParam,
          limit: 25,
        },
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 15_000,
  })

  const statusMutation = useMutation({
    mutationFn: (vars: { productId: string; status: "active" | "inactive" | "unavailable" | "archived" }) =>
      setProductStatus({ data: vars }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["products", workspaceId] })
      queryClient.invalidateQueries({ queryKey: ["dashboard-metrics", workspaceId] })
      toast.success("Product status updated")
    },
  })

  const removeMutation = useMutation({
    mutationFn: (productId: string) => deleteOrArchiveProduct({ data: { productId } }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["products", workspaceId] })
      queryClient.invalidateQueries({ queryKey: ["dashboard-metrics", workspaceId] })
      setConfirmRemove(null)
      toast.success(res.archived ? "Referenced by past orders — product archived instead" : "Product deleted")
    },
    onError: (err: any) => toast.error(err?.message ?? "Couldn't remove product."),
  })

  const items = productsQuery.data?.pages.flatMap((p) => p.items) ?? []

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder="Search SKU, name, brand..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-8 w-64 ps-8"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                aria-label="Clear search"
                className="absolute end-2 top-1/2 flex size-4 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground hover:bg-muted"
              >
                <XIcon className="size-3" />
              </button>
            )}
          </div>

          <Select value={category} onValueChange={(v) => setCategory(v ?? "all")}>
            <SelectTrigger className="h-8 w-44">
              <SelectValue>
                {category === "all" ? "All categories" : category}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All categories</SelectItem>
              {(categoriesQuery.data ?? []).map((cat) => (
                <SelectItem key={cat} value={cat}>
                  {cat}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select
            value={status}
            onValueChange={(v) => setStatus(v as typeof status)}
          >
            <SelectTrigger className="h-8 w-44">
              <SelectValue>
                {status === "all"
                  ? "Active & Unavail"
                  : status === "active"
                    ? "Active"
                    : status === "low_stock"
                      ? "Low Stock"
                      : status === "inactive"
                        ? "Inactive"
                        : status === "unavailable"
                          ? "Unavailable"
                          : "Archived"}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Active & Unavail</SelectItem>
              <SelectItem value="active">Active</SelectItem>
              <SelectItem value="low_stock">Low Stock</SelectItem>
              <SelectItem value="inactive">Inactive</SelectItem>
              <SelectItem value="unavailable">Unavailable</SelectItem>
              <SelectItem value="archived">Archived</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <Button
          onClick={() => {
            setEditing(null)
            setSheetOpen(true)
          }}
        >
          <PlusIcon />
          Add Product
        </Button>
      </div>

      {productsQuery.isLoading ? (
        <Panel className="p-4">
          <TableSkeleton rows={6} columns={6} />
        </Panel>
      ) : productsQuery.isError ? (
        <Panel className="p-6 text-sm text-destructive">
          Failed to load products. Please refresh and try again.
        </Panel>
      ) : items.length === 0 ? (
        <Panel className="py-12">
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <PackageIcon />
              </EmptyMedia>
              <EmptyTitle>No products found</EmptyTitle>
              <EmptyDescription>
                Add products manually or import your store catalogue to power WhatsApp AI shopping.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </Panel>
      ) : (
        <Panel className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <Table containerClassName="min-h-0 flex-1 overflow-auto">
            <TableHeader className="sticky top-0 z-10 bg-muted">
              <TableRow>
                <TableHead>Product</TableHead>
                <TableHead>SKU</TableHead>
                <TableHead>Category / Brand</TableHead>
                <TableHead>Price</TableHead>
                <TableHead>Stock</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">{""}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((p) => {
                const img = p.imageKey ? waApi.mediaUrl(p.imageKey) : p.imageUrl
                const stockBadge = STOCK_BADGE[p.stockStatus]
                return (
                  <TableRow key={p.id}>
                    <TableCell className="w-[300px] max-w-[300px]">
                      <button
                        type="button"
                        onClick={() => {
                          setEditing(p)
                          setSheetOpen(true)
                        }}
                        className="flex w-full max-w-[280px] items-center gap-3 overflow-hidden text-left hover:underline"
                      >
                        <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-muted">
                          {img ? (
                            <img src={img} alt="" className="size-full object-cover" />
                          ) : (
                            <PackageIcon className="size-4 text-muted-foreground" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium">{p.name}</div>
                          {p.hasVariants && (
                            <div className="text-xs text-muted-foreground">
                              {p.variants.length} variant{p.variants.length === 1 ? "" : "s"}
                            </div>
                          )}
                        </div>
                      </button>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{p.sku}</TableCell>
                    <TableCell className="max-w-44">
                      <div className="truncate text-sm">{p.category ?? "—"}</div>
                      {p.brand && <div className="truncate text-xs text-muted-foreground">{p.brand}</div>}
                    </TableCell>
                    <TableCell>
                      <div className="font-medium">
                        {p.hasVariants ? `From ${formatMoney(p.priceCents)}` : formatMoney(p.priceCents)}
                      </div>
                      {p.originalPriceCents != null && p.originalPriceCents > p.priceCents && (
                        <div className="text-xs text-muted-foreground line-through">
                          {formatMoney(p.originalPriceCents)}
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <span className="font-medium tabular-nums">{p.stockQuantity}</span>
                        <Badge variant={stockBadge.variant}>{stockBadge.label}</Badge>
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant={p.status === "active" ? "outline" : "secondary"} className="capitalize">
                        {p.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={<Button variant="ghost" size="icon" className="size-8" />}
                        >
                          <EllipsisVerticalIcon />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            onClick={() => {
                              setEditing(p)
                              setSheetOpen(true)
                            }}
                          >
                            <PencilIcon /> Edit
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onClick={() =>
                              statusMutation.mutate({
                                productId: p.id,
                                status: p.status === "active" ? "inactive" : "active",
                              })
                            }
                          >
                            <PowerIcon /> {p.status === "active" ? "Disable" : "Enable"}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            variant="destructive"
                            onClick={() => setConfirmRemove(p)}
                          >
                            <ArchiveIcon /> Archive / Delete
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>

          <div className="border-t border-border p-3">
            <LoadMoreButton
              hasMore={!!productsQuery.hasNextPage}
              loading={productsQuery.isFetchingNextPage}
              onLoadMore={() => productsQuery.fetchNextPage()}
              label="Load more products"
              shown={shownOf(productsQuery.data)}
              total={totalOf(productsQuery.data)}
            />
          </div>
        </Panel>
      )}

      <ProductFormSheet
        workspaceId={workspaceId}
        product={editing}
        open={sheetOpen}
        onOpenChange={setSheetOpen}
      />

      <AlertDialog open={!!confirmRemove} onOpenChange={(o) => !o && setConfirmRemove(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {confirmRemove?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Products referenced by historical orders will be safely archived instead of deleted so
              order invoices remain intact.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={removeMutation.isPending}
              onClick={() => confirmRemove && removeMutation.mutate(confirmRemove.id)}
            >
              Confirm
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
