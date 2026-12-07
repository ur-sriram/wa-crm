import { createServerFn } from "@tanstack/react-start"
import { env } from "cloudflare:workers"
import { z } from "zod"
import {
  and,
  auditLogs,
  commerceSettings,
  createDb,
  customers,
  DELIVERY_STATUSES,
  desc,
  eq,
  inventoryMovements,
  invoices,
  or,
  ORDER_STATUSES,
  orderItems,
  orders,
  payments,
  refunds,
  sql
  
  
  
  
} from "@workspace/db"
import type {DeliveryStatus, OrderStatus, PaymentStatus} from "@workspace/db";
import { requirePermission } from "@/lib/auth"
import { COUNTER, cappedCount, countOf, readCounts } from "@/lib/counts"
import { cursorLimit, decodeCursor, toCursorPage } from "@/lib/cursor"
import { toEpochSeconds } from "@/lib/dates"
import { UserFacingError, withSafeErrors } from "@/lib/errors"
import { readEngineJson } from "@/lib/wa-engine"

function getDb() {
  return createDb(env.DB)
}

function likePattern(q: string) {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
}

export interface OrderSummaryDto {
  id: string
  orderNumber: string
  customerId: string
  conversationId: string | null
  customerNameSnapshot: string
  customerPhoneSnapshot: string
  deliveryAddressSnapshot: string
  status: OrderStatus
  paymentStatus: PaymentStatus
  deliveryStatus: DeliveryStatus
  subtotalCents: number
  discountCents: number
  deliveryChargeCents: number
  taxCents: number
  totalCents: number
  currency: string
  trackingId: string | null
  trackingUrl: string | null
  courierName: string | null
  reservationExpiresAt: number | null
  createdAt: number
}

export interface OrderCountsSummary {
  total: number
  pendingPayment: number
  processing: number
  delivered: number
  cancelled: number
}

function mapOrderSummary(row: typeof orders.$inferSelect): OrderSummaryDto {
  return {
    id: row.id,
    orderNumber: row.orderNumber,
    customerId: row.customerId,
    conversationId: row.conversationId,
    customerNameSnapshot: row.customerNameSnapshot,
    customerPhoneSnapshot: row.customerPhoneSnapshot,
    deliveryAddressSnapshot: row.deliveryAddressSnapshot,
    status: row.status,
    paymentStatus: row.paymentStatus,
    deliveryStatus: row.deliveryStatus,
    subtotalCents: row.subtotalCents,
    discountCents: row.discountCents,
    deliveryChargeCents: row.deliveryChargeCents,
    taxCents: row.taxCents,
    totalCents: row.totalCents,
    currency: row.currency,
    trackingId: row.trackingId,
    trackingUrl: row.trackingUrl,
    courierName: row.courierName,
    reservationExpiresAt: toEpochSeconds(row.reservationExpiresAt),
    createdAt: toEpochSeconds(row.createdAt) ?? 0,
  }
}

export const getOrdersPage = createServerFn()
  .validator(
    (data: {
      workspaceId: string
      q?: string
      status?: string
      paymentStatus?: string
      cursor?: string | null
      limit?: number
    }) => data
  )
  .handler(
    withSafeErrors(async ({ data }) => {
      await requirePermission(data.workspaceId, "view_commerce")
      const db = getDb()
      const limit = cursorLimit(data.limit)
      const q = (data.q ?? "").trim().slice(0, 100)
      const cursor = decodeCursor(data.cursor, ["n", "s"] as const)

      const pat = q ? likePattern(q) : null
      const searchCond = pat
        ? or(
            sql`${orders.orderNumber} LIKE ${pat} ESCAPE '\\'`,
            sql`${orders.customerNameSnapshot} LIKE ${pat} ESCAPE '\\'`,
            sql`${orders.customerPhoneSnapshot} LIKE ${pat} ESCAPE '\\'`,
            sql`${orders.trackingId} LIKE ${pat} ESCAPE '\\'`,
          )
        : undefined

      const statusCond =
        data.status && data.status !== "all"
          ? eq(orders.status, data.status as OrderStatus)
          : undefined

      const paymentCond =
        data.paymentStatus && data.paymentStatus !== "all"
          ? eq(orders.paymentStatus, data.paymentStatus as PaymentStatus)
          : undefined

      const cursorCond = cursor
        ? sql`${orders.createdAt} <= ${cursor[0]} AND (${orders.createdAt} < ${cursor[0]} OR ${orders.id} < ${cursor[1]})`
        : undefined

      const rows = await db
        .select({ row: orders, sortT: sql<number>`${orders.createdAt}` })
        .from(orders)
        .where(
          and(eq(orders.workspaceId, data.workspaceId), searchCond, statusCond, paymentCond, cursorCond)
        )
        .orderBy(desc(sql`${orders.createdAt}`), desc(orders.id))
        .limit(limit + 1)
        .all()

      const isFirst = !cursor
      let total: number | undefined
      let totalCapped: boolean | undefined
      let counts: OrderCountsSummary | undefined

      if (isFirst) {
        const cMap = await readCounts(db, [data.workspaceId], [
          COUNTER.orders,
          COUNTER.ordersPendingPayment,
          COUNTER.ordersProcessing,
          COUNTER.ordersDelivered,
          COUNTER.ordersCancelled,
        ])
        counts = {
          total: countOf(cMap, data.workspaceId, COUNTER.orders),
          pendingPayment: countOf(cMap, data.workspaceId, COUNTER.ordersPendingPayment),
          processing: countOf(cMap, data.workspaceId, COUNTER.ordersProcessing),
          delivered: countOf(cMap, data.workspaceId, COUNTER.ordersDelivered),
          cancelled: countOf(cMap, data.workspaceId, COUNTER.ordersCancelled),
        }

        if (searchCond || statusCond || paymentCond) {
          const cnt = await cappedCount(
            db,
            db
              .select({ one: sql`1` })
              .from(orders)
              .where(and(eq(orders.workspaceId, data.workspaceId), searchCond, statusCond, paymentCond))
          )
          total = cnt.total
          totalCapped = cnt.totalCapped
        } else {
          total = counts.total
        }
      }

      const page = toCursorPage(
        rows.map((r) => ({ ...mapOrderSummary(r.row), sortT: Number(r.sortT) || 0 })),
        limit,
        (r) => [r.sortT, r.id] as const
      )

      return { ...page, total, totalCapped, counts }
    }, "Couldn't load orders.")
  )

export const getOrderDetailFn = createServerFn()
  .validator((data: { workspaceId: string; orderId: string }) => data)
  .handler(
    withSafeErrors(async ({ data }) => {
      await requirePermission(data.workspaceId, "view_commerce")
      const db = getDb()

      const order = await db
        .select()
        .from(orders)
        .where(and(eq(orders.id, data.orderId), eq(orders.workspaceId, data.workspaceId)))
        .get()
      if (!order) throw new UserFacingError("Order not found.")

      const [customer, items, invoice, paymentRows, refundRows, movementRows, auditRows, settings] =
        await Promise.all([
          db
            .select()
            .from(customers)
            .where(and(eq(customers.id, order.customerId), eq(customers.workspaceId, data.workspaceId)))
            .get(),
          db
            .select()
            .from(orderItems)
            .where(and(eq(orderItems.workspaceId, data.workspaceId), eq(orderItems.orderId, order.id)))
            .all(),
          db
            .select()
            .from(invoices)
            .where(and(eq(invoices.workspaceId, data.workspaceId), eq(invoices.orderId, order.id)))
            .get(),
          db
            .select()
            .from(payments)
            .where(and(eq(payments.workspaceId, data.workspaceId), eq(payments.orderId, order.id)))
            .orderBy(desc(payments.createdAt))
            .all(),
          db
            .select()
            .from(refunds)
            .where(and(eq(refunds.workspaceId, data.workspaceId), eq(refunds.orderId, order.id)))
            .orderBy(desc(refunds.createdAt))
            .all(),
          db
            .select()
            .from(inventoryMovements)
            .where(
              and(
                eq(inventoryMovements.workspaceId, data.workspaceId),
                eq(inventoryMovements.orderId, order.id)
              )
            )
            .orderBy(desc(inventoryMovements.createdAt))
            .all(),
          db
            .select()
            .from(auditLogs)
            .where(
              and(eq(auditLogs.workspaceId, data.workspaceId), eq(auditLogs.entityId, order.id))
            )
            .orderBy(desc(auditLogs.createdAt))
            .limit(20)
            .all(),
          db
            .select({ storeName: commerceSettings.storeName })
            .from(commerceSettings)
            .where(eq(commerceSettings.workspaceId, data.workspaceId))
            .get(),
        ])

      return {
        storeName: settings?.storeName ?? "PLS Super Bazar",
        order: {
          ...mapOrderSummary(order),
          notes: order.notes,
          deliveryStateSnapshot: order.deliveryStateSnapshot,
          dispatchedAt: toEpochSeconds(order.dispatchedAt),
          deliveredAt: toEpochSeconds(order.deliveredAt),
          stockReleasedAt: toEpochSeconds(order.stockReleasedAt),
          cancelledAt: toEpochSeconds(order.cancelledAt),
          cancelReason: order.cancelReason,
          updatedAt: toEpochSeconds(order.updatedAt) ?? 0,
        },
        customer: customer
          ? {
              id: customer.id,
              name: customer.name,
              phoneNumber: customer.phoneNumber,
              totalOrders: customer.totalOrders,
              totalSpendCents: customer.totalSpendCents,
            }
          : null,
        items: items.map((i) => ({
          id: i.id,
          productId: i.productId,
          variantId: i.variantId,
          skuSnapshot: i.skuSnapshot,
          productNameSnapshot: i.productNameSnapshot,
          variantNameSnapshot: i.variantNameSnapshot,
          unitPriceCents: i.unitPriceCents,
          quantity: i.quantity,
          lineTotalCents: i.lineTotalCents,
        })),
        invoice: invoice
          ? {
              id: invoice.id,
              invoiceNumber: invoice.invoiceNumber,
              snapshotJson: invoice.snapshotJson,
              issuedAt: toEpochSeconds(invoice.issuedAt) ?? 0,
            }
          : null,
        payments: paymentRows.map((p) => ({
          id: p.id,
          cfOrderId: p.cfOrderId,
          cfPaymentId: p.cfPaymentId,
          bankReference: p.bankReference,
          amountCents: p.amountCents,
          currency: p.currency,
          method: p.method,
          qrImageKey: p.qrImageKey,
          paymentUrl: p.paymentUrl,
          status: p.status,
          failureReason: p.failureReason,
          paidAt: toEpochSeconds(p.paidAt),
          expiresAt: toEpochSeconds(p.expiresAt),
          createdAt: toEpochSeconds(p.createdAt) ?? 0,
        })),
        refunds: refundRows.map((r) => ({
          id: r.id,
          cfRefundId: r.cfRefundId,
          amountCents: r.amountCents,
          reason: r.reason,
          status: r.status,
          initiatedByAgent: r.initiatedByAgent,
          processedAt: toEpochSeconds(r.processedAt),
          createdAt: toEpochSeconds(r.createdAt) ?? 0,
        })),
        movements: movementRows.map((m) => ({
          id: m.id,
          type: m.type,
          quantityDelta: m.quantityDelta,
          balanceAfter: m.balanceAfter,
          reason: m.reason,
          createdAt: toEpochSeconds(m.createdAt) ?? 0,
        })),
        auditLogs: auditRows.map((a) => ({
          id: a.id,
          actorType: a.actorType,
          action: a.action,
          metadataJson: a.metadataJson,
          createdAt: toEpochSeconds(a.createdAt) ?? 0,
        })),
      }
    }, "Couldn't load order details.")
  )

const updateOrderTrackingSchema = z.object({
  workspaceId: z.string().min(1),
  orderId: z.string().min(1),
  status: z.enum(ORDER_STATUSES),
  deliveryStatus: z.enum(DELIVERY_STATUSES),
  courierName: z.string().trim().max(120).nullable().optional(),
  trackingId: z.string().trim().max(120).nullable().optional(),
  trackingUrl: z.string().trim().max(500).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  notifyWhatsapp: z.boolean().optional(),
})

export const updateOrderTrackingFn = createServerFn({ method: "POST" })
  .validator((data: unknown) => updateOrderTrackingSchema.parse(data))
  .handler(
    withSafeErrors(async ({ data }) => {
      const { userId } = await requirePermission(data.workspaceId, "manage_orders")
      const db = getDb()

      const existing = await db
        .select()
        .from(orders)
        .where(and(eq(orders.id, data.orderId), eq(orders.workspaceId, data.workspaceId)))
        .get()
      if (!existing) throw new UserFacingError("Order not found.")

      const now = new Date()
      const patch: Partial<typeof orders.$inferInsert> = {
        status: data.status,
        deliveryStatus: data.deliveryStatus,
        courierName: data.courierName?.trim() || null,
        trackingId: data.trackingId?.trim() || null,
        trackingUrl: data.trackingUrl?.trim() || null,
        notes: data.notes?.trim() || null,
        updatedAt: now,
      }
      if (
        (data.deliveryStatus === "shipped" || data.deliveryStatus === "out_for_delivery") &&
        !existing.dispatchedAt
      ) {
        patch.dispatchedAt = now
      }
      if (data.deliveryStatus === "delivered" && !existing.deliveredAt) {
        patch.deliveredAt = now
      }

      await db.batch([
        db
          .update(orders)
          .set(patch)
          .where(and(eq(orders.id, existing.id), eq(orders.workspaceId, data.workspaceId))),
        db.insert(auditLogs).values({
          workspaceId: data.workspaceId,
          actorType: "admin",
          actorId: userId,
          action: "order.tracking_updated",
          entityType: "order",
          entityId: existing.id,
          metadataJson: JSON.stringify({
            status: data.status,
            deliveryStatus: data.deliveryStatus,
            trackingId: patch.trackingId,
            courierName: patch.courierName,
          }),
        }),
      ])

      let whatsappNotified = false
      if (data.notifyWhatsapp) {
        try {
          await readEngineJson(`/commerce/orders/${existing.id}/notify-tracking`, data.workspaceId, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ userId }),
          })
          whatsappNotified = true
        } catch {
          whatsappNotified = false
        }
      }

      return { ok: true, whatsappNotified }
    }, "Couldn't update order status and tracking.")
  )

export const triggerOrderQrFn = createServerFn({ method: "POST" })
  .validator((data: { workspaceId: string; orderId: string; sendWhatsapp?: boolean }) => data)
  .handler(
    withSafeErrors(async ({ data }) => {
      const { userId } = await requirePermission(data.workspaceId, "manage_orders")
      return readEngineJson<{
        ok: boolean
        paymentId: string
        cfOrderId: string
        qrImageKey: string | null
        paymentUrl: string | null
      }>(`/commerce/orders/${data.orderId}/payment-qr`, data.workspaceId, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, sendWhatsapp: data.sendWhatsapp ?? true }),
      })
    }, "Couldn't generate Stripe Dynamic QR.")
  )

export const verifyOrderPaymentFn = createServerFn({ method: "POST" })
  .validator((data: { workspaceId: string; orderId: string }) => data)
  .handler(
    withSafeErrors(async ({ data }) => {
      const { userId } = await requirePermission(data.workspaceId, "manage_orders")
      return readEngineJson<{ ok: boolean; paymentStatus: string; orderStatus: string }>(
        `/commerce/orders/${data.orderId}/verify-payment`,
        data.workspaceId,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ userId }),
        }
      )
    }, "Couldn't verify Stripe payment status.")
  )

export const createDelhiveryShipmentFn = createServerFn({ method: "POST" })
  .validator(
    (data: {
      workspaceId: string
      orderId: string
      forceNew?: boolean
      sendWhatsapp?: boolean
      pickupLocation?: string
    }) => data
  )
  .handler(
    withSafeErrors(async ({ data }) => {
      const { userId } = await requirePermission(data.workspaceId, "manage_orders")
      return readEngineJson<{
        ok: boolean
        waybill: string
        trackingUrl: string
        courierName: string
        status: OrderStatus
        deliveryStatus: DeliveryStatus
        reused: boolean
        simulated: boolean
        whatsappNotified: boolean
      }>(`/commerce/orders/${data.orderId}/delhivery/create`, data.workspaceId, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId,
          forceNew: data.forceNew ?? false,
          sendWhatsapp: data.sendWhatsapp ?? true,
          ...(data.pickupLocation ? { pickupLocation: data.pickupLocation } : {}),
        }),
      })
    }, "Couldn't generate Delhivery shipment & tracking.")
  )

export const syncDelhiveryTrackingFn = createServerFn({ method: "POST" })
  .validator(
    (data: {
      workspaceId: string
      orderId: string
      sendWhatsapp?: boolean
      advanceTestStage?: boolean
    }) => data
  )
  .handler(
    withSafeErrors(async ({ data }) => {
      const { userId } = await requirePermission(data.workspaceId, "manage_orders")
      return readEngineJson<{
        ok: boolean
        status: OrderStatus
        deliveryStatus: DeliveryStatus
        changed: boolean
        whatsappNotified: boolean
        tracking: {
          waybill: string
          trackingUrl: string
          statusText: string
          location?: string
          simulated: boolean
        }
      }>(`/commerce/orders/${data.orderId}/delhivery/sync`, data.workspaceId, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId,
          sendWhatsapp: data.sendWhatsapp ?? true,
          advanceTestStage: data.advanceTestStage ?? false,
        }),
      })
    }, "Couldn't sync Delhivery tracking status.")
  )

export const cancelOrderAdminFn = createServerFn({ method: "POST" })
  .validator(
    (data: {
      workspaceId: string
      orderId: string
      reason: string
      initiateRefund?: boolean
      overrideManagerApproval?: boolean
    }) => data
  )
  .handler(
    withSafeErrors(async ({ data }) => {
      const { userId } = await requirePermission(data.workspaceId, "manage_orders")
      return readEngineJson<{
        ok: boolean
        cancelled: boolean
        refundInitiated: boolean
        message: string
      }>(`/commerce/orders/${data.orderId}/cancel`, data.workspaceId, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId,
          reason: data.reason,
          initiateRefund: data.initiateRefund ?? true,
          overrideManagerApproval: data.overrideManagerApproval ?? true,
        }),
      })
    }, "Couldn't cancel order.")
  )

function escapeCsvField(v: string | number | null | undefined): string {
  const s = v === null || v === undefined ? "" : String(v)
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export const exportOrdersCsvFn = createServerFn()
  .validator((data: { workspaceId: string; status?: string; paymentStatus?: string }) => data)
  .handler(
    withSafeErrors(async ({ data }) => {
      await requirePermission(data.workspaceId, "view_commerce")
      const db = getDb()

      const statusCond =
        data.status && data.status !== "all"
          ? eq(orders.status, data.status as OrderStatus)
          : undefined
      const paymentCond =
        data.paymentStatus && data.paymentStatus !== "all"
          ? eq(orders.paymentStatus, data.paymentStatus as PaymentStatus)
          : undefined

      const rows: Array<typeof orders.$inferSelect> = []
      let cursor: [number, string] | null = null
      while (rows.length < 1000) {
        const cur: [number, string] | null = cursor
        const cursorCond = cur
          ? sql`${orders.createdAt} <= ${cur[0]} AND (${orders.createdAt} < ${cur[0]} OR ${orders.id} < ${cur[1]})`
          : undefined
        const batch: Array<typeof orders.$inferSelect> = await db
          .select()
          .from(orders)
          .where(and(eq(orders.workspaceId, data.workspaceId), statusCond, paymentCond, cursorCond))
          .orderBy(desc(sql`${orders.createdAt}`), desc(orders.id))
          .limit(200)
          .all()
        if (batch.length === 0) break
        rows.push(...batch)
        const last = batch[batch.length - 1]
        cursor = [toEpochSeconds(last.createdAt) ?? 0, last.id]
        if (batch.length < 200) break
      }

      const header = [
        "Order Number",
        "Customer",
        "Phone",
        "Status",
        "Payment Status",
        "Delivery Status",
        "Total (INR)",
        "Tracking ID",
        "Courier",
        "Created At",
      ].join(",")

      const lines = rows.map((r) =>
        [
          escapeCsvField(r.orderNumber),
          escapeCsvField(r.customerNameSnapshot),
          escapeCsvField(r.customerPhoneSnapshot),
          escapeCsvField(r.status),
          escapeCsvField(r.paymentStatus),
          escapeCsvField(r.deliveryStatus),
          escapeCsvField((r.totalCents / 100).toFixed(2)),
          escapeCsvField(r.trackingId),
          escapeCsvField(r.courierName),
          escapeCsvField(new Date((toEpochSeconds(r.createdAt) ?? 0) * 1000).toISOString()),
        ].join(",")
      )

      return { csv: [header, ...lines].join("\n"), count: rows.length }
    }, "Couldn't export orders CSV.")
  )
