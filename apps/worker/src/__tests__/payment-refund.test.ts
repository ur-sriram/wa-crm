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
  processCashfreeWebhook,
  verifyOrderPaymentStatus,
} from "../commerce/payment-service";

const describeIf = nodeSqlite ? describe : describe.skip;

async function signWebhook(ts: string, rawBody: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(`${ts}${rawBody}`));
  let bin = "";
  for (const b of new Uint8Array(sig)) bin += String.fromCharCode(b);
  return btoa(bin);
}

const TEST_ENV = {
  CASHFREE_CLIENT_ID: "cf_test_id",
  CASHFREE_CLIENT_SECRET: "cf_test_secret",
  CASHFREE_WEBHOOK_SECRET: "cf_wh_secret",
  CASHFREE_ENV: "sandbox",
};

describeIf("payment-service and Cashfree orchestration", () => {
  it("creates Cashfree UPI QR PNG, rejects bad webhooks & amount mismatches, and idempotently processes paid webhook", async () => {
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
        if (url.endsWith("/orders")) {
          return new Response(
            JSON.stringify({ order_id: "CF_ORD", payment_session_id: "sess_1", order_status: "ACTIVE" }),
          );
        }
        if (url.endsWith("/orders/sessions")) {
          return new Response(
            JSON.stringify({
              cf_payment_id: "556677",
              data: { payload: { qrcode: "upi://pay?pa=pls@cashfree&am=700.00&cu=INR" } },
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
      const badWh = await processCashfreeWebhook(db, TEST_ENV, {
        rawBody: JSON.stringify({ type: "PAYMENT_SUCCESS_WEBHOOK", data: { order: { order_id: qrRes.payment.cfOrderId } } }),
        signatureHeader: "bad-sig",
        timestampHeader: "1735000000",
      });
      expect(badWh.verified).toBe(false);

      // Mismatched amount webhook does NOT mark order paid
      const mismatchBody = JSON.stringify({
        type: "PAYMENT_SUCCESS_WEBHOOK",
        data: {
          order: { order_id: qrRes.payment.cfOrderId, order_amount: 1, order_currency: "INR" },
          payment: { cf_payment_id: "556677", payment_status: "SUCCESS", payment_amount: 1, payment_currency: "INR" },
        },
      });
      const ts1 = "1735000001";
      const mismatchRes = await processCashfreeWebhook(db, TEST_ENV, {
        rawBody: mismatchBody,
        signatureHeader: await signWebhook(ts1, mismatchBody, TEST_ENV.CASHFREE_WEBHOOK_SECRET),
        timestampHeader: ts1,
      });
      expect(mismatchRes.verified).toBe(true);
      expect(mismatchRes.paidOrder).toBeUndefined();

      const mismatchLogs = await db
        .select()
        .from(auditLogs)
        .where(and(eq(auditLogs.entityId, order.id), eq(auditLogs.action, "payment.amount_mismatch")))
        .all();
      expect(mismatchLogs).toHaveLength(1);

      // Valid signed PAYMENT_SUCCESS_WEBHOOK marks order paid + increments customer spend once
      const successBody = JSON.stringify({
        type: "PAYMENT_SUCCESS_WEBHOOK",
        data: {
          order: { order_id: qrRes.payment.cfOrderId, order_amount: 700, order_currency: "INR" },
          payment: {
            cf_payment_id: "556678",
            payment_status: "SUCCESS",
            payment_amount: 700,
            payment_currency: "INR",
            bank_reference: "UTR998811",
          },
        },
      });
      const ts2 = "1735000002";
      const sig2 = await signWebhook(ts2, successBody, TEST_ENV.CASHFREE_WEBHOOK_SECRET);
      const okRes = await processCashfreeWebhook(db, TEST_ENV, {
        rawBody: successBody,
        signatureHeader: sig2,
        timestampHeader: ts2,
      });
      expect(okRes.verified).toBe(true);
      expect(okRes.paidOrder?.status).toBe("paid");
      expect(okRes.paidOrder?.paymentStatus).toBe("paid");

      // Replay of same webhook is deduplicated
      const replayRes = await processCashfreeWebhook(db, TEST_ENV, {
        rawBody: successBody,
        signatureHeader: sig2,
        timestampHeader: ts2,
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

  it("handles server-side payment verification, pre-payment cancellation, and paid cancellation + Cashfree refund", async () => {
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

      let terminatedCalled = false;
      const mockFetch: typeof fetch = async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/orders") && init?.method === "POST") {
          return new Response(JSON.stringify({ payment_session_id: "sess_2", order_status: "ACTIVE" }));
        }
        if (url.endsWith("/orders/sessions")) {
          return new Response(JSON.stringify({ cf_payment_id: "777", data: { payload: { qrcode: "upi://pay?am=1000" } } }));
        }
        if (init?.method === "PATCH") {
          terminatedCalled = true;
          return new Response(JSON.stringify({ order_status: "TERMINATED" }));
        }
        if (url.endsWith("/payments")) {
          return new Response(
            JSON.stringify([
              { cf_payment_id: "888", payment_status: "SUCCESS", payment_amount: 1000, bank_reference: "UTR123" },
            ]),
          );
        }
        if (url.endsWith("/refunds")) {
          return new Response(
            JSON.stringify({
              cf_refund_id: "CF_REF_99",
              refund_id: "REF_1",
              order_id: "CF_2",
              refund_amount: 1000,
              refund_status: "PENDING",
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
      expect(terminatedCalled).toBe(true);
      expect((await db.select().from(products).where(eq(products.id, "p2")).get())?.stockQuantity).toBe(10);

      // Paid order flow with server verification + refund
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

      // Reset to processing -> auto-cancel + initiate Cashfree refund allowed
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
      expect(refundRecord?.cfRefundId).toBe("CF_REF_99");

      // Refund webhook completes refund
      const refBody = JSON.stringify({
        type: "REFUND_STATUS_WEBHOOK",
        data: {
          order: { order_id: qr.payment.cfOrderId },
          refund: { cf_refund_id: "CF_REF_99", refund_id: refundRecord!.id, refund_status: "SUCCESS", refund_amount: 1000 },
        },
      });
      const ts3 = "1735000003";
      const refWh = await processCashfreeWebhook(db, TEST_ENV, {
        rawBody: refBody,
        signatureHeader: await signWebhook(ts3, refBody, TEST_ENV.CASHFREE_WEBHOOK_SECRET),
        timestampHeader: ts3,
      });
      expect(refWh.refundedOrder?.status).toBe("refunded");
      expect((await db.select().from(orders).where(eq(orders.id, ordPaid.id)).get())?.paymentStatus).toBe("refunded");
      expect((await db.select().from(payments).where(eq(payments.id, qr.payment.id)).get())?.status).toBe("paid");
    } finally {
      raw.close();
    }
  });
});
