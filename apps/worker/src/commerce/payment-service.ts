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
import { getCommerceSettings, releaseStockItems  } from "./catalog-service";
import type {StockAdjustmentTarget} from "./catalog-service";
import { buildAuditLogStatement } from "./audit";
import {
  createCashfreeOrder,
  createCashfreeRefund,
  createCashfreeUpiQrSession,
  getCashfreeOrderPayments,
  renderUpiQrPngBytes,
  terminateCashfreeOrder,
  verifyCashfreeWebhookSignature
  
  
} from "./cashfree-client";
import type {CashfreeConfig, CashfreeEnv} from "./cashfree-client";
import { cancelUnpaidOrPreDispatchOrder, findOrder } from "./order-service";

export interface CommercePaymentEnv {
  CASHFREE_CLIENT_ID?: string;
  CASHFREE_CLIENT_SECRET?: string;
  CASHFREE_WEBHOOK_SECRET?: string;
  CASHFREE_ENV?: string;
}

export interface BinaryStorageAdapter {
  put: (key: string, body: Uint8Array | ArrayBuffer, contentType?: string) => Promise<unknown>;
}

export function resolveCashfreeConfig(
  env: CommercePaymentEnv,
  settingsEnv: CashfreeEnv,
  fetchFn?: typeof fetch,
): CashfreeConfig {
  const clientId = env.CASHFREE_CLIENT_ID?.trim();
  const clientSecret = env.CASHFREE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new Error("Cashfree credentials (CASHFREE_CLIENT_ID / CASHFREE_CLIENT_SECRET) are not configured.");
  }
  const effectiveEnv: CashfreeEnv =
    env.CASHFREE_ENV === "production" || env.CASHFREE_ENV === "sandbox"
      ? env.CASHFREE_ENV
      : settingsEnv;

  return {
    clientId,
    clientSecret,
    webhookSecret: env.CASHFREE_WEBHOOK_SECRET?.trim() || clientSecret,
    env: effectiveEnv,
    fetchFn,
  };
}

export async function createPaymentQrForOrder(
  db: Db,
  env: CommercePaymentEnv,
  workspaceId: string,
  params: {
    orderIdOrNumber: string;
    forceNew?: boolean;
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
          sql`${payments.status} IN ('created', 'pending')`,
        ),
      )
      .orderBy(desc(payments.createdAt))
      .get();

    if (reusable && (!reusable.expiresAt || reusable.expiresAt > now) && (reusable.qrImageKey || reusable.qrCodePayload)) {
      return { payment: reusable, order, reused: true };
    }
  }

  const settings = await getCommerceSettings(db, workspaceId);
  if (!settings.upiEnabled) {
    throw new Error("UPI payments are currently disabled in workspace commerce settings.");
  }

  const cfg = resolveCashfreeConfig(env, settings.cashfreeEnv, params.fetchFn);
  const expiresAt = new Date(now.getTime() + settings.reservationTtlMinutes * 60_000);
  const expiryIso = expiresAt.toISOString();
  const shortOrder = order.orderNumber.replace(/[^A-Z0-9_-]/gi, "_").slice(-18);
  const cfOrderId = `CF_${shortOrder}_${crypto.randomUUID().slice(0, 6).toUpperCase()}`;

  const cfOrder = await createCashfreeOrder(cfg, {
    cfOrderId,
    amountCents: order.totalCents,
    currency: order.currency,
    customerId: order.customerId,
    customerName: order.customerNameSnapshot || "Customer",
    customerPhone: order.customerPhoneSnapshot,
    orderNote: `Order ${order.orderNumber} at ${settings.storeName}`,
    expiryIso,
  });

  const qrSession = await createCashfreeUpiQrSession(cfg, {
    paymentSessionId: cfOrder.payment_session_id,
    expiryIso,
  });

  const qrPayload =
    qrSession.data?.payload?.qrcode ??
    qrSession.data?.payload?.default ??
    qrSession.data?.url ??
    null;

  let qrImageKey: string | null = null;
  if (qrPayload && params.storage) {
    const pngBytes = await renderUpiQrPngBytes(qrPayload);
    qrImageKey = `commerce/${workspaceId}/qr/${order.id}/${cfOrderId}.png`;
    await params.storage.put(qrImageKey, pngBytes, "image/png");
  }

  const batchResults = await db.batch([
    db
      .insert(payments)
      .values({
        workspaceId,
        orderId: order.id,
        provider: "cashfree",
        cfOrderId,
        cfInternalOrderId: cfOrder.cf_order_id ?? null,
        paymentSessionId: cfOrder.payment_session_id,
        cfPaymentId: qrSession.cf_payment_id !== undefined ? String(qrSession.cf_payment_id) : null,
        amountCents: order.totalCents,
        currency: order.currency,
        method: "upi_qr",
        qrCodePayload: qrPayload,
        qrImageKey,
        paymentUrl: qrSession.data?.url ?? null,
        status: "pending",
        expiresAt,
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
      metadata: { cfOrderId, amountCents: order.totalCents, qrImageKey },
    }),
  ]);

  if (order.conversationId) {
    await db
      .update(shoppingSessions)
      .set({ activeOrderId: order.id, stage: "awaiting_payment", updatedAt: now })
      .where(and(eq(shoppingSessions.workspaceId, workspaceId), eq(shoppingSessions.conversationId, order.conversationId)));
  }

  const createdPayment = (batchResults[0])[0];
  const updatedOrder = (batchResults[1])[0] ?? order;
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
          cfOrderId: params.cfOrderId,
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
        cfOrderId: params.cfOrderId,
        cfPaymentId: params.cfPaymentId,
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
    payment: (batchResults[0])[0] ?? payment,
    order: (batchResults[1])[0] ?? order,
  };
}

export async function verifyOrderPaymentStatus(
  db: Db,
  env: CommercePaymentEnv,
  workspaceId: string,
  params: {
    orderIdOrNumber: string;
    fetchFn?: typeof fetch;
    actorId?: string | null;
  },
) {
  const order = await findOrder(db, workspaceId, params.orderIdOrNumber);
  if (!order) throw new Error("Order not found.");

  const latestPayment = await db
    .select()
    .from(payments)
    .where(and(eq(payments.workspaceId, workspaceId), eq(payments.orderId, order.id)))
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
  const cfg = resolveCashfreeConfig(env, settings.cashfreeEnv, params.fetchFn);
  const attempts = await getCashfreeOrderPayments(cfg, latestPayment.cfOrderId);
  const successAttempt = attempts.find((a) => a.payment_status === "SUCCESS");

  if (successAttempt) {
    const amountCents = Math.round(Number(successAttempt.payment_amount) * 100);
    const applied = await applyVerifiedPaymentSuccess(db, {
      cfOrderId: latestPayment.cfOrderId,
      cfPaymentId: String(successAttempt.cf_payment_id),
      bankReference: successAttempt.bank_reference ?? null,
      amountCents,
      currency: successAttempt.payment_currency ?? order.currency,
      paidAt: successAttempt.payment_completion_time
        ? new Date(successAttempt.payment_completion_time)
        : new Date(),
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

  const failedAttempt = attempts.find(
    (a) =>
      a.payment_status === "FAILED" ||
      a.payment_status === "CANCELLED" ||
      a.payment_status === "USER_DROPPED",
  );
  if (failedAttempt && attempts.every((a) => a.payment_status !== "PENDING")) {
    const now = new Date();
    const failureReason = failedAttempt.payment_message ?? failedAttempt.payment_status;
    await db.batch([
      db
        .update(payments)
        .set({ status: "failed", failureReason, updatedAt: now })
        .where(and(eq(payments.id, latestPayment.id), eq(payments.workspaceId, workspaceId))),
      db
        .update(orders)
        .set({ paymentStatus: "failed", updatedAt: now })
        .where(and(eq(orders.id, order.id), eq(orders.workspaceId, workspaceId))),
    ]);
    return {
      orderStatus: order.status,
      paymentStatus: "failed" as const,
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

async function computeSha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function processCashfreeWebhook(
  db: Db,
  env: CommercePaymentEnv,
  params: {
    rawBody: string;
    signatureHeader: string | null;
    timestampHeader: string | null;
  },
): Promise<WebhookProcessResult> {
  const secret = env.CASHFREE_WEBHOOK_SECRET?.trim() || env.CASHFREE_CLIENT_SECRET?.trim();
  const signatureValid = await verifyCashfreeWebhookSignature({
    rawBody: params.rawBody,
    signatureHeader: params.signatureHeader,
    timestampHeader: params.timestampHeader,
    secret,
  });

  if (!signatureValid) {
    return { verified: false };
  }

  const payload = JSON.parse(params.rawBody) as {
    type?: string;
    event_time?: string;
    data?: {
      order?: { order_id?: string; order_amount?: number; order_currency?: string };
      payment?: {
        cf_payment_id?: string | number;
        payment_status?: string;
        payment_amount?: number;
        payment_currency?: string;
        bank_reference?: string | null;
        payment_message?: string | null;
        payment_time?: string | null;
      };
      refund?: {
        cf_refund_id?: string;
        refund_id?: string;
        refund_status?: string;
        refund_amount?: number;
      };
    };
  };

  const eventType = payload.type ?? "UNKNOWN";
  const cfOrderId = payload.data?.order?.order_id ?? null;
  const paymentPart = payload.data?.payment?.cf_payment_id ?? payload.data?.refund?.cf_refund_id ?? "";
  const bodyDigest = await computeSha256Hex(params.rawBody);
  const eventId = paymentPart
    ? `${eventType}:${cfOrderId ?? ""}:${paymentPart}:${params.timestampHeader ?? ""}`
    : `${eventType}:${bodyDigest}`;

  const dedup = (await db
    .insert(paymentWebhookEvents)
    .values({
      provider: "cashfree",
      eventId,
      eventType,
      cfOrderId,
      signatureVerified: true,
      payloadJson: params.rawBody,
    })
    .onConflictDoNothing()
    .returning({ id: paymentWebhookEvents.id })
    .get()) as { id: string } | undefined;

  if (!dedup) {
    return { verified: true, duplicate: true, eventType };
  }

  if (!cfOrderId) {
    return { verified: true, eventType };
  }

  if (eventType === "PAYMENT_SUCCESS_WEBHOOK" || payload.data?.payment?.payment_status === "SUCCESS") {
    const payData = payload.data?.payment;
    if (payData?.cf_payment_id !== undefined) {
      const amountNum = Number(payData.payment_amount ?? payload.data?.order?.order_amount ?? 0);
      const amountCents = Math.round(amountNum * 100);
      const applied = await applyVerifiedPaymentSuccess(db, {
        cfOrderId,
        cfPaymentId: String(payData.cf_payment_id),
        bankReference: payData.bank_reference ?? null,
        amountCents,
        currency: payData.payment_currency ?? payload.data?.order?.order_currency ?? "INR",
        paidAt: payData.payment_time ? new Date(payData.payment_time) : new Date(),
        source: "webhook",
      });
      if (applied.updated) {
        return { verified: true, eventType, paidOrder: applied.order };
      }
    }
    return { verified: true, eventType };
  }

  if (
    eventType === "PAYMENT_FAILED_WEBHOOK" ||
    eventType === "PAYMENT_USER_DROPPED_WEBHOOK" ||
    eventType === "PAYMENT_CHARGES_WEBHOOK"
  ) {
    const existingPay = await db.select().from(payments).where(eq(payments.cfOrderId, cfOrderId)).get();
    if (existingPay && existingPay.status !== "paid") {
      const now = new Date();
      const reason = payload.data?.payment?.payment_message ?? eventType;
      await db.batch([
        db
          .update(payments)
          .set({ status: "failed", failureReason: reason, updatedAt: now })
          .where(eq(payments.id, existingPay.id)),
        db
          .update(orders)
          .set({ paymentStatus: "failed", updatedAt: now })
          .where(and(eq(orders.id, existingPay.orderId), sql`${orders.paymentStatus} != 'paid'`)),
      ]);
    }
    return { verified: true, eventType };
  }

  if (eventType === "REFUND_STATUS_WEBHOOK" && payload.data?.refund) {
    const refData = payload.data.refund;
    const refundStatusRaw = (refData.refund_status ?? "").toUpperCase();
    const mappedStatus =
      refundStatusRaw === "SUCCESS"
        ? ("processed" as const)
        : refundStatusRaw === "CANCELLED"
          ? ("failed" as const)
          : ("pending" as const);

    const existingPay = await db.select().from(payments).where(eq(payments.cfOrderId, cfOrderId)).get();
    if (existingPay) {
      const now = new Date();
      const refundRow = await db
        .select()
        .from(refunds)
        .where(
          and(
            eq(refunds.workspaceId, existingPay.workspaceId),
            eq(refunds.paymentId, existingPay.id),
            refData.refund_id ? eq(refunds.id, refData.refund_id) : eq(refunds.orderId, existingPay.orderId),
          ),
        )
        .orderBy(desc(refunds.createdAt))
        .get();

      if (refundRow) {
        await db
          .update(refunds)
          .set({
            status: mappedStatus,
            cfRefundId: refData.cf_refund_id ?? refundRow.cfRefundId,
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

  // Unpaid path: terminate active Cashfree order (best-effort) + release reserved stock.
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

    if (activePayment && env.CASHFREE_CLIENT_ID && env.CASHFREE_CLIENT_SECRET) {
      try {
        const cfg = resolveCashfreeConfig(env, settings.cashfreeEnv, params.fetchFn);
        await terminateCashfreeOrder(cfg, activePayment.cfOrderId);
      } catch {
        // Non-fatal if Cashfree session was already expired or unavailable.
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

  // Paid path: initiate real Cashfree refund + restock.
  if (params.initiateRefund === false) {
    return {
      cancelled: false as const,
      refundInitiated: false as const,
      requiresManagerApproval: false,
      message: `Order ${order.orderNumber} is paid and requires a Cashfree refund to cancel.`,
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
    throw new Error("Paid payment transaction record not found; cannot initiate Cashfree refund.");
  }

  const cfg = resolveCashfreeConfig(env, settings.cashfreeEnv, params.fetchFn);
  const refundRecordId = crypto.randomUUID();
  const merchantRefundId = `REF_${order.orderNumber.replace(/[^A-Z0-9_-]/gi, "_").slice(-16)}_${refundRecordId.slice(0, 6).toUpperCase()}`;

  const cfRefund = await createCashfreeRefund(cfg, paidPayment.cfOrderId, {
    refundId: merchantRefundId,
    amountCents: order.totalCents,
    reason: params.reason,
  });

  const isInstantSuccess = cfRefund.refund_status.toUpperCase() === "SUCCESS";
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
        cfRefundId: cfRefund.cf_refund_id ?? cfRefund.refund_id,
        amountCents: order.totalCents,
        reason: params.reason,
        status: isInstantSuccess ? "processed" : "pending",
        initiatedByUserId: params.actorId ?? null,
        initiatedByAgent: (params.actorType ?? "agent") === "agent",
        providerResponseJson: JSON.stringify(cfRefund),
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
        cfRefundId: cfRefund.cf_refund_id ?? cfRefund.refund_id,
        amountCents: order.totalCents,
        status: isInstantSuccess ? "processed" : "pending",
        reason: params.reason,
      },
    }),
  ]);

  const updatedOrder = (batchResults[1])[0] ?? order;
  const createdRefund = (batchResults[0])[0];

  return {
    cancelled: true as const,
    refundInitiated: true as const,
    requiresManagerApproval: false,
    refund: createdRefund,
    order: updatedOrder,
    message: isInstantSuccess
      ? `Order ${order.orderNumber} cancelled and refund of ${order.currency} ${(order.totalCents / 100).toFixed(2)} processed.`
      : `Order ${order.orderNumber} cancelled. Refund (${createdRefund.cfRefundId}) is pending with Cashfree.`,
  };
}
