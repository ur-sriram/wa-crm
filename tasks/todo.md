# Task Checklist: AI-Powered WhatsApp Retail CRM (PLS Super Bazar)

Source Plan: [implementation_plan.md](file:///C:/Users/VICTUS/.gemini/antigravity/brain/19a23721-5a6c-4e92-ae9e-ded3919fa289/implementation_plan.md)

## Phase 1: Foundation — Database Schema, Shared Helpers & RBAC
- [x] Task 1: Commerce Drizzle schema & SQLite migration + `entity_counts` triggers
- [x] Task 2: Shared commerce calculations, SKU parser & RBAC permissions
- [x] Checkpoint 1: Apply local D1 migration, typecheck, and `sync-batch.test.ts` pass

## Phase 2: Product Catalog, Variants & Atomic Inventory
- [x] Task 3: Worker catalog & atomic inventory service + concurrent oversell tests
- [x] Task 4: Products CRUD & Variants Admin UI (`/products`)
- [x] Task 5: Inventory & Stock Movement Admin UI (`/inventory`)
- [x] Checkpoint 2: Products, variants, low-stock warnings, and inventory ledger verified

## Phase 3: Customer CRM & Order Management Backend + UI
- [x] Task 6: Customer CRM service & Contacts/Inbox CRM enrichment
- [x] Task 7: Order creation, snapshot billing & invoice service (`apps/worker`)
- [x] Task 8: Orders Management UI (`/orders`) & Order Detail Sheet
- [x] Checkpoint 3: CRM profile resolution, atomic order creation, and `/orders` UI verified

## Phase 4: Cashfree UPI QR Payments, Webhooks, Cancellations & Refunds
- [x] Task 9: Cashfree PG client, UPI QR generator & HMAC-SHA256 webhook verifier
- [x] Task 10: Payment & Refund orchestration + Worker webhook/commerce routes + Scheduler expiry
- [x] Task 11: Wire Orders UI cancellation/refund & payment verification actions
- [x] Checkpoint 4: Cashfree signatures, QR flow, retries, cancellations, and refunds verified

## Phase 5: WhatsApp AI Sales Agent Tools & Media-Capable Pipeline
- [x] Task 12: Implement all 15+ commerce AI tools & `ToolRegistry` wiring
- [x] Task 13: Multi-turn AI sales loop, shopping state injection & prompt/guardrails
- [x] Task 14: Media-capable WhatsApp reply delivery & interactive shopping limiter
- [x] Checkpoint 5: AI tool loop, QR image dispatch plumbing, and guardrails verified

## Phase 6: Knowledge Base, Commerce Settings & Dashboard Overview
- [x] Task 15: Structured Knowledge Base UI & Vectorize sync (`/knowledge`)
- [x] Task 16: Commerce, Payment & AI Agent Shopping Settings
- [x] Task 17: Dashboard Overview (`/dashboard`), Sidebar & Realtime Cache Sync
- [x] Checkpoint 6: Full Admin Dashboard UI typecheck & lint verified

## Phase 7: PLS Catalog Importer, E2E Workflows & Final Verification
- [x] Task 18: Comprehensive E2E Workflow Test Suite (Workflows 1–10)
- [x] Task 19: PLS Super Bazar real data importer (`docs/files`), Web UI tests & Docs
- [x] Checkpoint 7: All CI checks (`cf-typegen:ci`, `typecheck`, `lint`, `test`, `build`, `check-patches`) pass
