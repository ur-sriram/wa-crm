# WhatsApp CRM (Replyloom Fork)

**Self-hosted, multi-tenant WhatsApp CRM, AI retail sales & support agent, Stripe checkout, and Delhivery shipping platform running entirely on Cloudflare Workers, Durable Objects, and D1.**

- [Overview](#overview)
- [What Changed in This Fork](#what-changed-in-this-fork)
- [System Architecture](#system-architecture)
- [Features in Depth](#features-in-depth)
- [AI Agent, Guardrails & Rolling Memory](#ai-agent-guardrails--rolling-memory)
- [Retail Commerce, Stripe & Delhivery Pipeline](#retail-commerce-stripe--delhivery-pipeline)
- [Database Schema & Performance Architecture](#database-schema--performance-architecture)
- [RBAC, Security & Anti-Spam Model](#rbac-security--anti-spam-model)
- [Engine HTTP & WebSocket API Reference](#engine-http--websocket-api-reference)
- [Repository Layout](#repository-layout)
- [Environment Variables, Bindings & Secrets](#environment-variables-bindings--secrets)
- [Local Development](#local-development)
- [Catalog Import & Demo Data](#catalog-import--demo-data)
- [Self-Hosting & Production Deployment](#self-hosting--production-deployment)
- [Backups, CI/CD & Baileys Patches](#backups-cicd--baileys-patches)
- [Known Limitations](#known-limitations)
- [FAQ](#faq)
- [License & Legal](#license--legal)

---

## Overview

This repository is a heavily extended fork (`ur-sriram/wa-crm`) of **Replyloom**, an open-source WhatsApp CRM built natively for the Cloudflare edge. You link one or more WhatsApp numbers via QR code or pairing code (using a patched build of `@whiskeysockets/baileys` running inside per-number Cloudflare Durable Objects) and manage everything from a TanStack Start React 19 dashboard—no VPS, no external PostgreSQL/Redis cluster, and no per-seat SaaS fees.

> [!CAUTION]
> **Unofficial WhatsApp Client — Use at Your Own Risk.**
> This project is **not affiliated with, endorsed by, or connected to WhatsApp LLC or Meta Platforms, Inc.** It connects as a linked device over the WhatsApp Web protocol through [Baileys](https://github.com/WhiskeySockets/Baileys), not the official WhatsApp Business Platform (Cloud API). WhatsApp can restrict or ban numbers that use unofficial clients or exhibit spam-like behavior. Never use this software for unsolicited bulk messaging or cold outreach. Read [DISCLAIMER.md](./DISCLAIMER.md) before linking a production number.

| Dimension | Implementation |
|---|---|
| **Frontend & BFF (`apps/web`)** | TanStack Start (SSR + Server Functions), React 19, TanStack Router, TanStack Query, Tailwind CSS v4, shadcn/ui (`packages/ui`), Better Auth |
| **WhatsApp & AI Engine (`apps/worker`)** | Cloudflare Workers, `WhatsAppSession` Durable Objects (SQLite-backed), `Scheduler` Durable Object, Cloudflare Queues, Cron Triggers |
| **Database (`packages/db`)** | Cloudflare D1 (SQLite) managed with Drizzle ORM (39 SQL migrations, keyset pagination, SQLite trigger-maintained `entity_counts`) |
| **Media & Backup Storage** | Chunked D1 `media_blobs` out-of-the-box + optional Backblaze B2 S3-compatible storage (no Cloudflare R2 dependency) |
| **AI & Vector Search** | Cloudflare Vectorize (`wa-messages`, `wa-docs`, 1024-dim `@cf/baai/bge-m3`), Workers AI (via AI Gateway) + Gemini, OpenAI, OpenRouter, or custom OpenAI-compatible gateways |
| **Payments & Logistics** | Stripe Checkout + dynamic grayscale PNG UPI/Checkout QR codes + HMAC-SHA256 webhooks; Delhivery Express serviceability, manifest & tracking sync |
| **Tooling** | Node.js `>=22.13`, `pnpm@11.28.6` workspaces, Turborepo, Vitest, ESLint, Prettier, TypeScript `5.7` |

---

## What Changed in This Fork

Compared to the upstream Replyloom baseline, this fork introduces full-stack retail commerce, multi-provider AI, persistent conversation memory, support ticketing, strict RBAC, and operational simplifications:

1. **Stripe Payments (Migrated from Cashfree):**
   - Dynamic Stripe Checkout sessions (`apps/worker/src/commerce/stripe-client.ts`) paired with locally rendered grayscale PNG QR codes (`renderDynamicQrPngBytes`) stored in D1 `media_blobs` / Backblaze B2 and delivered directly in WhatsApp.
   - Branded server-verified receipt pages on the Worker (`GET /pay/success`, `GET /pay/cancel`), idempotent `POST /webhooks/stripe` signature verification (`Stripe-Signature` HMAC-SHA256), manual verification fallback (`verify-payment`), and automated Stripe refunds (`cancelOrderAndMaybeRefund`).
2. **Delhivery Express Shipping & Live Tracking:**
   - Full integration in `apps/worker/src/commerce/delhivery-client.ts` and `shipment-service.ts` supporting `test` (`staging-express.delhivery.com` + deterministic `4491...` simulated waybill fallback) and `live` (`track.delhivery.com`) modes.
   - Automated Indian 6-digit pincode serviceability checks (`/c/api/pin-codes/json/`), shipment manifest creation (`/api/cmu/create.json`), live scan & delivery status syncing (`/api/v1/packages/json/`), and WhatsApp tracking notifications.
3. **Zero-Config Media Storage (`media_blobs` + Backblaze B2):**
   - Replaced Cloudflare R2 dependencies across media handling, profile avatars, commerce QR PNGs, catalogue PDFs, config sync, and nightly D1 backups.
   - `createMediaStorage` (`apps/worker/src/lib/media-storage.ts`) writes/reads chunked 384 KB base64 records in D1 (`media_blobs`) automatically when Backblaze B2 keys are absent, and seamlessly supports Backblaze B2 (`apps/worker/src/lib/b2-storage.ts`) when configured.
4. **Multi-Provider AI Agent & Live Connection Tester:**
   - Added `apps/worker/src/ai-agent/providers.ts` supporting **Cloudflare Workers AI** (via AI Gateway), **Google Gemini**, **OpenAI**, **OpenRouter**, and **Custom OpenAI-Compatible Gateways** (e.g., Groq, vLLM, AI Gateway Universal).
   - Configured per workspace in `/settings?tab=ai` (`AiProviderSettingsPanel`) with server-only API key storage and live `POST /agent/test-provider` diagnostics.
5. **D1-Backed 3-Layer Rolling Memory & Compaction:**
   - Added `agent_memories` (`apps/worker/src/ai-agent/memory.ts`) storing customer preferences, bounded working history, compacted rolling summaries, and keyword/recency-recalled episodic facts—with a strict `LIVE_DATA_RE` sanitizer so stale prices/stock from past chats can never poison future replies.
6. **Support Ticket Kanban & Escalation Engine (Replaced Deals Pipeline):**
   - Replaced the legacy sales deals board on `/pipeline` with a 3-column Support Ticket Kanban (`issue`, `progress`, `completed`) backed by `agent_escalations` (`TKT-YYYYMMDD-XXXX` ticket numbers), drag-and-drop updates, manual ticket creation, and live pending count badges in the sidebar.
   - While a conversation has an active ticket (`issue` or `progress`), AI auto-replies automatically pause so human agents own the thread without bot interference.
7. **Granular RBAC & Direct Member Provisioning:**
   - Added 15 fine-grained permissions (`packages/db/src/lib/permissions.ts`), 4 default presets (`Owner`, `Admin`, `Agent`, `Viewer`), custom role creation, TanStack Router `beforeLoad` route guards (`apps/web/src/lib/rbac.ts`), sidebar item filtering, server-function enforcement, and direct teammate account creation without requiring email delivery.
8. **Master Workspace WhatsApp & AI Connection Switch + Backlog Gate:**
   - Added `WhatsappConnectionCard` and `apps/worker/src/workspace-connection.ts` (`agent_configs.enabled` + `enabled_at` migration `0038_chubby_ultimatum.sql`). Toggling the master switch disconnects/reconnects all paired workspace sessions, and `enabledAt` ensures incoming messages older than the activation timestamp are synced silently without triggering historical auto-replies.
9. **Rebranded & Streamlined UI:**
   - Rebranded to **WhatsApp CRM**, rebuilt `/dashboard` into a retail KPI + 14-day paid revenue area chart + orders overview, consolidated Knowledge Base (`/knowledge`), Products (`/products`), Inventory (`/inventory`), Orders (`/orders`), and streamlined `/automation` (Media Gallery, Auto-Reply, AI Agent Setup) and `/settings` (`workspace`, `commerce`, `ai`, `team` tabs).

---

## System Architecture

The system runs as **two separate Cloudflare Workers** sharing one D1 database. Splitting the CRM web app (`apps/web`) from the WhatsApp & commerce engine (`apps/worker`) allows independent deployments and rollbacks while keeping all Durable Objects, Queue consumers, Cron triggers, and Baileys sockets isolated in `apps/worker`.

```
                              +----------------------------------------+
                              |            Browser Client              |
                              |  TanStack Start UI (React 19 + Query)  |
                              +----+------------------------------^----+
                                   |                              |
             Server Functions /    |                              | WebSocket Upgrade
             Better Auth (HTTP)    |                              | (120s HMAC ?token=)
                                   v                              |
+----------------------------------+-------+       +--------------+-------------------------------+
|           apps/web (Worker)              |       |             apps/worker (Engine)             |
|------------------------------------------|       |----------------------------------------------|
| - TanStack Start SSR & Server Functions  |       | - HTTP Router (index.ts): CORS, Rate Limits  |
| - Better Auth (sessions, orgs, invites)  |       | - Auth: ENGINE_INTERNAL_SECRET or wa_* Key   |
| - RBAC Route & Server Guards (15 perms)  |       | - WhatsAppSession DO xN (1 per linked number): |
| - Workspace-Scoped Drizzle Queries       |       |     * Baileys 7.0.0-rc14 socket + ws-shim.ts   |
| - Service Binding: WA_WORKER ------------+------>|     * DO SQLite auth creds & outbound guard  |
+------------------+-----------------------+       |     * Live WS fan-out & sync/media pipeline  |
                   |                               | - Scheduler DO ("global" single-writer alarm)|
                   |                               | - BROADCAST_QUEUE Consumer (staggered sends) |
                   |                               | - Cron (*/5 * * * *): watchdog + prune + arm |
                   |                               | - AI Agent (multi-provider, RAG, 21 tools)   |
                   |                               | - Commerce (orders, Stripe QR, Delhivery)    |
                   |                               +-------+--------------+---------------+-------+
                   |                                       |              |               |
                   v                                       v              v               v
          +--------+---------------------------------------+--+     +-----+------+  +-----+--------+
          |           Cloudflare D1 (whatsapp-ai)             |     | Vectorize  |  | KV Namespace |
          |  Relational CRM, Commerce, Tickets, Memory,       |     | wa-messages|  | REPLY_CACHE  |
          |  entity_counts triggers & chunked media_blobs     |     | wa-docs    |  |              |
          +---------------------------------------------------+     +------------+  +--------------+
                                                                          |
                                                   +----------------------+----------------------+
                                                   | Optional Backblaze B2 (S3-compatible API)   |
                                                   | Media objects, avatars, QR PNGs, D1 backups |
                                                   +---------------------------------------------+
```

### Key Architectural Patterns

- **Zero-Polling Realtime Sync (`apps/web/src/features/realtime`):** The browser requests a short-lived HMAC-SHA256 token (`WS_TOKEN_SECRET`, 120-second expiration) via `GET /session/:id/ws-token` and opens a persistent WebSocket to `GET /session/:id/ws` on `apps/worker`. The `WhatsAppSession` DO fans out `message`, `message-status`, `session-status`, `qr`, `campaign-progress`, `commerce-update`, `ticket-update`, and `agent-config` events directly into the browser's TanStack Query cache. No `refetchInterval` polling is used.
- **Single-Writer Scheduler Durable Object (`apps/worker/src/scheduler.ts`):** Instead of polling D1 every minute, a single global `Scheduler` DO computes `earliestDueMs()` across `scheduled_messages`, scheduled `broadcast_campaigns`, failed `webhook_deliveries` awaiting retry, and expiring unpaid `orders` (`reservation_expires_at`), sets one alarm, dispatches all due work, and re-arms itself. The `*/5 * * * *` cron only acts as a recovery sweep (`pokeScheduler`, `pokeSessionWatchdogs`, `pruneWebhookDeliveries`).
- **Baileys on Cloudflare Workers (`apps/worker/src/compat/ws-shim.ts`, `patches/`):**
  - `ws` is aliased in `wrangler.jsonc` to `WorkersWebSocket`, wrapping Workers' outbound WebSocket API so `close()` always settles and never hangs DO reconnects.
  - `@whiskeysockets/baileys` is pinned to `7.0.0-rc14` and patched via `patch-package` (`apps/worker/patches/@whiskeysockets+baileys+7.0.0-rc14.patch`) to replace Node AES-GCM with `@noble/ciphers` (working around workerd's GCM encrypt issue) and guard upstream ack crashes.
  - `syncFullHistory` is disabled and history syncs are batched to stay well within Workers CPU budgets.

---

## Features in Depth

### Application Routes (`apps/web/src/routes/_app/`)

| Route | Title | Required Permission(s) | Capabilities |
|---|---|---|---|
| `/dashboard` | Overview | `view_commerce` | Store name & active shopping mode header, KPI cards (total paid revenue, today's revenue/orders, order pipeline counts, active WhatsApp sessions, low-stock alerts), 14-day paid revenue area chart, and embedded recent orders table. |
| `/inbox` | Inbox | `view_inbox` | Multi-number shared WhatsApp inbox for direct and group chats. Supports unread/pinned/archived filters, conversation assignment, media attachments (images, video, audio, documents), reactions, message edits/deletes, forwarding, pinning, polls, locations, contact cards, disappearing timers, group creation/member/invite/settings management, and live typing presence. |
| `/orders` | Orders | `view_commerce` | Full order lifecycle management (`pending_confirmation` through `delivered`, `cancelled`, `refund_pending`, `refunded`), item & customer snapshots, invoice inspection, Stripe payment QR generation & verification, Delhivery shipment creation & tracking sync, WhatsApp tracking notifications, and order cancellation/refunds. |
| `/products` | Products | `view_commerce` | Product & variant catalog (`PLS-XXXX` SKUs), brands, divisions, categories, collections, MRP vs selling price, variant attributes, image keys/URLs, and status management (`active`, `inactive`, `unavailable`, `archived`). |
| `/inventory` | Inventory | `view_commerce` | Real-time stock levels per product/variant, low-stock threshold alerts, manual stock restocks/adjustments, and an immutable `inventory_movements` audit ledger showing `quantity_delta` and `balance_after`. |
| `/contacts` | Contacts | `manage_contacts` or `view_commerce` | 5 integrated tabs: **All contacts** (`contacts` + tags, notes, CSV bulk import), **CRM Customers** (`customers` delivery profiles, order counts & spend), **Lists** (`contact_lists` for broadcasts), **Do not contact** (`do_not_broadcast` suppression & STOP opt-outs), and **Anti-ban settings** (broadcast warm-up & sending limits). |
| `/knowledge` | Knowledge Base | `manage_settings` | Manage structured store policies and FAQs across 11 categories (`business_intro`, `store_address`, `business_timings`, `delivery_policy`, `return_policy`, `cancellation_policy`, `refund_policy`, `payment_methods`, `warranty`, `faq`, `other`), automatically chunked and embedded into `wa-docs` Vectorize. |
| `/pipeline` | Pipeline | `view_pipeline` or `manage_tickets` | 3-column drag-and-drop Support Ticket Kanban (`Issue`, `In Progress`, `Completed`) with manual ticket raising, AI escalation capture, live sidebar pending badge, search, and per-column cursor pagination. |
| `/broadcasts` | Broadcasts | `manage_broadcasts` | Create and launch safe broadcasts strictly to saved contact lists with variable personalization (`{{name}}`, etc.), optional media attachments, scheduled delivery, live progress over WebSocket, and automatic failure circuit breakers. |
| `/automation` | Automation | `manage_settings` | 3 sub-views: **Media Gallery** (reusable uploaded images/videos/audio/docs), **Auto-Reply** (keyword rules: exact, contains, or ReDoS-safe regex per session or workspace-wide), and **AI Agent Setup** (prompt/scope config, RAG document ingestion, custom webhook tools). |
| `/integrations` | Integrations | `manage_integrations` | Add/remove WhatsApp sessions, scan QR codes or use phone pairing codes, inspect live DO logs, trigger profile refreshes/history syncs, and disconnect numbers. |
| `/search` | Search | `view_inbox` | Semantic message search across conversation history using `@cf/baai/bge-m3` embeddings in Vectorize (`wa-messages`), plus batch cursor-based reindexing. |
| `/settings` | Settings | `manage_settings`, `manage_commerce_settings`, `manage_members`, or `manage_roles` | 4 workspace tabs: **Workspace** (workspace name, master WhatsApp & AI Connection card, outbound webhooks, API keys), **Commerce** (store info, shopping mode, tax/shipping, Stripe & Delhivery config, auto-cancel rules), **AI Provider** (provider, model presets, API keys, connection tester), and **Team** (direct member creation, email invitations, teams, custom RBAC roles). |
| `/account` | Account | Any signed-in member | Personal profile name, avatar upload (stored in D1/B2 with automatic cleanup of replaced avatars), and notification preferences. |

---

## AI Agent, Guardrails & Rolling Memory

The AI pipeline (`apps/worker/src/ai-agent/agent.ts`) processes inbound WhatsApp messages and external `POST /agent/reply` calls through a deterministic, grounded, multi-step workflow:

### 1. Multi-Provider Engine (`apps/worker/src/ai-agent/providers.ts`)

| Provider ID | Display Name | Default Generator Model | Default Classifier Model | Auth Source |
|---|---|---|---|---|
| `cloudflare` | Cloudflare Workers AI (AI Gateway) | `@cf/google/gemma-4-26b-a4b-it` | `@cf/meta/llama-3.2-3b-instruct` | Worker `AI` binding (fallback: `@cf/meta/llama-3.1-8b-instruct`) |
| `gemini` | Google Gemini | `gemini-2.5-flash` | `gemini-2.5-flash` | Workspace `apiKey` or `GEMINI_API_KEY` secret |
| `openai` | OpenAI | `gpt-4o-mini` | `gpt-4o-mini` | Workspace `apiKey` or `OPENAI_API_KEY` secret |
| `openrouter` | OpenRouter | `google/gemini-2.5-flash` | `meta-llama/llama-3.2-3b-instruct` | Workspace `apiKey` or `OPENROUTER_API_KEY` secret |
| `custom_openai` | Custom OpenAI-Compatible Gateway | `gpt-4o-mini` | `gpt-4o-mini` | Workspace `apiBaseUrl` (SSRF-checked) + optional `apiKey` |

All Cloudflare Workers AI calls route through Cloudflare AI Gateway (`AIG_GATEWAY_ID`, default `"default"`) tagged `ws:{workspaceId}` with `collectLog: false` by default so raw WhatsApp message bodies are not persisted in AI Gateway logs unless `AIG_COLLECT_LOG="true"` is explicitly opted in.

### 2. Execution Pipeline

1. **Connection & Ticket Pause Gate:** Skips auto-replies if `agent_configs.enabled` is false, if the message timestamp predates `agent_configs.enabled_at` (prevents replying to offline backlog), or if the conversation currently has an active support ticket (`status IN ('issue', 'progress')`).
2. **Exact-Match Reply Cache (`REPLY_CACHE` KV):** Serves repeated tool-free FAQ replies with ~0 token cost (automatically bypassed whenever commerce settings or an active `shopping_sessions` row exist so prices/stock are never served from cache).
3. **3-Layer Rolling Memory (`apps/worker/src/ai-agent/memory.ts`):**
   - **Customer Profile (`profile_json`):** Preferred name, tone, language, and preferences.
   - **Bounded Working History:** Up to `8` verbatim turns / `2,000` characters (`MEMORY_LIMITS.workingTurns`, `MEMORY_LIMITS.workingChars`).
   - **Rolling Summary & Episodic Facts:** Compacted once `6+` uncompacted turns accumulate (scanning a fixed `32`-turn tail in `O(1)` time), capped at `600` summary chars and `25` episodic facts, recalling the top `5` facts by keyword overlap + recency. A `LIVE_DATA_RE` sanitizer strips any prices, stock figures, order statuses, payment links, or tracking numbers from summaries/facts so memory can never be used as a price/stock source.
4. **Parallel Guardrail Gate, Tool Load & Vectorize RAG:**
   - **Intent Gate (`guardrails.ts`):** Fast regex `keywordPrecheck` + `isCommerceSafeTurn` fast-path (protects product codes like `PLS-0543`, customer addresses, and short confirmations from false positives) + LLM classifier (`CODING`, `SENSITIVE`, `OFF_TOPIC`, `SUPPORT`). Hard-blocks `CODING` and `SENSITIVE` requests with canned refusals.
   - **RAG (`rag.ts`):** Queries `AGENT_VECTORIZE` (`wa-docs`, filtered by `workspaceId`, cosine similarity floor `similarityThreshold` defaulting to `0.72`, `maxContextChunks` defaulting to `4`) and fetches matching full chunks from D1 `doc_chunks`.
5. **Tool-Calling Loop (Up to `6` Turns, `2,048` Max Tokens):** Executes built-in tools and workspace webhook tools, redacts leaked secrets (`redactSensitive`), attaches queued WhatsApp media (such as catalogue PDFs or Stripe UPI QR PNGs), and records post-reply memory compaction / handoff escalation tickets asynchronously via `waitUntil`.

### 3. Complete AI Agent Tool Registry (21 Built-In Tools + Custom Webhooks)

**CRM & Support Tools (`apps/worker/src/ai-agent/tools.ts`):**
- `lookup_customer`: Reads contact info, lifecycle stage, and CRM notes for the active conversation.
- `recent_conversation`: Fetches recent inbound/outbound message turns in the thread.
- `lookup_deals`: Reads pipeline records/notes associated with the customer.
- `escalate_to_human`: Creates or updates an active support ticket (`TKT-YYYYMMDD-XXXX`) in `agent_escalations`, generates a concise 1-sentence AI issue summary, emits a realtime `ticket-update` event, and pauses the AI agent for that conversation.

**Retail Commerce Tools (`apps/worker/src/ai-agent/commerce-tools.ts`):**
- `get_customer_profile`: Fetches phone-matched delivery profile, missing address fields, order count, and recent orders (pinned strictly to the verified WhatsApp caller phone/JID to prevent prompt-injection cross-account access).
- `update_customer_profile`: Updates customer name, delivery address, delivery phone, city, state, 6-digit pincode, and landmark.
- `search_products`: Queries real D1 `products` and `product_variants` by keyword, category/collection, brand, max budget (INR), and in-stock status.
- `get_product_details`: Looks up full product details, pricing, MRP, variants, and stock by `PLS-XXXX` catalogue ID, merchant variant SKU, or UUID.
- `check_stock`: Checks live stock availability and variant disambiguation for a SKU and requested quantity.
- `get_catalogue`: Returns store shopping mode (`hybrid`, `conversational`, `catalogue`), categories, featured in-stock SKUs, and queues the store catalogue PDF (`catalogue_media_key`) for WhatsApp delivery.
- `manage_cart`: Adds, updates quantities, removes, clears, or views items in `shopping_sessions` with multi-SKU parsing (e.g., `"PLS-0214, PLS-0345 x2"`) and stock validation.
- `calculate_order`: Computes authoritative subtotal, taxes (`tax_rate_bps`), delivery fees (`delivery_fee_cents`, `free_delivery_threshold_cents`, `free_delivery_states_json`), and grand total on the backend.
- `create_order`: Idempotently converts the active cart into an `orders` record, inserts immutable `order_items` snapshots, atomically reserves stock in `inventory_movements`, generates an `invoices` record, and sets `reservation_expires_at` (default 30 min).
- `generate_invoice`: Formats and returns the itemized WhatsApp invoice text from `invoices`.
- `create_payment_qr`: Generates a Stripe Checkout session + dynamic grayscale PNG QR code stored in D1/B2 and attaches it to the WhatsApp reply.
- `verify_payment`: Queries Stripe Checkout session status server-side and marks the order `paid` + deducts reserved stock if completed.
- `get_order_status`: Returns real order, payment, and delivery statuses for orders owned by the caller.
- `get_tracking_details`: Pulls live Delhivery Express tracking scans and waybill URLs for the customer's order.
- `cancel_order`: Checks `auto_cancel_allowed_stages_json`, cancels pre-dispatch orders, releases reserved stock, and triggers Stripe refunds if already paid.
- `initiate_refund`: Processes refund requests on eligible paid orders via Stripe.
- `search_knowledge_base`: Searches `knowledge_entries` and RAG `doc_chunks` for store policies, timings, and FAQs.

**Custom Workspace Webhook Tools (`agent_webhook_tools`):**
- Defined per workspace via `/agent/tools` or the AI Agent UI (`GET` / `POST` with JSON Schema parameters and optional server-only `Authorization: Bearer` header). Outbound URLs are re-validated against DNS/SSRF before every execution, with a 5-second timeout and 2,000-char response cap.

---

## Retail Commerce, Stripe & Delhivery Pipeline

1. **Backend-Only Calculation (`packages/db/src/lib/commerce.ts`):** The AI agent and UI never compute prices, discounts, taxes, or delivery charges independently. Every subtotal, tax (`tax_rate_bps`), state-based free delivery (`free_delivery_states_json`), and threshold discount (`free_delivery_threshold_cents`) is computed authoritatively on the backend.
2. **Atomic Stock Reservation & Expiry:** Confirming an order atomically decrements available stock and writes a `reserve` entry into `inventory_movements`. The `Scheduler` DO monitors `orders_reservation_expiry_idx` and automatically runs `expireStaleReservations` when `reservation_expires_at` passes on unpaid orders, releasing stock back (`release` movement) and marking the order expired/cancelled.
3. **Stripe Checkout & Dynamic QR (`apps/worker/src/commerce/stripe-client.ts`, `payment-service.ts`):**
   - Creates a Stripe Checkout Session (`createStripeCheckoutSession`) and encodes the checkout URL into a PNG QR code (`renderDynamicQrPngBytes`), stored under the workspace's media namespace (`commerce/qr/...`) in D1 `media_blobs` / B2 and sent on WhatsApp.
   - `POST /webhooks/stripe` verifies `Stripe-Signature` HMAC-SHA256 headers with constant-time comparison (`timingSafeEqualStr`), deduplicates events in `payment_webhook_events`, marks orders `paid`, converts stock reservations to `deduct`, emits realtime `commerce-update` events, and sends a WhatsApp confirmation message.
   - `GET /pay/success` and `GET /pay/cancel` render zero-script CSP-hardened HTML receipt pages after verifying the Stripe session server-side, with a direct `https://wa.me/...` button back to the WhatsApp chat.
4. **Delhivery Express (`apps/worker/src/commerce/delhivery-client.ts`, `shipment-service.ts`):**
   - Supports workspace-selectable `test` (staging) and `live` (production) modes.
   - Extracts Indian 6-digit pincodes, checks serviceability via `/c/api/pin-codes/json/`, manifests packages via `/api/cmu/create.json` (falling back to deterministic `4491...` simulated waybills in `test` mode when no staging token is set), syncs scan events via `/api/v1/packages/json/`, maps courier statuses to `OrderStatus` and `DeliveryStatus`, and sends formatted tracking links (`https://www.delhivery.com/track/package/<waybill>`) to the customer on WhatsApp.

---

## Database Schema & Performance Architecture

The shared Drizzle ORM schema (`packages/db/src/schema/`) spans **39 migrations (`0000`–`0038`)** across the following tables:

| Schema File | Tables | Purpose |
|---|---|---|
| `auth.ts` | `user`, `session`, `account`, `verification`, `organization`, `member`, `invitation` | Better Auth authentication, multi-org workspaces, and invitations |
| `tenancy.ts` | `api_keys`, `auth_rate_limits` | Hashed workspace API keys (`wa_...`) and auth rate-limit records (plus `workspaces` alias) |
| `roles.ts` | `roles` | Custom per-workspace RBAC roles with JSON permission arrays |
| `teams.ts` | `teams`, `team_members` | Sub-teams within a workspace for grouping agents |
| `sessions.ts` | `wa_sessions` | Linked WhatsApp numbers, connection status, phone/JID, and session metadata |
| `contacts.ts` | `contacts`, `groups`, `group_members` | Synced WhatsApp contacts (`do_not_broadcast` opt-out flag), groups, and memberships |
| `contact-lists.ts` | `contact_lists`, `contact_list_members`, `workspace_broadcast_settings` | Broadcast recipient lists and workspace anti-ban settings |
| `conversations.ts` | `conversations`, `messages` | Direct/group chat threads (denormalized `last_message_*` columns) and messages |
| `crm.ts` | `tags`, `contact_tags`, `notes`, `pipeline_stages`, `deals` | Contact tags, CRM notes, and legacy pipeline tables |
| `campaigns.ts` | `broadcast_campaigns`, `broadcast_recipients`, `scheduled_messages` | Broadcast campaigns, per-recipient delivery state, and scheduled messages |
| `templates.ts` | `templates` | Reusable message templates with `{{variable}}` placeholders and media keys |
| `automation.ts` | `auto_reply_rules`, `access_rules` | Keyword/regex auto-reply rules and session access rules |
| `webhooks.ts` | `webhooks`, `webhook_deliveries` | Signed outbound webhook subscriptions and retryable delivery logs (7-day pruning) |
| `agent.ts` | `agent_configs`, `doc_chunks`, `agent_webhook_tools`, `agent_escalations`, `agent_memories` | AI provider/model config, `enabled_at` gate, RAG chunks, custom tools, support tickets, and 3-layer memory |
| `commerce.ts` | `commerce_settings`, `customers`, `products`, `product_variants`, `inventory_movements`, `shopping_sessions`, `orders`, `order_items`, `invoices`, `payments`, `refunds`, `payment_webhook_events`, `knowledge_entries`, `audit_logs` | Full retail store config, CRM customer profiles, SKUs/variants, stock ledger, carts, orders, invoices, Stripe payments/refunds/webhooks, structured KB, and audit logs |
| `media-assets.ts` | `media_assets`, `media_blobs` | Browsable workspace Media Gallery metadata and chunked D1 binary blobs |
| `counts.ts` | `entity_counts` | Trigger-maintained exact row counts per scope/entity |
| `notifications.ts` | `notification_preferences` | Per-user notification settings |

### D1 Scale & Indexing Conventions

- **Trigger-Maintained `entity_counts` (`0031_entity_counts.sql`, `0034_legal_tombstone.sql`):** Exact UI totals are read via `apps/web/src/lib/counts.ts` (`readCount` / `readCounts`) using a single primary-key lookup rather than `COUNT(*)` over large tables. Search totals use `cappedCount` (capping at `10,000+`).
- **Keyset (Cursor) Pagination (`apps/web/src/lib/cursor.ts`):** All list endpoints fetch `limit + 1` using `(sortCol, id) < (?, ?)` predicates backed by matching composite indexes—no `OFFSET` pagination.
- **D1 Statement & Batch Limits:** Bulk operations use `db.batch()` and `json_each` to stay under D1's 100-bound-parameter-per-statement limit. Expression indexes avoid commas (e.g., `CASE WHEN x IS NULL THEN 0 ELSE x END` instead of `coalesce(x, 0)`) because `drizzle-kit` splits index expressions at commas.

---

## RBAC, Security & Anti-Spam Model

### Role-Based Access Control (`packages/db/src/lib/permissions.ts`)

15 granular permissions control sidebar visibility, route navigation (`requireRoutePermission`), and every server function (`requirePermission`):
- **Team & Workspace:** `manage_members`, `manage_roles`, `manage_integrations`, `manage_settings`, `manage_commerce_settings`
- **Messaging & CRM:** `view_inbox`, `send_messages`, `assign_conversations`, `manage_contacts`, `manage_broadcasts`
- **Support Pipeline:** `view_pipeline`, `manage_tickets`
- **Retail Commerce:** `view_commerce`, `manage_products`, `manage_orders`

Four default role presets are seeded automatically (`Owner`, `Admin`, `Agent`, `Viewer`), and workspaces can define custom roles under `/settings?tab=team`.

### Security Controls

- **Strict Tenant Isolation:** Every server function resolves the workspace server-side via `requireCurrentWorkspaceId()` (`apps/web/src/lib/auth.ts`)—never trusting client-supplied `workspaceId`, `userId`, or `userEmail`. Every D1 query/mutation filters by `workspace_id`, and `WhatsAppSession` DOs verify `X-Session-Workspace` against D1.
- **Rate Limiting:** Cloudflare Workers rate-limit bindings protect every entry point:
  - `apps/web`: `WEB_RATE_LIMITER` (`600` req / 60s), `AUTH_RATE_LIMITER` (`10` req / 60s)
  - `apps/worker`: `API_RATE_LIMITER` (`100` req / 60s), `AUTH_RATE_LIMITER` (`10` req / 60s)
- **SSRF & Media Safety:** Outbound webhooks, custom AI agent tools, and custom OpenAI base URLs pass DNS-resolving SSRF validation (`assertSafeOutboundUrlWithDns`). Uploaded media passes MIME allow-lists, size limits, workspace key prefix checks (`isWorkspaceMediaKey`), and `applySafeMediaHeaders`.
- **PII-Scrubbed Observability:** Optional Sentry integration strips cookies, auth headers, request bodies, phone numbers, and emails via `scrubSentryEvent` (`packages/db/src/lib/sentry-scrub.ts`).

### Anti-Spam & Outbound Guardrails (`apps/worker/src/session/outbound-guard.ts`, `broadcast.ts`)

Anti-spam limits are enforced server-side and cannot be overridden by clients or external API callers:
- **Outbound Pace (`TokenBucket`):** Burst of `8` messages, refilling at `0.4` msg/sec (~24 msg/min), rejecting queued waits over `5,000` ms with HTTP `429`.
- **New-Chat Daily Cap:** First-contact messages to numbers that haven't written to the session are capped daily (`BASE_NEW_CHATS_PER_DAY = 50` scaled by the session's `warmUpMultiplier`).
- **Auto-Reply Loop Breakers (`AutoReplyLimiter`):** Max `1` reply/min and `5` replies/hr per contact (`2`s gap / `40`/hr in interactive commerce chats), and `120` auto-replies/hr per session.
- **Broadcast Safeguards:** Contact-list-only targeting, per-campaign recipient ceiling, new-number warm-up daily caps, per-contact cooldowns, randomized `15–45`s gaps (plus occasional `90–210`s pauses), automatic `STOP` / opt-out suppression enforced even on `POST /session/:id/send*` API calls, exponential backoff retries (`1m`, `5m`, `15m`), and a session circuit breaker that trips for `30` minutes after `5` consecutive failures.

---

## Engine HTTP & WebSocket API Reference

All routes on `apps/worker` except `/health`, `/webhooks/stripe`, `/pay/success`, `/pay/cancel`, and `/session/:id/ws` require either `ENGINE_INTERNAL_SECRET` (from `apps/web` via `WA_WORKER`) or a workspace API key (`Authorization: Bearer wa_...`).

### Public & Webhook Endpoints

| Method & Path | Description |
|---|---|
| `GET /health` | Health check returning `{"cloudflare":true,"baileys":true}` |
| `POST /webhooks/stripe` | Verified Stripe webhook ingress (`Stripe-Signature` HMAC-SHA256) |
| `GET /pay/success` | Server-verified Stripe Checkout success receipt page |
| `GET /pay/cancel` | Stripe Checkout cancellation page with WhatsApp return link |
| `GET /session/:id/ws` | Browser WebSocket upgrade authenticated via short-lived HMAC `?token=` |

### Session & Messaging Endpoints (`/session/:id/*`)

| Method & Path | Description |
|---|---|
| `GET /session/:id/ws-token` | Mint a 120-second HMAC-SHA256 WebSocket token for browser realtime |
| `GET /session/:id` | Session status & connected user info |
| `GET /session/:id/qr` | Current pairing QR state |
| `GET /session/:id/logs` | Recent session DO logs |
| `POST /session/:id/connect` | Start Baileys socket (supports `syncHistory`, `syncGroupMembers`, `onlyIfPaired`, `force`) |
| `POST /session/:id/pair` | Request phone-number pairing code |
| `POST /session/:id/disconnect` | Disconnect socket and mark session disconnected |
| `POST /session/:id/send` | Send text message (`{ to, text }`) |
| `POST /session/:id/send-media` | Send media (`multipart/form-data`: `to`, `media`) |
| `POST /session/:id/send-template` | Send template text + optional `mediaKey` |
| `POST /session/:id/read` | Mark messages read |
| `POST /session/:id/react` | React to a message |
| `POST /session/:id/edit` / `/delete` / `/forward` / `/pin` | Message edit, revoke/delete, forward, and pin actions |
| `POST /session/:id/poll` / `/location` / `/contact-card` | Send polls, locations, or vCard contact cards |
| `POST /session/:id/presence` / `/chat-modify` / `/block` / `/disappearing` | Typing presence, archive/mute/pin chat, block contact, disappearing timers |
| `POST /session/:id/group-create` / `/group-participants` / `/group-settings` / `/group-invite` / `/group-ephemeral` / `/group-members-sync` / `/group-leave` | Full WhatsApp group lifecycle & participant management |
| `POST /session/:id/refresh-profile` / `/profile` | Refresh or update WhatsApp profile info |

### Commerce, AI Agent, Search, Broadcast & Media Endpoints

| Method & Path | Description |
|---|---|
| `POST /commerce/orders/:id/payment-qr` | Generate/reuse Stripe Checkout session + dynamic QR PNG for an order |
| `POST /commerce/orders/:id/verify-payment` | Server-side Stripe payment verification & stock deduction |
| `POST /commerce/orders/:id/cancel` | Cancel order, release stock, and process Stripe refund if paid |
| `POST /commerce/orders/:id/notify-tracking` | Send order tracking update to the customer on WhatsApp |
| `POST /commerce/orders/:id/delhivery/create` | Check pincode serviceability & manifest shipment in Delhivery |
| `POST /commerce/orders/:id/delhivery/sync` | Pull latest Delhivery scan/delivery status and sync order state |
| `POST /commerce/reservations/expire` | Expire stale unpaid stock reservations |
| `GET\|PUT\|POST /agent/config` | Read or update workspace AI agent & connection config (triggers session sync) |
| `POST /agent/test-provider` | Test configured AI provider/model connectivity live |
| `POST /agent/reply` | Invoke the AI agent directly for a workspace/message |
| `POST /agent/ingest` | Chunk and embed knowledge docs into D1 + `wa-docs` Vectorize |
| `GET\|POST /agent/tools` & `DELETE /agent/tools/:id` | Manage per-workspace custom webhook tools |
| `POST /search` & `POST /search/reindex` | Semantic search over `wa-messages` Vectorize and cursor-based reindexing |
| `POST /broadcast/:campaignId/start` | Validate anti-spam caps and enqueue staggered `BROADCAST_QUEUE` items |
| `POST /media/upload`, `GET\|DELETE /media/:key` | Workspace-scoped media upload, retrieval, and deletion (D1 `media_blobs` / B2) |
| `POST /schedule/arm` | Internal-only (`caller.kind === "internal"`) poke to re-arm the `Scheduler` DO |

---

## Repository Layout

```text
.
├── apps/
│   ├── web/                        # TanStack Start CRM & commerce dashboard Worker
│   │   ├── src/components/         # AppSidebar, AutomationNav, SiteHeader, LoadMoreButton, skeletons
│   │   ├── src/features/           # Feature modules: agent, broadcasts, contact-lists, contacts,
│   │   │                           # dashboard, inbox, integrations, inventory, knowledge, media,
│   │   │                           # onboarding, orders, pipeline, products, realtime, search,
│   │   │                           # settings, team, templates, workspaces
│   │   ├── src/lib/                # auth, rbac, counts, cursor, errors, query-client, schemas
│   │   ├── src/routes/             # TanStack Router file routes (_app/*, _auth/*, api/*)
│   │   ├── wrangler.example.jsonc  # Template -> gitignored wrangler.jsonc
│   │   ├── .dev.vars.example       # Template -> gitignored .dev.vars
│   │   └── .env.production.example # Template -> gitignored .env.production
│   └── worker/                     # WhatsApp, AI agent & commerce engine Worker
│       ├── patches/                # Baileys 7.0.0-rc14 patch-package diffs
│       ├── src/ai-agent/           # agent, commerce-tools, config, gateway, guardrails,
│       │                           # memory, providers, rag, system-prompt, tickets, tools
│       ├── src/commerce/           # audit, catalog-service, customer-service, delhivery-client,
│       │                           # invoice-service, order-service, payment-service, router,
│       │                           # shipment-service, stripe-client, whatsapp-notify
│       ├── src/compat/             # ws-shim.ts (WorkersWebSocket adapter for Baileys)
│       ├── src/db/sync/            # Batched D1 sync for contacts, groups, chats, messages
│       ├── src/lib/                # media-storage.ts (D1 media_blobs + B2) & b2-storage.ts
│       ├── src/session/            # WhatsAppSession DO, message-events, contact-events, outbound-guard
│       ├── src/__tests__/          # Vitest integration & unit test suites
│       ├── wrangler.example.jsonc  # Template -> gitignored wrangler.jsonc
│       └── .dev.vars.example       # Template -> gitignored .dev.vars
├── packages/
│   ├── db/                         # Shared Drizzle schema, migrations (0000-0038), commerce/RBAC helpers
│   └── ui/                         # Shared shadcn/ui primitives & Tailwind v4 styles
├── scripts/
│   ├── config.mjs                  # Local/cloud AES-256-GCM config backup, restore & CI rendering
│   ├── setup.sh                    # Idempotent Cloudflare resource provisioning & secrets bootstrap
│   ├── deploy.sh                   # Remote D1 migrations, patch check, build & ordered Worker deploy
│   ├── import-pls-catalog.mjs      # Bulk importer for docs/files/ catalogue, products & KB
│   ├── seed-demo.mjs               # Fictional local-only D1 demo data seeder
│   └── check-patches.sh            # Verifies Baileys patch applies cleanly
├── docs/files/                     # Sample retail dataset (PLS Super Bazar CSV/PDF/KB markdown)
├── .github/workflows/
│   ├── ci.yml                      # Lint, typecheck, Vitest, build, check-patches & main deploy
│   └── d1-backup.yml               # Nightly 03:00 UTC encrypted D1 export to Backblaze B2
├── ARCHITECTURE.md                 # High-level architecture notes
├── AGENTS.md                       # AI coding agent & contributor rules
├── DEPLOY.md                       # Detailed manual & CI deployment guide
├── DISCLAIMER.md                   # Unofficial WhatsApp client risk notice
└── SECURITY.md                     # Vulnerability disclosure policy
```

---

## Environment Variables, Bindings & Secrets

### `apps/web` (`wrangler.jsonc`, `.dev.vars`, `.env.production`)

| Name | Where | Required | Description |
|---|---|---|---|
| `DB` | `wrangler.jsonc` | Yes | Shared D1 database binding (`whatsapp-ai`). |
| `WA_WORKER` | `wrangler.jsonc` | Yes | Service binding to `wa-cf-poc` (`apps/worker`). |
| `WEB_RATE_LIMITER` / `AUTH_RATE_LIMITER` | `wrangler.jsonc` | Yes | Cloudflare rate limiters (600/60s general, 10/60s auth). |
| `BETTER_AUTH_URL` | `wrangler.jsonc` / `.dev.vars` | Yes | Public origin of the web app (`http://localhost:3000` locally). |
| `BETTER_AUTH_SECRET` | `.dev.vars` / Secret | Yes | Random 32+ byte secret for Better Auth sessions. |
| `ENGINE_INTERNAL_SECRET` | `.dev.vars` / Secret | Yes | Shared secret authenticating `apps/web` -> `apps/worker` (must match worker). |
| `WS_TOKEN_SECRET` | `.dev.vars` / Secret | Yes | Shared HMAC secret signing browser WebSocket tokens (must match worker). |
| `ENGINE_LOCAL_URL` | `.dev.vars` (dev only) | Dev only | `http://localhost:8787` so `vite dev` reaches `apps/worker`. Never set in production. |
| `VITE_ENGINE_URL` | `.env.production` / `wrangler.jsonc` | Yes | Public URL of `apps/worker` baked into the Vite client bundle for WebSockets. |
| `RESEND_FROM_EMAIL` / `RESEND_API_KEY` | `wrangler.jsonc` / Secret | Optional | Sends team invitation emails via Resend (invites still work without it). |
| `B2_ENDPOINT` / `B2_BUCKET` / `B2_KEY_ID` / `B2_APPLICATION_KEY` | `wrangler.jsonc` / Secret | Optional | Backblaze B2 S3 credentials for media/avatar storage (falls back to D1 `media_blobs` when omitted). |
| `SENTRY_DSN` / `VITE_SENTRY_DSN` | Secret / `.env.production` | Optional | Enables PII-scrubbed Sentry error tracking. |

### `apps/worker` (`wrangler.jsonc`, `.dev.vars`)

| Name | Where | Required | Description |
|---|---|---|---|
| `DB` | `wrangler.jsonc` | Yes | Same physical D1 database (`whatsapp-ai`) as `apps/web`. |
| `WHATSAPP_SESSION` / `SCHEDULER` | `wrangler.jsonc` | Yes | Durable Object bindings (`WhatsAppSession` SQLite DO, `Scheduler` DO). |
| `BROADCAST_QUEUE` | `wrangler.jsonc` | Yes | Queue producer & consumer (`wa-broadcast-dispatch`, batch size 10, max retries 5). |
| `AI` | `wrangler.jsonc` | Yes | Workers AI binding for embeddings and inference. |
| `VECTORIZE` / `AGENT_VECTORIZE` | `wrangler.jsonc` | Yes | 1024-dim cosine Vectorize indexes (`wa-messages`, `wa-docs`). |
| `REPLY_CACHE` | `wrangler.jsonc` | Yes | KV namespace for exact-match FAQ caching and config caching. |
| `API_RATE_LIMITER` / `AUTH_RATE_LIMITER` | `wrangler.jsonc` | Yes | Cloudflare rate limiters (100/60s API, 10/60s auth). |
| `ENGINE_INTERNAL_SECRET` / `WS_TOKEN_SECRET` | `.dev.vars` / Secret | Yes | Must match `apps/web`. |
| `CORS_ORIGIN` | `wrangler.jsonc` / Secret | Yes | Allowed browser origin(s), comma-separated with scheme (`http://localhost:3000` in dev). |
| `AIG_GATEWAY_ID` / `AIG_COLLECT_LOG` | `wrangler.jsonc` | Optional | AI Gateway ID (default `"default"`). `AIG_COLLECT_LOG` defaults off for privacy. |
| `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` | `.dev.vars` / Secret | Optional | Stripe Checkout QR generation, payment verification, refunds, and webhook validation. |
| `STRIPE_SUCCESS_URL` / `STRIPE_CANCEL_URL` / `WORKER_PUBLIC_URL` | `.dev.vars` / Secret | Optional | Overrides or constructs `/pay/success` and `/pay/cancel` receipt redirect URLs. |
| `DELHIVERY_API_TOKEN` / `DELHIVERY_STAGING_API_TOKEN` / `DELHIVERY_PICKUP_LOCATION` | `.dev.vars` / Secret | Optional | Delhivery Express Live/Staging API tokens and registered warehouse pickup location. |
| `GEMINI_API_KEY` / `OPENAI_API_KEY` / `OPENROUTER_API_KEY` | `.dev.vars` / Secret | Optional | Worker-wide fallback keys when an external AI provider key isn't set per workspace in D1. |
| `B2_ENDPOINT` / `B2_BUCKET` / `B2_KEY_ID` / `B2_APPLICATION_KEY` | `wrangler.jsonc` / Secret | Optional | Backblaze B2 media storage credentials (D1 `media_blobs` is used automatically when omitted). |
| `SENTRY_DSN` | Secret | Optional | Enables PII-scrubbed Sentry error tracking. |

---

## Local Development

**Prerequisites:** Node.js `22.13+`, `pnpm 11` (`corepack enable`), and a Cloudflare account if testing remote Vectorize/Workers AI bindings.

1. **Install dependencies & generate local configs:**

```bash
pnpm install
```

`postinstall` runs `node scripts/config.mjs`, which restores any local backup or creates gitignored `apps/web/wrangler.jsonc`, `apps/worker/wrangler.jsonc`, and `apps/web/.env.production` from their `*.example` templates.

2. **Create `.dev.vars` files:**

```bash
cp apps/web/.dev.vars.example apps/web/.dev.vars
cp apps/worker/.dev.vars.example apps/worker/.dev.vars
```

Generate strong secrets (`openssl rand -hex 32`) for `BETTER_AUTH_SECRET`, `ENGINE_INTERNAL_SECRET`, and `WS_TOKEN_SECRET` (ensuring `ENGINE_INTERNAL_SECRET` and `WS_TOKEN_SECRET` match in both `.dev.vars` files).

3. **Apply D1 migrations locally:**

```bash
cd apps/web
npx wrangler d1 migrations apply whatsapp-ai --local
cd ../..
```

> [!NOTE]
> By default, `wrangler.example.jsonc` sets `"remote": true` on D1 so `apps/web` and `apps/worker` (two separate local dev processes) share one consistent database without SQLite file-lock corruption. If you want an isolated offline local DB for `apps/web` (e.g., for `pnpm seed:demo`), set `"remote": false` on the `DB` binding in `apps/web/wrangler.jsonc`.

4. **Start both dev servers:**

```bash
pnpm dev
```

This runs `apps/web` at `http://localhost:3000` and `apps/worker` at `http://localhost:8787`.

### Common Developer Commands

| Command | Purpose |
|---|---|
| `pnpm dev` | Run `apps/web` (`:3000`) and `apps/worker` (`:8787`) concurrently via Turborepo |
| `pnpm typecheck` | Run TypeScript checks across all workspace packages |
| `pnpm lint` | Run ESLint across all workspace packages |
| `pnpm build` | Build both `apps/web` and `apps/worker` |
| `pnpm --filter worker test` | Run worker Vitest suite (includes real SQLite, AI agent, Stripe, Delhivery, RBAC & security tests) |
| `pnpm --filter web test` | Run web Vitest suite |
| `pnpm --filter @workspace/db generate` | Generate a new Drizzle SQL migration after editing `packages/db/src/schema/` |
| `pnpm --filter web --filter worker cf-typegen:ci` | Regenerate `worker-configuration.d.ts` from templates & `.dev.vars.example` |
| `bash scripts/check-patches.sh` | Verify the Baileys `7.0.0-rc14` patch still applies cleanly |

---

## Catalog Import & Demo Data

### Importing the Retail Dataset (`scripts/import-pls-catalog.mjs`)

The repository includes a sample retail catalog & knowledge base under `docs/files/` (`plsshope_products.csv`/JSON, `plsshope_collections.csv`, `PLS_Super_Bazar_Product_Catalogue_2026-12-06.pdf`, and `plsshope_ai_customer_support_knowledge_base.md`). Import them into a workspace in D1:

```bash
# Local D1
node scripts/import-pls-catalog.mjs --local --workspace <workspace-id>

# Remote D1
node scripts/import-pls-catalog.mjs --remote --workspace <workspace-id>

# Preview without writing
node scripts/import-pls-catalog.mjs --local --workspace <workspace-id> --dry-run
```

### Seeding Fictional Demo Data (`scripts/seed-demo.mjs`)

To populate a local workspace with fictional demo data (*Lumen & Oak Interiors* — 3 numbers, 24 contacts, direct/group chats, contact lists, broadcasts, templates, and auto-replies):

1. Set `"remote": false` on the `DB` binding in `apps/web/wrangler.jsonc`.
2. Start `pnpm dev` and sign up at `http://localhost:3000`.
3. Run:

```bash
pnpm seed:demo --email you@example.com
```

(`seed-demo.mjs` intentionally refuses `--remote` so it can never overwrite production data.)

---

## Self-Hosting & Production Deployment

See [DEPLOY.md](./DEPLOY.md) for the full step-by-step guide, staging/production multi-environment setups, and custom domain configuration.

### One-Command Bootstrap & Deploy

```bash
# 1. Authenticate Wrangler with your Cloudflare account
(cd apps/worker && pnpm exec wrangler login)

# 2. Provision D1, Queue, Vectorize indexes (wa-messages, wa-docs), KV (REPLY_CACHE),
#    apply remote D1 migrations, and generate BETTER_AUTH_SECRET, WS_TOKEN_SECRET, ENGINE_INTERNAL_SECRET
pnpm setup

# 3. Update production URLs in your gitignored config files:
#    - apps/web/wrangler.jsonc   -> BETTER_AUTH_URL, VITE_ENGINE_URL, B2_BUCKET (if using B2)
#    - apps/web/.env.production  -> VITE_ENGINE_URL (baked into client bundle)
#    - apps/worker/wrangler.jsonc -> CORS_ORIGIN, B2_BUCKET (if using B2)

# 4. Set optional integration secrets on apps/worker (Stripe, Delhivery, AI providers, B2, Sentry):
(cd apps/worker && pnpm exec wrangler secret put STRIPE_SECRET_KEY)
(cd apps/worker && pnpm exec wrangler secret put STRIPE_WEBHOOK_SECRET)
(cd apps/worker && pnpm exec wrangler secret put DELHIVERY_API_TOKEN)

# 5. Validate configs, apply migrations, build, and deploy apps/worker then apps/web:
pnpm deploy
```

`pnpm deploy` executes `node scripts/config.mjs --check` and refuses to deploy if any `REPLACE_WITH_*` or `YOUR-ENGINE-WORKER` placeholders remain.

---

## Backups, CI/CD & Baileys Patches

- **Encrypted Config Backups (`scripts/config.mjs`):**
  - `pnpm config:backup` / `pnpm config:restore` saves/restores your 5 gitignored local config/secret files into `.config-backup/`.
  - Append `--cloud` with `BACKUP_ENCRYPTION_KEY` (12+ chars) to encrypt client-side using **AES-256-GCM** (`PBKDF2-SHA256`, `600,000` iterations) and sync to Backblaze B2 (`config/config.json`).
- **Nightly Encrypted D1 Backups (`.github/workflows/d1-backup.yml`):** Runs daily at `03:00 UTC` (or manually via `workflow_dispatch`), exports remote D1, encrypts the SQL dump with `BACKUP_ENCRYPTION_KEY`, uploads it to Backblaze B2 under `backups/`, and prunes backups older than `BACKUP_RETENTION_DAYS` (default `30`).
- **CI Pipeline (`.github/workflows/ci.yml`):** Runs `lint`, `typecheck`, `test` (worker + web), `build`, and `check-patches` on every push/PR to `main`, and automatically deploys to Cloudflare when required repository secrets/variables are configured.

---

## Known Limitations

- **Shared Single D1 Database:** All workspaces share one D1 database (`whatsapp-ai`). Hot paths use composite indexes, trigger-maintained `entity_counts`, and keyset pagination, which comfortably serves small-to-medium self-hosted deployments; per-workspace D1 sharding is not yet implemented.
- **Semantic Search Only:** Message search relies on Vectorize embeddings (`@cf/baai/bge-m3`). Full-text SQLite FTS search is not enabled yet.
- **Unofficial WhatsApp Protocol:** Relies on Baileys (`7.0.0-rc14`) linked-device protocol rather than Meta's official Cloud API; upstream protocol changes can require patch updates, and aggressive messaging can trigger WhatsApp account bans.
- **Report-Only CSP:** `apps/web/src/server.ts` ships `Content-Security-Policy-Report-Only` by default so deployments can verify browser console cleanliness before enforcing strict CSP.

---

## FAQ

**Can I run this without Backblaze B2?**
Yes. All media uploads, Media Gallery assets, user avatars, catalogue PDFs, and dynamically generated Stripe QR PNGs automatically fall back to chunked D1 storage (`media_blobs`). Backblaze B2 is optional for offloading large media or storing nightly encrypted D1 backups.

**Can I use my own LLM instead of Cloudflare Workers AI?**
Yes. Under **Settings → AI Provider** (`/settings?tab=ai`), each workspace can independently select `cloudflare`, `gemini`, `openai`, `openrouter`, or `custom_openai` (any OpenAI-compatible `/chat/completions` endpoint), customize generator and classifier models, and run a live connection test.

**How does the AI agent avoid hallucinating prices, stock, or policies?**
The AI agent never relies on conversation memory for live commerce facts—a sanitizer strips price, stock, order, payment, and tracking phrases before saving summaries or episodic facts. Prices, tax, shipping, and stock are always queried live via backend tools (`search_products`, `check_stock`, `calculate_order`), and general store questions are grounded in Vectorize `wa-docs` with a configurable cosine similarity floor (`0.72` default).

**What happens when the AI agent cannot answer or a customer asks for a human?**
Either the `escalate_to_human` tool or automatic handoff-phrase detection creates an active ticket (`TKT-YYYYMMDD-XXXX`) on `/pipeline` (`agent_escalations`), posts a realtime `ticket-update` notification to the CRM, and pauses AI auto-replies on that conversation until a human team member moves the ticket to `completed`.

**What happens to unread WhatsApp messages received while the connection was turned off?**
When the master **WhatsApp & AI Connection** switch is turned ON, `agent_configs.enabled_at` is stamped to the current second. Messages arriving with an earlier timestamp are synced silently into the inbox without triggering keyword or AI auto-replies.

---

## License & Legal

Licensed under the [MIT License](./LICENSE). Provided **as is**, without warranty of any kind. The authors and contributors are not liable for WhatsApp account bans, lost data, payment disputes, or misuse of this software. See [DISCLAIMER.md](./DISCLAIMER.md), [CONTRIBUTING.md](./CONTRIBUTING.md), and [SECURITY.md](./SECURITY.md).

*WhatsApp is a trademark of WhatsApp LLC / Meta Platforms, Inc. Stripe and Delhivery are trademarks of their respective owners. This project is independent and uses these names solely to describe technical integrations.*
