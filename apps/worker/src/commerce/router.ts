import { createDb, formatMoney, ORDER_STATUS_LABELS  } from "@workspace/db";
import type {OrderStatus} from "@workspace/db";
import type { Env } from "../index";
import { createMediaStorage } from "../lib/media-storage";
import { assertCallerWorkspace } from "../security";
import type { Caller } from "../security";
import { expireStaleReservations, findOrder } from "./order-service";
import {
  cancelOrderAndMaybeRefund,
  createPaymentQrForOrder,
  processStripeWebhook,
  verifyOrderPaymentStatus,
} from "./payment-service";
import { sendWhatsappCommerceMessage } from "./whatsapp-notify";

export async function handleStripeWebhookRequest(request: Request, env: Env): Promise<Response> {
  const rawBody = await request.text();
  const signatureHeader = request.headers.get("stripe-signature");
  const db = createDb(env.DB);

  const res = await processStripeWebhook(db, env, {
    rawBody,
    signatureHeader,
  });

  if (!res.verified) {
    return Response.json({ ok: false, error: "Invalid Stripe webhook signature" }, { status: 401 });
  }

  if (res.paidOrder) {
    await sendWhatsappCommerceMessage(db, env, {
      workspaceId: res.paidOrder.workspaceId,
      phoneOrJid: res.paidOrder.customerPhoneSnapshot,
      waSessionId: res.paidOrder.waSessionId,
      conversationId: res.paidOrder.conversationId,
      sendKind: "auto",
      text: [
        `Payment received successfully!`,
        `Your order *${res.paidOrder.orderNumber}* (${formatMoney(res.paidOrder.totalCents, res.paidOrder.currency)}) is confirmed.`,
        `We will share your delivery tracking details as soon as your order is dispatched.`,
      ].join("\n"),
    });
  } else if (res.refundedOrder) {
    await sendWhatsappCommerceMessage(db, env, {
      workspaceId: res.refundedOrder.workspaceId,
      phoneOrJid: res.refundedOrder.customerPhoneSnapshot,
      waSessionId: res.refundedOrder.waSessionId,
      conversationId: res.refundedOrder.conversationId,
      sendKind: "auto",
      text: [
        `Refund processed for order *${res.refundedOrder.orderNumber}*.`,
        `Amount: ${formatMoney(res.refundedOrder.totalCents, res.refundedOrder.currency)}. It will reflect in your payment method shortly.`,
      ].join("\n"),
    });
  }

  return Response.json({
    ok: true,
    duplicate: !!res.duplicate,
    eventType: res.eventType ?? null,
  });
}

export async function handleCommerceRoute(
  url: URL,
  request: Request,
  env: Env,
  caller: Caller,
): Promise<Response | null> {
  if (!url.pathname.startsWith("/commerce/")) return null;

  const db = createDb(env.DB);

  if (request.method === "POST" && url.pathname === "/commerce/reservations/expire") {
    if (caller.kind !== "internal") {
      return Response.json({ ok: false, error: "Forbidden" }, { status: 403 });
    }
    const released = await expireStaleReservations(db);
    return Response.json({ ok: true, released });
  }

  let body: Record<string, unknown> = {};
  if (request.method === "POST") {
    try {
      body = (await request.json());
    } catch {
      body = {};
    }
  }

  const workspaceId =
    request.headers.get("X-Workspace-Id") ||
    (typeof body.workspaceId === "string" ? body.workspaceId : null) ||
    caller.workspaceId ||
    null;

  if (!workspaceId) {
    return Response.json({ ok: false, error: "Missing workspaceId" }, { status: 400 });
  }
  const scopeErr = assertCallerWorkspace(caller, workspaceId);
  if (scopeErr) return scopeErr;
  const wsId = workspaceId;

  // POST /commerce/orders/:id/payment-qr
  const qrMatch = url.pathname.match(/^\/commerce\/orders\/([^/]+)\/payment-qr$/);
  if (request.method === "POST" && qrMatch) {
    try {
      const orderId = decodeURIComponent(qrMatch[1]);
      const userId = typeof body.userId === "string" ? body.userId : null;
      const sendWhatsapp = body.sendWhatsapp !== false;
      const forceNew = body.forceNew === true;
      const storage = createMediaStorage(env);

      const res = await createPaymentQrForOrder(db, env, wsId, {
        orderIdOrNumber: orderId,
        forceNew,
        storage: {
          put: (key, bytes, contentType) =>
            storage.put(key, bytes, contentType ? { httpMetadata: { contentType } } : undefined),
        },
        actorType: userId ? "admin" : "agent",
        actorId: userId,
      });

      if (sendWhatsapp && res.payment.qrImageKey) {
        const caption = [
          `Here is your secure Stripe Dynamic QR code for Order *${res.order.orderNumber}*.`,
          `Amount payable: *${formatMoney(res.order.totalCents, res.order.currency)}*`,
          res.payment.paymentUrl ? `Or pay directly: ${res.payment.paymentUrl}` : null,
          `Please scan and pay to confirm your order.`,
        ]
          .filter(Boolean)
          .join("\n");
        await sendWhatsappCommerceMessage(db, env, {
          workspaceId: wsId,
          phoneOrJid: res.order.customerPhoneSnapshot,
          waSessionId: res.order.waSessionId,
          conversationId: res.order.conversationId,
          mediaKey: res.payment.qrImageKey,
          text: caption,
          sendKind: "manual",
        });
      }

      return Response.json({
        ok: true,
        paymentId: res.payment.id,
        cfOrderId: res.payment.cfOrderId,
        qrImageKey: res.payment.qrImageKey,
        paymentUrl: res.payment.paymentUrl,
      });
    } catch (err) {
      return Response.json(
        { ok: false, error: err instanceof Error ? err.message : "Failed to create QR" },
        { status: 400 },
      );
    }
  }

  // POST /commerce/orders/:id/verify-payment
  const verifyMatch = url.pathname.match(/^\/commerce\/orders\/([^/]+)\/verify-payment$/);
  if (request.method === "POST" && verifyMatch) {
    try {
      const orderId = decodeURIComponent(verifyMatch[1]);
      const userId = typeof body.userId === "string" ? body.userId : null;
      const res = await verifyOrderPaymentStatus(db, env, wsId, {
        orderIdOrNumber: orderId,
        actorId: userId,
      });

      if (res.newlyConfirmed) {
        await sendWhatsappCommerceMessage(db, env, {
          workspaceId: wsId,
          phoneOrJid: res.order.customerPhoneSnapshot,
          waSessionId: res.order.waSessionId,
          conversationId: res.order.conversationId,
          sendKind: "auto",
          text: `Payment received successfully! Your order *${res.order.orderNumber}* is confirmed. We will share your delivery tracking details when available.`,
        });
      }

      return Response.json({
        ok: true,
        paymentStatus: res.paymentStatus,
        orderStatus: res.orderStatus,
        verifiedPaid: res.verifiedPaid,
        newlyConfirmed: res.newlyConfirmed,
      });
    } catch (err) {
      return Response.json(
        { ok: false, error: err instanceof Error ? err.message : "Verification failed" },
        { status: 400 },
      );
    }
  }

  // POST /commerce/orders/:id/cancel
  const cancelMatch = url.pathname.match(/^\/commerce\/orders\/([^/]+)\/cancel$/);
  if (request.method === "POST" && cancelMatch) {
    try {
      const orderId = decodeURIComponent(cancelMatch[1]);
      const userId = typeof body.userId === "string" ? body.userId : null;
      const reason = typeof body.reason === "string" && body.reason.trim() ? body.reason.trim() : "Cancelled";
      const initiateRefund = body.initiateRefund !== false;
      const overrideManagerApproval = body.overrideManagerApproval === true;

      const res = await cancelOrderAndMaybeRefund(db, env, wsId, {
        orderIdOrNumber: orderId,
        reason,
        actorType: userId ? "admin" : "agent",
        actorId: userId,
        initiateRefund,
        overrideManagerApproval,
      });

      if (res.cancelled) {
        const msg = res.refundInitiated
          ? `Your order *${res.order.orderNumber}* has been cancelled and a refund of ${formatMoney(res.order.totalCents, res.order.currency)} has been initiated.`
          : `Your order *${res.order.orderNumber}* has been cancelled.`;
        await sendWhatsappCommerceMessage(db, env, {
          workspaceId: wsId,
          phoneOrJid: res.order.customerPhoneSnapshot,
          waSessionId: res.order.waSessionId,
          conversationId: res.order.conversationId,
          sendKind: "manual",
          text: msg,
        });
      }

      return Response.json({
        ok: true,
        cancelled: res.cancelled,
        refundInitiated: res.refundInitiated,
        requiresManagerApproval: res.requiresManagerApproval,
        message: res.message,
      });
    } catch (err) {
      return Response.json(
        { ok: false, error: err instanceof Error ? err.message : "Cancellation failed" },
        { status: 400 },
      );
    }
  }

  // POST /commerce/orders/:id/notify-tracking
  const trackMatch = url.pathname.match(/^\/commerce\/orders\/([^/]+)\/notify-tracking$/);
  if (request.method === "POST" && trackMatch) {
    const orderId = decodeURIComponent(trackMatch[1]);
    const order = await findOrder(db, wsId, orderId);
    if (!order) {
      return Response.json({ ok: false, error: "Order not found" }, { status: 404 });
    }
    const statusLabel = ORDER_STATUS_LABELS[order.status];
    const lines = [`Order update for *${order.orderNumber}*:`, `Status: *${statusLabel}*`];
    if (order.courierName) lines.push(`Courier: ${order.courierName}`);
    if (order.trackingId) lines.push(`Tracking ID: ${order.trackingId}`);
    if (order.trackingUrl) lines.push(`Track here: ${order.trackingUrl}`);
    const sent = await sendWhatsappCommerceMessage(db, env, {
      workspaceId: wsId,
      phoneOrJid: order.customerPhoneSnapshot,
      waSessionId: order.waSessionId,
      conversationId: order.conversationId,
      sendKind: "manual",
      text: lines.join("\n"),
    });
    return Response.json({ ok: sent.sent, error: sent.error ?? null });
  }

  return Response.json({ ok: false, error: "Not found" }, { status: 404 });
}
