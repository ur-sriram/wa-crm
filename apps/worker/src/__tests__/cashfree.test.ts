import { describe, expect, it } from "vitest";
import {
  createCashfreeOrder,
  createCashfreeRefund,
  createCashfreeUpiQrSession,
  getCashfreeOrderPayments,
  renderUpiQrPngBytes,
  verifyCashfreeWebhookSignature,
} from "../commerce/cashfree-client";

async function signPayload(timestamp: string, rawBody: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const buf = await crypto.subtle.sign("HMAC", key, enc.encode(`${timestamp}${rawBody}`));
  let bin = "";
  for (const b of new Uint8Array(buf)) bin += String.fromCharCode(b);
  return btoa(bin);
}

describe("cashfree-client", () => {
  it("verifies valid HMAC-SHA256 webhook signatures and rejects tampered payloads or headers", async () => {
    const rawBody = JSON.stringify({
      type: "PAYMENT_SUCCESS_WEBHOOK",
      data: { order: { order_id: "CF_PLS_1", order_amount: 700 } },
    });
    const ts = "1735000000000";
    const secret = "cf_secret_test_123";
    const validSig = await signPayload(ts, rawBody, secret);

    expect(
      await verifyCashfreeWebhookSignature({
        rawBody,
        signatureHeader: validSig,
        timestampHeader: ts,
        secret,
      }),
    ).toBe(true);

    expect(
      await verifyCashfreeWebhookSignature({
        rawBody: rawBody.replace("700", "7000"),
        signatureHeader: validSig,
        timestampHeader: ts,
        secret,
      }),
    ).toBe(false);

    expect(
      await verifyCashfreeWebhookSignature({
        rawBody,
        signatureHeader: "forged-sig",
        timestampHeader: ts,
        secret,
      }),
    ).toBe(false);
  });

  it("decodes Cashfree base64 data URI and generates real PNG bytes for UPI intent strings", async () => {
    const fakeDataUri = "data:image/png;base64,iVBORw0KGgo=";
    const decoded = await renderUpiQrPngBytes(fakeDataUri);
    expect(decoded.slice(0, 4)).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));

    const generated = await renderUpiQrPngBytes("upi://pay?pa=pls@cashfree&pn=PLS&am=500.00&cu=INR");
    expect(generated.length).toBeGreaterThan(200);
    // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
    expect(generated.slice(0, 4)).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  });

  it("formats requests cleanly to Cashfree PG endpoints using configured environment", async () => {
    const calls: Array<{ url: string; method?: string; headers?: Record<string, string>; body?: string }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      calls.push({
        url,
        method: init?.method,
        headers: init?.headers as Record<string, string>,
        body: typeof init?.body === "string" ? init.body : undefined,
      });

      if (url.endsWith("/orders")) {
        return new Response(
          JSON.stringify({
            order_id: "CF_1",
            payment_session_id: "session_abc",
            order_status: "ACTIVE",
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/orders/sessions")) {
        return new Response(
          JSON.stringify({
            cf_payment_id: "998877",
            data: { payload: { qrcode: "upi://pay?pa=test@upi&am=550.00" } },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/payments")) {
        return new Response(
          JSON.stringify([{ cf_payment_id: "998877", payment_status: "SUCCESS", payment_amount: 550 }]),
          { status: 200 },
        );
      }
      if (url.endsWith("/refunds")) {
        return new Response(
          JSON.stringify({
            cf_refund_id: "112233",
            refund_id: "REF_1",
            order_id: "CF_1",
            refund_amount: 550,
            refund_status: "PENDING",
          }),
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    };

    const cfg = {
      clientId: "cid_1",
      clientSecret: "csec_1",
      env: "sandbox" as const,
      fetchFn: mockFetch,
    };

    const created = await createCashfreeOrder(cfg, {
      cfOrderId: "CF_1",
      amountCents: 55000,
      currency: "INR",
      customerId: "cust_1",
      customerName: "Anitha",
      customerPhone: "919876543210",
    });
    expect(created.payment_session_id).toBe("session_abc");

    const session = await createCashfreeUpiQrSession(cfg, { paymentSessionId: "session_abc" });
    expect(session.data?.payload?.qrcode).toContain("upi://pay");

    const attempts = await getCashfreeOrderPayments(cfg, "CF_1");
    expect(attempts[0]?.payment_status).toBe("SUCCESS");

    const refund = await createCashfreeRefund(cfg, "CF_1", {
      refundId: "REF_1",
      amountCents: 55000,
      reason: "Order cancelled",
    });
    expect(refund.refund_status).toBe("PENDING");
    expect(calls[0]?.url).toBe("https://sandbox.cashfree.com/pg/orders");
  });
});
