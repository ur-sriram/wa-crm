import { sqliteTable, text, integer, index, uniqueIndex } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import { workspaces } from "./tenancy";
import { waSessions } from "./sessions";

export interface ShoppingCartItem {
  productId: string;
  variantId?: string | null;
  sku: string;
  productName: string;
  variantName?: string | null;
  quantity: number;
}

export interface InvoiceSnapshot {
  invoiceNumber: string;
  orderNumber: string;
  issuedAt: number;
  storeName: string;
  storeAddress?: string | null;
  supportPhone?: string | null;
  supportEmail?: string | null;
  customerName: string;
  customerPhone: string;
  deliveryAddress: string;
  deliveryState?: string | null;
  currency: string;
  items: Array<{
    sku: string;
    productName: string;
    variantName?: string | null;
    unitPriceCents: number;
    quantity: number;
    lineTotalCents: number;
  }>;
  subtotalCents: number;
  discountCents: number;
  deliveryChargeCents: number;
  taxCents: number;
  totalCents: number;
}

export const commerceSettings = sqliteTable("commerce_settings", {
  workspaceId: text("workspace_id")
    .primaryKey()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  storeName: text("store_name").notNull().default("PLS Super Bazar"),
  storeAddress: text("store_address"),
  supportPhone: text("support_phone"),
  supportEmail: text("support_email"),
  storeWebsite: text("store_website"),
  skuPrefix: text("sku_prefix").notNull().default("PLS"),
  orderPrefix: text("order_prefix").notNull().default("PLS-ORD"),
  currency: text("currency").notNull().default("INR"),
  countryCode: text("country_code").notNull().default("91"),
  taxRateBps: integer("tax_rate_bps").notNull().default(0),
  deliveryFeeCents: integer("delivery_fee_cents").notNull().default(0),
  freeDeliveryThresholdCents: integer("free_delivery_threshold_cents").notNull().default(99900),
  freeDeliveryStatesJson: text("free_delivery_states_json", { mode: "json" })
    .$type<string[]>()
    .notNull()
    .default(sql`'["Tamil Nadu"]'`),
  catalogueMediaKey: text("catalogue_media_key"),
  catalogueTextIntro: text("catalogue_text_intro"),
  reservationTtlMinutes: integer("reservation_ttl_minutes").notNull().default(30),
  autoCancelAllowedStagesJson: text("auto_cancel_allowed_stages_json", { mode: "json" })
    .$type<string[]>()
    .notNull()
    .default(sql`'["pending_confirmation","awaiting_payment","payment_pending","paid","processing"]'`),
  shoppingMode: text("shopping_mode", { enum: ["hybrid", "conversational", "catalogue"] })
    .notNull()
    .default("hybrid"),
  upiEnabled: integer("upi_enabled", { mode: "boolean" }).notNull().default(true),
  paymentGateway: text("payment_gateway", { enum: ["stripe", "cashfree"] })
    .notNull()
    .default("stripe"),
  stripeEnv: text("stripe_env", { enum: ["test", "live"] })
    .notNull()
    .default("test"),
  cashfreeEnv: text("cashfree_env", { enum: ["sandbox", "production"] })
    .notNull()
    .default("sandbox"),
  delhiveryEnabled: integer("delhivery_enabled", { mode: "boolean" }).notNull().default(true),
  delhiveryMode: text("delhivery_mode", { enum: ["test", "live"] })
    .notNull()
    .default("test"),
  delhiveryPickupLocation: text("delhivery_pickup_location"),
  defaultWaSessionId: text("default_wa_session_id").references(() => waSessions.id, { onDelete: "set null" }),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
});

export const customers = sqliteTable(
  "customers",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    phoneNumber: text("phone_number").notNull(),
    name: text("name"),
    deliveryContactPhone: text("delivery_contact_phone"),
    deliveryAddress: text("delivery_address"),
    city: text("city"),
    state: text("state"),
    pincode: text("pincode"),
    landmark: text("landmark"),
    preferences: text("preferences", { mode: "json" }).$type<Record<string, string>>(),
    totalOrders: integer("total_orders").notNull().default(0),
    totalSpendCents: integer("total_spend_cents").notNull().default(0),
    lastOrderAt: integer("last_order_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
  },
  (t) => [
    uniqueIndex("customers_workspace_phone_idx").on(t.workspaceId, t.phoneNumber),
    index("customers_workspace_created_idx").on(t.workspaceId, sql`created_at DESC`, sql`id DESC`),
    index("customers_workspace_last_order_idx").on(
      t.workspaceId,
      sql`(CASE WHEN last_order_at IS NULL THEN 0 ELSE last_order_at END) DESC`,
      sql`id DESC`,
    ),
  ],
);

export const products = sqliteTable(
  "products",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    sku: text("sku").notNull(),
    name: text("name").notNull(),
    division: text("division"),
    category: text("category"),
    collectionsJson: text("collections_json", { mode: "json" }).$type<string[]>(),
    brand: text("brand"),
    description: text("description"),
    priceCents: integer("price_cents").notNull().default(0),
    originalPriceCents: integer("original_price_cents"),
    stockQuantity: integer("stock_quantity").notNull().default(0),
    lowStockThreshold: integer("low_stock_threshold").notNull().default(5),
    imageKey: text("image_key"),
    imageUrl: text("image_url"),
    productUrl: text("product_url"),
    status: text("status", { enum: ["active", "inactive", "unavailable", "archived"] })
      .notNull()
      .default("active"),
    hasVariants: integer("has_variants", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
  },
  (t) => [
    uniqueIndex("products_workspace_sku_idx").on(t.workspaceId, t.sku),
    index("products_workspace_keyset_idx").on(t.workspaceId, t.status, sql`created_at DESC`, sql`id DESC`),
    index("products_workspace_category_idx").on(t.workspaceId, t.category),
    index("products_workspace_brand_idx").on(t.workspaceId, t.brand),
    index("products_workspace_low_stock_idx")
      .on(t.workspaceId, t.stockQuantity, t.id)
      .where(sql`status = 'active'`),
  ],
);

export const productVariants = sqliteTable(
  "product_variants",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    productId: text("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
    sku: text("sku").notNull(),
    name: text("name").notNull(),
    attributesJson: text("attributes_json", { mode: "json" }).$type<Record<string, string>>(),
    priceCents: integer("price_cents").notNull().default(0),
    originalPriceCents: integer("original_price_cents"),
    stockQuantity: integer("stock_quantity").notNull().default(0),
    lowStockThreshold: integer("low_stock_threshold").notNull().default(5),
    imageKey: text("image_key"),
    imageUrl: text("image_url"),
    status: text("status", { enum: ["active", "inactive", "unavailable", "archived"] })
      .notNull()
      .default("active"),
    position: integer("position").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
  },
  (t) => [
    uniqueIndex("product_variants_workspace_sku_idx").on(t.workspaceId, t.sku),
    index("product_variants_product_idx").on(t.productId, t.position),
    index("product_variants_workspace_low_stock_idx")
      .on(t.workspaceId, t.stockQuantity, t.id)
      .where(sql`status = 'active'`),
  ],
);

export const inventoryMovements = sqliteTable(
  "inventory_movements",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    productId: text("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
    variantId: text("variant_id").references(() => productVariants.id, { onDelete: "set null" }),
    orderId: text("order_id"),
    actorUserId: text("actor_user_id"),
    type: text("type", {
      enum: ["restock", "adjustment", "reserve", "deduct", "release", "refund_restock"],
    }).notNull(),
    quantityDelta: integer("quantity_delta").notNull(),
    balanceAfter: integer("balance_after").notNull(),
    reason: text("reason"),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
  },
  (t) => [
    index("inventory_movements_workspace_keyset_idx").on(t.workspaceId, sql`created_at DESC`, sql`id DESC`),
    index("inventory_movements_product_idx").on(t.productId, sql`created_at DESC`),
    index("inventory_movements_order_idx").on(t.orderId),
  ],
);

export const shoppingSessions = sqliteTable(
  "shopping_sessions",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    conversationId: text("conversation_id").notNull(),
    contactId: text("contact_id"),
    customerId: text("customer_id").references(() => customers.id, { onDelete: "set null" }),
    cartJson: text("cart_json", { mode: "json" }).$type<ShoppingCartItem[]>().notNull().default(sql`'[]'`),
    stage: text("stage", {
      enum: ["browsing", "collecting_customer", "awaiting_confirmation", "awaiting_payment"],
    })
      .notNull()
      .default("browsing"),
    pendingSummaryHash: text("pending_summary_hash"),
    activeOrderId: text("active_order_id"),
    awaitingField: text("awaiting_field"),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
    expiresAt: integer("expires_at", { mode: "timestamp" }),
  },
  (t) => [uniqueIndex("shopping_sessions_workspace_conv_idx").on(t.workspaceId, t.conversationId)],
);

export const orders = sqliteTable(
  "orders",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    orderNumber: text("order_number").notNull(),
    customerId: text("customer_id").notNull().references(() => customers.id, { onDelete: "restrict" }),
    conversationId: text("conversation_id"),
    waSessionId: text("wa_session_id"),
    status: text("status", {
      enum: [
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
      ],
    })
      .notNull()
      .default("awaiting_payment"),
    paymentStatus: text("payment_status", {
      enum: [
        "unpaid",
        "pending",
        "paid",
        "failed",
        "expired",
        "refund_pending",
        "refunded",
        "partially_refunded",
      ],
    })
      .notNull()
      .default("unpaid"),
    deliveryStatus: text("delivery_status", {
      enum: ["not_dispatched", "packed", "shipped", "out_for_delivery", "delivered", "returned"],
    })
      .notNull()
      .default("not_dispatched"),
    subtotalCents: integer("subtotal_cents").notNull().default(0),
    discountCents: integer("discount_cents").notNull().default(0),
    deliveryChargeCents: integer("delivery_charge_cents").notNull().default(0),
    taxCents: integer("tax_cents").notNull().default(0),
    totalCents: integer("total_cents").notNull().default(0),
    currency: text("currency").notNull().default("INR"),
    customerNameSnapshot: text("customer_name_snapshot").notNull(),
    customerPhoneSnapshot: text("customer_phone_snapshot").notNull(),
    deliveryAddressSnapshot: text("delivery_address_snapshot").notNull(),
    deliveryStateSnapshot: text("delivery_state_snapshot"),
    notes: text("notes"),
    idempotencyKey: text("idempotency_key"),
    trackingId: text("tracking_id"),
    trackingUrl: text("tracking_url"),
    courierName: text("courier_name"),
    dispatchedAt: integer("dispatched_at", { mode: "timestamp" }),
    deliveredAt: integer("delivered_at", { mode: "timestamp" }),
    reservationExpiresAt: integer("reservation_expires_at", { mode: "timestamp" }),
    stockReleasedAt: integer("stock_released_at", { mode: "timestamp" }),
    cancelledAt: integer("cancelled_at", { mode: "timestamp" }),
    cancelReason: text("cancel_reason"),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
  },
  (t) => [
    uniqueIndex("orders_workspace_number_idx").on(t.workspaceId, t.orderNumber),
    uniqueIndex("orders_workspace_idempotency_idx").on(t.workspaceId, t.idempotencyKey),
    index("orders_workspace_keyset_idx").on(t.workspaceId, sql`created_at DESC`, sql`id DESC`),
    index("orders_customer_idx").on(t.customerId, sql`created_at DESC`, sql`id DESC`),
    index("orders_status_idx").on(t.workspaceId, t.status, sql`created_at DESC`),
    index("orders_reservation_expiry_idx")
      .on(t.reservationExpiresAt)
      .where(
        sql`reservation_expires_at IS NOT NULL AND stock_released_at IS NULL AND payment_status IN ('unpaid', 'pending', 'failed', 'expired')`,
      ),
  ],
);

export const orderItems = sqliteTable(
  "order_items",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    orderId: text("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
    productId: text("product_id").references(() => products.id, { onDelete: "set null" }),
    variantId: text("variant_id").references(() => productVariants.id, { onDelete: "set null" }),
    skuSnapshot: text("sku_snapshot").notNull(),
    productNameSnapshot: text("product_name_snapshot").notNull(),
    variantNameSnapshot: text("variant_name_snapshot"),
    unitPriceCents: integer("unit_price_cents").notNull(),
    quantity: integer("quantity").notNull(),
    lineTotalCents: integer("line_total_cents").notNull(),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
  },
  (t) => [
    index("order_items_order_idx").on(t.orderId),
    index("order_items_product_idx").on(t.productId),
  ],
);

export const invoices = sqliteTable(
  "invoices",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    orderId: text("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
    invoiceNumber: text("invoice_number").notNull(),
    snapshotJson: text("snapshot_json", { mode: "json" }).$type<InvoiceSnapshot>().notNull(),
    mediaKey: text("media_key"),
    issuedAt: integer("issued_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
  },
  (t) => [
    uniqueIndex("invoices_order_idx").on(t.orderId),
    uniqueIndex("invoices_workspace_number_idx").on(t.workspaceId, t.invoiceNumber),
  ],
);

export const payments = sqliteTable(
  "payments",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    orderId: text("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
    provider: text("provider").notNull().default("stripe"),
    cfOrderId: text("cf_order_id").notNull(),
    cfInternalOrderId: text("cf_internal_order_id"),
    paymentSessionId: text("payment_session_id"),
    cfPaymentId: text("cf_payment_id"),
    bankReference: text("bank_reference"),
    amountCents: integer("amount_cents").notNull(),
    currency: text("currency").notNull().default("INR"),
    method: text("method", { enum: ["upi_qr", "upi_link"] }).notNull().default("upi_qr"),
    qrCodePayload: text("qr_code_payload"),
    qrImageKey: text("qr_image_key"),
    paymentUrl: text("payment_url"),
    status: text("status", { enum: ["created", "pending", "paid", "failed", "expired", "cancelled"] })
      .notNull()
      .default("created"),
    failureReason: text("failure_reason"),
    expiresAt: integer("expires_at", { mode: "timestamp" }),
    paidAt: integer("paid_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
  },
  (t) => [
    uniqueIndex("payments_cf_order_idx").on(t.cfOrderId),
    index("payments_order_idx").on(t.orderId, sql`created_at DESC`),
    index("payments_workspace_status_idx").on(t.workspaceId, t.status, sql`created_at DESC`),
  ],
);

export const refunds = sqliteTable(
  "refunds",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    orderId: text("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
    paymentId: text("payment_id").notNull().references(() => payments.id, { onDelete: "cascade" }),
    cfRefundId: text("cf_refund_id").notNull(),
    amountCents: integer("amount_cents").notNull(),
    reason: text("reason").notNull(),
    status: text("status", { enum: ["pending", "processed", "failed", "rejected"] })
      .notNull()
      .default("pending"),
    initiatedByUserId: text("initiated_by_user_id"),
    initiatedByAgent: integer("initiated_by_agent", { mode: "boolean" }).notNull().default(false),
    providerResponseJson: text("provider_response_json"),
    processedAt: integer("processed_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
  },
  (t) => [
    uniqueIndex("refunds_workspace_cf_refund_idx").on(t.workspaceId, t.cfRefundId),
    index("refunds_order_idx").on(t.orderId, sql`created_at DESC`),
    index("refunds_payment_idx").on(t.paymentId),
  ],
);

export const paymentWebhookEvents = sqliteTable(
  "payment_webhook_events",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    provider: text("provider").notNull(),
    eventId: text("event_id").notNull(),
    eventType: text("event_type").notNull(),
    cfOrderId: text("cf_order_id"),
    signatureVerified: integer("signature_verified", { mode: "boolean" }).notNull().default(false),
    payloadJson: text("payload_json").notNull(),
    processedAt: integer("processed_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
  },
  (t) => [uniqueIndex("payment_webhook_events_provider_event_idx").on(t.provider, t.eventId)],
);

export const knowledgeEntries = sqliteTable(
  "knowledge_entries",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    category: text("category", {
      enum: [
        "business_intro",
        "store_address",
        "business_timings",
        "delivery_policy",
        "return_policy",
        "cancellation_policy",
        "refund_policy",
        "payment_methods",
        "warranty",
        "faq",
        "other",
      ],
    }).notNull(),
    title: text("title").notNull(),
    content: text("content").notNull(),
    docId: text("doc_id").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
  },
  (t) => [
    index("knowledge_entries_workspace_cat_idx").on(t.workspaceId, t.category, t.sortOrder),
    uniqueIndex("knowledge_entries_doc_idx").on(t.workspaceId, t.docId),
  ],
);

export const auditLogs = sqliteTable(
  "audit_logs",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    actorType: text("actor_type", { enum: ["admin", "agent", "webhook", "system"] }).notNull(),
    actorId: text("actor_id"),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    metadataJson: text("metadata_json"),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
  },
  (t) => [
    index("audit_logs_workspace_keyset_idx").on(t.workspaceId, sql`created_at DESC`, sql`id DESC`),
    index("audit_logs_entity_idx").on(t.entityType, t.entityId),
  ],
);
