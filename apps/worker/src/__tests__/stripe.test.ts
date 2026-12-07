import { describe, expect, it } from "vitest";
import { inflateSync } from "node:zlib";
import {
  createStripeCheckoutSession,
  createStripeRefund,
  expireStripeCheckoutSession,
  getStripeCheckoutSession,
  renderDynamicQrPngBytes,
  verifyStripeWebhookSignature,
} from "../commerce/stripe-client";

function parsePngChunks(bytes: Uint8Array) {
  const chunks: Array<{ type: string; data: Uint8Array }> = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8; // skip PNG signature
  while (offset + 12 <= bytes.byteLength) {
    const len = view.getUint32(offset, false);
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7],
    );
    const data = bytes.subarray(offset + 8, offset + 8 + len);
    chunks.push({ type, data });
    offset += 12 + len;
    if (type === "IEND") break;
  }
  return chunks;
}

async function signStripePayload(ts: number, rawBody: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const buf = await crypto.subtle.sign("HMAC", key, enc.encode(`${ts}.${rawBody}`));
  const hex = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `t=${ts},v1=${hex}`;
}

describe("stripe-client", () => {
  it("verifies valid Stripe-Signature HMAC-SHA256 headers and rejects tampered payloads or stale timestamps", async () => {
    const rawBody = JSON.stringify({
      id: "evt_1",
      type: "checkout.session.completed",
      data: { object: { id: "cs_test_1", amount_total: 70000 } },
    });
    const nowSec = 1735000000;
    const secret = "whsec_test_secret_123";
    const validSig = await signStripePayload(nowSec, rawBody, secret);

    expect(
      await verifyStripeWebhookSignature({
        rawBody,
        signatureHeader: validSig,
        secret,
        nowSeconds: nowSec + 10,
      }),
    ).toBe(true);

    expect(
      await verifyStripeWebhookSignature({
        rawBody: rawBody.replace("70000", "700000"),
        signatureHeader: validSig,
        secret,
        nowSeconds: nowSec + 10,
      }),
    ).toBe(false);

    expect(
      await verifyStripeWebhookSignature({
        rawBody,
        signatureHeader: `t=${nowSec},v1=forgedsig`,
        secret,
        nowSeconds: nowSec + 10,
      }),
    ).toBe(false);

    // Expired timestamp outside 300s tolerance window
    expect(
      await verifyStripeWebhookSignature({
        rawBody,
        signatureHeader: validSig,
        secret,
        nowSeconds: nowSec + 1000,
      }),
    ).toBe(false);
  });

  it("generates decodable PNG bytes for dynamic Stripe Checkout URLs without DOM/canvas", async () => {
    const hadDocument = "document" in globalThis;
    const savedDoc = (globalThis as any).document;
    if (hadDocument) delete (globalThis as any).document;
    try {
      const generated = await renderDynamicQrPngBytes("https://checkout.stripe.com/c/pay/cs_test_123456");
      expect(generated.length).toBeGreaterThan(200);
      // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
      expect(generated.slice(0, 8)).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      const chunks = parsePngChunks(generated);
      expect(chunks.map((c) => c.type)).toEqual(["IHDR", "IDAT", "IEND"]);
      const ihdrView = new DataView(chunks[0].data.buffer, chunks[0].data.byteOffset, chunks[0].data.byteLength);
      const width = ihdrView.getUint32(0, false);
      const height = ihdrView.getUint32(4, false);
      expect(width).toBeGreaterThanOrEqual(300);
      expect(width).toBe(height);
      const rawScanlines = inflateSync(chunks[1].data);
      expect(rawScanlines.length).toBe((1 + width) * height);
      // Top-left quiet-zone pixel is white (255), while inner modules include black (0)
      expect(rawScanlines[0]).toBe(0); // filter byte
      expect(rawScanlines[1]).toBe(255); // quiet zone
      expect(rawScanlines.includes(0x00)).toBe(true);
    } finally {
      if (hadDocument) (globalThis as any).document = savedDoc;
    }
  });

  it("formats form-encoded requests cleanly to Stripe Checkout Sessions & Refunds APIs", async () => {
    const calls: Array<{ url: string; method?: string; auth?: string; body?: string }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({
        url,
        method: init?.method,
        auth: headers.Authorization,
        body: typeof init?.body === "string" ? init.body : undefined,
      });

      if (url.endsWith("/v1/checkout/sessions")) {
        return new Response(
          JSON.stringify({
            id: "cs_test_abc",
            url: "https://checkout.stripe.com/c/pay/cs_test_abc",
            payment_status: "unpaid",
            status: "open",
            amount_total: 55000,
            currency: "inr",
          }),
          { status: 200 },
        );
      }
      if (url.includes("/v1/checkout/sessions/cs_test_abc?")) {
        return new Response(
          JSON.stringify({
            id: "cs_test_abc",
            payment_status: "paid",
            status: "complete",
            payment_intent: { id: "pi_test_99" },
            amount_total: 55000,
            currency: "inr",
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/v1/checkout/sessions/cs_test_abc/expire")) {
        return new Response(JSON.stringify({ id: "cs_test_abc", status: "expired" }), { status: 200 });
      }
      if (url.endsWith("/v1/refunds")) {
        return new Response(
          JSON.stringify({
            id: "re_test_1",
            status: "succeeded",
            amount: 55000,
            currency: "inr",
            payment_intent: "pi_test_99",
          }),
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    };

    const cfg = {
      secretKey: "sk_test_mock_key",
      env: "test" as const,
      fetchFn: mockFetch,
    };

    const beforeCallSec = Math.floor(Date.now() / 1000);
    const created = await createStripeCheckoutSession(cfg, {
      orderId: "ord_1",
      orderNumber: "PLS-ORD-0001",
      workspaceId: "ws1",
      storeName: "PLS Super Bazar",
      amountCents: 55000,
      currency: "INR",
      customerName: "Anitha",
      customerPhone: "919876543210",
      ttlMinutes: 30,
    });
    expect(created.id).toBe("cs_test_abc");
    expect(created.url).toContain("https://checkout.stripe.com/");
    expect(calls[0]?.auth).toBe("Bearer sk_test_mock_key");
    const decodedBody = decodeURIComponent(calls[0]?.body ?? "");
    expect(decodedBody).toContain("[currency]=inr");
    expect(decodedBody).toContain("[unit_amount]=55000");
    const expiresMatch = decodedBody.match(/expires_at=(\d+)/);
    expect(Number(expiresMatch?.[1] ?? 0)).toBeGreaterThanOrEqual(beforeCallSec + 1860);

    const fetched = await getStripeCheckoutSession(cfg, "cs_test_abc");
    expect(fetched.payment_status).toBe("paid");

    await expireStripeCheckoutSession(cfg, "cs_test_abc");

    const refund = await createStripeRefund(cfg, {
      paymentIntentId: "pi_test_99",
      amountCents: 55000,
      reason: "Order cancelled",
    });
    expect(refund.id).toBe("re_test_1");
    expect(refund.status).toBe("succeeded");
  });
});
