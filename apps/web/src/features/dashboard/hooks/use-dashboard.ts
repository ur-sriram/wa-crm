import { createServerFn } from "@tanstack/react-start"
import { env } from "cloudflare:workers"
import {
  and,
  asc,
  commerceSettings,
  createDb,
  desc,
  eq,
  gte,
  orders,
  products,
  sql,
  waSessions,
} from "@workspace/db"
import { requirePermission } from "@/lib/auth"
import { COUNTER, countOf, readCounts } from "@/lib/counts"
import { toEpochSeconds } from "@/lib/dates"
import { withSafeErrors } from "@/lib/errors"

function getDb() {
  return createDb(env.DB)
}

export interface DashboardDailyPoint {
  date: string
  orders: number
  revenueInr: number
}

export interface DashboardOverviewDto {
  storeName: string
  shoppingMode: string
  counters: {
    customers: number
    products: number
    lowStock: number
    orders: number
    pendingPayment: number
    processing: number
    delivered: number
    cancelled: number
  }
  revenueTotalCents: number
  todayOrders: number
  todayRevenueCents: number
  dailySeries: DashboardDailyPoint[]
  lowStockItems: Array<{
    id: string
    sku: string
    name: string
    stockQuantity: number
    lowStockThreshold: number
    priceCents: number
  }>
  recentOrders: Array<{
    id: string
    orderNumber: string
    customerName: string
    status: string
    paymentStatus: string
    totalCents: number
    currency: string
    createdAt: number
  }>
  sessions: Array<{
    id: string
    label: string
    status: string
  }>
}

export const getDashboardOverviewFn = createServerFn()
  .validator((data: { workspaceId: string }) => data)
  .handler(
    withSafeErrors(async ({ data }) => {
      await requirePermission(data.workspaceId, "view_commerce")
      const db = getDb()

      const cMap = await readCounts(db, [data.workspaceId], [
        COUNTER.customers,
        COUNTER.products,
        COUNTER.productsLowStock,
        COUNTER.orders,
        COUNTER.ordersPendingPayment,
        COUNTER.ordersProcessing,
        COUNTER.ordersDelivered,
        COUNTER.ordersCancelled,
      ])

      const startOf14d = new Date(Date.now() - 13 * 86_400_000)
      startOf14d.setUTCHours(0, 0, 0, 0)
      const startOfToday = new Date()
      startOfToday.setUTCHours(0, 0, 0, 0)

      const [settingsRow, dailyRows, revRow, lowStockRows, recentRows, sessionRows] =
        await Promise.all([
          db
            .select({
              storeName: commerceSettings.storeName,
              shoppingMode: commerceSettings.shoppingMode,
            })
            .from(commerceSettings)
            .where(eq(commerceSettings.workspaceId, data.workspaceId))
            .get(),
          db
            .select({
              day: sql<string>`strftime('%Y-%m-%d', ${orders.createdAt}, 'unixepoch')`,
              orderCount: sql<number>`count(*)`,
              paidCents: sql<number>`coalesce(sum(CASE WHEN ${orders.paymentStatus} = 'paid' THEN ${orders.totalCents} ELSE 0 END), 0)`,
            })
            .from(orders)
            .where(
              and(eq(orders.workspaceId, data.workspaceId), gte(orders.createdAt, startOf14d))
            )
            .groupBy(sql`strftime('%Y-%m-%d', ${orders.createdAt}, 'unixepoch')`)
            .orderBy(asc(sql`strftime('%Y-%m-%d', ${orders.createdAt}, 'unixepoch')`))
            .all(),
          db
            .select({
              totalRevenueCents: sql<number>`coalesce(sum(CASE WHEN ${orders.paymentStatus} = 'paid' THEN ${orders.totalCents} ELSE 0 END), 0)`,
            })
            .from(orders)
            .where(eq(orders.workspaceId, data.workspaceId))
            .get(),
          db
            .select({
              id: products.id,
              sku: products.sku,
              name: products.name,
              stockQuantity: products.stockQuantity,
              lowStockThreshold: products.lowStockThreshold,
              priceCents: products.priceCents,
            })
            .from(products)
            .where(
              and(
                eq(products.workspaceId, data.workspaceId),
                eq(products.status, "active"),
                sql`${products.stockQuantity} <= ${products.lowStockThreshold}`
              )
            )
            .orderBy(asc(products.stockQuantity), asc(products.sku))
            .limit(6)
            .all(),
          db
            .select({
              id: orders.id,
              orderNumber: orders.orderNumber,
              customerName: orders.customerNameSnapshot,
              status: orders.status,
              paymentStatus: orders.paymentStatus,
              totalCents: orders.totalCents,
              currency: orders.currency,
              createdAt: orders.createdAt,
            })
            .from(orders)
            .where(eq(orders.workspaceId, data.workspaceId))
            .orderBy(desc(orders.createdAt), desc(orders.id))
            .limit(8)
            .all(),
          db
            .select({
              id: waSessions.id,
              label: waSessions.label,
              status: waSessions.status,
            })
            .from(waSessions)
            .where(eq(waSessions.workspaceId, data.workspaceId))
            .all(),
        ])

      const byDay = new Map(dailyRows.map((r) => [r.day, r]))
      const dailySeries: DashboardDailyPoint[] = []
      for (let i = 13; i >= 0; i--) {
        const dt = new Date(Date.now() - i * 86_400_000)
        const key = dt.toISOString().slice(0, 10)
        const hit = byDay.get(key)
        dailySeries.push({
          date: key.slice(5),
          orders: hit ? Number(hit.orderCount) : 0,
          revenueInr: hit ? Number((Number(hit.paidCents) / 100).toFixed(2)) : 0,
        })
      }

      const todayKey = startOfToday.toISOString().slice(0, 10)
      const todayHit = byDay.get(todayKey)

      const result: DashboardOverviewDto = {
        storeName: settingsRow?.storeName ?? "PLS Super Bazar",
        shoppingMode: settingsRow?.shoppingMode ?? "hybrid",
        counters: {
          customers: countOf(cMap, data.workspaceId, COUNTER.customers),
          products: countOf(cMap, data.workspaceId, COUNTER.products),
          lowStock: countOf(cMap, data.workspaceId, COUNTER.productsLowStock),
          orders: countOf(cMap, data.workspaceId, COUNTER.orders),
          pendingPayment: countOf(cMap, data.workspaceId, COUNTER.ordersPendingPayment),
          processing: countOf(cMap, data.workspaceId, COUNTER.ordersProcessing),
          delivered: countOf(cMap, data.workspaceId, COUNTER.ordersDelivered),
          cancelled: countOf(cMap, data.workspaceId, COUNTER.ordersCancelled),
        },
        revenueTotalCents: Number(revRow?.totalRevenueCents ?? 0),
        todayOrders: todayHit ? Number(todayHit.orderCount) : 0,
        todayRevenueCents: todayHit ? Number(todayHit.paidCents) : 0,
        dailySeries,
        lowStockItems: lowStockRows,
        recentOrders: recentRows.map((r) => ({
          ...r,
          createdAt: toEpochSeconds(r.createdAt) ?? 0,
        })),
        sessions: sessionRows,
      }

      return result
    }, "Couldn't load dashboard overview.")
  )
