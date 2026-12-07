import { createDb, formatMoney, ORDER_STATUS_LABELS, DELIVERY_STATUS_LABELS } from "@workspace/db";
import type { OrderStatus } from "@workspace/db";
import type { Env } from "../index";
import { createMediaStorage } from "../lib/media-storage";
import { assertCallerWorkspace } from "../security";
import type { Caller } from "../security";
import { getCommerceSettings } from "./catalog-service";
import { expireStaleReservations, findOrder } from "./order-service";
import {
  cancelOrderAndMaybeRefund,
  createPaymentQrForOrder,
  processStripeWebhook,
  verifyOrderPaymentStatus,
} from "./payment-service";
import { createDelhiveryShipmentForOrder, syncDelhiveryTrackingForOrder } from "./shipment-service";
import { emitWorkspaceCommerceUpdate, sendWhatsappCommerceMessage } from "./whatsapp-notify";

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderPaymentResultPage(params: {
  title: string;
  heading: string;
  subtitle: string;
  badgeText: string;
  badgeTone: "success" | "pending" | "cancel";
  storeName: string;
  orderNumber?: string;
  amountText?: string;
  whatsappHref?: string | null;
  refreshHref?: string | null;
}): Response {
  const accent =
    params.badgeTone === "success" ? "#16a34a" : params.badgeTone === "pending" ? "#d97706" : "#64748b";
  const badgeBg =
    params.badgeTone === "success" ? "#dcfce7" : params.badgeTone === "pending" ? "#fef3c7" : "#f1f5f9";
  const icon = params.badgeTone === "success" ? "✓" : params.badgeTone === "pending" ? "⏳" : "✕";

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(params.title)}</title>
  <style>
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px;background:#f8fafc;color:#0f172a;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
    .card{width:100%;max-width:440px;background:#fff;border:1px solid #e2e8f0;border-radius:18px;padding:28px;box-shadow:0 12px 32px rgba(15,23,42,.08);text-align:center}
    .icon{width:56px;height:56px;border-radius:999px;margin:0 auto 14px;display:flex;align-items:center;justify-content:center;font-size:26px;font-weight:700;background:${badgeBg};color:${accent}}
    .badge{display:inline-block;padding:4px 12px;border-radius:999px;font-size:12px;font-weight:600;background:${badgeBg};color:${accent};margin-bottom:12px}
    h1{margin:0 0 8px;font-size:22px;line-height:1.25}
    p{margin:0 0 18px;font-size:14px;line-height:1.5;color:#475569}
    .details{background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:12px 16px;margin-bottom:20px;text-align:left;font-size:13px}
    .row{display:flex;justify-content:space-between;gap:12px;padding:6px 0;border-bottom:1px solid #e2e8f0}
    .row:last-child{border-bottom:none}
    .lbl{color:#64748b}
    .val{font-weight:600;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
    .btn{display:inline-block;width:100%;box-sizing:border-box;padding:12px 16px;border-radius:10px;background:#16a34a;color:#fff;font-weight:600;font-size:14px;text-decoration:none}
    .btn.secondary{margin-top:10px;background:#fff;color:#0f172a;border:1px solid #cbd5e1}
    .foot{margin-top:14px;font-size:12px;color:#64748b}
  </style>
</head>
<body>
  <main class="card">
    <div class="icon">${icon}</div>
    <div class="badge">${escapeHtml(params.badgeText)}</div>
    <h1>${escapeHtml(params.heading)}</h1>
    <p>${escapeHtml(params.subtitle)}</p>
    ${
      params.orderNumber || params.amountText
        ? `<div class="details">
            <div class="row"><span class="lbl">Store</span><span class="val">${escapeHtml(params.storeName)}</span></div>
            ${params.orderNumber ? `<div class="row"><span class="lbl">Order</span><span class="val">${escapeHtml(params.orderNumber)}</span></div>` : ""}
            ${params.amountText ? `<div class="row"><span class="lbl">Amount</span><span class="val">${escapeHtml(params.amountText)}</span></div>` : ""}
          </div>`
        : ""
    }
    ${
      params.whatsappHref
        ? `<a class="btn" href="${escapeHtml(params.whatsappHref)}">Return to WhatsApp Chat</a>`
        : ""
    }
    ${
      params.refreshHref
        ? `<a class="btn secondary" href="${escapeHtml(params.refreshHref)}">Refresh Payment Status</a>`
        : ""
    }
    <div class="foot">You can safely close this browser window and continue in WhatsApp.</div>
  </main>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
    },
  });
}

export async function handleStripeCheckoutRedirectRequest(
  _request: Request,
  url: URL,
  env: Env,
): Promise<Response> {
  const db = createDb(env.DB);
  const workspaceId = url.searchParams.get("workspace_id")?.trim() || "";
  const orderParam = url.searchParams.get("order")?.trim() || "";
  const sessionId = url.searchParams.get("session_id")?.trim() || "";

  let storeName = "Order Payment";
  let whatsappHref: string | null = null;
  if (workspaceId) {
    try {
      const settings = await getCommerceSettings(db, workspaceId);
      storeName = settings.storeName;
      const phoneDigits = settings.supportPhone?.replace(/\D/g, "") ?? "";
      if (phoneDigits.length >= 10) {
        whatsappHref = `https://wa.me/${phoneDigits}`;
      }
    } catch {
      // Fallback safely if workspaceId query param was missing or malformed.
    }
  }

  if (url.pathname === "/pay/cancel") {
    return renderPaymentResultPage({
      title: `Payment Cancelled — ${storeName}`,
      heading: "Payment Cancelled",
      subtitle:
        "No payment was charged. Reply on WhatsApp anytime to get a fresh Stripe QR code or checkout link.",
      badgeText: "Cancelled",
      badgeTone: "cancel",
      storeName,
      orderNumber: orderParam || undefined,
      whatsappHref,
    });
  }

  if (!workspaceId || !orderParam || !sessionId) {
    return renderPaymentResultPage({
      title: `Payment Status — ${storeName}`,
      heading: "Payment Completed",
      subtitle: "Your confirmation will arrive on WhatsApp shortly.",
      badgeText: "Received",
      badgeTone: "pending",
      storeName,
      orderNumber: orderParam || undefined,
      whatsappHref,
    });
  }

  try {
    const res = await verifyOrderPaymentStatus(db, env, workspaceId, {
      orderIdOrNumber: orderParam,
      sessionId,
    });

    if (res.verifiedPaid) {
      if (res.newlyConfirmed) {
        await Promise.all([
          sendWhatsappCommerceMessage(db, env, {
            workspaceId: res.order.workspaceId,
            phoneOrJid: res.order.customerPhoneSnapshot,
            waSessionId: res.order.waSessionId,
            conversationId: res.order.conversationId,
            sendKind: "auto",
            text: [
              `Payment received successfully!`,
              `Your order *${res.order.orderNumber}* (${formatMoney(res.order.totalCents, res.order.currency)}) is confirmed.`,
              `We will share your delivery tracking details as soon as your order is dispatched.`,
            ].join("\n"),
          }),
          emitWorkspaceCommerceUpdate(db, env, res.order.workspaceId, {
            orderId: res.order.id,
            action: "payment.paid",
            waSessionId: res.order.waSessionId,
            conversationId: res.order.conversationId,
          }),
        ]);
      }

      return renderPaymentResultPage({
        title: `Payment Confirmed — ${storeName}`,
        heading: "Payment Successful!",
        subtitle:
          "Your order is confirmed and your receipt has been sent to your WhatsApp chat.",
        badgeText: "Paid & Confirmed",
        badgeTone: "success",
        storeName,
        orderNumber: res.order.orderNumber,
        amountText: formatMoney(res.order.totalCents, res.order.currency),
        whatsappHref,
      });
    }

    return renderPaymentResultPage({
      title: `Verifying Payment — ${storeName}`,
      heading: "Confirming Your Payment…",
      subtitle:
        "Stripe has not finalized this transaction yet. Tap refresh in a moment or check WhatsApp for your receipt.",
      badgeText: "Pending",
      badgeTone: "pending",
      storeName,
      orderNumber: res.order.orderNumber,
      amountText: formatMoney(res.order.totalCents, res.order.currency),
      whatsappHref,
      refreshHref: url.toString(),
    });
  } catch {
    return renderPaymentResultPage({
      title: `Payment Verification — ${storeName}`,
      heading: "Payment Received",
      subtitle:
        "Please return to WhatsApp — reply \"verify payment\" anytime if your receipt hasn't arrived within a minute.",
      badgeText: "Checking Status",
      badgeTone: "pending",
      storeName,
      orderNumber: orderParam || undefined,
      whatsappHref,
    });
  }
}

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
    await Promise.all([
      sendWhatsappCommerceMessage(db, env, {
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
      }),
      emitWorkspaceCommerceUpdate(db, env, res.paidOrder.workspaceId, {
        orderId: res.paidOrder.id,
        action: "payment.paid",
        waSessionId: res.paidOrder.waSessionId,
        conversationId: res.paidOrder.conversationId,
      }),
    ]);
  } else if (res.refundedOrder) {
    await Promise.all([
      sendWhatsappCommerceMessage(db, env, {
        workspaceId: res.refundedOrder.workspaceId,
        phoneOrJid: res.refundedOrder.customerPhoneSnapshot,
        waSessionId: res.refundedOrder.waSessionId,
        conversationId: res.refundedOrder.conversationId,
        sendKind: "auto",
        text: [
          `Refund processed for order *${res.refundedOrder.orderNumber}*.`,
          `Amount: ${formatMoney(res.refundedOrder.totalCents, res.refundedOrder.currency)}. It will reflect in your payment method shortly.`,
        ].join("\n"),
      }),
      emitWorkspaceCommerceUpdate(db, env, res.refundedOrder.workspaceId, {
        orderId: res.refundedOrder.id,
        action: "payment.refunded",
        waSessionId: res.refundedOrder.waSessionId,
        conversationId: res.refundedOrder.conversationId,
      }),
    ]);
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
        publicOrigin: url.origin,
        storage: {
          put: (key, bytes, contentType) =>
            storage.put(key, bytes, contentType ? { httpMetadata: { contentType } } : undefined),
        },
        actorType: userId ? "admin" : "agent",
        actorId: userId,
      });

      await emitWorkspaceCommerceUpdate(db, env, wsId, {
        orderId: res.order.id,
        action: "payment.qr_created",
        waSessionId: res.order.waSessionId,
        conversationId: res.order.conversationId,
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
          text: [
            `Payment received successfully!`,
            `Your order *${res.order.orderNumber}* (${formatMoney(res.order.totalCents, res.order.currency)}) is confirmed.`,
            `We will share your delivery tracking details as soon as your order is dispatched.`,
          ].join("\n"),
        });
      }

      if (res.verifiedPaid) {
        await emitWorkspaceCommerceUpdate(db, env, wsId, {
          orderId: res.order.id,
          action: "payment.verified",
          waSessionId: res.order.waSessionId,
          conversationId: res.order.conversationId,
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
        await Promise.all([
          sendWhatsappCommerceMessage(db, env, {
            workspaceId: wsId,
            phoneOrJid: res.order.customerPhoneSnapshot,
            waSessionId: res.order.waSessionId,
            conversationId: res.order.conversationId,
            sendKind: "manual",
            text: msg,
          }),
          emitWorkspaceCommerceUpdate(db, env, wsId, {
            orderId: res.order.id,
            action: "order.cancelled",
            waSessionId: res.order.waSessionId,
            conversationId: res.order.conversationId,
          }),
        ]);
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
    const [sent] = await Promise.all([
      sendWhatsappCommerceMessage(db, env, {
        workspaceId: wsId,
        phoneOrJid: order.customerPhoneSnapshot,
        waSessionId: order.waSessionId,
        conversationId: order.conversationId,
        sendKind: "manual",
        text: lines.join("\n"),
      }),
      emitWorkspaceCommerceUpdate(db, env, wsId, {
        orderId: order.id,
        action: "order.tracking_updated",
        waSessionId: order.waSessionId,
        conversationId: order.conversationId,
      }),
    ]);
    return Response.json({ ok: sent.sent, error: sent.error ?? null });
  }

  // POST /commerce/orders/:id/delhivery/create
  const delCreateMatch = url.pathname.match(/^\/commerce\/orders\/([^/]+)\/delhivery\/create$/);
  if (request.method === "POST" && delCreateMatch) {
    try {
      const orderId = decodeURIComponent(delCreateMatch[1]);
      const userId = typeof body.userId === "string" ? body.userId : null;
      const sendWhatsapp = body.sendWhatsapp !== false;
      const forceNew = body.forceNew === true;
      const pickupLocationOverride =
        typeof body.pickupLocation === "string" && body.pickupLocation.trim()
          ? body.pickupLocation.trim()
          : undefined;

      const res = await createDelhiveryShipmentForOrder(db, env, wsId, {
        orderIdOrNumber: orderId,
        forceNew,
        pickupLocationOverride,
        actorType: userId ? "admin" : "agent",
        actorId: userId,
      });

      let whatsappNotified = false;
      if (sendWhatsapp && (!res.reused || body.sendWhatsapp === true)) {
        const sent = await sendWhatsappCommerceMessage(db, env, {
          workspaceId: wsId,
          phoneOrJid: res.order.customerPhoneSnapshot,
          waSessionId: res.order.waSessionId,
          conversationId: res.order.conversationId,
          sendKind: "manual",
          text: [
            `Your order *${res.order.orderNumber}* is packed and assigned to *${res.courierName}*!`,
            `Tracking ID (AWB): *${res.waybill}*`,
            `Track your delivery live: ${res.trackingUrl}`,
          ].join("\n"),
        });
        whatsappNotified = sent.sent;
      }

      await emitWorkspaceCommerceUpdate(db, env, wsId, {
        orderId: res.order.id,
        action: "order.delhivery_created",
        waSessionId: res.order.waSessionId,
        conversationId: res.order.conversationId,
      });

      return Response.json({
        ok: true,
        waybill: res.waybill,
        trackingUrl: res.trackingUrl,
        courierName: res.courierName,
        status: res.order.status,
        deliveryStatus: res.order.deliveryStatus,
        reused: res.reused,
        simulated: res.simulated,
        serviceability: res.serviceability ?? null,
        whatsappNotified,
      });
    } catch (err) {
      return Response.json(
        { ok: false, error: err instanceof Error ? err.message : "Failed to generate Delhivery tracking" },
        { status: 400 },
      );
    }
  }

  // POST /commerce/orders/:id/delhivery/sync
  const delSyncMatch = url.pathname.match(/^\/commerce\/orders\/([^/]+)\/delhivery\/sync$/);
  if (request.method === "POST" && delSyncMatch) {
    try {
      const orderId = decodeURIComponent(delSyncMatch[1]);
      const userId = typeof body.userId === "string" ? body.userId : null;
      const sendWhatsapp = body.sendWhatsapp === true;
      const advanceTestStage = body.advanceTestStage === true;

      const res = await syncDelhiveryTrackingForOrder(db, env, wsId, {
        orderIdOrNumber: orderId,
        advanceTestStage,
        actorType: userId ? "admin" : "agent",
        actorId: userId,
      });

      let whatsappNotified = false;
      if (sendWhatsapp && res.changed) {
        const deliveryLabel = DELIVERY_STATUS_LABELS[res.order.deliveryStatus];
        const sent = await sendWhatsappCommerceMessage(db, env, {
          workspaceId: wsId,
          phoneOrJid: res.order.customerPhoneSnapshot,
          waSessionId: res.order.waSessionId,
          conversationId: res.order.conversationId,
          sendKind: "manual",
          text: [
            `Delivery update for order *${res.order.orderNumber}*:`,
            `Status: *${deliveryLabel}* (${res.tracking.statusText})`,
            res.tracking.location ? `Location: ${res.tracking.location}` : null,
            `Tracking ID: ${res.tracking.waybill}`,
            `Track here: ${res.tracking.trackingUrl}`,
          ]
            .filter(Boolean)
            .join("\n"),
        });
        whatsappNotified = sent.sent;
      }

      await emitWorkspaceCommerceUpdate(db, env, wsId, {
        orderId: res.order.id,
        action: "order.delhivery_synced",
        waSessionId: res.order.waSessionId,
        conversationId: res.order.conversationId,
      });

      return Response.json({
        ok: true,
        status: res.order.status,
        deliveryStatus: res.order.deliveryStatus,
        tracking: res.tracking,
        changed: res.changed,
        whatsappNotified,
      });
    } catch (err) {
      return Response.json(
        { ok: false, error: err instanceof Error ? err.message : "Failed to sync Delhivery tracking" },
        { status: 400 },
      );
    }
  }

  return Response.json({ ok: false, error: "Not found" }, { status: 404 });
}
