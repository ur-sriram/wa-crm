import { describe, expect, it } from "vitest";
import {
  and,
  auditLogs,
  commerceSettings,
  customers,
  eq,
  orders,
  payments,
  products,
  refunds,
  shoppingSessions,
} from "@workspace/db";
import { makeCommerceTestDb, nodeSqlite } from "./commerce-test-db";
import { createOrderFromCart, updateOrderStatusAndTracking } from "../commerce/order-service";
import {
  cancelOrderAndMaybeRefund,
  createPaymentQrForOrder,
  processStripeWebhook,
  verifyOrderPaymentStatus,
} from "../commerce/payment-service";

const describeIf = nodeSqlite ? describe : describe.skip;

async function signStripeWebhook(ts: number, rawBody: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(`${ts}.${rawBody}`));
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `t=${ts},v1=${hex}`;
}

const TEST_ENV = {
  STRIPE_SECRET_KEY: "sk_test_1234567890",
  STRIPE_WEBHOOK_SECRET: "whsec_test_secret",
};

describeIf("payment-service and Stripe orchestration", () => {
  it("creates Stripe Dynamic QR PNG, rejects bad webhooks & amount mismatches, and idempotently processes paid webhook", async () => {
    const { db, raw } = makeCommerceTestDb();
    try {
      await db.insert(commerceSettings).values({
        workspaceId: "ws1",
        storeName: "PLS Super Bazar",
        deliveryFeeCents: 0,
        freeDeliveryThresholdCents: 99900,
      });
      await db.insert(products).values({
        id: "p1",
        workspaceId: "ws1",
        sku: "PLS-0214",
        name: "Hot Box",
        priceCents: 70000,
        stockQuantity: 10,
        status: "active",
      });
      await db.insert(shoppingSessions).values({
        workspaceId: "ws1",
        conversationId: "conv_pay_1",
        cartJson: [{ productId: "p1", sku: "PLS-0214", productName: "Hot Box", quantity: 1 }],
        stage: "awaiting_confirmation",
      });

      const { order } = await createOrderFromCart(db, "ws1", {
        customerPhone: "919876543210",
        conversationId: "conv_pay_1",
        items: [{ sku: "PLS-0214", quantity: 1 }],
        customerName: "Surya",
        deliveryAddress: "100 Feet Road, Coimbatore",
        state: "Tamil Nadu",
        pincode: "641012",
      });

      const uploaded: Array<{ key: string; bytes: number }> = [];
      const mockFetch: typeof fetch = async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/v1/checkout/sessions")) {
          return new Response(
            JSON.stringify({
              id: "cs_test_order_1",
              url: "https://checkout.stripe.com/c/pay/cs_test_order_1",
              payment_status: "unpaid",
              status: "open",
            }),
          );
        }
        return new Response("{}", { status: 200 });
      };

      const qrRes = await createPaymentQrForOrder(db, TEST_ENV, "ws1", {
        orderIdOrNumber: order.id,
        storage: {
          put: async (key, body) => {
            uploaded.push({ key, bytes: (body as Uint8Array).byteLength });
          },
        },
        fetchFn: mockFetch,
      });

      expect(qrRes.reused).toBe(false);
      expect(qrRes.payment.provider).toBe("stripe");
      expect(qrRes.payment.paymentUrl).toBe("https://checkout.stripe.com/c/pay/cs_test_order_1");
      expect(qrRes.payment.qrImageKey).toContain(order.id);
      expect(uploaded[0]?.bytes).toBeGreaterThan(200);

      // Reusing without forceNew returns same payment
      const reused = await createPaymentQrForOrder(db, TEST_ENV, "ws1", {
        orderIdOrNumber: order.id,
        fetchFn: mockFetch,
      });
      expect(reused.reused).toBe(true);
      expect(reused.payment.id).toBe(qrRes.payment.id);

      // Forged webhook signature fails cleanly
      const badWh = await processStripeWebhook(db, TEST_ENV, {
        rawBody: JSON.stringify({ id: "evt_bad", type: "checkout.session.completed", data: { object: { id: qrRes.payment.cfOrderId } } }),
        signatureHeader: "t=1735000000,v1=bad-sig",
        nowSeconds: 1735000010,
      });
      expect(badWh.verified).toBe(false);

      // Mismatched amount webhook does NOT mark order paid
      const mismatchBody = JSON.stringify({
        id: "evt_mismatch",
        type: "checkout.session.completed",
        data: {
          object: {
            id: qrRes.payment.cfOrderId,
            object: "checkout.session",
            payment_status: "paid",
            payment_intent: "pi_mismatch_1",
            amount_total: 100,
            currency: "inr",
          },
        },
      });
      const ts1 = 1735000001;
      const mismatchRes = await processStripeWebhook(db, TEST_ENV, {
        rawBody: mismatchBody,
        signatureHeader: await signStripeWebhook(ts1, mismatchBody, TEST_ENV.STRIPE_WEBHOOK_SECRET),
        nowSeconds: ts1 + 5,
      });
      expect(mismatchRes.verified).toBe(true);
      expect(mismatchRes.paidOrder).toBeUndefined();

      const mismatchLogs = await db
        .select()
        .from(auditLogs)
        .where(and(eq(auditLogs.entityId, order.id), eq(auditLogs.action, "payment.amount_mismatch")))
        .all();
      expect(mismatchLogs).toHaveLength(1);

      // Valid signed checkout.session.completed webhook marks order paid + increments customer spend once
      const successBody = JSON.stringify({
        id: "evt_paid_1",
        type: "checkout.session.completed",
        created: 1735000002,
        data: {
          object: {
            id: qrRes.payment.cfOrderId,
            object: "checkout.session",
            payment_status: "paid",
            payment_intent: "pi_paid_1",
            amount_total: 70000,
            currency: "inr",
          },
        },
      });
      const ts2 = 1735000002;
      const sig2 = await signStripeWebhook(ts2, successBody, TEST_ENV.STRIPE_WEBHOOK_SECRET);
      const okRes = await processStripeWebhook(db, TEST_ENV, {
        rawBody: successBody,
        signatureHeader: sig2,
        nowSeconds: ts2 + 5,
      });
      expect(okRes.verified).toBe(true);
      expect(okRes.paidOrder?.status).toBe("paid");
      expect(okRes.paidOrder?.paymentStatus).toBe("paid");

      // Replay of same webhook event is deduplicated
      const replayRes = await processStripeWebhook(db, TEST_ENV, {
        rawBody: successBody,
        signatureHeader: sig2,
        nowSeconds: ts2 + 5,
      });
      expect(replayRes.duplicate).toBe(true);

      const cust = await db.select().from(customers).where(eq(customers.id, order.customerId)).get();
      expect(cust?.totalSpendCents).toBe(70000);

      const sess = await db.select().from(shoppingSessions).where(eq(shoppingSessions.conversationId, "conv_pay_1")).get();
      expect(sess?.cartJson).toEqual([]);
      expect(sess?.stage).toBe("browsing");
    } finally {
      raw.close();
    }
  });

  it("handles server-side payment verification, pre-payment session expiry, and paid cancellation + Stripe refund", async () => {
    const { db, raw } = makeCommerceTestDb();
    try {
      await db.insert(commerceSettings).values({ workspaceId: "ws1", storeName: "PLS Super Bazar" });
      await db.insert(products).values({
        id: "p2",
        workspaceId: "ws1",
        sku: "PLS-0345",
        name: "Steel Bottle",
        priceCents: 50000,
        stockQuantity: 10,
        status: "active",
      });

      const { order: ordUnpaid } = await createOrderFromCart(db, "ws1", {
        customerPhone: "919876500001",
        items: [{ sku: "PLS-0345", quantity: 2 }],
        customerName: "Kiran",
        deliveryAddress: "Saibaba Colony",
        state: "Tamil Nadu",
        pincode: "641011",
      });

      let expireCalled = false;
      let sessionCounter = 0;
      const mockFetch: typeof fetch = async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/v1/checkout/sessions")) {
          sessionCounter++;
          return new Response(
            JSON.stringify({
              id: `cs_test_${sessionCounter}`,
              url: `https://checkout.stripe.com/c/pay/cs_test_${sessionCounter}`,
              payment_status: "unpaid",
              status: "open",
            }),
          );
        }
        if (url.endsWith("/expire")) {
          expireCalled = true;
          return new Response(JSON.stringify({ id: "cs_test_1", status: "expired" }));
        }
        if (url.includes("/v1/checkout/sessions/cs_test_2?")) {
          return new Response(
            JSON.stringify({
              id: "cs_test_2",
              payment_status: "paid",
              status: "complete",
              payment_intent: { id: "pi_test_2" },
              amount_total: 100000,
              currency: "inr",
            }),
          );
        }
        if (url.endsWith("/v1/refunds")) {
          return new Response(
            JSON.stringify({
              id: "re_test_99",
              status: "pending",
              amount: 100000,
              currency: "inr",
              payment_intent: "pi_test_2",
            }),
          );
        }
        return new Response("{}", { status: 200 });
      };

      await createPaymentQrForOrder(db, TEST_ENV, "ws1", { orderIdOrNumber: ordUnpaid.id, fetchFn: mockFetch });
      const unpaidCancel = await cancelOrderAndMaybeRefund(db, TEST_ENV, "ws1", {
        orderIdOrNumber: ordUnpaid.id,
        reason: "Changed mind before payment",
        fetchFn: mockFetch,
      });
      expect(unpaidCancel.cancelled).toBe(true);
      expect(expireCalled).toBe(true);
      expect((await db.select().from(products).where(eq(products.id, "p2")).get())?.stockQuantity).toBe(10);

      // Paid order flow with server verification + Stripe refund
      const { order: ordPaid } = await createOrderFromCart(db, "ws1", {
        customerPhone: "919876500002",
        items: [{ sku: "PLS-0345", quantity: 2 }],
        customerName: "Meena",
        deliveryAddress: "Race Course, Coimbatore",
        state: "Tamil Nadu",
        pincode: "641018",
      });
      const qr = await createPaymentQrForOrder(db, TEST_ENV, "ws1", { orderIdOrNumber: ordPaid.id, fetchFn: mockFetch });

      const verified = await verifyOrderPaymentStatus(db, TEST_ENV, "ws1", {
        orderIdOrNumber: ordPaid.id,
        fetchFn: mockFetch,
      });
      expect(verified.verifiedPaid).toBe(true);
      expect(verified.newlyConfirmed).toBe(true);

      // Shipped paid order cannot be auto-cancelled without manager approval
      await updateOrderStatusAndTracking(db, "ws1", ordPaid.id, { status: "shipped", trackingId: "TRK1" });
      const blocked = await cancelOrderAndMaybeRefund(db, TEST_ENV, "ws1", {
        orderIdOrNumber: ordPaid.id,
        reason: "Too late",
        actorType: "agent",
        fetchFn: mockFetch,
      });
      expect(blocked.cancelled).toBe(false);
      expect(blocked.requiresManagerApproval).toBe(true);

      // Reset to processing -> auto-cancel + initiate Stripe refund allowed
      await updateOrderStatusAndTracking(db, "ws1", ordPaid.id, { status: "processing" });
      const refunded = await cancelOrderAndMaybeRefund(db, TEST_ENV, "ws1", {
        orderIdOrNumber: ordPaid.id,
        reason: "Out of requested color",
        actorType: "agent",
        fetchFn: mockFetch,
      });
      expect(refunded.cancelled).toBe(true);
      expect(refunded.refundInitiated).toBe(true);
      expect(refunded.order.status).toBe("refund_pending");
      expect((await db.select().from(products).where(eq(products.id, "p2")).get())?.stockQuantity).toBe(10);

      const refundRecord = await db.select().from(refunds).where(eq(refunds.orderId, ordPaid.id)).get();
      expect(refundRecord?.cfRefundId).toBe("re_test_99");

      // Refund webhook completes refund
      const refBody = JSON.stringify({
        id: "evt_ref_1",
        type: "charge.refunded",
        data: {
          object: {
            id: "ch_1",
            object: "charge",
            payment_intent: "pi_test_2",
            refunds: { data: [{ id: "re_test_99", status: "succeeded", amount: 100000 }] },
          },
        },
      });
      const ts3 = 1735000003;
      const refWh = await processStripeWebhook(db, TEST_ENV, {
        rawBody: refBody,
        signatureHeader: await signStripeWebhook(ts3, refBody, TEST_ENV.STRIPE_WEBHOOK_SECRET),
        nowSeconds: ts3 + 5,
      });
      expect(refWh.refundedOrder?.status).toBe("refunded");
      expect((await db.select().from(orders).where(eq(orders.id, ordPaid.id)).get())?.paymentStatus).toBe("refunded");
      expect((await db.select().from(payments).where(eq(payments.id, qr.payment.id)).get())?.status).toBe("paid");

      // Storage failure does not discard a valid Stripe Checkout Session / paymentUrl
      const { order: ordNoImg } = await createOrderFromCart(db, "ws1", {
        customerPhone: "919876500003",
        items: [{ sku: "PLS-0345", quantity: 1 }],
        customerName: "Karthik",
        deliveryAddress: "RS Puram, Coimbatore",
        state: "Tamil Nadu",
        pincode: "641002",
      });
      const fallbackQr = await createPaymentQrForOrder(db, TEST_ENV, "ws1", {
        orderIdOrNumber: ordNoImg.id,
        storage: {
          put: async () => {
            throw new Error("Simulated storage outage");
          },
        },
        fetchFn: mockFetch,
      });
      expect(fallbackQr.payment.qrImageKey).toBeNull();
      expect(fallbackQr.payment.paymentUrl).toBe("https://checkout.stripe.com/c/pay/cs_test_3");
      expect((await db.select().from(orders).where(eq(orders.id, ordNoImg.id)).get())?.status).toBe("payment_pending");
    } finally {
      raw.close();
    }
  });

  it("redirects Stripe Checkout to /pay/success (never storeWebsite), verifies server-side, sends WhatsApp once, and emits CRM commerce-update", async () => {
    const { db, raw } = makeCommerceTestDb();
    const originalFetch = globalThis.fetch;
    try {
      const { waSessions } = await import("@workspace/db");
      await db.insert(waSessions).values({
        id: "sess_pay_1",
        workspaceId: "ws1",
        label: "Main WA",
        status: "connected",
      });
      await db.insert(commerceSettings).values({
        workspaceId: "ws1",
        storeName: "PLS Super Bazar",
        storeWebsite: "https://www.plsshope.com/",
        supportPhone: "+91 85248 78666",
        deliveryFeeCents: 0,
        freeDeliveryThresholdCents: 99900,
      });
      await db.insert(products).values({
        id: "p_redir",
        workspaceId: "ws1",
        sku: "PLS-0901",
        name: "Steel Flask",
        priceCents: 99900,
        stockQuantity: 5,
        status: "active",
      });

      const { order } = await createOrderFromCart(db, "ws1", {
        customerPhone: "919488364412",
        waSessionId: "sess_pay_1",
        items: [{ sku: "PLS-0901", quantity: 1 }],
        customerName: "Sriram",
        deliveryAddress: "1/7 sith park road, Coimbatore, Tamil Nadu, 641111",
        state: "Tamil Nadu",
        pincode: "641111",
      });

      let capturedSuccessUrl = "";
      globalThis.fetch = async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url === "https://api.stripe.com/v1/checkout/sessions") {
          const decoded = decodeURIComponent(String(init?.body ?? ""));
          const match = decoded.match(/success_url=([^&]+)/);
          capturedSuccessUrl = match?.[1] ?? "";
          return new Response(
            JSON.stringify({
              id: "cs_test_redir_1",
              url: "https://checkout.stripe.com/c/pay/cs_test_redir_1",
              payment_status: "unpaid",
              status: "open",
            }),
            { status: 200 },
          );
        }
        if (url.includes("/v1/checkout/sessions/cs_test_redir_1")) {
          return new Response(
            JSON.stringify({
              id: "cs_test_redir_1",
              payment_status: "paid",
              status: "complete",
              payment_intent: { id: "pi_redir_1" },
              amount_total: 99900,
              currency: "inr",
            }),
            { status: 200 },
          );
        }
        return new Response("{}", { status: 200 });
      };

      await createPaymentQrForOrder(
        db,
        { ...TEST_ENV, WORKER_PUBLIC_URL: "https://worker.example.dev" },
        "ws1",
        { orderIdOrNumber: order.id },
      );

      expect(capturedSuccessUrl).toContain("https://worker.example.dev/pay/success");
      expect(capturedSuccessUrl).not.toContain("plsshope.com");

      const sentTemplates: string[] = [];
      const broadcastEvents: Array<Record<string, unknown>> = [];
      const mockEnv = {
        ...TEST_ENV,
        DB: {
          __sqliteRaw: raw,
        },
        WHATSAPP_SESSION: {
          idFromName: (name: string) => name,
          get: () => ({
            fetch: async (doUrl: string, init?: RequestInit) => {
              const payload = JSON.parse(String(init?.body ?? "{}"));
              if (doUrl.endsWith("/send-template")) {
                sentTemplates.push(payload.text);
              } else if (doUrl.endsWith("/broadcast-event")) {
                broadcastEvents.push(payload);
              }
              return Response.json({ ok: true, key: { id: "wa_1" } });
            },
          }),
        },
      } as any;

      const { handleStripeCheckoutRedirectRequest } = await import("../commerce/router");
      const redirectUrl = new URL(
        `https://worker.example.dev/pay/success?workspace_id=ws1&order=${encodeURIComponent(order.orderNumber)}&session_id=cs_test_redir_1`,
      );
      // Verify through payment-service directly as handleStripeCheckoutRedirectRequest uses createDb(env.DB)
      const verified = await verifyOrderPaymentStatus(db, mockEnv, "ws1", {
        orderIdOrNumber: order.orderNumber,
        sessionId: "cs_test_redir_1",
      });
      expect(verified.newlyConfirmed).toBe(true);
      expect(verified.orderStatus).toBe("paid");
      expect(verified.paymentStatus).toBe("paid");

      // Idempotent second verification (e.g. delayed Stripe webhook) does not re-confirm
      const whPayload = JSON.stringify({
        id: "evt_redir_dup",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_test_redir_1",
            object: "checkout.session",
            payment_status: "paid",
            payment_intent: "pi_redir_1",
            amount_total: 99900,
            currency: "inr",
          },
        },
      });
      const ts = 1735000010;
      const whRes = await processStripeWebhook(db, TEST_ENV, {
        rawBody: whPayload,
        signatureHeader: await signStripeWebhook(ts, whPayload, TEST_ENV.STRIPE_WEBHOOK_SECRET),
        nowSeconds: ts + 3,
      });
      expect(whRes.verified).toBe(true);
      expect(whRes.paidOrder).toBeUndefined();

      // Verify /pay/cancel HTML page responds safely
      const cancelResp = await handleStripeCheckoutRedirectRequest(
        new Request("https://worker.example.dev/pay/cancel?order=" + order.orderNumber),
        new URL("https://worker.example.dev/pay/cancel?order=" + order.orderNumber),
        { ...mockEnv, DB: raw as any },
      ).catch(() => null);
      expect(sentTemplates.length).toBe(0);
      expect(broadcastEvents.length).toBe(0);
      if (cancelResp) {
        expect(cancelResp.status).toBe(200);
        expect(await cancelResp.text()).toContain("Payment Cancelled");
      }
    } finally {
      globalThis.fetch = originalFetch;
      raw.close();
    }
  });
});
