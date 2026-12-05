import { useEffect, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts"
import {
  formatMoney,
  ORDER_STATUS_LABELS,
  PAYMENT_STATUS_LABELS,
} from "@workspace/db"
import { Badge } from "@workspace/ui/components/badge"
import { Button } from "@workspace/ui/components/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui/components/card"
import {
  AlertTriangleIcon,
  IndianRupeeIcon,
  Loader2Icon,
  PackageIcon,
  ShoppingBagIcon,
  SmartphoneIcon,
  UsersIcon,
} from "lucide-react"
import { getDashboardOverviewFn } from "../hooks/use-dashboard"

export function DashboardOverview({ workspaceId }: { workspaceId: string }) {
  const [mounted, setMounted] = useState(false)
  useEffect(() => {
    setMounted(true)
  }, [])

  const query = useQuery({
    queryKey: ["dashboard-overview", workspaceId],
    queryFn: () => getDashboardOverviewFn({ data: { workspaceId } }),
  })

  const data = query.data

  if (query.isError) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 py-20 text-center">
        <p className="text-sm font-medium text-destructive">
          Failed to load dashboard overview. Ensure database migrations are applied and try again.
        </p>
        <Button variant="outline" size="sm" onClick={() => query.refetch()}>
          Retry
        </Button>
      </div>
    )
  }

  if (query.isLoading || !data) {
    return (
      <div className="flex flex-1 items-center justify-center py-20 text-muted-foreground">
        <Loader2Icon className="size-6 animate-spin" />
      </div>
    )
  }

  const connectedCount = data.sessions.filter((s) => s.status === "connected").length

  return (
    <div className="flex flex-1 flex-col gap-5 overflow-y-auto pb-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">{data.storeName}</h1>
          <p className="text-sm text-muted-foreground">
            WhatsApp Sales Agent &amp; Order Overview · Mode:{" "}
            <span className="font-medium capitalize text-foreground">{data.shoppingMode}</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" nativeButton={false} render={<Link to="/products" />}>
            Manage Products
          </Button>
          <Button variant="outline" size="sm" nativeButton={false} render={<Link to="/orders" />}>
            View Orders
          </Button>
          <Button size="sm" nativeButton={false} render={<Link to="/inbox" />}>
            Open Inbox
          </Button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground">
              Total Paid Revenue
            </CardTitle>
            <IndianRupeeIcon className="size-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">
              {formatMoney(data.revenueTotalCents)}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Today: {formatMoney(data.todayRevenueCents)} ({data.todayOrders} orders)
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground">
              Orders Pipeline
            </CardTitle>
            <ShoppingBagIcon className="size-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{data.counters.orders}</div>
            <p className="mt-1 text-xs text-muted-foreground">
              {data.counters.pendingPayment} awaiting pay · {data.counters.processing} active ·{" "}
              {data.counters.delivered} delivered
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground">
              Catalogue &amp; Inventory
            </CardTitle>
            <PackageIcon className="size-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{data.counters.products}</div>
            <p className="mt-1 text-xs text-muted-foreground">
              {data.counters.lowStock > 0 ? (
                <span className="font-medium text-amber-600">
                  {data.counters.lowStock} low stock alert{data.counters.lowStock === 1 ? "" : "s"}
                </span>
              ) : (
                "All active products stocked"
              )}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground">
              Customers &amp; WhatsApp
            </CardTitle>
            <UsersIcon className="size-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{data.counters.customers}</div>
            <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
              <SmartphoneIcon className="size-3.5" />
              {connectedCount}/{data.sessions.length} WhatsApp number connected
            </p>
          </CardContent>
        </Card>
      </div>

      {/* 14-day Revenue & Orders Chart + Low Stock Watchlist */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="text-sm font-semibold">14-Day Paid Revenue (INR)</CardTitle>
            <CardDescription>Daily verified order revenue and order volume</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="h-60 w-full">
              {mounted ? (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={data.dailySeries}>
                    <CartesianGrid strokeDasharray="3 3" opacity={0.25} />
                    <XAxis dataKey="date" fontSize={11} tickLine={false} />
                    <YAxis fontSize={11} tickLine={false} width={52} />
                    <Tooltip />
                    <Area
                      type="monotone"
                      dataKey="revenueInr"
                      name="Revenue (₹)"
                      stroke="#2563eb"
                      fill="#2563eb"
                      fillOpacity={0.15}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              ) : (
                <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
                  Loading chart…
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle className="flex items-center gap-1.5 text-sm font-semibold">
                <AlertTriangleIcon className="size-4 text-amber-500" />
                Low Stock Watchlist
              </CardTitle>
              <CardDescription>Items at or below reorder threshold</CardDescription>
            </div>
            <Button variant="ghost" size="sm" nativeButton={false} render={<Link to="/inventory" />}>
              View All
            </Button>
          </CardHeader>
          <CardContent>
            {data.lowStockItems.length === 0 ? (
              <p className="py-8 text-center text-xs text-muted-foreground">
                No low-stock items right now.
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                {data.lowStockItems.map((item) => (
                  <Link
                    key={item.id}
                    to="/inventory"
                    className="flex items-center justify-between rounded-xl border border-border px-3 py-2 text-xs hover:bg-muted/40"
                  >
                    <div className="min-w-0 pr-2">
                      <div className="truncate font-medium">{item.name}</div>
                      <div className="font-mono text-[11px] text-muted-foreground">{item.sku}</div>
                    </div>
                    <Badge
                      variant={item.stockQuantity <= 0 ? "destructive" : "secondary"}
                      className="shrink-0 tabular-nums"
                    >
                      {item.stockQuantity} left
                    </Badge>
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Recent Orders */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle className="text-sm font-semibold">Recent Orders</CardTitle>
            <CardDescription>Click any order to manage billing, UPI QR, or tracking</CardDescription>
          </div>
          <Button variant="ghost" size="sm" nativeButton={false} render={<Link to="/orders" />}>
            All Orders
          </Button>
        </CardHeader>
        <CardContent>
          {data.recentOrders.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">
              No orders created yet. Confirmed WhatsApp orders appear here automatically.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
              {data.recentOrders.map((ord) => (
                <Link
                  key={ord.id}
                  to="/orders"
                  search={{ orderId: ord.id }}
                  className="flex items-center justify-between rounded-xl border border-border px-3 py-2.5 text-sm transition-colors hover:bg-muted/40"
                >
                  <div>
                    <div className="font-mono text-xs font-semibold">{ord.orderNumber}</div>
                    <div className="text-xs text-muted-foreground">{ord.customerName}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant="outline" className="text-[11px]">
                      {(ORDER_STATUS_LABELS as Record<string, string>)[ord.status] ?? ord.status}
                    </Badge>
                    <Badge variant="secondary" className="text-[11px]">
                      {(PAYMENT_STATUS_LABELS as Record<string, string>)[ord.paymentStatus] ??
                        ord.paymentStatus}
                    </Badge>
                    <span className="font-semibold tabular-nums">
                      {formatMoney(ord.totalCents, ord.currency)}
                    </span>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
