CREATE TABLE `agent_memories` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`contact_id` text,
	`remote_jid` text,
	`profile_json` text DEFAULT '{}' NOT NULL,
	`rolling_summary` text DEFAULT '' NOT NULL,
	`episodic_facts_json` text DEFAULT '[]' NOT NULL,
	`compacted_message_count` integer DEFAULT 0 NOT NULL,
	`last_compacted_at` integer,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`contact_id`) REFERENCES `contacts`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_memories_workspace_conv_idx` ON `agent_memories` (`workspace_id`,`conversation_id`);--> statement-breakpoint
CREATE INDEX `agent_memories_contact_idx` ON `agent_memories` (`workspace_id`,`contact_id`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_agent_escalations` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`ticket_number` text,
	`conversation_id` text,
	`contact_id` text,
	`remote_jid` text,
	`customer_name` text,
	`customer_phone` text,
	`reason` text NOT NULL,
	`summary` text,
	`assigned_to` text,
	`status` text DEFAULT 'issue' NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer,
	`resolved_at` integer,
	FOREIGN KEY (`workspace_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`contact_id`) REFERENCES `contacts`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`assigned_to`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
INSERT INTO `__new_agent_escalations`("id", "workspace_id", "ticket_number", "conversation_id", "contact_id", "remote_jid", "customer_name", "customer_phone", "reason", "summary", "assigned_to", "status", "created_at", "updated_at", "resolved_at") SELECT "id", "workspace_id", 'TKT-' || upper(substr(replace("id", '-', ''), 1, 8)), "conversation_id", NULL, "remote_jid", NULL, NULL, "reason", "reason", NULL, CASE WHEN "status" = 'resolved' THEN 'completed' ELSE 'issue' END, "created_at", "created_at", "resolved_at" FROM `agent_escalations`;--> statement-breakpoint
DROP TABLE `agent_escalations`;--> statement-breakpoint
ALTER TABLE `__new_agent_escalations` RENAME TO `agent_escalations`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `agent_escalations_workspace_idx` ON `agent_escalations` (`workspace_id`,`status`);--> statement-breakpoint
CREATE INDEX `agent_escalations_board_idx` ON `agent_escalations` (`workspace_id`,`status`,created_at DESC,id DESC);--> statement-breakpoint
CREATE INDEX `agent_escalations_conv_idx` ON `agent_escalations` (`workspace_id`,`conversation_id`,`status`);--> statement-breakpoint
-- ─────────────────────────────────────────────────────────────────────────
-- Support ticket counters in entity_counts + default role permissions
-- ─────────────────────────────────────────────────────────────────────────
CREATE TRIGGER trg_counts_tickets_ai AFTER INSERT ON agent_escalations BEGIN
  INSERT INTO entity_counts (scope_id, name, n) SELECT NEW.workspace_id, 'tickets_pending', 1
    WHERE NEW.status IN ('issue', 'progress')
    ON CONFLICT (scope_id, name) DO UPDATE SET n = n + excluded.n;
  INSERT INTO entity_counts (scope_id, name, n) SELECT NEW.workspace_id, 'tickets_issue', 1
    WHERE NEW.status = 'issue'
    ON CONFLICT (scope_id, name) DO UPDATE SET n = n + excluded.n;
  INSERT INTO entity_counts (scope_id, name, n) SELECT NEW.workspace_id, 'tickets_progress', 1
    WHERE NEW.status = 'progress'
    ON CONFLICT (scope_id, name) DO UPDATE SET n = n + excluded.n;
  INSERT INTO entity_counts (scope_id, name, n) SELECT NEW.workspace_id, 'tickets_completed', 1
    WHERE NEW.status = 'completed'
    ON CONFLICT (scope_id, name) DO UPDATE SET n = n + excluded.n;
END;
--> statement-breakpoint
CREATE TRIGGER trg_counts_tickets_ad AFTER DELETE ON agent_escalations BEGIN
  UPDATE entity_counts SET n = n - 1 WHERE scope_id = OLD.workspace_id AND name = 'tickets_pending' AND OLD.status IN ('issue', 'progress');
  UPDATE entity_counts SET n = n - 1 WHERE scope_id = OLD.workspace_id AND name = 'tickets_issue' AND OLD.status = 'issue';
  UPDATE entity_counts SET n = n - 1 WHERE scope_id = OLD.workspace_id AND name = 'tickets_progress' AND OLD.status = 'progress';
  UPDATE entity_counts SET n = n - 1 WHERE scope_id = OLD.workspace_id AND name = 'tickets_completed' AND OLD.status = 'completed';
END;
--> statement-breakpoint
CREATE TRIGGER trg_counts_tickets_au AFTER UPDATE ON agent_escalations WHEN OLD.status IS NOT NEW.status BEGIN
  INSERT INTO entity_counts (scope_id, name, n) SELECT NEW.workspace_id, 'tickets_pending',
    (CASE WHEN NEW.status IN ('issue', 'progress') THEN 1 ELSE 0 END) -
    (CASE WHEN OLD.status IN ('issue', 'progress') THEN 1 ELSE 0 END)
    WHERE ((CASE WHEN NEW.status IN ('issue', 'progress') THEN 1 ELSE 0 END) -
           (CASE WHEN OLD.status IN ('issue', 'progress') THEN 1 ELSE 0 END)) <> 0
    ON CONFLICT (scope_id, name) DO UPDATE SET n = n + excluded.n;
  INSERT INTO entity_counts (scope_id, name, n) SELECT NEW.workspace_id, 'tickets_issue',
    (CASE WHEN NEW.status = 'issue' THEN 1 ELSE 0 END) -
    (CASE WHEN OLD.status = 'issue' THEN 1 ELSE 0 END)
    WHERE ((CASE WHEN NEW.status = 'issue' THEN 1 ELSE 0 END) -
           (CASE WHEN OLD.status = 'issue' THEN 1 ELSE 0 END)) <> 0
    ON CONFLICT (scope_id, name) DO UPDATE SET n = n + excluded.n;
  INSERT INTO entity_counts (scope_id, name, n) SELECT NEW.workspace_id, 'tickets_progress',
    (CASE WHEN NEW.status = 'progress' THEN 1 ELSE 0 END) -
    (CASE WHEN OLD.status = 'progress' THEN 1 ELSE 0 END)
    WHERE ((CASE WHEN NEW.status = 'progress' THEN 1 ELSE 0 END) -
           (CASE WHEN OLD.status = 'progress' THEN 1 ELSE 0 END)) <> 0
    ON CONFLICT (scope_id, name) DO UPDATE SET n = n + excluded.n;
  INSERT INTO entity_counts (scope_id, name, n) SELECT NEW.workspace_id, 'tickets_completed',
    (CASE WHEN NEW.status = 'completed' THEN 1 ELSE 0 END) -
    (CASE WHEN OLD.status = 'completed' THEN 1 ELSE 0 END)
    WHERE ((CASE WHEN NEW.status = 'completed' THEN 1 ELSE 0 END) -
           (CASE WHEN OLD.status = 'completed' THEN 1 ELSE 0 END)) <> 0
    ON CONFLICT (scope_id, name) DO UPDATE SET n = n + excluded.n;
END;
--> statement-breakpoint
INSERT INTO entity_counts (scope_id, name, n)
  SELECT workspace_id, 'tickets_pending', count(*) FROM agent_escalations WHERE status IN ('issue', 'progress') GROUP BY workspace_id
  ON CONFLICT (scope_id, name) DO UPDATE SET n = excluded.n;
--> statement-breakpoint
INSERT INTO entity_counts (scope_id, name, n)
  SELECT workspace_id, 'tickets_issue', count(*) FROM agent_escalations WHERE status = 'issue' GROUP BY workspace_id
  ON CONFLICT (scope_id, name) DO UPDATE SET n = excluded.n;
--> statement-breakpoint
INSERT INTO entity_counts (scope_id, name, n)
  SELECT workspace_id, 'tickets_progress', count(*) FROM agent_escalations WHERE status = 'progress' GROUP BY workspace_id
  ON CONFLICT (scope_id, name) DO UPDATE SET n = excluded.n;
--> statement-breakpoint
INSERT INTO entity_counts (scope_id, name, n)
  SELECT workspace_id, 'tickets_completed', count(*) FROM agent_escalations WHERE status = 'completed' GROUP BY workspace_id
  ON CONFLICT (scope_id, name) DO UPDATE SET n = excluded.n;
--> statement-breakpoint
UPDATE roles SET permissions = json_insert(permissions, '$[#]', 'view_pipeline', '$[#]', 'manage_tickets')
  WHERE is_default = 1 AND name = 'Admin' AND permissions NOT LIKE '%"view_pipeline"%';
--> statement-breakpoint
UPDATE roles SET permissions = json_insert(permissions, '$[#]', 'view_pipeline', '$[#]', 'manage_tickets')
  WHERE is_default = 1 AND name = 'Agent' AND permissions NOT LIKE '%"view_pipeline"%';
--> statement-breakpoint
UPDATE roles SET permissions = json_insert(permissions, '$[#]', 'view_pipeline')
  WHERE is_default = 1 AND name = 'Viewer' AND permissions NOT LIKE '%"view_pipeline"%';