/**
 * Pure commerce helpers shared between apps/web and apps/worker:
 * - Integer money formatting (paise/cents -> INR/currency display)
 * - Deterministic backend order amount calculation (never delegated to an LLM)
 * - SKU / Catalogue ID token parsing (e.g. "PLS-0214", "PLS-0345 x2")
 * - Order status & cancellation eligibility rules
 */

export const ORDER_STATUSES = [
  "pending_confirmation",
  "awaiting_payment",
  "payment_pending",
  "paid",
  "processing",
  "packed",
  "shipped",
  "out_for_delivery",
  "delivered",
  "cancelled",
  "refund_pending",
  "refunded",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PAYMENT_STATUSES = [
  "unpaid",
  "pending",
  "paid",
  "failed",
  "expired",
  "refund_pending",
  "refunded",
  "partially_refunded",
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const DELIVERY_STATUSES = [
  "not_dispatched",
  "packed",
  "shipped",
  "out_for_delivery",
  "delivered",
  "returned",
] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  pending_confirmation: "Pending Confirmation",
  awaiting_payment: "Awaiting Payment",
  payment_pending: "Payment Pending",
  paid: "Paid",
  processing: "Processing",
  packed: "Packed",
  shipped: "Shipped",
  out_for_delivery: "Out for Delivery",
  delivered: "Delivered",
  cancelled: "Cancelled",
  refund_pending: "Refund Pending",
  refunded: "Refunded",
};

export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  unpaid: "Unpaid",
  pending: "Payment Pending",
  paid: "Paid",
  failed: "Failed",
  expired: "Expired",
  refund_pending: "Refund Pending",
  refunded: "Refunded",
  partially_refunded: "Partially Refunded",
};

export const DELIVERY_STATUS_LABELS: Record<DeliveryStatus, string> = {
  not_dispatched: "Not Dispatched",
  packed: "Packed",
  shipped: "Shipped",
  out_for_delivery: "Out for Delivery",
  delivered: "Delivered",
  returned: "Returned",
};

export function formatMoney(amountCents: number, currency = "INR"): string {
  const safe = Number.isFinite(amountCents) ? amountCents : 0;
  const amount = safe / 100;
  if (currency.toUpperCase() === "INR") {
    const formatted = amount.toLocaleString("en-IN", {
      minimumFractionDigits: safe % 100 === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    });
    return `₹${formatted}`;
  }
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: currency.toUpperCase(),
  }).format(amount);
}

export interface OrderLineInput {
  unitPriceCents: number;
  quantity: number;
}

export interface OrderCalculationRules {
  taxRateBps: number;
  deliveryFeeCents: number;
  freeDeliveryThresholdCents: number;
  freeDeliveryStates?: string[];
  deliveryState?: string | null;
  discountCents?: number;
}

export interface OrderCalculationResult {
  subtotalCents: number;
  discountCents: number;
  deliveryChargeCents: number;
  taxCents: number;
  totalCents: number;
}

/**
 * Computes deterministic order totals strictly in integer paise/cents.
 * Matches PLS Super Bazar's published shipping rule: free shipping when
 * freeDeliveryThresholdCents is met (and delivery state matches configured
 * freeDeliveryStates if specified).
 */
export function calculateOrderAmounts(
  items: OrderLineInput[],
  rules: OrderCalculationRules,
): OrderCalculationResult {
  let subtotalCents = 0;
  for (const item of items) {
    const qty = Math.max(0, Math.floor(item.quantity));
    const unit = Math.max(0, Math.round(item.unitPriceCents));
    subtotalCents += unit * qty;
  }

  const discountCents = Math.min(subtotalCents, Math.max(0, Math.round(rules.discountCents ?? 0)));
  const discountedSubtotal = subtotalCents - discountCents;

  let deliveryChargeCents = Math.max(0, Math.round(rules.deliveryFeeCents));
  const threshold = Math.max(0, Math.round(rules.freeDeliveryThresholdCents));
  const allowedStates = (rules.freeDeliveryStates ?? [])
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const stateNorm = rules.deliveryState?.trim().toLowerCase() ?? "";
  const stateEligible =
    allowedStates.length === 0 || (stateNorm.length > 0 && allowedStates.includes(stateNorm));

  if (discountedSubtotal === 0 || (threshold > 0 && discountedSubtotal >= threshold && stateEligible)) {
    deliveryChargeCents = 0;
  }

  const taxBps = Math.max(0, Math.round(rules.taxRateBps));
  const taxCents = Math.round((discountedSubtotal * taxBps) / 10_000);
  const totalCents = discountedSubtotal + deliveryChargeCents + taxCents;

  return {
    subtotalCents,
    discountCents,
    deliveryChargeCents,
    taxCents,
    totalCents,
  };
}

export interface ParsedSkuToken {
  sku: string;
  quantity: number;
}

/**
 * Extracts explicit product/catalogue IDs or SKUs (e.g. `PLS-0214`, `PMG28`,
 * `PLS-UTL-0044`) with optional inline quantity like `PLS-0214 x2` or `2 x PLS-0214`.
 */
export function parseSkuTokens(input: string, prefix = "PLS"): ParsedSkuToken[] {
  const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Match catalogue codes (PLS-0214), compound merchant SKUs (PLS-UTL-0044),
  // or alphanumeric upper-case merchant SKUs containing digits (e.g. PMG28, DS084796).
  const skuPattern = new RegExp(
    `(?:(\\d+)\\s*[x*]\\s*)?\\b(${escapedPrefix}-\\d{3,6}|${escapedPrefix}-[A-Z0-9-]{2,16}|[A-Z]{2,6}[0-9]{2,8})\\b(?:\\s*[x*]\\s*(\\d+))?`,
    "gi",
  );
  const bySku = new Map<string, number>();
  let match: RegExpExecArray | null;
  while ((match = skuPattern.exec(input)) !== null) {
    const rawSku = match[2].toUpperCase();
    const qtyRaw: string | undefined = match[1] || match[3];
    const qty = qtyRaw ? Math.min(999, Math.max(1, parseInt(qtyRaw, 10))) : 1;
    bySku.set(rawSku, (bySku.get(rawSku) ?? 0) + qty);
  }
  return [...bySku.entries()].map(([sku, quantity]) => ({ sku, quantity }));
}

/**
 * Strips conversational filler from a customer's product question so a raw
 * message like "do u have hotbox" becomes the useful search term "hotbox".
 * Explicit SKUs (PLS-0214, PMG28) are preserved verbatim.
 */
const PRODUCT_QUERY_STOPWORDS = new Set([
  "a", "an", "and", "any", "are", "about", "available", "availability", "buy",
  "can", "cost", "do", "does", "for", "get", "have", "has", "hello", "hey",
  "hi", "how", "i", "im", "in", "is", "it", "looking", "me", "much", "need",
  "of", "ok", "okay", "or", "please", "price", "prices", "rate", "show",
  "some", "something", "stock", "tell", "the", "there", "this", "to", "u",
  "want", "was", "what", "with", "you", "your",
]);

export function normalizeProductQuery(input: string): string {
  const tokens = input
    .toLowerCase()
    .split(/[^a-z0-9-]+/)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2 && !PRODUCT_QUERY_STOPWORDS.has(token));
  return tokens.slice(0, 5).join(" ");
}

/**
 * Cheap deterministic signal that a message is asking about products/catalogue
 * rather than a greeting or confirmation. Used as a safety net when the model
 * does not emit a tool call for a product question.
 */
export function hasProductIntent(input: string): boolean {
  const message = input.toLowerCase();
  if (/\b(?:pls-\d{3,6}|[a-z]{2,6}\d{2,8})\b/i.test(message)) return true;
  return /\b(?:have|has|buy|price|prices|cost|rate|stock|available|product|products|item|items|catalogue|catalog|sku|show|suggest|recommend|looking|want|need)\b/.test(
    message,
  );
}

export type CancellationEligibility =
  | { allowed: true; requiresRefund: boolean; requiresManagerApproval: false }
  | { allowed: false; requiresRefund: boolean; requiresManagerApproval: boolean; reason: string };

const DEFAULT_PRE_DISPATCH_ALLOWED = new Set<string>([
  "pending_confirmation",
  "awaiting_payment",
  "payment_pending",
  "paid",
  "processing",
]);

export function evaluateCancellationEligibility(
  orderStatus: string,
  paymentStatus: string,
  allowedStages?: string[] | null,
): CancellationEligibility {
  if (orderStatus === "cancelled" || orderStatus === "refunded" || orderStatus === "refund_pending") {
    return {
      allowed: false,
      requiresRefund: false,
      requiresManagerApproval: false,
      reason: `Order is already in "${orderStatus}" status.`,
    };
  }
  if (orderStatus === "delivered") {
    return {
      allowed: false,
      requiresRefund: paymentStatus === "paid",
      requiresManagerApproval: true,
      reason: "Delivered orders cannot be cancelled directly; please raise a return/replacement request with customer care.",
    };
  }

  const paid = paymentStatus === "paid";
  if (!paid) {
    return { allowed: true, requiresRefund: false, requiresManagerApproval: false };
  }

  const allowed = new Set(
    allowedStages && allowedStages.length > 0 ? allowedStages : [...DEFAULT_PRE_DISPATCH_ALLOWED],
  );
  if (allowed.has(orderStatus)) {
    return { allowed: true, requiresRefund: true, requiresManagerApproval: false };
  }

  return {
    allowed: false,
    requiresRefund: true,
    requiresManagerApproval: true,
    reason: `Order is already "${orderStatus}" and requires manager approval to cancel.`,
  };
}

export function classifyStockStatus(params: {
  status: string;
  stockQuantity: number;
  lowStockThreshold: number;
}): "in_stock" | "low_stock" | "out_of_stock" | "inactive" {
  if (params.status !== "active") {
    return params.status === "unavailable" ? "out_of_stock" : "inactive";
  }
  if (params.stockQuantity <= 0) return "out_of_stock";
  if (params.stockQuantity <= Math.max(0, params.lowStockThreshold)) return "low_stock";
  return "in_stock";
}
