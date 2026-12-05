import QRCode from "qrcode";

export type CashfreeEnv = "sandbox" | "production";

export interface CashfreeConfig {
  clientId: string;
  clientSecret: string;
  webhookSecret?: string;
  env: CashfreeEnv;
  apiVersion?: string;
  fetchFn?: typeof fetch;
}

export interface CashfreeCreateOrderResult {
  cf_order_id?: string;
  order_id: string;
  payment_session_id: string;
  order_status: string;
  order_expiry_time?: string;
}

export interface CashfreeQrSessionResult {
  cf_payment_id?: string | number;
  channel?: string;
  data?: {
    url?: string | null;
    payload?: {
      qrcode?: string;
      bhim?: string;
      gpay?: string;
      phonepe?: string;
      paytm?: string;
      default?: string;
    };
  };
}

export interface CashfreePaymentAttempt {
  cf_payment_id: string | number;
  order_id?: string;
  payment_status: "SUCCESS" | "PENDING" | "FAILED" | "CANCELLED" | "USER_DROPPED" | "NOT_ATTEMPTED" | string;
  payment_amount: number;
  payment_currency?: string;
  bank_reference?: string | null;
  payment_message?: string | null;
  payment_completion_time?: string | null;
}

export interface CashfreeRefundResult {
  cf_refund_id?: string;
  refund_id: string;
  order_id: string;
  refund_amount: number;
  refund_status: "SUCCESS" | "PENDING" | "CANCELLED" | "ONHOLD" | string;
  status_description?: string;
}

function getBaseUrl(env: CashfreeEnv): string {
  return env === "production" ? "https://api.cashfree.com/pg" : "https://sandbox.cashfree.com/pg";
}

function buildAuthHeaders(cfg: CashfreeConfig): Record<string, string> {
  return {
    "Content-Type": "application/json",
    "x-api-version": cfg.apiVersion ?? "2025-01-01",
    "x-client-id": cfg.clientId,
    "x-client-secret": cfg.clientSecret,
  };
}

async function parseCashfreeResponse<T>(res: Response, action: string): Promise<T> {
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Cashfree ${action} failed (${res.status}): ${text.slice(0, 300)}`);
  }
  return (text ? JSON.parse(text) : {}) as T;
}

export async function createCashfreeOrder(
  cfg: CashfreeConfig,
  params: {
    cfOrderId: string;
    amountCents: number;
    currency: string;
    customerId: string;
    customerName: string;
    customerPhone: string;
    customerEmail?: string | null;
    orderNote?: string;
    expiryIso?: string;
  },
): Promise<CashfreeCreateOrderResult> {
  const fetchFn = cfg.fetchFn ?? fetch;
  const amountInr = Number((params.amountCents / 100).toFixed(2));
  const res = await fetchFn(`${getBaseUrl(cfg.env)}/orders`, {
    method: "POST",
    headers: buildAuthHeaders(cfg),
    body: JSON.stringify({
      order_id: params.cfOrderId,
      order_amount: amountInr,
      order_currency: params.currency.toUpperCase(),
      customer_details: {
        customer_id: params.customerId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48),
        customer_name: params.customerName.slice(0, 100),
        customer_phone: params.customerPhone.replace(/[^\d+]/g, "").slice(-10),
        ...(params.customerEmail ? { customer_email: params.customerEmail } : {}),
      },
      ...(params.orderNote ? { order_note: params.orderNote.slice(0, 200) } : {}),
      ...(params.expiryIso ? { order_expiry_time: params.expiryIso } : {}),
    }),
  });
  return parseCashfreeResponse<CashfreeCreateOrderResult>(res, "createOrder");
}

export async function createCashfreeUpiQrSession(
  cfg: CashfreeConfig,
  params: { paymentSessionId: string; expiryIso?: string },
): Promise<CashfreeQrSessionResult> {
  const fetchFn = cfg.fetchFn ?? fetch;
  const res = await fetchFn(`${getBaseUrl(cfg.env)}/orders/sessions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-version": cfg.apiVersion ?? "2025-01-01",
    },
    body: JSON.stringify({
      payment_session_id: params.paymentSessionId,
      ...(params.expiryIso ? { transaction_expiry_time: params.expiryIso } : {}),
      payment_method: {
        upi: {
          channel: "qrcode",
        },
      },
    }),
  });
  return parseCashfreeResponse<CashfreeQrSessionResult>(res, "createUpiQrSession");
}

export async function getCashfreeOrderPayments(
  cfg: CashfreeConfig,
  cfOrderId: string,
): Promise<CashfreePaymentAttempt[]> {
  const fetchFn = cfg.fetchFn ?? fetch;
  const res = await fetchFn(`${getBaseUrl(cfg.env)}/orders/${encodeURIComponent(cfOrderId)}/payments`, {
    method: "GET",
    headers: buildAuthHeaders(cfg),
  });
  return parseCashfreeResponse<CashfreePaymentAttempt[]>(res, "getOrderPayments");
}

export async function terminateCashfreeOrder(cfg: CashfreeConfig, cfOrderId: string): Promise<void> {
  const fetchFn = cfg.fetchFn ?? fetch;
  const res = await fetchFn(`${getBaseUrl(cfg.env)}/orders/${encodeURIComponent(cfOrderId)}`, {
    method: "PATCH",
    headers: buildAuthHeaders(cfg),
    body: JSON.stringify({ order_status: "TERMINATED" }),
  });
  if (!res.ok) {
    // Termination can return 400 if already expired/paid; callers ignore non-fatal termination failures.
    const txt = await res.text();
    throw new Error(`Cashfree terminateOrder failed (${res.status}): ${txt.slice(0, 200)}`);
  }
}

export async function createCashfreeRefund(
  cfg: CashfreeConfig,
  cfOrderId: string,
  params: {
    refundId: string;
    amountCents: number;
    reason: string;
    refundSpeed?: "STANDARD" | "INSTANT";
  },
): Promise<CashfreeRefundResult> {
  const fetchFn = cfg.fetchFn ?? fetch;
  const refundAmount = Number((params.amountCents / 100).toFixed(2));
  const res = await fetchFn(`${getBaseUrl(cfg.env)}/orders/${encodeURIComponent(cfOrderId)}/refunds`, {
    method: "POST",
    headers: buildAuthHeaders(cfg),
    body: JSON.stringify({
      refund_id: params.refundId,
      refund_amount: refundAmount,
      refund_note: params.reason.slice(0, 250),
      ...(params.refundSpeed ? { refund_speed: params.refundSpeed } : {}),
    }),
  });
  return parseCashfreeResponse<CashfreeRefundResult>(res, "createRefund");
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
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
 * Verifies Cashfree webhook HMAC-SHA256 signatures over `${timestamp}${rawBody}`
 * encoded as Base64, using Web Crypto so it works identically in Workers and Node.
 */
export async function verifyCashfreeWebhookSignature(params: {
  rawBody: string;
  signatureHeader: string | null | undefined;
  timestampHeader: string | null | undefined;
  secret: string | null | undefined;
}): Promise<boolean> {
  if (!params.signatureHeader || !params.timestampHeader || !params.secret) {
    return false;
  }
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(params.secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signedPayload = `${params.timestampHeader}${params.rawBody}`;
  const sigBuf = await crypto.subtle.sign("HMAC", key, encoder.encode(signedPayload));
  const computed = bytesToBase64(new Uint8Array(sigBuf));
  return timingSafeEqualStr(computed, params.signatureHeader.trim());
}

/**
 * Converts either Cashfree's `data:image/png;base64,...` QR payload or a raw
 * UPI intent URI (`upi://pay?...`) into PNG bytes suitable for B2 + WhatsApp.
 */
export async function renderUpiQrPngBytes(qrDataOrUri: string): Promise<Uint8Array> {
  const prefix = "data:image/png;base64,";
  if (qrDataOrUri.startsWith(prefix)) {
    return base64ToBytes(qrDataOrUri.slice(prefix.length));
  }
  const dataUrl = await QRCode.toDataURL(qrDataOrUri, {
    type: "image/png",
    width: 512,
    margin: 2,
  });
  if (!dataUrl.startsWith(prefix)) {
    throw new Error("Unexpected QR code image format generated.");
  }
  return base64ToBytes(dataUrl.slice(prefix.length));
}
