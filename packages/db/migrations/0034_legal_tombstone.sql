CREATE TABLE `audit_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`actor_type` text NOT NULL,
	`actor_id` text,
	`action` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text,
	`metadata_json` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `audit_logs_workspace_keyset_idx` ON `audit_logs` (`workspace_id`,created_at DESC,id DESC);--> statement-breakpoint
CREATE INDEX `audit_logs_entity_idx` ON `audit_logs` (`entity_type`,`entity_id`);--> statement-breakpoint
CREATE TABLE `commerce_settings` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`store_name` text DEFAULT 'PLS Super Bazar' NOT NULL,
	`store_address` text,
	`support_phone` text,
	`support_email` text,
	`store_website` text,
	`sku_prefix` text DEFAULT 'PLS' NOT NULL,
	`order_prefix` text DEFAULT 'PLS-ORD' NOT NULL,
	`currency` text DEFAULT 'INR' NOT NULL,
	`country_code` text DEFAULT '91' NOT NULL,
	`tax_rate_bps` integer DEFAULT 0 NOT NULL,
	`delivery_fee_cents` integer DEFAULT 0 NOT NULL,
	`free_delivery_threshold_cents` integer DEFAULT 99900 NOT NULL,
	`free_delivery_states_json` text DEFAULT '["Tamil Nadu"]' NOT NULL,
	`catalogue_media_key` text,
	`catalogue_text_intro` text,
	`reservation_ttl_minutes` integer DEFAULT 30 NOT NULL,
	`auto_cancel_allowed_stages_json` text DEFAULT '["pending_confirmation","awaiting_payment","payment_pending","paid","processing"]' NOT NULL,
	`shopping_mode` text DEFAULT 'hybrid' NOT NULL,
	`upi_enabled` integer DEFAULT true NOT NULL,
	`cashfree_env` text DEFAULT 'sandbox' NOT NULL,
	`default_wa_session_id` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`default_wa_session_id`) REFERENCES `wa_sessions`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `customers` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`phone_number` text NOT NULL,
	`name` text,
	`delivery_contact_phone` text,
	`delivery_address` text,
	`city` text,
	`state` text,
	`pincode` text,
	`landmark` text,
	`preferences` text,
	`total_orders` integer DEFAULT 0 NOT NULL,
	`total_spend_cents` integer DEFAULT 0 NOT NULL,
	`last_order_at` integer,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `customers_workspace_phone_idx` ON `customers` (`workspace_id`,`phone_number`);--> statement-breakpoint
CREATE INDEX `customers_workspace_created_idx` ON `customers` (`workspace_id`,created_at DESC,id DESC);--> statement-breakpoint
CREATE INDEX `customers_workspace_last_order_idx` ON `customers` (`workspace_id`,(CASE WHEN last_order_at IS NULL THEN 0 ELSE last_order_at END) DESC,id DESC);--> statement-breakpoint
CREATE TABLE `inventory_movements` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`product_id` text NOT NULL,
	`variant_id` text,
	`order_id` text,
	`actor_user_id` text,
	`type` text NOT NULL,
	`quantity_delta` integer NOT NULL,
	`balance_after` integer NOT NULL,
	`reason` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`variant_id`) REFERENCES `product_variants`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `inventory_movements_workspace_keyset_idx` ON `inventory_movements` (`workspace_id`,created_at DESC,id DESC);--> statement-breakpoint
CREATE INDEX `inventory_movements_product_idx` ON `inventory_movements` (`product_id`,created_at DESC);--> statement-breakpoint
CREATE INDEX `inventory_movements_order_idx` ON `inventory_movements` (`order_id`);--> statement-breakpoint
CREATE TABLE `invoices` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`order_id` text NOT NULL,
	`invoice_number` text NOT NULL,
	`snapshot_json` text NOT NULL,
	`media_key` text,
	`issued_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `invoices_order_idx` ON `invoices` (`order_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `invoices_workspace_number_idx` ON `invoices` (`workspace_id`,`invoice_number`);--> statement-breakpoint
CREATE TABLE `knowledge_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`category` text NOT NULL,
	`title` text NOT NULL,
	`content` text NOT NULL,
	`doc_id` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `knowledge_entries_workspace_cat_idx` ON `knowledge_entries` (`workspace_id`,`category`,`sort_order`);--> statement-breakpoint
CREATE UNIQUE INDEX `knowledge_entries_doc_idx` ON `knowledge_entries` (`workspace_id`,`doc_id`);--> statement-breakpoint
CREATE TABLE `order_items` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`order_id` text NOT NULL,
	`product_id` text,
	`variant_id` text,
	`sku_snapshot` text NOT NULL,
	`product_name_snapshot` text NOT NULL,
	`variant_name_snapshot` text,
	`unit_price_cents` integer NOT NULL,
	`quantity` integer NOT NULL,
	`line_total_cents` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`variant_id`) REFERENCES `product_variants`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `order_items_order_idx` ON `order_items` (`order_id`);--> statement-breakpoint
CREATE INDEX `order_items_product_idx` ON `order_items` (`product_id`);--> statement-breakpoint
CREATE TABLE `orders` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`order_number` text NOT NULL,
	`customer_id` text NOT NULL,
	`conversation_id` text,
	`wa_session_id` text,
	`status` text DEFAULT 'awaiting_payment' NOT NULL,
	`payment_status` text DEFAULT 'unpaid' NOT NULL,
	`delivery_status` text DEFAULT 'not_dispatched' NOT NULL,
	`subtotal_cents` integer DEFAULT 0 NOT NULL,
	`discount_cents` integer DEFAULT 0 NOT NULL,
	`delivery_charge_cents` integer DEFAULT 0 NOT NULL,
	`tax_cents` integer DEFAULT 0 NOT NULL,
	`total_cents` integer DEFAULT 0 NOT NULL,
	`currency` text DEFAULT 'INR' NOT NULL,
	`customer_name_snapshot` text NOT NULL,
	`customer_phone_snapshot` text NOT NULL,
	`delivery_address_snapshot` text NOT NULL,
	`delivery_state_snapshot` text,
	`notes` text,
	`idempotency_key` text,
	`tracking_id` text,
	`tracking_url` text,
	`courier_name` text,
	`dispatched_at` integer,
	`delivered_at` integer,
	`reservation_expires_at` integer,
	`stock_released_at` integer,
	`cancelled_at` integer,
	`cancel_reason` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `orders_workspace_number_idx` ON `orders` (`workspace_id`,`order_number`);--> statement-breakpoint
CREATE UNIQUE INDEX `orders_workspace_idempotency_idx` ON `orders` (`workspace_id`,`idempotency_key`);--> statement-breakpoint
CREATE INDEX `orders_workspace_keyset_idx` ON `orders` (`workspace_id`,created_at DESC,id DESC);--> statement-breakpoint
CREATE INDEX `orders_customer_idx` ON `orders` (`customer_id`,created_at DESC,id DESC);--> statement-breakpoint
CREATE INDEX `orders_status_idx` ON `orders` (`workspace_id`,`status`,created_at DESC);--> statement-breakpoint
CREATE INDEX `orders_reservation_expiry_idx` ON `orders` (`reservation_expires_at`) WHERE reservation_expires_at IS NOT NULL AND stock_released_at IS NULL AND payment_status IN ('unpaid', 'pending', 'failed', 'expired');--> statement-breakpoint
CREATE TABLE `payment_webhook_events` (
	`id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`event_id` text NOT NULL,
	`event_type` text NOT NULL,
	`cf_order_id` text,
	`signature_verified` integer DEFAULT false NOT NULL,
	`payload_json` text NOT NULL,
	`processed_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `payment_webhook_events_provider_event_idx` ON `payment_webhook_events` (`provider`,`event_id`);--> statement-breakpoint
CREATE TABLE `payments` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`order_id` text NOT NULL,
	`provider` text DEFAULT 'cashfree' NOT NULL,
	`cf_order_id` text NOT NULL,
	`cf_internal_order_id` text,
	`payment_session_id` text,
	`cf_payment_id` text,
	`bank_reference` text,
	`amount_cents` integer NOT NULL,
	`currency` text DEFAULT 'INR' NOT NULL,
	`method` text DEFAULT 'upi_qr' NOT NULL,
	`qr_code_payload` text,
	`qr_image_key` text,
	`payment_url` text,
	`status` text DEFAULT 'created' NOT NULL,
	`failure_reason` text,
	`expires_at` integer,
	`paid_at` integer,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `payments_cf_order_idx` ON `payments` (`cf_order_id`);--> statement-breakpoint
CREATE INDEX `payments_order_idx` ON `payments` (`order_id`,created_at DESC);--> statement-breakpoint
CREATE INDEX `payments_workspace_status_idx` ON `payments` (`workspace_id`,`status`,created_at DESC);--> statement-breakpoint
CREATE TABLE `product_variants` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`product_id` text NOT NULL,
	`sku` text NOT NULL,
	`name` text NOT NULL,
	`attributes_json` text,
	`price_cents` integer DEFAULT 0 NOT NULL,
	`original_price_cents` integer,
	`stock_quantity` integer DEFAULT 0 NOT NULL,
	`low_stock_threshold` integer DEFAULT 5 NOT NULL,
	`image_key` text,
	`image_url` text,
	`status` text DEFAULT 'active' NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `product_variants_workspace_sku_idx` ON `product_variants` (`workspace_id`,`sku`);--> statement-breakpoint
CREATE INDEX `product_variants_product_idx` ON `product_variants` (`product_id`,`position`);--> statement-breakpoint
CREATE INDEX `product_variants_workspace_low_stock_idx` ON `product_variants` (`workspace_id`,`stock_quantity`,`id`) WHERE status = 'active';--> statement-breakpoint
CREATE TABLE `products` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`sku` text NOT NULL,
	`name` text NOT NULL,
	`division` text,
	`category` text,
	`collections_json` text,
	`brand` text,
	`description` text,
	`price_cents` integer DEFAULT 0 NOT NULL,
	`original_price_cents` integer,
	`stock_quantity` integer DEFAULT 0 NOT NULL,
	`low_stock_threshold` integer DEFAULT 5 NOT NULL,
	`image_key` text,
	`image_url` text,
	`product_url` text,
	`status` text DEFAULT 'active' NOT NULL,
	`has_variants` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `products_workspace_sku_idx` ON `products` (`workspace_id`,`sku`);--> statement-breakpoint
CREATE INDEX `products_workspace_keyset_idx` ON `products` (`workspace_id`,`status`,created_at DESC,id DESC);--> statement-breakpoint
CREATE INDEX `products_workspace_category_idx` ON `products` (`workspace_id`,`category`);--> statement-breakpoint
CREATE INDEX `products_workspace_brand_idx` ON `products` (`workspace_id`,`brand`);--> statement-breakpoint
CREATE INDEX `products_workspace_low_stock_idx` ON `products` (`workspace_id`,`stock_quantity`,`id`) WHERE status = 'active';--> statement-breakpoint
CREATE TABLE `refunds` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`order_id` text NOT NULL,
	`payment_id` text NOT NULL,
	`cf_refund_id` text NOT NULL,
	`amount_cents` integer NOT NULL,
	`reason` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`initiated_by_user_id` text,
	`initiated_by_agent` integer DEFAULT false NOT NULL,
	`provider_response_json` text,
	`processed_at` integer,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`payment_id`) REFERENCES `payments`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `refunds_workspace_cf_refund_idx` ON `refunds` (`workspace_id`,`cf_refund_id`);--> statement-breakpoint
CREATE INDEX `refunds_order_idx` ON `refunds` (`order_id`,created_at DESC);--> statement-breakpoint
CREATE INDEX `refunds_payment_idx` ON `refunds` (`payment_id`);--> statement-breakpoint
CREATE TABLE `shopping_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`contact_id` text,
	`customer_id` text,
	`cart_json` text DEFAULT '[]' NOT NULL,
	`stage` text DEFAULT 'browsing' NOT NULL,
	`pending_summary_hash` text,
	`active_order_id` text,
	`awaiting_field` text,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	`expires_at` integer,
	FOREIGN KEY (`workspace_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `shopping_sessions_workspace_conv_idx` ON `shopping_sessions` (`workspace_id`,`conversation_id`);--> statement-breakpoint
ALTER TABLE `contacts` ADD `customer_id` text;--> statement-breakpoint
CREATE INDEX `contacts_workspace_customer_idx` ON `contacts` (`workspace_id`,`customer_id`);--> statement-breakpoint
-- ─────────────────────────────────────────────────────────────────────────
-- Entity counts triggers for commerce tables (mirrors 0031_entity_counts.sql)
-- ─────────────────────────────────────────────────────────────────────────
CREATE TRIGGER trg_counts_customers_ai AFTER INSERT ON customers BEGIN
  INSERT INTO entity_counts (scope_id, name, n) SELECT NEW.workspace_id, 'customers', 1 WHERE 1
    ON CONFLICT (scope_id, name) DO UPDATE SET n = n + excluded.n;
END;
--> statement-breakpoint
CREATE TRIGGER trg_counts_customers_ad AFTER DELETE ON customers BEGIN
  UPDATE entity_counts SET n = n - 1 WHERE scope_id = OLD.workspace_id AND name = 'customers';
END;
--> statement-breakpoint
CREATE TRIGGER trg_counts_products_ai AFTER INSERT ON products BEGIN
  INSERT INTO entity_counts (scope_id, name, n) SELECT NEW.workspace_id, 'products', 1 WHERE NEW.status <> 'archived'
    ON CONFLICT (scope_id, name) DO UPDATE SET n = n + excluded.n;
  INSERT INTO entity_counts (scope_id, name, n) SELECT NEW.workspace_id, 'products_low_stock', 1 WHERE NEW.status = 'active' AND NEW.stock_quantity <= NEW.low_stock_threshold
    ON CONFLICT (scope_id, name) DO UPDATE SET n = n + excluded.n;
END;
--> statement-breakpoint
CREATE TRIGGER trg_counts_products_ad AFTER DELETE ON products BEGIN
  UPDATE entity_counts SET n = n - 1 WHERE scope_id = OLD.workspace_id AND name = 'products' AND OLD.status <> 'archived';
  UPDATE entity_counts SET n = n - 1 WHERE scope_id = OLD.workspace_id AND name = 'products_low_stock' AND OLD.status = 'active' AND OLD.stock_quantity <= OLD.low_stock_threshold;
END;
--> statement-breakpoint
CREATE TRIGGER trg_counts_products_au AFTER UPDATE ON products WHEN OLD.status IS NOT NEW.status OR OLD.stock_quantity IS NOT NEW.stock_quantity OR OLD.low_stock_threshold IS NOT NEW.low_stock_threshold BEGIN
  INSERT INTO entity_counts (scope_id, name, n) SELECT NEW.workspace_id, 'products',
    (CASE WHEN NEW.status <> 'archived' THEN 1 ELSE 0 END) - (CASE WHEN OLD.status <> 'archived' THEN 1 ELSE 0 END)
    WHERE ((CASE WHEN NEW.status <> 'archived' THEN 1 ELSE 0 END) - (CASE WHEN OLD.status <> 'archived' THEN 1 ELSE 0 END)) <> 0
    ON CONFLICT (scope_id, name) DO UPDATE SET n = n + excluded.n;
  INSERT INTO entity_counts (scope_id, name, n) SELECT NEW.workspace_id, 'products_low_stock',
    (CASE WHEN NEW.status = 'active' AND NEW.stock_quantity <= NEW.low_stock_threshold THEN 1 ELSE 0 END) - (CASE WHEN OLD.status = 'active' AND OLD.stock_quantity <= OLD.low_stock_threshold THEN 1 ELSE 0 END)
    WHERE ((CASE WHEN NEW.status = 'active' AND NEW.stock_quantity <= NEW.low_stock_threshold THEN 1 ELSE 0 END) - (CASE WHEN OLD.status = 'active' AND OLD.stock_quantity <= OLD.low_stock_threshold THEN 1 ELSE 0 END)) <> 0
    ON CONFLICT (scope_id, name) DO UPDATE SET n = n + excluded.n;
END;
--> statement-breakpoint
CREATE TRIGGER trg_counts_orders_ai AFTER INSERT ON orders BEGIN
  INSERT INTO entity_counts (scope_id, name, n) SELECT NEW.workspace_id, 'orders', 1 WHERE 1
    ON CONFLICT (scope_id, name) DO UPDATE SET n = n + excluded.n;
  INSERT INTO entity_counts (scope_id, name, n) SELECT NEW.workspace_id, 'orders_pending_payment', 1
    WHERE NEW.payment_status IN ('unpaid', 'pending') AND NEW.status NOT IN ('cancelled', 'refund_pending', 'refunded')
    ON CONFLICT (scope_id, name) DO UPDATE SET n = n + excluded.n;
  INSERT INTO entity_counts (scope_id, name, n) SELECT NEW.workspace_id, 'orders_processing', 1
    WHERE NEW.status IN ('paid', 'processing', 'packed', 'shipped', 'out_for_delivery')
    ON CONFLICT (scope_id, name) DO UPDATE SET n = n + excluded.n;
  INSERT INTO entity_counts (scope_id, name, n) SELECT NEW.workspace_id, 'orders_delivered', 1
    WHERE NEW.status = 'delivered'
    ON CONFLICT (scope_id, name) DO UPDATE SET n = n + excluded.n;
  INSERT INTO entity_counts (scope_id, name, n) SELECT NEW.workspace_id, 'orders_cancelled', 1
    WHERE NEW.status IN ('cancelled', 'refund_pending', 'refunded')
    ON CONFLICT (scope_id, name) DO UPDATE SET n = n + excluded.n;
END;
--> statement-breakpoint
CREATE TRIGGER trg_counts_orders_ad AFTER DELETE ON orders BEGIN
  UPDATE entity_counts SET n = n - 1 WHERE scope_id = OLD.workspace_id AND name = 'orders';
  UPDATE entity_counts SET n = n - 1 WHERE scope_id = OLD.workspace_id AND name = 'orders_pending_payment' AND OLD.payment_status IN ('unpaid', 'pending') AND OLD.status NOT IN ('cancelled', 'refund_pending', 'refunded');
  UPDATE entity_counts SET n = n - 1 WHERE scope_id = OLD.workspace_id AND name = 'orders_processing' AND OLD.status IN ('paid', 'processing', 'packed', 'shipped', 'out_for_delivery');
  UPDATE entity_counts SET n = n - 1 WHERE scope_id = OLD.workspace_id AND name = 'orders_delivered' AND OLD.status = 'delivered';
  UPDATE entity_counts SET n = n - 1 WHERE scope_id = OLD.workspace_id AND name = 'orders_cancelled' AND OLD.status IN ('cancelled', 'refund_pending', 'refunded');
END;
--> statement-breakpoint
CREATE TRIGGER trg_counts_orders_au AFTER UPDATE ON orders WHEN OLD.status IS NOT NEW.status OR OLD.payment_status IS NOT NEW.payment_status BEGIN
  INSERT INTO entity_counts (scope_id, name, n) SELECT NEW.workspace_id, 'orders_pending_payment',
    (CASE WHEN NEW.payment_status IN ('unpaid', 'pending') AND NEW.status NOT IN ('cancelled', 'refund_pending', 'refunded') THEN 1 ELSE 0 END) -
    (CASE WHEN OLD.payment_status IN ('unpaid', 'pending') AND OLD.status NOT IN ('cancelled', 'refund_pending', 'refunded') THEN 1 ELSE 0 END)
    WHERE ((CASE WHEN NEW.payment_status IN ('unpaid', 'pending') AND NEW.status NOT IN ('cancelled', 'refund_pending', 'refunded') THEN 1 ELSE 0 END) -
           (CASE WHEN OLD.payment_status IN ('unpaid', 'pending') AND OLD.status NOT IN ('cancelled', 'refund_pending', 'refunded') THEN 1 ELSE 0 END)) <> 0
    ON CONFLICT (scope_id, name) DO UPDATE SET n = n + excluded.n;
  INSERT INTO entity_counts (scope_id, name, n) SELECT NEW.workspace_id, 'orders_processing',
    (CASE WHEN NEW.status IN ('paid', 'processing', 'packed', 'shipped', 'out_for_delivery') THEN 1 ELSE 0 END) -
    (CASE WHEN OLD.status IN ('paid', 'processing', 'packed', 'shipped', 'out_for_delivery') THEN 1 ELSE 0 END)
    WHERE ((CASE WHEN NEW.status IN ('paid', 'processing', 'packed', 'shipped', 'out_for_delivery') THEN 1 ELSE 0 END) -
           (CASE WHEN OLD.status IN ('paid', 'processing', 'packed', 'shipped', 'out_for_delivery') THEN 1 ELSE 0 END)) <> 0
    ON CONFLICT (scope_id, name) DO UPDATE SET n = n + excluded.n;
  INSERT INTO entity_counts (scope_id, name, n) SELECT NEW.workspace_id, 'orders_delivered',
    (CASE WHEN NEW.status = 'delivered' THEN 1 ELSE 0 END) - (CASE WHEN OLD.status = 'delivered' THEN 1 ELSE 0 END)
    WHERE ((CASE WHEN NEW.status = 'delivered' THEN 1 ELSE 0 END) - (CASE WHEN OLD.status = 'delivered' THEN 1 ELSE 0 END)) <> 0
    ON CONFLICT (scope_id, name) DO UPDATE SET n = n + excluded.n;
  INSERT INTO entity_counts (scope_id, name, n) SELECT NEW.workspace_id, 'orders_cancelled',
    (CASE WHEN NEW.status IN ('cancelled', 'refund_pending', 'refunded') THEN 1 ELSE 0 END) -
    (CASE WHEN OLD.status IN ('cancelled', 'refund_pending', 'refunded') THEN 1 ELSE 0 END)
    WHERE ((CASE WHEN NEW.status IN ('cancelled', 'refund_pending', 'refunded') THEN 1 ELSE 0 END) -
           (CASE WHEN OLD.status IN ('cancelled', 'refund_pending', 'refunded') THEN 1 ELSE 0 END)) <> 0
    ON CONFLICT (scope_id, name) DO UPDATE SET n = n + excluded.n;
END;
--> statement-breakpoint
-- Backfill default workspace roles with new commerce permissions
UPDATE roles SET permissions = json_insert(permissions, '$[#]', 'view_commerce', '$[#]', 'manage_products', '$[#]', 'manage_orders', '$[#]', 'manage_commerce_settings')
  WHERE is_default = 1 AND name = 'Admin' AND permissions NOT LIKE '%"view_commerce"%';
--> statement-breakpoint
UPDATE roles SET permissions = json_insert(permissions, '$[#]', 'view_commerce', '$[#]', 'manage_orders')
  WHERE is_default = 1 AND name = 'Agent' AND permissions NOT LIKE '%"view_commerce"%';
--> statement-breakpoint
UPDATE roles SET permissions = json_insert(permissions, '$[#]', 'view_commerce')
  WHERE is_default = 1 AND name = 'Viewer' AND permissions NOT LIKE '%"view_commerce"%';