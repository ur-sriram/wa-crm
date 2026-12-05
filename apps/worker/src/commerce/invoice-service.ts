import { and, eq, formatMoney, invoices } from "@workspace/db";
import type { Db, InvoiceSnapshot } from "@workspace/db";
import type { ResolvedCommerceSettings } from "./catalog-service";
import { buildAuditLogStatement } from "./audit";

export interface OrderRecordForInvoice {
  id: string;
  workspaceId: string;
  orderNumber: string;
  subtotalCents: number;
  discountCents: number;
  deliveryChargeCents: number;
  taxCents: number;
  totalCents: number;
  currency: string;
  customerNameSnapshot: string;
  customerPhoneSnapshot: string;
  deliveryAddressSnapshot: string;
  deliveryStateSnapshot: string | null;
  createdAt: Date;
}

export interface OrderItemForInvoice {
  skuSnapshot: string;
  productNameSnapshot: string;
  variantNameSnapshot: string | null;
  unitPriceCents: number;
  quantity: number;
  lineTotalCents: number;
}

export function buildInvoiceSnapshot(params: {
  invoiceNumber: string;
  order: OrderRecordForInvoice;
  items: OrderItemForInvoice[];
  settings: ResolvedCommerceSettings;
  issuedAtSeconds?: number;
}): InvoiceSnapshot {
  const { invoiceNumber, order, items, settings } = params;
  return {
    invoiceNumber,
    orderNumber: order.orderNumber,
    issuedAt: params.issuedAtSeconds ?? Math.floor(Date.now() / 1000),
    storeName: settings.storeName,
    storeAddress: settings.storeAddress,
    supportPhone: settings.supportPhone,
    supportEmail: settings.supportEmail,
    customerName: order.customerNameSnapshot,
    customerPhone: order.customerPhoneSnapshot,
    deliveryAddress: order.deliveryAddressSnapshot,
    deliveryState: order.deliveryStateSnapshot,
    currency: order.currency,
    items: items.map((item) => ({
      sku: item.skuSnapshot,
      productName: item.productNameSnapshot,
      variantName: item.variantNameSnapshot,
      unitPriceCents: item.unitPriceCents,
      quantity: item.quantity,
      lineTotalCents: item.lineTotalCents,
    })),
    subtotalCents: order.subtotalCents,
    discountCents: order.discountCents,
    deliveryChargeCents: order.deliveryChargeCents,
    taxCents: order.taxCents,
    totalCents: order.totalCents,
  };
}

export async function generateAndSaveInvoice(
  db: Db,
  workspaceId: string,
  params: {
    order: OrderRecordForInvoice;
    items: OrderItemForInvoice[];
    settings: ResolvedCommerceSettings;
    actorType?: "admin" | "agent" | "system";
    actorId?: string | null;
  },
) {
  const existing = await db
    .select()
    .from(invoices)
    .where(and(eq(invoices.workspaceId, workspaceId), eq(invoices.orderId, params.order.id)))
    .get();
  if (existing) return existing;

  const suffix = params.order.orderNumber.replace(/[^A-Z0-9-]/gi, "").slice(-14);
  const invoiceNumber = `INV-${suffix}-${Math.floor(100 + Math.random() * 900)}`;
  const snapshot = buildInvoiceSnapshot({
    invoiceNumber,
    order: params.order,
    items: params.items,
    settings: params.settings,
  });

  const [inserted] = await db.batch([
    db
      .insert(invoices)
      .values({
        workspaceId,
        orderId: params.order.id,
        invoiceNumber,
        snapshotJson: snapshot,
      })
      .returning(),
    buildAuditLogStatement(db, {
      workspaceId,
      actorType: params.actorType ?? "agent",
      actorId: params.actorId ?? null,
      action: "invoice.generated",
      entityType: "invoice",
      entityId: params.order.id,
      metadata: { invoiceNumber, orderNumber: params.order.orderNumber, totalCents: params.order.totalCents },
    }),
  ]);

  return inserted[0];
}

export function formatWhatsappInvoiceText(snapshot: InvoiceSnapshot): string {
  const lines: string[] = [
    `*Invoice ${snapshot.invoiceNumber}*`,
    `Order ID: *${snapshot.orderNumber}*`,
    `Store: ${snapshot.storeName}`,
  ];
  if (snapshot.storeAddress) {
    lines.push(`Address: ${snapshot.storeAddress}`);
  }
  lines.push(
    "",
    `*Customer:* ${snapshot.customerName} (${snapshot.customerPhone})`,
    `*Delivery Address:* ${snapshot.deliveryAddress}`,
    "",
    "*Items:*",
  );

  for (const item of snapshot.items) {
    const label = item.variantName ? `${item.productName} (${item.variantName})` : item.productName;
    lines.push(
      `• [${item.sku}] ${label} × ${item.quantity} @ ${formatMoney(item.unitPriceCents, snapshot.currency)} = ${formatMoney(item.lineTotalCents, snapshot.currency)}`,
    );
  }

  lines.push("", `Subtotal: ${formatMoney(snapshot.subtotalCents, snapshot.currency)}`);
  if (snapshot.discountCents > 0) {
    lines.push(`Discount: -${formatMoney(snapshot.discountCents, snapshot.currency)}`);
  }
  lines.push(
    `Delivery Charges: ${snapshot.deliveryChargeCents === 0 ? "Free" : formatMoney(snapshot.deliveryChargeCents, snapshot.currency)}`,
  );
  if (snapshot.taxCents > 0) {
    lines.push(`Tax: ${formatMoney(snapshot.taxCents, snapshot.currency)}`);
  }
  lines.push(`*Total Payable: ${formatMoney(snapshot.totalCents, snapshot.currency)}*`);

  if (snapshot.supportPhone) {
    lines.push("", `Support: ${snapshot.supportPhone}`);
  }
  return lines.join("\n");
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function renderInvoiceHtml(snapshot: InvoiceSnapshot): string {
  const rows = snapshot.items
    .map((item) => {
      const name = item.variantName ? `${item.productName} (${item.variantName})` : item.productName;
      return `<tr>
        <td>${escapeHtml(item.sku)}</td>
        <td>${escapeHtml(name)}</td>
        <td style="text-align:right">${item.quantity}</td>
        <td style="text-align:right">${escapeHtml(formatMoney(item.unitPriceCents, snapshot.currency))}</td>
        <td style="text-align:right">${escapeHtml(formatMoney(item.lineTotalCents, snapshot.currency))}</td>
      </tr>`;
    })
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Invoice ${escapeHtml(snapshot.invoiceNumber)}</title>
<style>
  body { font-family: system-ui, sans-serif; color: #111827; margin: 24px; }
  table { width: 100%; border-collapse: collapse; margin-top: 16px; }
  th, td { border-bottom: 1px solid #e5e7eb; padding: 8px; text-align: left; font-size: 13px; }
  th { background: #f9fafb; font-weight: 600; }
  .totals { margin-top: 16px; margin-left: auto; width: 280px; font-size: 14px; }
  .totals div { display: flex; justify-content: space-between; padding: 4px 0; }
  .totals .grand { font-weight: 700; font-size: 16px; border-top: 2px solid #111827; padding-top: 8px; margin-top: 4px; }
</style>
</head>
<body>
  <h2>${escapeHtml(snapshot.storeName)}</h2>
  ${snapshot.storeAddress ? `<p>${escapeHtml(snapshot.storeAddress)}</p>` : ""}
  <p><strong>Invoice:</strong> ${escapeHtml(snapshot.invoiceNumber)} &nbsp;|&nbsp; <strong>Order:</strong> ${escapeHtml(snapshot.orderNumber)}</p>
  <p><strong>Bill / Ship To:</strong> ${escapeHtml(snapshot.customerName)} (${escapeHtml(snapshot.customerPhone)})<br/>${escapeHtml(snapshot.deliveryAddress)}</p>
  <table>
    <thead><tr><th>SKU</th><th>Product</th><th style="text-align:right">Qty</th><th style="text-align:right">Price</th><th style="text-align:right">Total</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <div class="totals">
    <div><span>Subtotal</span><span>${escapeHtml(formatMoney(snapshot.subtotalCents, snapshot.currency))}</span></div>
    ${snapshot.discountCents > 0 ? `<div><span>Discount</span><span>-${escapeHtml(formatMoney(snapshot.discountCents, snapshot.currency))}</span></div>` : ""}
    <div><span>Delivery</span><span>${escapeHtml(formatMoney(snapshot.deliveryChargeCents, snapshot.currency))}</span></div>
    ${snapshot.taxCents > 0 ? `<div><span>Tax</span><span>${escapeHtml(formatMoney(snapshot.taxCents, snapshot.currency))}</span></div>` : ""}
    <div class="grand"><span>Total</span><span>${escapeHtml(formatMoney(snapshot.totalCents, snapshot.currency))}</span></div>
  </div>
</body>
</html>`;
}
