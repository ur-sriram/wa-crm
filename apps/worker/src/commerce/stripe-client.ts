import { create as createQrMatrix } from "qrcode/lib/core/qrcode";

export type StripeEnv = "test" | "live";

export interface StripeConfig {
  secretKey: string;
  webhookSecret?: string;
  env: StripeEnv;
  successUrl?: string;
  cancelUrl?: string;
  fetchFn?: typeof fetch;
}

export interface StripeCheckoutSessionResult {
  id: string;
  url?: string | null;
  payment_intent?: string | { id: string } | null;
  payment_status?: "paid" | "unpaid" | "no_payment_required" | string;
  status?: "open" | "complete" | "expired" | string;
  amount_total?: number | null;
  currency?: string | null;
  expires_at?: number;
  metadata?: Record<string, string>;
}

export interface StripeRefundResult {
  id: string;
  status: "succeeded" | "pending" | "failed" | "canceled" | "requires_action" | string;
  amount: number;
  currency: string;
  payment_intent?: string | null;
}

const STRIPE_API_BASE = "https://api.stripe.com/v1";

function appendFormParams(params: URLSearchParams, prefix: string, value: unknown): void {
  if (value === undefined || value === null) return;
  if (Array.isArray(value)) {
    value.forEach((item, idx) => appendFormParams(params, `${prefix}[${idx}]`, item));
    return;
  }
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      appendFormParams(params, `${prefix}[${k}]`, v);
    }
    return;
  }
  params.append(prefix, String(value));
}

function toFormBody(payload: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(payload)) {
    appendFormParams(params, k, v);
  }
  return params.toString();
}

async function parseStripeResponse<T>(res: Response, action: string): Promise<T> {
  const text = await res.text();
  if (!res.ok) {
    let msg = text.slice(0, 300);
    try {
      const parsed = JSON.parse(text);
      if (parsed?.error?.message) msg = parsed.error.message;
    } catch {}
    throw new Error(`Stripe ${action} failed (${res.status}): ${msg}`);
  }
  return (text ? JSON.parse(text) : {}) as T;
}

export async function createStripeCheckoutSession(
  cfg: StripeConfig,
  params: {
    orderId: string;
    orderNumber: string;
    workspaceId: string;
    storeName: string;
    amountCents: number;
    currency: string;
    customerPhone: string;
    customerName: string;
    ttlMinutes: number;
    successUrl?: string;
    cancelUrl?: string;
  },
): Promise<StripeCheckoutSessionResult> {
  const fetchFn = cfg.fetchFn ?? fetch;
  // Stripe requires Checkout Session expires_at to be at least 30 minutes (1800s) from now.
  // Include a 60s buffer over 1800s so sub-second rounding or network latency never dips below 30m.
  const clampedSeconds = Math.max(30 * 60 + 60, Math.min(24 * 60 * 60, Math.round(params.ttlMinutes * 60)));
  const expiresAtSec = Math.ceil(Date.now() / 1000) + clampedSeconds;
  const baseRedirect = "https://checkout.stripe.com";
  const successUrl =
    params.successUrl ||
    cfg.successUrl ||
    `${baseRedirect}/pay-success?order=${encodeURIComponent(params.orderNumber)}`;
  const cancelUrl =
    params.cancelUrl ||
    cfg.cancelUrl ||
    `${baseRedirect}/pay-cancel?order=${encodeURIComponent(params.orderNumber)}`;

  const formBody = toFormBody({
    mode: "payment",
    success_url: successUrl,
    cancel_url: cancelUrl,
    expires_at: expiresAtSec,
    client_reference_id: params.orderId,
    "line_items[0][price_data][currency]": params.currency.toLowerCase(),
    "line_items[0][price_data][unit_amount]": Math.max(1, Math.round(params.amountCents)),
    "line_items[0][price_data][product_data][name]": `Order ${params.orderNumber} — ${params.storeName}`.slice(0, 120),
    "line_items[0][quantity]": 1,
    metadata: {
      workspaceId: params.workspaceId,
      orderId: params.orderId,
      orderNumber: params.orderNumber,
      customerName: params.customerName.slice(0, 100),
      customerPhone: params.customerPhone.slice(0, 40),
    },
    payment_intent_data: {
      metadata: {
        workspaceId: params.workspaceId,
        orderId: params.orderId,
        orderNumber: params.orderNumber,
      },
    },
  });

  const res = await fetchFn(`${STRIPE_API_BASE}/checkout/sessions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.secretKey}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "Idempotency-Key": `checkout_${params.orderId}_${Math.floor(Date.now() / 60_000)}`,
    },
    body: formBody,
  });
  return parseStripeResponse<StripeCheckoutSessionResult>(res, "createCheckoutSession");
}

export async function getStripeCheckoutSession(
  cfg: StripeConfig,
  sessionId: string,
): Promise<StripeCheckoutSessionResult> {
  const fetchFn = cfg.fetchFn ?? fetch;
  const res = await fetchFn(
    `${STRIPE_API_BASE}/checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=payment_intent`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${cfg.secretKey}`,
      },
    },
  );
  return parseStripeResponse<StripeCheckoutSessionResult>(res, "getCheckoutSession");
}

export async function expireStripeCheckoutSession(cfg: StripeConfig, sessionId: string): Promise<void> {
  const fetchFn = cfg.fetchFn ?? fetch;
  const res = await fetchFn(`${STRIPE_API_BASE}/checkout/sessions/${encodeURIComponent(sessionId)}/expire`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.secretKey}`,
    },
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Stripe expireCheckoutSession failed (${res.status}): ${txt.slice(0, 200)}`);
  }
}

export async function createStripeRefund(
  cfg: StripeConfig,
  params: {
    paymentIntentId: string;
    amountCents: number;
    reason: string;
    orderId?: string;
    orderNumber?: string;
  },
): Promise<StripeRefundResult> {
  const fetchFn = cfg.fetchFn ?? fetch;
  const formBody = toFormBody({
    payment_intent: params.paymentIntentId,
    amount: Math.max(1, Math.round(params.amountCents)),
    reason: "requested_by_customer",
    metadata: {
      customerReason: params.reason.slice(0, 400),
      ...(params.orderId ? { orderId: params.orderId } : {}),
      ...(params.orderNumber ? { orderNumber: params.orderNumber } : {}),
    },
  });

  const res = await fetchFn(`${STRIPE_API_BASE}/refunds`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.secretKey}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: formBody,
  });
  return parseStripeResponse<StripeRefundResult>(res, "createRefund");
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = CRC32_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.byteLength);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.byteLength, false);
  for (let i = 0; i < 4; i++) {
    chunk[4 + i] = type.charCodeAt(i);
  }
  chunk.set(data, 8);
  view.setUint32(8 + data.byteLength, crc32(chunk.subarray(4, 8 + data.byteLength)), false);
  return chunk;
}

async function deflateZlib(raw: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream("deflate");
  const writer = cs.writable.getWriter();
  await writer.write(raw);
  await writer.close();
  const buf = await new Response(cs.readable).arrayBuffer();
  return new Uint8Array(buf);
}

async function encodeGrayscalePng(width: number, height: number, scanlines: Uint8Array): Promise<Uint8Array> {
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // color type: grayscale
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const compressed = await deflateZlib(scanlines);
  const chunks = [
    PNG_SIGNATURE,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", compressed),
    makePngChunk("IEND", new Uint8Array(0)),
  ];
  const totalLen = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/**
 * Generates PNG bytes for a dynamic Stripe Checkout URL QR code (or decodes a
 * base64 PNG data URI) using pure JS + Web CompressionStream (Workers-native, no DOM/canvas).
 */
export async function renderDynamicQrPngBytes(payload: string): Promise<Uint8Array> {
  const trimmed = payload.trim();
  if (trimmed.startsWith("data:image/") && trimmed.includes("base64,")) {
    const b64 = trimmed.slice(trimmed.indexOf("base64,") + 7);
    return base64ToBytes(b64);
  }
  const qr = createQrMatrix(trimmed, { errorCorrectionLevel: "M" });
  const moduleCount = qr.modules.size;
  const margin = 2;
  const totalModules = moduleCount + margin * 2;
  const scale = Math.max(4, Math.floor(480 / totalModules));
  const width = totalModules * scale;
  const height = width;
  const rowStride = 1 + width;
  const scanlines = new Uint8Array(rowStride * height);
  scanlines.fill(0xff);

  for (let y = 0; y < height; y++) {
    const rowStart = y * rowStride;
    scanlines[rowStart] = 0; // PNG filter type: None
    const modY = Math.floor(y / scale) - margin;
    if (modY < 0 || modY >= moduleCount) continue;
    for (let modX = 0; modX < moduleCount; modX++) {
      if (!qr.modules.get(modY, modX)) continue;
      const pxStart = rowStart + 1 + (modX + margin) * scale;
      scanlines.fill(0x00, pxStart, pxStart + scale);
    }
  }

  return encodeGrayscalePng(width, height, scanlines);
}

function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Verifies Stripe's `Stripe-Signature: t=<unix>,v1=<hex>` header using Web Crypto HMAC-SHA256.
 */
export async function verifyStripeWebhookSignature(params: {
  rawBody: string;
  signatureHeader: string | null;
  secret: string | undefined;
  toleranceSeconds?: number;
  nowSeconds?: number;
}): Promise<boolean> {
  if (!params.secret || !params.signatureHeader) return false;

  const parts = params.signatureHeader.split(",").map((p) => p.trim());
  let timestamp = "";
  const v1Sigs: string[] = [];
  for (const part of parts) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key === "t") timestamp = val;
    else if (key === "v1" && val) v1Sigs.push(val.toLowerCase());
  }

  if (!timestamp || v1Sigs.length === 0) return false;
  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum)) return false;

  const tolerance = params.toleranceSeconds ?? 300;
  if (tolerance > 0) {
    const nowSec = params.nowSeconds ?? Math.floor(Date.now() / 1000);
    if (Math.abs(nowSec - tsNum) > tolerance) return false;
  }

  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(params.secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, enc.encode(`${timestamp}.${params.rawBody}`));
  const expectedHex = [...new Uint8Array(sigBuf)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  return v1Sigs.some((sig) => timingSafeEqualStr(sig, expectedHex));
}
