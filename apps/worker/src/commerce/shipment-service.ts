import { and, desc, eq, invoices, orderItems, orders } from "@workspace/db";
import type { Db } from "@workspace/db";
import { buildAuditLogStatement } from "./audit";
import { getCommerceSettings } from "./catalog-service";
import {
  createDelhiveryShipment,
  extractIndianPincode,
  fetchDelhiveryTracking,
  resolveDelhiveryConfig,
} from "./delhivery-client";
import type { DelhiveryEnv, DelhiveryServiceabilityResult, DelhiveryTrackingResult } from "./delhivery-client";
import { findOrder } from "./order-service";

export async function createDelhiveryShipmentForOrder(
  db: Db,
  env: DelhiveryEnv,
  workspaceId: string,
  params: {
    orderIdOrNumber: string;
    forceNew?: boolean;
    pickupLocationOverride?: string;
    actorType?: "admin" | "agent";
    actorId?: string | null;
    fetchFn?: typeof fetch;
  },
): Promise<{
  order: typeof orders.$inferSelect;
  waybill: string;
  trackingUrl: string;
  courierName: string;
  reused: boolean;
  simulated: boolean;
  statusText: string;
  serviceability?: DelhiveryServiceabilityResult | null;
}> {
  const existing = await findOrder(db, workspaceId, params.orderIdOrNumber);
  if (!existing) throw new Error("Order not found.");

  if (existing.status === "cancelled" || existing.status === "refunded" || existing.status === "refund_pending") {
    throw new Error(`Cannot generate Delhivery tracking for order in "${existing.status}" status.`);
  }

  if (
    !params.forceNew &&
    existing.trackingId &&
    existing.trackingUrl &&
    existing.courierName?.toLowerCase().includes("delhivery")
  ) {
    return {
      order: existing,
      waybill: existing.trackingId,
      trackingUrl: existing.trackingUrl,
      courierName: existing.courierName,
      reused: true,
      simulated: existing.courierName.includes("Test"),
      statusText: existing.deliveryStatus,
    };
  }

  const [settings, items, invoice] = await Promise.all([
    getCommerceSettings(db, workspaceId),
    db
      .select()
      .from(orderItems)
      .where(and(eq(orderItems.workspaceId, workspaceId), eq(orderItems.orderId, existing.id)))
      .all(),
    db
      .select()
      .from(invoices)
      .where(and(eq(invoices.workspaceId, workspaceId), eq(invoices.orderId, existing.id)))
      .orderBy(desc(invoices.issuedAt))
      .get(),
  ]);

  if (!settings.delhiveryEnabled) {
    throw new Error("Delhivery shipping integration is disabled in Commerce Settings.");
  }

  const cfg = resolveDelhiveryConfig(env, {
    mode: settings.delhiveryMode,
    pickupLocation: params.pickupLocationOverride || settings.delhiveryPickupLocation,
    fetchFn: params.fetchFn,
  });

  const productsDesc = items
    .map((i) => `${i.productNameSnapshot}${i.variantNameSnapshot ? ` (${i.variantNameSnapshot})` : ""} x${i.quantity}`)
    .join(", ");
  const totalQty = items.reduce((sum, i) => sum + i.quantity, 0) || 1;
  const pincode = extractIndianPincode(existing.deliveryAddressSnapshot);
  const cityPart = existing.deliveryAddressSnapshot.split(",").map((s) => s.trim()).at(-3) || null;

  const created = await createDelhiveryShipment(cfg, {
    orderId: existing.id,
    orderNumber: existing.orderNumber,
    customerName: existing.customerNameSnapshot,
    customerPhone: existing.customerPhoneSnapshot,
    deliveryAddress: existing.deliveryAddressSnapshot,
    city: cityPart,
    state: existing.deliveryStateSnapshot,
    pincode,
    storeName: settings.storeName,
    storeAddress: settings.storeAddress,
    invoiceNumber: invoice?.invoiceNumber ?? null,
    productsDesc,
    totalQty,
    totalCents: existing.totalCents,
    isPaid: existing.paymentStatus === "paid",
    forceNew: params.forceNew,
  });

  const now = new Date();
  const nextDelivery = existing.deliveryStatus === "not_dispatched" ? ("packed" as const) : existing.deliveryStatus;
  const nextStatus =
    existing.status === "pending_confirmation" ||
    existing.status === "awaiting_payment" ||
    existing.status === "payment_pending" ||
    existing.status === "paid" ||
    existing.status === "processing"
      ? ("packed" as const)
      : existing.status;

  const [updatedRows] = await db.batch([
    db
      .update(orders)
      .set({
        courierName: created.courierName,
        trackingId: created.waybill,
        trackingUrl: created.trackingUrl,
        status: nextStatus,
        deliveryStatus: nextDelivery,
        updatedAt: now,
      })
      .where(and(eq(orders.id, existing.id), eq(orders.workspaceId, workspaceId)))
      .returning(),
    buildAuditLogStatement(db, {
      workspaceId,
      actorType: params.actorType ?? "admin",
      actorId: params.actorId ?? null,
      action: "order.delhivery_created",
      entityType: "order",
      entityId: existing.id,
      metadata: {
        orderNumber: existing.orderNumber,
        waybill: created.waybill,
        trackingUrl: created.trackingUrl,
        mode: created.mode,
        simulated: created.simulated,
        serviceability: created.serviceability ?? null,
      },
    }),
  ]);

  return {
    order: updatedRows[0] ?? existing,
    waybill: created.waybill,
    trackingUrl: created.trackingUrl,
    courierName: created.courierName,
    reused: false,
    simulated: created.simulated,
    statusText: created.statusText,
    serviceability: created.serviceability,
  };
}

export async function syncDelhiveryTrackingForOrder(
  db: Db,
  env: DelhiveryEnv,
  workspaceId: string,
  params: {
    orderIdOrNumber: string;
    advanceTestStage?: boolean;
    actorType?: "admin" | "agent" | "system";
    actorId?: string | null;
    fetchFn?: typeof fetch;
  },
): Promise<{
  order: typeof orders.$inferSelect;
  tracking: DelhiveryTrackingResult;
  changed: boolean;
}> {
  const existing = await findOrder(db, workspaceId, params.orderIdOrNumber);
  if (!existing) throw new Error("Order not found.");
  if (!existing.trackingId) {
    throw new Error("Order does not have a Delhivery waybill yet. Generate a Delhivery AWB first.");
  }

  const settings = await getCommerceSettings(db, workspaceId);
  const cfg = resolveDelhiveryConfig(env, {
    mode: settings.delhiveryMode,
    pickupLocation: settings.delhiveryPickupLocation,
    fetchFn: params.fetchFn,
  });

  const tracking = await fetchDelhiveryTracking(cfg, {
    waybill: existing.trackingId,
    currentDeliveryStatus: existing.deliveryStatus,
    advanceTestStage: params.advanceTestStage,
  });

  const now = new Date();
  const nextStatus =
    existing.status === "cancelled" || existing.status === "refunded" || existing.status === "refund_pending"
      ? existing.status
      : tracking.mappedOrderStatus;
  const nextDelivery = tracking.mappedDeliveryStatus;
  const changed =
    existing.status !== nextStatus ||
    existing.deliveryStatus !== nextDelivery ||
    existing.trackingUrl !== tracking.trackingUrl;

  const patch: Partial<typeof orders.$inferInsert> = {
    status: nextStatus,
    deliveryStatus: nextDelivery,
    trackingUrl: existing.trackingUrl || tracking.trackingUrl,
    courierName: existing.courierName || (tracking.simulated ? "Delhivery (Test)" : "Delhivery"),
    updatedAt: now,
  };
  if ((nextDelivery === "shipped" || nextDelivery === "out_for_delivery") && !existing.dispatchedAt) {
    patch.dispatchedAt = now;
  }
  if (nextDelivery === "delivered" && !existing.deliveredAt) {
    patch.deliveredAt = now;
  }

  const [updatedRows] = await db.batch([
    db
      .update(orders)
      .set(patch)
      .where(and(eq(orders.id, existing.id), eq(orders.workspaceId, workspaceId)))
      .returning(),
    buildAuditLogStatement(db, {
      workspaceId,
      actorType: params.actorType ?? "admin",
      actorId: params.actorId ?? null,
      action: "order.delhivery_synced",
      entityType: "order",
      entityId: existing.id,
      metadata: {
        waybill: existing.trackingId,
        statusText: tracking.statusText,
        deliveryStatus: nextDelivery,
        location: tracking.location ?? null,
        simulated: tracking.simulated,
      },
    }),
  ]);

  return {
    order: updatedRows[0] ?? existing,
    tracking,
    changed,
  };
}
