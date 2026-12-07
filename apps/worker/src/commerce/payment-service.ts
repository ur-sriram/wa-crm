import {
  and,
  customers,
  desc,
  eq,
  evaluateCancellationEligibility,
  orderItems,
  orders,
  payments,
  paymentWebhookEvents,
  refunds,
  shoppingSessions,
  sql,
} from "@workspace/db";
import type { Db } from "@workspace/db";
import { getCommerceSettings, releaseStockItems } from "./catalog-service";
import type { StockAdjustmentTarget } from "./catalog-service";
import { buildAuditLogStatement } from "./audit";
import {
  createStripeCheckoutSession,
  createStripeRefund,
  expireStripeCheckoutSession,
  getStripeCheckoutSession,
  renderDynamicQrPngBytes,
  verifyStripeWebhookSignature,
} from "./stripe-client";
import type { StripeConfig, StripeEnv } from "./stripe-client";
import { cancelUnpaidOrPreDispatchOrder, findOrder } from "./order-service";

export interface CommercePaymentEnv {
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_SUCCESS_URL?: string;
  STRIPE_CANCEL_URL?: string;
  WORKER_PUBLIC_URL?: string;
}

export interface BinaryStorageAdapter {
  put: (key: string, body: Uint8Array | ArrayBuffer, contentType?: string) => Promise<unknown>;
}

export function resolveStripeConfig(
  env: CommercePaymentEnv,
  settingsEnv: StripeEnv = "test",
  fetchFn?: typeof fetch,
): StripeConfig {
  const secretKey = env.STRIPE_SECRET_KEY?.trim();
  if (!secretKey) {
    throw new Error("Stripe secret key (STRIPE_SECRET_KEY) is not configured.");
  }
  const effectiveEnv: StripeEnv = secretKey.startsWith("sk_live_")
    ? "live"
    : secretKey.startsWith("sk_test_")
      ? "test"
      : settingsEnv;

  return {
    secretKey,
    webhookSecret: env.STRIPE_WEBHOOK_SECRET?.trim() || undefined,
    env: effectiveEnv,
    successUrl: env.STRIPE_SUCCESS_URL?.trim() || undefined,
    cancelUrl: env.STRIPE_CANCEL_URL?.trim() || undefined,
    fetchFn,
  };
}

function extractPaymentIntentId(pi: string | { id: string } | null | undefined): string | null {
  if (!pi) return null;
  if (typeof pi === "string") return pi;
  return typeof pi.id === "string" ? pi.id : null;
}

export async function createPaymentQrForOrder(
  db: Db,
  env: CommercePaymentEnv,
  workspaceId: string,
  params: {
    orderIdOrNumber: string;
    forceNew?: boolean;
    publicOrigin?: string;
    storage?: BinaryStorageAdapter | null;
    fetchFn?: typeof fetch;
    actorType?: "admin" | "agent";
    actorId?: string | null;
  },
) {
  const order = await findOrder(db, workspaceId, params.orderIdOrNumber);
  if (!order) throw new Error("Order not found.");

  if (order.status === "cancelled" || order.status === "refunded" || order.status === "refund_pending") {
    throw new Error(`Cannot create payment for order in "${order.status}" status.`);
  }
  if (order.paymentStatus === "paid") {
    throw new Error(`Order ${order.orderNumber} is already paid.`);
  }

  const now = new Date();
  if (!params.forceNew) {
    const reusable = await db
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.workspaceId, workspaceId),
          eq(payments.orderId, order.id),
          eq(payments.provider, "stripe"),
          sql`${payments.status} IN ('created', 'pending')`,
        ),
      )
      .orderBy(desc(payments.createdAt))
      .get();

    if (reusable && (!reusable.expiresAt || reusable.expiresAt > now) && (reusable.qrImageKey || reusable.paymentUrl)) {
      return { payment: reusable, order, reused: true };
    }
  }

  const settings = await getCommerceSettings(db, workspaceId);
  if (!settings.upiEnabled) {
    throw new Error("Dynamic QR payments are currently disabled in workspace commerce settings.");
  }

  const cfg = resolveStripeConfig(env, settings.stripeEnv, params.fetchFn);
  const expiresAt = new Date(now.getTime() + settings.reservationTtlMinutes * 60_000);
  const workerOrigin = (env.WORKER_PUBLIC_URL || params.publicOrigin || "").trim().replace(/\/+$/, "");

  const session = await createStripeCheckoutSession(cfg, {
    orderId: order.id,
    orderNumber: order.orderNumber,
    workspaceId,
    storeName: settings.storeName,
    amountCents: order.totalCents,
    currency: order.currency,
    customerPhone: order.customerPhoneSnapshot,
    customerName: order.customerNameSnapshot || "Customer",
    ttlMinutes: settings.reservationTtlMinutes,
    successUrl:
      cfg.successUrl ||
      (workerOrigin
        ? `${workerOrigin}/pay/success?workspace_id=${encodeURIComponent(workspaceId)}&order=${encodeURIComponent(order.orderNumber)}&session_id={CHECKOUT_SESSION_ID}`
        : undefined),
    cancelUrl:
      cfg.cancelUrl ||
      (workerOrigin
        ? `${workerOrigin}/pay/cancel?workspace_id=${encodeURIComponent(workspaceId)}&order=${encodeURIComponent(order.orderNumber)}&session_id={CHECKOUT_SESSION_ID}`
        : undefined),
  });

  const paymentUrl = session.url ?? null;
  if (!paymentUrl) {
    throw new Error("Stripe Checkout Session did not return a payment URL.");
  }

  let qrImageKey: string | null = null;
  if (params.storage) {
    try {
      const pngBytes = await renderDynamicQrPngBytes(paymentUrl);
      const safeSession = session.id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(-32);
      const candidateKey = `commerce/${workspaceId}/qr/${order.id}/${safeSession}.png`;
      await params.storage.put(candidateKey, pngBytes, "image/png");
      qrImageKey = candidateKey;
    } catch (err) {
      console.warn(
        `[payment-service] QR image generation/storage failed for order ${order.orderNumber}, continuing with checkout link: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const paymentIntentId = extractPaymentIntentId(session.payment_intent);
  const sessionExpiresAt = session.expires_at ? new Date(session.expires_at * 1000) : expiresAt;

  const batchResults = await db.batch([
    db
      .insert(payments)
      .values({
        workspaceId,
        orderId: order.id,
        provider: "stripe",
        cfOrderId: session.id,
        cfInternalOrderId: session.id,
        paymentSessionId: session.id,
        cfPaymentId: paymentIntentId,
        amountCents: order.totalCents,
        currency: order.currency,
        method: "upi_qr",
        qrCodePayload: paymentUrl,
        qrImageKey,
        paymentUrl,
        status: "pending",
        expiresAt: sessionExpiresAt,
      })
      .returning(),
    db
      .update(orders)
      .set({
        status: "payment_pending",
        paymentStatus: "pending",
        updatedAt: now,
      })
      .where(and(eq(orders.id, order.id), eq(orders.workspaceId, workspaceId)))
      .returning(),
    buildAuditLogStatement(db, {
      workspaceId,
      actorType: params.actorType ?? "agent",
      actorId: params.actorId ?? null,
      action: "payment.qr_created",
      entityType: "payment",
      entityId: order.id,
      metadata: {
        provider: "stripe",
        sessionId: session.id,
        amountCents: order.totalCents,
        qrImageKey,
      },
    }),
  ]);

  if (order.conversationId) {
    await db
      .update(shoppingSessions)
      .set({ activeOrderId: order.id, stage: "awaiting_payment", updatedAt: now })
      .where(and(eq(shoppingSessions.workspaceId, workspaceId), eq(shoppingSessions.conversationId, order.conversationId)));
  }

  const createdPayment = batchResults[0][0];
  const updatedOrder = batchResults[1][0] ?? order;
  return { payment: createdPayment, order: updatedOrder, reused: false };
}

export async function applyVerifiedPaymentSuccess(
  db: Db,
  params: {
    cfOrderId: string;
    cfPaymentId: string;
    bankReference?: string | null;
    amountCents: number;
    currency?: string;
    paidAt?: Date;
    source: "webhook" | "api_verify";
    actorId?: string | null;
  },
) {
  const payment = await db.select().from(payments).where(eq(payments.cfOrderId, params.cfOrderId)).get();
  if (!payment) {
    return { updated: false as const, alreadyPaid: false as const, reason: "payment_not_found" as const };
  }

  const order = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, payment.orderId), eq(orders.workspaceId, payment.workspaceId)))
    .get();
  if (!order) {
    return { updated: false as const, alreadyPaid: false as const, reason: "order_not_found" as const };
  }

  if (payment.status === "paid" || order.paymentStatus === "paid") {
    return { updated: false as const, alreadyPaid: true as const, order, payment };
  }

  // Strict server-side integrity check: amount & currency must match the order total.
  if (
    Math.abs(params.amountCents - order.totalCents) > 1 ||
    (params.currency && params.currency.toUpperCase() !== order.currency.toUpperCase())
  ) {
    await db.batch([
      buildAuditLogStatement(db, {
        workspaceId: payment.workspaceId,
        actorType: params.source === "webhook" ? "webhook" : "system",
        actorId: params.actorId ?? null,
        action: "payment.amount_mismatch",
        entityType: "order",
        entityId: order.id,
        metadata: {
          sessionId: params.cfOrderId,
          expectedCents: order.totalCents,
          receivedCents: params.amountCents,
          expectedCurrency: order.currency,
          receivedCurrency: params.currency ?? null,
        },
      }),
    ]);
    return { updated: false as const, alreadyPaid: false as const, reason: "amount_mismatch" as const };
  }

  const now = new Date();
  const paidAt = params.paidAt ?? now;
  const nextOrderStatus =
    order.status === "pending_confirmation" ||
    order.status === "awaiting_payment" ||
    order.status === "payment_pending"
      ? "paid"
      : order.status;

  const batchResults = await db.batch([
    db
      .update(payments)
      .set({
        status: "paid",
        cfPaymentId: params.cfPaymentId,
        bankReference: params.bankReference ?? payment.bankReference,
        paidAt,
        failureReason: null,
        updatedAt: now,
      })
      .where(and(eq(payments.id, payment.id), eq(payments.workspaceId, payment.workspaceId)))
      .returning(),
    db
      .update(orders)
      .set({
        status: nextOrderStatus,
        paymentStatus: "paid",
        reservationExpiresAt: null,
        updatedAt: now,
      })
      .where(and(eq(orders.id, order.id), eq(orders.workspaceId, order.workspaceId)))
      .returning(),
    db
      .update(customers)
      .set({
        totalSpendCents: sql`${customers.totalSpendCents} + ${order.totalCents}`,
        lastOrderAt: paidAt,
        updatedAt: now,
      })
      .where(and(eq(customers.id, order.customerId), eq(customers.workspaceId, order.workspaceId))),
    buildAuditLogStatement(db, {
      workspaceId: payment.workspaceId,
      actorType: params.source === "webhook" ? "webhook" : "admin",
      actorId: params.actorId ?? null,
      action: "payment.verified",
      entityType: "order",
      entityId: order.id,
      metadata: {
        sessionId: params.cfOrderId,
        paymentIntentId: params.cfPaymentId,
        bankReference: params.bankReference ?? null,
        amountCents: order.totalCents,
        source: params.source,
      },
    }),
  ]);

  if (order.conversationId) {
    await db
      .update(shoppingSessions)
      .set({ cartJson: [], stage: "browsing", activeOrderId: null, updatedAt: now })
      .where(
        and(
          eq(shoppingSessions.workspaceId, order.workspaceId),
          eq(shoppingSessions.conversationId, order.conversationId),
        ),
      );
  }

  return {
    updated: true as const,
    alreadyPaid: false as const,
    payment: batchResults[0][0] ?? payment,
    order: batchResults[1][0] ?? order,
  };
}

export async function verifyOrderPaymentStatus(
  db: Db,
  env: CommercePaymentEnv,
  workspaceId: string,
  params: {
    orderIdOrNumber: string;
    sessionId?: string | null;
    fetchFn?: typeof fetch;
    actorId?: string | null;
  },
) {
  const order = await findOrder(db, workspaceId, params.orderIdOrNumber);
  if (!order) throw new Error("Order not found.");

  const sessionId = params.sessionId?.trim();
  const latestPayment = await db
    .select()
    .from(payments)
    .where(
      sessionId
        ? and(eq(payments.workspaceId, workspaceId), eq(payments.orderId, order.id), eq(payments.cfOrderId, sessionId))
        : and(eq(payments.workspaceId, workspaceId), eq(payments.orderId, order.id)),
    )
    .orderBy(desc(payments.createdAt))
    .get();

  if (!latestPayment) {
    return {
      orderStatus: order.status,
      paymentStatus: order.paymentStatus,
      verifiedPaid: order.paymentStatus === "paid",
      newlyConfirmed: false,
      order,
      payment: null,
    };
  }

  if (order.paymentStatus === "paid" || latestPayment.status === "paid") {
    return {
      orderStatus: order.status,
      paymentStatus: "paid" as const,
      verifiedPaid: true,
      newlyConfirmed: false,
      order,
      payment: latestPayment,
    };
  }

  const settings = await getCommerceSettings(db, workspaceId);
  const cfg = resolveStripeConfig(env, settings.stripeEnv, params.fetchFn);
  const session = await getStripeCheckoutSession(cfg, latestPayment.cfOrderId);

  if (session.payment_status === "paid") {
    const paymentIntentId = extractPaymentIntentId(session.payment_intent) ?? session.id;
    const applied = await applyVerifiedPaymentSuccess(db, {
      cfOrderId: latestPayment.cfOrderId,
      cfPaymentId: paymentIntentId,
      amountCents: session.amount_total ?? latestPayment.amountCents,
      currency: (session.currency ?? order.currency).toUpperCase(),
      paidAt: new Date(),
      source: "api_verify",
      actorId: params.actorId ?? null,
    });
    if (applied.updated || applied.alreadyPaid) {
      return {
        orderStatus: applied.order.status,
        paymentStatus: applied.order.paymentStatus,
        verifiedPaid: true,
        newlyConfirmed: applied.updated,
        order: applied.order,
        payment: applied.payment,
      };
    }
    throw new Error(`Payment verification rejected (${applied.reason}).`);
  }

  if (session.status === "expired") {
    const now = new Date();
    const failureReason = "Stripe Checkout Session expired before payment completed";
    await db.batch([
      db
        .update(payments)
        .set({ status: "expired", failureReason, updatedAt: now })
        .where(and(eq(payments.id, latestPayment.id), eq(payments.workspaceId, workspaceId))),
      db
        .update(orders)
        .set({ paymentStatus: "expired", updatedAt: now })
        .where(and(eq(orders.id, order.id), eq(orders.workspaceId, workspaceId))),
    ]);
    return {
      orderStatus: order.status,
      paymentStatus: "expired" as const,
      verifiedPaid: false,
      newlyConfirmed: false,
      failureReason,
      order,
      payment: latestPayment,
    };
  }

  return {
    orderStatus: order.status,
    paymentStatus: order.paymentStatus,
    verifiedPaid: false,
    newlyConfirmed: false,
    order,
    payment: latestPayment,
  };
}

export interface WebhookProcessResult {
  verified: boolean;
  duplicate?: boolean;
  eventType?: string;
  paidOrder?: typeof orders.$inferSelect;
  refundedOrder?: typeof orders.$inferSelect;
}

export async function processStripeWebhook(
  db: Db,
  env: CommercePaymentEnv,
  params: {
    rawBody: string;
    signatureHeader: string | null;
    nowSeconds?: number;
  },
): Promise<WebhookProcessResult> {
  const secret = env.STRIPE_WEBHOOK_SECRET?.trim();
  const signatureValid = await verifyStripeWebhookSignature({
    rawBody: params.rawBody,
    signatureHeader: params.signatureHeader,
    secret,
    nowSeconds: params.nowSeconds,
  });

  if (!signatureValid) {
    return { verified: false };
  }

  const event = JSON.parse(params.rawBody) as {
    id?: string;
    type?: string;
    created?: number;
    data?: {
      object?: {
        id?: string;
        object?: string;
        payment_intent?: string | { id?: string } | null;
        payment_status?: string;
        status?: string;
        amount_total?: number;
        currency?: string;
        metadata?: Record<string, string>;
        last_payment_error?: { message?: string };
        refunds?: { data?: Array<{ id?: string; status?: string; amount?: number }> };
      };
    };
  };

  const eventType = event.type ?? "unknown";
  const obj = event.data?.object ?? {};
  const eventId = event.id || `${eventType}:${obj.id ?? ""}`;
  const sessionId = obj.object === "checkout.session" ? obj.id ?? null : null;

  const dedup = (await db
    .insert(paymentWebhookEvents)
    .values({
      provider: "stripe",
      eventId,
      eventType,
      cfOrderId: sessionId,
      signatureVerified: true,
      payloadJson: params.rawBody,
    })
    .onConflictDoNothing()
    .returning({ id: paymentWebhookEvents.id })
    .get()) as { id: string } | undefined;

  if (!dedup) {
    return { verified: true, duplicate: true, eventType };
  }

  if (
    (eventType === "checkout.session.completed" || eventType === "checkout.session.async_payment_succeeded") &&
    obj.id
  ) {
    if (obj.payment_status === "paid") {
      const pi = typeof obj.payment_intent === "string" ? obj.payment_intent : obj.payment_intent?.id ?? obj.id;
      const applied = await applyVerifiedPaymentSuccess(db, {
        cfOrderId: obj.id,
        cfPaymentId: pi,
        amountCents: Number(obj.amount_total ?? 0),
        currency: (obj.currency ?? "INR").toUpperCase(),
        paidAt: event.created ? new Date(event.created * 1000) : new Date(),
        source: "webhook",
      });
      if (applied.updated) {
        return { verified: true, eventType, paidOrder: applied.order };
      }
    }
    return { verified: true, eventType };
  }

  if (
    (eventType === "checkout.session.expired" || eventType === "checkout.session.async_payment_failed") &&
    obj.id
  ) {
    const existingPay = await db.select().from(payments).where(eq(payments.cfOrderId, obj.id)).get();
    if (existingPay && existingPay.status !== "paid") {
      const now = new Date();
      const nextPayStatus = eventType === "checkout.session.expired" ? ("expired" as const) : ("failed" as const);
      await db.batch([
        db
          .update(payments)
          .set({ status: nextPayStatus, failureReason: eventType, updatedAt: now })
          .where(eq(payments.id, existingPay.id)),
        db
          .update(orders)
          .set({ paymentStatus: nextPayStatus, updatedAt: now })
          .where(and(eq(orders.id, existingPay.orderId), sql`${orders.paymentStatus} != 'paid'`)),
      ]);
    }
    return { verified: true, eventType };
  }

  if ((eventType === "charge.refunded" || eventType === "refund.updated") && obj.payment_intent) {
    const pi = typeof obj.payment_intent === "string" ? obj.payment_intent : obj.payment_intent.id;
    const existingPay = pi
      ? await db.select().from(payments).where(eq(payments.cfPaymentId, pi)).get()
      : undefined;

    if (existingPay) {
      const now = new Date();
      const stripeRefund = obj.object === "refund" ? obj : obj.refunds?.data?.[0];
      const refundStatusRaw = String(stripeRefund?.status ?? (eventType === "charge.refunded" ? "succeeded" : "pending")).toLowerCase();
      const mappedStatus =
        refundStatusRaw === "succeeded"
          ? ("processed" as const)
          : refundStatusRaw === "failed" || refundStatusRaw === "canceled"
            ? ("failed" as const)
            : ("pending" as const);

      const refundRow = await db
        .select()
        .from(refunds)
        .where(and(eq(refunds.workspaceId, existingPay.workspaceId), eq(refunds.paymentId, existingPay.id)))
        .orderBy(desc(refunds.createdAt))
        .get();

      if (refundRow) {
        await db
          .update(refunds)
          .set({
            status: mappedStatus,
            cfRefundId: stripeRefund?.id ?? refundRow.cfRefundId,
            processedAt: mappedStatus === "processed" ? now : refundRow.processedAt,
            updatedAt: now,
          })
          .where(eq(refunds.id, refundRow.id));

        if (mappedStatus === "processed") {
          const updatedOrders = await db
            .update(orders)
            .set({ status: "refunded", paymentStatus: "refunded", updatedAt: now })
            .where(and(eq(orders.id, existingPay.orderId), eq(orders.workspaceId, existingPay.workspaceId)))
            .returning();
          const updatedOrder = updatedOrders.at(0);
          if (updatedOrder) {
            await db
              .update(customers)
              .set({
                totalSpendCents: sql`CASE WHEN ${customers.totalSpendCents} >= ${updatedOrder.totalCents} THEN ${customers.totalSpendCents} - ${updatedOrder.totalCents} ELSE 0 END`,
                updatedAt: now,
              })
              .where(and(eq(customers.id, updatedOrder.customerId), eq(customers.workspaceId, updatedOrder.workspaceId)));
            return { verified: true, eventType, refundedOrder: updatedOrder };
          }
        }
      }
    }
  }

  return { verified: true, eventType };
}

export async function cancelOrderAndMaybeRefund(
  db: Db,
  env: CommercePaymentEnv,
  workspaceId: string,
  params: {
    orderIdOrNumber: string;
    reason: string;
    actorType?: "admin" | "agent";
    actorId?: string | null;
    initiateRefund?: boolean;
    overrideManagerApproval?: boolean;
    fetchFn?: typeof fetch;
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

  if (
    !eligibility.allowed &&
    !(params.overrideManagerApproval && eligibility.requiresManagerApproval && order.status !== "delivered")
  ) {
    return {
      cancelled: false as const,
      refundInitiated: false as const,
      requiresManagerApproval: eligibility.requiresManagerApproval,
      message: eligibility.reason,
      order,
    };
  }

  // Unpaid path: expire active Stripe Checkout Session (best-effort) + release reserved stock.
  if (order.paymentStatus !== "paid") {
    const activePayment = await db
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.workspaceId, workspaceId),
          eq(payments.orderId, order.id),
          sql`${payments.status} IN ('created', 'pending')`,
        ),
      )
      .orderBy(desc(payments.createdAt))
      .get();

    if (activePayment && env.STRIPE_SECRET_KEY) {
      try {
        const cfg = resolveStripeConfig(env, settings.stripeEnv, params.fetchFn);
        await expireStripeCheckoutSession(cfg, activePayment.cfOrderId);
      } catch {
        // Non-fatal if session was already expired or unavailable.
      }
    }

    const res = await cancelUnpaidOrPreDispatchOrder(db, workspaceId, {
      orderIdOrNumber: order.id,
      reason: params.reason,
      actorType: params.actorType ?? "agent",
      actorId: params.actorId ?? null,
      overrideManagerApproval: params.overrideManagerApproval,
    });

    return {
      cancelled: res.cancelled,
      refundInitiated: false as const,
      requiresManagerApproval: res.requiresManagerApproval,
      message: res.cancelled
        ? `Order ${res.order.orderNumber} cancelled and reserved inventory released.`
        : res.reason,
      order: res.order,
    };
  }

  // Paid path: initiate real Stripe refund + restock.
  if (params.initiateRefund === false) {
    return {
      cancelled: false as const,
      refundInitiated: false as const,
      requiresManagerApproval: false,
      message: `Order ${order.orderNumber} is paid and requires a Stripe refund to cancel.`,
      order,
    };
  }

  const paidPayment = await db
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.workspaceId, workspaceId),
        eq(payments.orderId, order.id),
        eq(payments.status, "paid"),
      ),
    )
    .orderBy(desc(payments.paidAt))
    .get();

  if (!paidPayment) {
    throw new Error("Paid payment transaction record not found; cannot initiate Stripe refund.");
  }

  const cfg = resolveStripeConfig(env, settings.stripeEnv, params.fetchFn);
  let paymentIntentId = paidPayment.cfPaymentId;
  if (!paymentIntentId || !paymentIntentId.startsWith("pi_")) {
    const session = await getStripeCheckoutSession(cfg, paidPayment.cfOrderId);
    paymentIntentId = extractPaymentIntentId(session.payment_intent) ?? paymentIntentId;
  }
  if (!paymentIntentId) {
    throw new Error("Stripe PaymentIntent ID not found on paid payment; cannot initiate refund.");
  }

  const stripeRefund = await createStripeRefund(cfg, {
    paymentIntentId,
    amountCents: order.totalCents,
    reason: params.reason,
    orderId: order.id,
    orderNumber: order.orderNumber,
  });

  const refundRecordId = crypto.randomUUID();
  const isInstantSuccess = stripeRefund.status.toLowerCase() === "succeeded";
  const now = new Date();

  if (!order.stockReleasedAt) {
    const items = await db
      .select()
      .from(orderItems)
      .where(and(eq(orderItems.workspaceId, workspaceId), eq(orderItems.orderId, order.id)))
      .all();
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
        "refund_restock",
        `Refund cancellation: ${params.reason}`,
        params.actorType ?? "agent",
        params.actorId ?? null,
      );
    }
  }

  const batchResults = await db.batch([
    db
      .insert(refunds)
      .values({
        id: refundRecordId,
        workspaceId,
        orderId: order.id,
        paymentId: paidPayment.id,
        cfRefundId: stripeRefund.id,
        amountCents: order.totalCents,
        reason: params.reason,
        status: isInstantSuccess ? "processed" : "pending",
        initiatedByUserId: params.actorId ?? null,
        initiatedByAgent: (params.actorType ?? "agent") === "agent",
        providerResponseJson: JSON.stringify(stripeRefund),
        processedAt: isInstantSuccess ? now : null,
      })
      .returning(),
    db
      .update(orders)
      .set({
        status: isInstantSuccess ? "refunded" : "refund_pending",
        paymentStatus: isInstantSuccess ? "refunded" : "refund_pending",
        stockReleasedAt: order.stockReleasedAt ?? now,
        cancelledAt: now,
        cancelReason: params.reason,
        updatedAt: now,
      })
      .where(and(eq(orders.id, order.id), eq(orders.workspaceId, workspaceId)))
      .returning(),
    ...(isInstantSuccess
      ? [
          db
            .update(customers)
            .set({
              totalSpendCents: sql`CASE WHEN ${customers.totalSpendCents} >= ${order.totalCents} THEN ${customers.totalSpendCents} - ${order.totalCents} ELSE 0 END`,
              updatedAt: now,
            })
            .where(and(eq(customers.id, order.customerId), eq(customers.workspaceId, workspaceId))),
        ]
      : []),
    buildAuditLogStatement(db, {
      workspaceId,
      actorType: params.actorType ?? "agent",
      actorId: params.actorId ?? null,
      action: "refund.initiated",
      entityType: "order",
      entityId: order.id,
      metadata: {
        provider: "stripe",
        refundId: stripeRefund.id,
        amountCents: order.totalCents,
        status: isInstantSuccess ? "processed" : "pending",
        reason: params.reason,
      },
    }),
  ]);

  const updatedOrder = batchResults[1][0] ?? order;
  const createdRefund = batchResults[0][0];

  return {
    cancelled: true as const,
    refundInitiated: true as const,
    requiresManagerApproval: false,
    refund: createdRefund,
    order: updatedOrder,
    message: isInstantSuccess
      ? `Order ${order.orderNumber} cancelled and Stripe refund (${createdRefund.cfRefundId}) of ${order.currency} ${(order.totalCents / 100).toFixed(2)} processed.`
      : `Order ${order.orderNumber} cancelled. Stripe refund (${createdRefund.cfRefundId}) is pending.`,
  };
}
