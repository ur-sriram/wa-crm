ALTER TABLE `commerce_settings` ADD `delhivery_enabled` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `commerce_settings` ADD `delhivery_mode` text DEFAULT 'test' NOT NULL;--> statement-breakpoint
ALTER TABLE `commerce_settings` ADD `delhivery_pickup_location` text;