CREATE TABLE `media_blobs` (
	`media_key` text NOT NULL,
	`chunk_index` integer NOT NULL,
	`mime_type` text NOT NULL,
	`data_base64` text NOT NULL,
	`byte_length` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	PRIMARY KEY(`media_key`, `chunk_index`)
);
--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_payments` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`order_id` text NOT NULL,
	`provider` text DEFAULT 'stripe' NOT NULL,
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
INSERT INTO `__new_payments`("id", "workspace_id", "order_id", "provider", "cf_order_id", "cf_internal_order_id", "payment_session_id", "cf_payment_id", "bank_reference", "amount_cents", "currency", "method", "qr_code_payload", "qr_image_key", "payment_url", "status", "failure_reason", "expires_at", "paid_at", "created_at", "updated_at") SELECT "id", "workspace_id", "order_id", "provider", "cf_order_id", "cf_internal_order_id", "payment_session_id", "cf_payment_id", "bank_reference", "amount_cents", "currency", "method", "qr_code_payload", "qr_image_key", "payment_url", "status", "failure_reason", "expires_at", "paid_at", "created_at", "updated_at" FROM `payments`;--> statement-breakpoint
DROP TABLE `payments`;--> statement-breakpoint
ALTER TABLE `__new_payments` RENAME TO `payments`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `payments_cf_order_idx` ON `payments` (`cf_order_id`);--> statement-breakpoint
CREATE INDEX `payments_order_idx` ON `payments` (`order_id`,created_at DESC);--> statement-breakpoint
CREATE INDEX `payments_workspace_status_idx` ON `payments` (`workspace_id`,`status`,created_at DESC);--> statement-breakpoint
ALTER TABLE `agent_configs` ADD `provider` text DEFAULT 'cloudflare' NOT NULL;--> statement-breakpoint
ALTER TABLE `agent_configs` ADD `api_base_url` text;--> statement-breakpoint
ALTER TABLE `agent_configs` ADD `api_key` text;--> statement-breakpoint
ALTER TABLE `commerce_settings` ADD `payment_gateway` text DEFAULT 'stripe' NOT NULL;--> statement-breakpoint
ALTER TABLE `commerce_settings` ADD `stripe_env` text DEFAULT 'test' NOT NULL;