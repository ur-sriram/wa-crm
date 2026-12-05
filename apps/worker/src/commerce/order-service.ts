import {
  and,
  calculateOrderAmounts,
  customers,
  desc,
  eq,
  evaluateCancellationEligibility,
  inventoryMovements,
  invoices,
  lte,
  orderItems,
  orders,
  payments,
  refunds,
  shoppingSessions,
  sql
  
  
  
} from "@workspace/db";
import type {DeliveryStatus, OrderCalculationResult, OrderStatus, Db } from "@workspace/db";
import {
  checkStock,
  getCommerceSettings,
  InsufficientStockError,
  releaseStockItems,
  reserveStockItems
  
  
  
} from "./catalog-service";
import type {ResolvedCommerceSettings, StockAdjustmentTarget, StockStatus} from "./catalog-service";
import { buildAuditLogStatement } from "./audit";
import { getOrCreateCustomerByPhone } from "./customer-service";
import { generateAndSaveInvoice } from "./invoice-service";

export interface CartLineInput {
  productId?: string;
  variantId?: string | null;
  sku?: string;
  quantity: number;
}

export interface ResolvedOrderLine {
  productId: string;
  variantId: string | null;
  sku: string;
  productName: string;
  variantName: string | null;
  unitPriceCents: number;
  quantity: number;
  lineTotalCents: number;
  availableQuantity: number;
  stockStatus: StockStatus;
}

export interface OrderCalculationPreview {
  settings: ResolvedCommerceSettings;
  items: ResolvedOrderLine[];
  amounts: OrderCalculationResult;
  currency: string;
}

export class MissingCustomerFieldsError extends Error {
  constructor(
    message: string,
    public readonly missingFields: Array<"name" | "deliveryAddress" | "phone">,
  ) {
    super(message);
    this.name = "MissingCustomerFieldsError";
  }
}

export async function calculateOrderFromItems(
  db: Db,
  workspaceId: string,
  params: {
    items: CartLineInput[];
    deliveryState?: string | null;
    discountCents?: number;
  },
): Promise<OrderCalculationPreview> {
  if (!params.items.length) {
    throw new Error("At least one item is required to calculate an order.");
  }

  const settings = await getCommerceSettings(db, workspaceId);
  const resolvedItems: ResolvedOrderLine[] = [];

  for (const rawItem of params.items) {
    const qty = Math.max(1, Math.floor(rawItem.quantity));
    const identifier = rawItem.sku?.trim() || rawItem.variantId?.trim() || rawItem.productId?.trim() || "";
    if (!identifier) {
      throw new Error("Each cart item must identify a product SKU or ID.");
    }

    const stock = await checkStock(db, workspaceId, {
      skuOrId: identifier,
      variantIdOrName: rawItem.variantId ?? undefined,
      requestedQuantity: qty,
    });

    if (!stock.found) {
      throw new Error(stock.message);
    }
    if ("needsVariantSelection" in stock && stock.needsVariantSelection) {
      throw new Error(stock.message);
    }
    if (!stock.canFulfill) {
      throw new InsufficientStockError(stock.message, stock.variant?.sku ?? stock.product.sku, stock.availableQuantity);
    }

    const unitPriceCents = stock.variant ? stock.variant.priceCents : stock.product.priceCents;
    const sku = stock.variant ? stock.variant.sku : stock.product.sku;
    const variantId = stock.variant ? stock.variant.id : null;
    const variantName = stock.variant ? stock.variant.name : null;

    resolvedItems.push({
      productId: stock.product.id,
      variantId,
      sku,
      productName: stock.product.name,
      variantName,
      unitPriceCents,
      quantity: qty,
      lineTotalCents: unitPriceCents * qty,
      availableQuantity: stock.availableQuantity,
      stockStatus: stock.stockStatus,
    });
  }

  const amounts = calculateOrderAmounts(
    resolvedItems.map((i) => ({ unitPriceCents: i.unitPriceCents, quantity: i.quantity })),
    {
      taxRateBps: settings.taxRateBps,
      deliveryFeeCents: settings.deliveryFeeCents,
      freeDeliveryThresholdCents: settings.freeDeliveryThresholdCents,
      freeDeliveryStates: settings.freeDeliveryStates,
      deliveryState: params.deliveryState,
      discountCents: params.discountCents,
    },
  );

  return {
    settings,
    items: resolvedItems,
    amounts,
    currency: settings.currency,
  };
}

function generateOrderNumber(orderPrefix: string): string {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  const d = String(now.getUTCDate()).padStart(2, "0");
  const rand = crypto.randomUUID().slice(0, 5).toUpperCase();
  return `${orderPrefix}-${y}${m}${d}-${rand}`;
}

export async function createOrderFromCart(
  db: Db,
  workspaceId: string,
  params: {
    customerId?: string;
    customerPhone?: string;
    conversationId?: string | null;
    waSessionId?: string | null;
    items: CartLineInput[];
    customerName?: string | null;
    deliveryAddress?: string | null;
    deliveryContactPhone?: string | null;
    city?: string | null;
    state?: string | null;
    pincode?: string | null;
    landmark?: string | null;
    notes?: string | null;
    idempotencyKey?: string | null;
    discountCents?: number;
    actorType?: "admin" | "agent";
    actorId?: string | null;
  },
) {
  const idemKey = params.idempotencyKey?.trim() || null;
  if (idemKey) {
    const existing = await db
      .select()
      .from(orders)
      .where(and(eq(orders.workspaceId, workspaceId), eq(orders.idempotencyKey, idemKey)))
      .get();
    if (existing) {
      const existingItems = await db
        .select()
        .from(orderItems)
        .where(and(eq(orderItems.workspaceId, workspaceId), eq(orderItems.orderId, existing.id)))
        .all();
      const existingInvoice = await db
        .select()
        .from(invoices)
        .where(and(eq(invoices.workspaceId, workspaceId), eq(invoices.orderId, existing.id)))
        .get();
      return { order: existing, items: existingItems, invoice: existingInvoice ?? null, duplicate: true };
    }
  }

  let customer: typeof customers.$inferSelect | undefined;
  if (params.customerId) {
    customer = await db
      .select()
      .from(customers)
      .where(and(eq(customers.id, params.customerId), eq(customers.workspaceId, workspaceId)))
      .get();
  } else if (params.customerPhone) {
    const resolved = await getOrCreateCustomerByPhone(db, workspaceId, {
      phone: params.customerPhone,
      fallbackName: params.customerName ?? null,
    });
    if (resolved) customer = resolved;
  }

  if (!customer) {
    throw new MissingCustomerFieldsError("Customer profile could not be resolved.", ["phone", "name", "deliveryAddress"]);
  }

  const finalName = (params.customerName ?? customer.name ?? "").trim();
  const baseAddress = (params.deliveryAddress ?? customer.deliveryAddress ?? "").trim();
  const city = params.city !== undefined ? params.city?.trim() || null : customer.city;
  const state = params.state !== undefined ? params.state?.trim() || null : customer.state;
  const pincode = params.pincode !== undefined ? params.pincode?.trim() || null : customer.pincode;
  const landmark = params.landmark !== undefined ? params.landmark?.trim() || null : customer.landmark;
  const finalPhone = (params.deliveryContactPhone ?? customer.deliveryContactPhone ?? customer.phoneNumber).trim();

  const missing: Array<"name" | "deliveryAddress" | "phone"> = [];
  if (!finalName) missing.push("name");
  if (!baseAddress) missing.push("deliveryAddress");
  if (!finalPhone) missing.push("phone");
  if (missing.length > 0) {
    throw new MissingCustomerFieldsError(
      `Missing customer details before order confirmation: ${missing.join(", ")}.`,
      missing,
    );
  }

  const fullAddressParts = [baseAddress, landmark, city, state, pincode].filter((p): p is string => !!p && p.length > 0);
  const deliveryAddressSnapshot =
    baseAddress.includes(pincode ?? "___NEVER___") ? baseAddress : [...new Set(fullAddressParts)].join(", ");

  const calc = await calculateOrderFromItems(db, workspaceId, {
    items: params.items,
    deliveryState: state,
    discountCents: params.discountCents,
  });

  const orderId = crypto.randomUUID();
  const orderNumber = generateOrderNumber(calc.settings.orderPrefix);
  const stockTargets: StockAdjustmentTarget[] = calc.items.map((item) => ({
    productId: item.productId,
    variantId: item.variantId,
    sku: item.sku,
    quantity: item.quantity,
  }));

  await reserveStockItems(db, workspaceId, orderId, stockTargets, params.actorId ?? null);

  const now = new Date();
  const reservationExpiresAt = new Date(now.getTime() + calc.settings.reservationTtlMinutes * 60_000);

  let createdOrder: typeof orders.$inferSelect;
  let createdItems: Array<typeof orderItems.$inferSelect> = [];

  try {
    const orderInsert = db
      .insert(orders)
      .values({
        id: orderId,
        workspaceId,
        orderNumber,
        customerId: customer.id,
        conversationId: params.conversationId ?? null,
        waSessionId: params.waSessionId ?? calc.settings.defaultWaSessionId ?? null,
        status: "awaiting_payment",
        paymentStatus: "unpaid",
        deliveryStatus: "not_dispatched",
        subtotalCents: calc.amounts.subtotalCents,
        discountCents: calc.amounts.discountCents,
        deliveryChargeCents: calc.amounts.deliveryChargeCents,
        taxCents: calc.amounts.taxCents,
        totalCents: calc.amounts.totalCents,
        currency: calc.currency,
        customerNameSnapshot: finalName,
        customerPhoneSnapshot: finalPhone,
        deliveryAddressSnapshot,
        deliveryStateSnapshot: state,
        notes: params.notes?.trim() || null,
        idempotencyKey: idemKey,
        reservationExpiresAt,
      })
      .returning();

    const itemInserts = calc.items.map((line) =>
      db
        .insert(orderItems)
        .values({
          workspaceId,
          orderId,
          productId: line.productId,
          variantId: line.variantId,
          skuSnapshot: line.sku,
          productNameSnapshot: line.productName,
          variantNameSnapshot: line.variantName,
          unitPriceCents: line.unitPriceCents,
          quantity: line.quantity,
          lineTotalCents: line.lineTotalCents,
        })
        .returning(),
    );

    const customerUpdate = db
      .update(customers)
      .set({
        name: finalName,
        deliveryContactPhone: finalPhone,
        deliveryAddress: baseAddress,
        city,
        state,
        pincode,
        landmark,
        totalOrders: sql`${customers.totalOrders} + 1`,
        lastOrderAt: now,
        updatedAt: now,
      })
      .where(and(eq(customers.id, customer.id), eq(customers.workspaceId, workspaceId)));

    const auditInsert = buildAuditLogStatement(db, {
      workspaceId,
      actorType: params.actorType ?? "agent",
      actorId: params.actorId ?? null,
      action: "order.created",
      entityType: "order",
      entityId: orderId,
      metadata: {
        orderNumber,
        totalCents: calc.amounts.totalCents,
        itemCount: calc.items.length,
      },
    });

    const batchResults = await db.batch([orderInsert, ...itemInserts, customerUpdate, auditInsert]);
    createdOrder = (batchResults[0])[0]!;
    createdItems = batchResults.slice(1, 1 + calc.items.length).flatMap((r) => r as Array<typeof orderItems.$inferSelect>);
  } catch (err) {
    // Release stock cleanly if order persistence failed (e.g. duplicate idempotency race).
    await releaseStockItems(
      db,
      workspaceId,
      orderId,
      stockTargets,
      "release",
      "Rollback after order creation failure",
      "system",
      null,
    );

    if (idemKey) {
      const raced = await db
        .select()
        .from(orders)
        .where(and(eq(orders.workspaceId, workspaceId), eq(orders.idempotencyKey, idemKey)))
        .get();
      if (raced) {
        const racedItems = await db
          .select()
          .from(orderItems)
          .where(and(eq(orderItems.workspaceId, workspaceId), eq(orderItems.orderId, raced.id)))
          .all();
        const racedInvoice = await db
          .select()
          .from(invoices)
          .where(and(eq(invoices.workspaceId, workspaceId), eq(invoices.orderId, raced.id)))
          .get();
        return { order: raced, items: racedItems, invoice: racedInvoice ?? null, duplicate: true };
      }
    }
    throw err;
  }

  const invoice = await generateAndSaveInvoice(db, workspaceId, {
    order: createdOrder,
    items: createdItems,
    settings: calc.settings,
    actorType: params.actorType ?? "agent",
    actorId: params.actorId ?? null,
  });

  if (params.conversationId) {
    await db
      .update(shoppingSessions)
      .set({
        activeOrderId: createdOrder.id,
        customerId: customer.id,
        stage: "awaiting_payment",
        updatedAt: new Date(),
      })
      .where(and(eq(shoppingSessions.workspaceId, workspaceId), eq(shoppingSessions.conversationId, params.conversationId)));
  }

  return {
    order: createdOrder,
    items: createdItems,
    invoice,
    duplicate: false,
  };
}

export async function findOrder(db: Db, workspaceId: string, orderIdOrNumber: string) {
  const needle = orderIdOrNumber.trim();
  if (!needle) return null;
  let order = await db
    .select()
    .from(orders)
    .where(and(eq(orders.workspaceId, workspaceId), eq(orders.id, needle)))
    .get();
  if (!order) {
    order = await db
      .select()
      .from(orders)
      .where(and(eq(orders.workspaceId, workspaceId), eq(sql`upper(${orders.orderNumber})`, needle.toUpperCase())))
      .get();
  }
  return order ?? null;
}

export async function getOrderDetail(db: Db, workspaceId: string, orderIdOrNumber: string) {
  const order = await findOrder(db, workspaceId, orderIdOrNumber);
  if (!order) return null;

  const [customer, items, invoice, orderPayments, orderRefunds, movements] = await Promise.all([
    db
      .select()
      .from(customers)
      .where(and(eq(customers.id, order.customerId), eq(customers.workspaceId, workspaceId)))
      .get(),
    db
      .select()
      .from(orderItems)
      .where(and(eq(orderItems.workspaceId, workspaceId), eq(orderItems.orderId, order.id)))
      .all(),
    db
      .select()
      .from(invoices)
      .where(and(eq(invoices.workspaceId, workspaceId), eq(invoices.orderId, order.id)))
      .get(),
    db
      .select()
      .from(payments)
      .where(and(eq(payments.workspaceId, workspaceId), eq(payments.orderId, order.id)))
      .orderBy(desc(payments.createdAt))
      .all(),
    db
      .select()
      .from(refunds)
      .where(and(eq(refunds.workspaceId, workspaceId), eq(refunds.orderId, order.id)))
      .orderBy(desc(refunds.createdAt))
      .all(),
    db
      .select()
      .from(inventoryMovements)
      .where(and(eq(inventoryMovements.workspaceId, workspaceId), eq(inventoryMovements.orderId, order.id)))
      .orderBy(desc(inventoryMovements.createdAt))
      .all(),
  ]);

  return {
    order,
    customer: customer ?? null,
    items,
    invoice: invoice ?? null,
    payments: orderPayments,
    refunds: orderRefunds,
    movements,
  };
}

export async function updateOrderStatusAndTracking(
  db: Db,
  workspaceId: string,
  orderId: string,
  params: {
    status?: OrderStatus;
    deliveryStatus?: DeliveryStatus;
    trackingId?: string | null;
    trackingUrl?: string | null;
    courierName?: string | null;
    notes?: string | null;
    actorUserId?: string | null;
  },
) {
  const existing = await findOrder(db, workspaceId, orderId);
  if (!existing) throw new Error("Order not found.");

  const now = new Date();
  const nextStatus = params.status ?? existing.status;
  let nextDelivery = params.deliveryStatus ?? existing.deliveryStatus;
  if (!params.deliveryStatus && params.status) {
    if (params.status === "packed") nextDelivery = "packed";
    else if (params.status === "shipped") nextDelivery = "shipped";
    else if (params.status === "out_for_delivery") nextDelivery = "out_for_delivery";
    else if (params.status === "delivered") nextDelivery = "delivered";
  }

  const patch: Partial<typeof orders.$inferInsert> = {
    status: nextStatus,
    deliveryStatus: nextDelivery,
    updatedAt: now,
  };
  if (params.trackingId !== undefined) patch.trackingId = params.trackingId?.trim() || null;
  if (params.trackingUrl !== undefined) patch.trackingUrl = params.trackingUrl?.trim() || null;
  if (params.courierName !== undefined) patch.courierName = params.courierName?.trim() || null;
  if (params.notes !== undefined) patch.notes = params.notes?.trim() || null;
  if ((nextDelivery === "shipped" || nextDelivery === "out_for_delivery") && !existing.dispatchedAt) {
    patch.dispatchedAt = now;
  }
  if (nextDelivery === "delivered" && !existing.deliveredAt) {
    patch.deliveredAt = now;
  }

  const [updated] = await db.batch([
    db
      .update(orders)
      .set(patch)
      .where(and(eq(orders.id, existing.id), eq(orders.workspaceId, workspaceId)))
      .returning(),
    buildAuditLogStatement(db, {
      workspaceId,
      actorType: params.actorUserId ? "admin" : "system",
      actorId: params.actorUserId ?? null,
      action: params.trackingId !== undefined ? "order.tracking_updated" : "order.status_updated",
      entityType: "order",
      entityId: existing.id,
      metadata: {
        fromStatus: existing.status,
        toStatus: nextStatus,
        deliveryStatus: nextDelivery,
        trackingId: patch.trackingId ?? existing.trackingId,
      },
    }),
  ]);

  return updated[0];
}

export async function cancelUnpaidOrPreDispatchOrder(
  db: Db,
  workspaceId: string,
  params: {
    orderIdOrNumber: string;
    reason: string;
    actorType?: "admin" | "agent" | "system";
    actorId?: string | null;
    overrideManagerApproval?: boolean;
    markPaymentExpired?: boolean;
  },
) {
  const order = await findOrder(db, workspaceId, params.orderIdOrNumber);
  if (!order) throw new Error("Order not found.");

  const settings = await getCommerceSettings(db, workspaceId);
  const eligibility = evaluateCancellationEligibility(
    order.status,
    order.paymentStatus,
    settings.autoCancelAllowedStages,
  );

  if (!eligibility.allowed && !(params.overrideManagerApproval && eligibility.requiresManagerApproval && order.status !== "delivered")) {
    return {
      cancelled: false as const,
      requiresManagerApproval: eligibility.requiresManagerApproval,
      requiresRefund: eligibility.requiresRefund,
      reason: eligibility.reason,
      order,
    };
  }

  if (order.paymentStatus === "paid") {
    return {
      cancelled: false as const,
      requiresManagerApproval: false,
      requiresRefund: true,
      reason: "Order is already paid; refund orchestration is required to complete cancellation.",
      order,
    };
  }

  const items = await db
    .select()
    .from(orderItems)
    .where(and(eq(orderItems.workspaceId, workspaceId), eq(orderItems.orderId, order.id)))
    .all();

  if (!order.stockReleasedAt) {
    const targets: StockAdjustmentTarget[] = items
      .filter((i): i is typeof i & { productId: string } => !!i.productId)
      .map((i) => ({
        productId: i.productId,
        variantId: i.variantId,
        sku: i.skuSnapshot,
        quantity: i.quantity,
      }));
    if (targets.length > 0) {
      await releaseStockItems(
        db,
        workspaceId,
        order.id,
        targets,
        "release",
        params.reason,
        params.actorType ?? "agent",
        params.actorId ?? null,
      );
    }
  }

  const now = new Date();
  const [updated] = await db.batch([
    db
      .update(orders)
      .set({
        status: "cancelled",
        ...(params.markPaymentExpired ? { paymentStatus: "expired" as const } : {}),
        stockReleasedAt: order.stockReleasedAt ?? now,
        cancelledAt: now,
        cancelReason: params.reason,
        updatedAt: now,
      })
      .where(and(eq(orders.id, order.id), eq(orders.workspaceId, workspaceId)))
      .returning(),
    db
      .update(customers)
      .set({
        totalOrders: sql`CASE WHEN ${customers.totalOrders} > 0 THEN ${customers.totalOrders} - 1 ELSE 0 END`,
        updatedAt: now,
      })
      .where(and(eq(customers.id, order.customerId), eq(customers.workspaceId, workspaceId))),
    db
      .update(payments)
      .set({ status: "expired", updatedAt: now })
      .where(
        and(
          eq(payments.workspaceId, workspaceId),
          eq(payments.orderId, order.id),
          sql`${payments.status} IN ('created', 'pending')`,
        ),
      ),
    buildAuditLogStatement(db, {
      workspaceId,
      actorType: params.actorType ?? "agent",
      actorId: params.actorId ?? null,
      action: "order.cancelled",
      entityType: "order",
      entityId: order.id,
      metadata: { reason: params.reason, orderNumber: order.orderNumber },
    }),
  ]);

  if (order.conversationId) {
    await db
      .update(shoppingSessions)
      .set({ activeOrderId: null, stage: "browsing", updatedAt: now })
      .where(
        and(
          eq(shoppingSessions.workspaceId, workspaceId),
          eq(shoppingSessions.conversationId, order.conversationId),
          eq(shoppingSessions.activeOrderId, order.id),
        ),
      );
  }

  return {
    cancelled: true as const,
    requiresManagerApproval: false,
    requiresRefund: false,
    order: updated[0],
  };
}

export async function expireStaleReservations(db: Db, now = new Date()): Promise<number> {
  const expiredOrders = await db
    .select()
    .from(orders)
    .where(
      and(
        lte(orders.reservationExpiresAt, now),
        sql`${orders.stockReleasedAt} IS NULL`,
        sql`${orders.paymentStatus} IN ('unpaid', 'pending', 'failed', 'expired')`,
      ),
    )
    .limit(20)
    .all();

  let releasedCount = 0;
  for (const ord of expiredOrders) {
    const res = await cancelUnpaidOrPreDispatchOrder(db, ord.workspaceId, {
      orderIdOrNumber: ord.id,
      reason: "Payment reservation expired",
      actorType: "system",
      actorId: null,
      markPaymentExpired: true,
    });
    if (res.cancelled) releasedCount++;
  }
  return releasedCount;
}
