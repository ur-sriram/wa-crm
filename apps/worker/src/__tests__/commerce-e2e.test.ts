import { describe, expect, it } from "vitest";
import {
  and,
  commerceSettings,
  customers,
  eq,
  knowledgeEntries,
  orders,
  products,
  productVariants,
} from "@workspace/db";
import { makeCommerceTestDb, nodeSqlite } from "./commerce-test-db";
import { handleAgentMessage } from "../ai-agent/agent";
import { buildDefaultRegistry } from "../ai-agent/tools";
import type { AgentConfig, AgentContext, AgentEnv } from "../ai-agent/types";
import { updateOrderStatusAndTracking } from "../commerce/order-service";
import { processStripeWebhook } from "../commerce/payment-service";

const describeIf = nodeSqlite ? describe : describe.skip;

function createD1Shim(raw: NonNullable<typeof nodeSqlite>["DatabaseSync"]["prototype"]) {
  return {
    prepare: (sqlText: string) => {
      const stmt = raw.prepare(sqlText);
      const runWith = (params: unknown[]) => {
        const all = () => stmt.all(...(params as any[]));
        return {
          bind: (...bound: unknown[]) => runWith(bound),
          first: async (col?: string) => {
            const row = stmt.get(...(params as any[])) as Record<string, unknown> | undefined;
            if (!row) return null;
            return col ? row[col] : row;
          },
          all: async () => ({ results: all(), success: true, meta: {} }),
          raw: async () => {
            (stmt as any).setReturnArrays?.(true);
            return stmt.all(...(params as any[]));
          },
          run: async () => {
            if (/\breturning\b/i.test(sqlText)) {
              return { results: all(), success: true, meta: {} };
            }
            stmt.run(...(params as any[]));
            return { results: [], success: true, meta: {} };
          },
        };
      };
      return runWith([]);
    },
    batch: async (stmts: Array<{ all: () => Promise<any> }>) => {
      raw.exec("BEGIN");
      try {
        const res = [];
        for (const s of stmts) res.push(await s.all());
        raw.exec("COMMIT");
        return res;
      } catch (e) {
        raw.exec("ROLLBACK");
        throw e;
      }
    },
  } as unknown as D1Database;
}

async function signStripeWebhook(ts: number, rawBody: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(`${ts}.${rawBody}`));
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `t=${ts},v1=${hex}`;
}

describeIf("End-to-End Retail Workflows 1–10 (PLS Super Bazar)", () => {
  it("executes conversational & catalogue shopping, CRM reuse, idempotent ordering, Stripe Dynamic QR + webhooks, tracking, refunds, KB, and tenant isolation", async () => {
    const { db, raw } = makeCommerceTestDb();
    const originalFetch = globalThis.fetch;
    try {
      raw.exec(`INSERT INTO organization (id, name, slug, created_at) VALUES ('ws2', 'Other Shop', 'other', 0)`);

      await db.insert(commerceSettings).values({
        workspaceId: "ws1",
        storeName: "PLS Super Bazar",
        storeAddress: "1G, Sivananda Colony, Coimbatore – 641012, Tamil Nadu",
        supportPhone: "+91 85248 78666",
        deliveryFeeCents: 6000,
        freeDeliveryThresholdCents: 99900,
        freeDeliveryStatesJson: ["Tamil Nadu"],
        catalogueMediaKey: "commerce/ws1/catalogue.pdf",
        shoppingMode: "hybrid",
      });

      await db.insert(products).values([
        {
          id: "p_hotbox_a",
          workspaceId: "ws1",
          sku: "PLS-0214",
          name: "Hot Box 1000ml Classic",
          brand: "Cello",
          category: "Kitchenware",
          priceCents: 45000,
          stockQuantity: 10,
          status: "active",
          hasVariants: false,
        },
        {
          id: "p_hotbox_b",
          workspaceId: "ws1",
          sku: "PLS-0215",
          name: "Hot Box 2000ml Family Pack",
          brand: "Milton",
          category: "Kitchenware",
          priceCents: 75000,
          stockQuantity: 5,
          status: "active",
          hasVariants: false,
        },
        {
          id: "p_bottle",
          workspaceId: "ws1",
          sku: "PLS-0345",
          name: "Stainless Water Bottle",
          brand: "Milton",
          category: "Bottles",
          priceCents: 55000,
          stockQuantity: 8,
          status: "active",
          hasVariants: true,
        },
      ]);

      await db.insert(productVariants).values([
        {
          id: "v_bottle_blue",
          workspaceId: "ws1",
          productId: "p_bottle",
          sku: "PMG28",
          name: "1000ml Matte Blue",
          priceCents: 60000,
          stockQuantity: 4,
          status: "active",
          position: 0,
        },
        {
          id: "v_bottle_steel",
          workspaceId: "ws1",
          productId: "p_bottle",
          sku: "PMK16",
          name: "750ml Silver",
          priceCents: 45000,
          stockQuantity: 4,
          status: "active",
          position: 1,
        },
      ]);

      await db.insert(knowledgeEntries).values([
        {
          workspaceId: "ws1",
          category: "delivery_policy",
          title: "Shipping Rule",
          content: "Free shipping on orders above ₹999 within Tamil Nadu only.",
          docId: "kb:ws1:del",
          enabled: true,
          sortOrder: 10,
        },
        {
          workspaceId: "ws1",
          category: "return_policy",
          title: "Return & Unboxing Video Policy",
          content: "Report physical damage within 24 hours with an unedited package-opening video.",
          docId: "kb:ws1:ret",
          enabled: true,
          sortOrder: 9,
        },
      ]);

      // Pre-seed existing customer (Workflow 3)
      await db.insert(customers).values({
        id: "cust_existing",
        workspaceId: "ws1",
        phoneNumber: "919800000002",
        name: "Ramesh Kumar",
        deliveryContactPhone: "919800000002",
        deliveryAddress: "14 Nehru Stadium Road",
        city: "Coimbatore",
        state: "Tamil Nadu",
        pincode: "641018",
      });

      // Mock Stripe HTTP responses cleanly for workflows 5, 6, 8
      let verifyCount = 0;
      let sessCount = 0;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/v1/checkout/sessions")) {
          sessCount++;
          return new Response(
            JSON.stringify({
              id: `cs_e2e_${sessCount}`,
              url: `https://checkout.stripe.com/c/pay/cs_e2e_${sessCount}`,
              payment_status: "unpaid",
              status: "open",
            }),
          );
        }
        if (url.includes("/v1/checkout/sessions/cs_e2e_")) {
          verifyCount++;
          if (verifyCount === 1) {
            return new Response(
              JSON.stringify({
                id: "cs_e2e_2",
                payment_status: "unpaid",
                status: "open",
              }),
            );
          }
          return new Response(
            JSON.stringify({
              id: "cs_e2e_2",
              payment_status: "paid",
              status: "complete",
              payment_intent: { id: "pi_e2e_ok" },
              amount_total: 51000,
              currency: "inr",
            }),
          );
        }
        if (url.endsWith("/v1/refunds")) {
          return new Response(JSON.stringify({ id: "re_e2e_1", status: "pending", amount: 51000, currency: "inr" }));
        }
        return new Response("{}", { status: 200 });
      });

      const kvStore = new Map<string, string>();
      const config: AgentConfig = {
        workspaceId: "ws1",
        enabled: true,
        provider: "cloudflare",
        businessName: "PLS Super Bazar",
        scopeDescription: "Home essentials & kitchenware",
        replyInGroups: false,
        models: {
          classifier: "@cf/meta/llama-3.2-3b-instruct",
          generator: "@cf/google/gemma-4-26b-a4b-it",
          embedding: "@cf/baai/bge-m3",
        },
        maxContextChunks: 5,
        similarityThreshold: 0.45,
        cacheTtlSeconds: 3600,
      };

      const env = {
        DB: createD1Shim(raw),
        STRIPE_SECRET_KEY: "sk_test_e2e_123",
        STRIPE_WEBHOOK_SECRET: "whsec_e2e_sec",
        REPLY_CACHE: {
          get: async (k: string) => kvStore.get(k) ?? null,
          put: async (k: string, v: string) => {
            kvStore.set(k, v);
          },
          delete: async (k: string) => {
            kvStore.delete(k);
          },
        } as unknown as KVNamespace,
        AGENT_VECTORIZE: {
          query: async () => ({ matches: [] }),
        } as unknown as VectorizeIndex,
        AI: {
          run: async (model: string, body: any) => {
            if (model === config.models.classifier) {
              return { response: "SUPPORT" };
            }
            if (model === config.models.embedding) {
              return { data: [[0.1, 0.2]] };
            }
            const msgs = body.messages as Array<{ role: string; content: string | null }>;
            const lastMsg = msgs[msgs.length - 1];
            const firstUser = msgs.find((m) => m.role === "user")?.content ?? "";

            // Scripted multi-turn Gemma 4 OpenAI format LLM calls
            if (lastMsg.role === "user" && firstUser.includes("Do you have hot boxes")) {
              return {
                choices: [
                  {
                    message: {
                      role: "assistant",
                      content: "",
                      tool_calls: [
                        {
                          id: "call_hb",
                          type: "function",
                          function: { name: "search_products", arguments: '{"query":"hot box"}' },
                        },
                      ],
                    },
                  },
                ],
              };
            }
            if (lastMsg.role === "tool" && firstUser.includes("Do you have hot boxes")) {
              return {
                choices: [
                  {
                    message: {
                      role: "assistant",
                      content:
                        "Yes! We have Hot Box 1000ml Classic (PLS-0214, ₹450) and Hot Box 2000ml Family Pack (PLS-0215, ₹750).",
                    },
                  },
                ],
              };
            }
            if (lastMsg.role === "user" && firstUser.includes("Send catalogue")) {
              return {
                choices: [
                  {
                    message: {
                      role: "assistant",
                      content: "",
                      tool_calls: [
                        {
                          id: "call_cat",
                          type: "function",
                          function: { name: "get_catalogue", arguments: '{"attachCatalogueFile":"true"}' },
                        },
                      ],
                    },
                  },
                ],
              };
            }
            if (lastMsg.role === "tool" && firstUser.includes("Send catalogue")) {
              return {
                choices: [
                  {
                    message: {
                      role: "assistant",
                      content: "Welcome to PLS Super Bazar! Here is our product catalogue.",
                    },
                  },
                ],
              };
            }
            return {
              choices: [
                {
                  message: {
                    role: "assistant",
                    content: "Welcome to PLS Super Bazar! How can I help you today?",
                  },
                },
              ],
            };
          },
        } as unknown as Ai,
      } as unknown as AgentEnv;

      // Workflow 1 + Cache Bypass check: handleAgentMessage multi-turn AI runs without caching commerce replies
      const r1 = await handleAgentMessage(env, config, {
        message: "Do you have hot boxes?",
        conversationId: "conv_w1",
        remoteJid: "919800000001@s.whatsapp.net",
      });
      expect(r1.usedTools).toContain("search_products");
      expect(r1.text).toContain("PLS-0214");
      expect(r1.cached).toBe(false);

      // Verify commerce reply was NEVER cached into KV so repeated shopping intents always execute live DB tools
      const r1Again = await handleAgentMessage(env, config, {
        message: "Do you have hot boxes?",
        conversationId: "conv_w1",
        remoteJid: "919800000001@s.whatsapp.net",
      });
      expect(r1Again.cached).toBe(false);
      expect(r1Again.usedTools).toContain("search_products");

      // Workflow 2: Catalogue attachment queued cleanly via agent turn
      const rCat = await handleAgentMessage(env, config, {
        message: "Send catalogue",
        conversationId: "conv_w2",
        remoteJid: "919800000002@s.whatsapp.net",
      });
      expect(rCat.usedTools).toContain("get_catalogue");
      expect(rCat.mediaAttachments?.[0]?.mediaKey).toBe("commerce/ws1/catalogue.pdf");

      // Run direct tool chain across Workflows 2–10 with real SQLite transactions
      const registry = buildDefaultRegistry();
      const ctxNewCustomer: AgentContext = {
        env,
        config,
        workspaceId: "ws1",
        conversationId: "conv_w1",
        customerPhone: "919800000001",
        remoteJid: "919800000001@s.whatsapp.net",
        isGroup: false,
      };

      // Workflow 2: parse mixed valid + ambiguous + invalid SKU text
      const batchCart = JSON.parse(
        await registry.run("manage_cart", { action: "add", skuOrTokens: "PLS-0214, PLS-0345, PLS-9999" }, ctxNewCustomer),
      );
      expect(batchCart.ok).toBe(false);
      expect(batchCart.issues.map((i: any) => i.status).sort()).toEqual(["ambiguous", "not_found"]);

      // Resolve variant PMG28 (₹600) + existing PLS-0214 (₹450) -> total ₹1,050 >= ₹999 (TN free delivery!)
      const addedVar = JSON.parse(
        await registry.run("manage_cart", { action: "add", skuOrTokens: "PMG28 x1" }, ctxNewCustomer),
      );
      expect(addedVar.ok).toBe(true);

      // Workflow 1 & 3: New customer updates missing details; existing customer reuses CRM details
      await registry.run(
        "update_customer_profile",
        { name: "Divya S", deliveryAddress: "50 Cross Cut Rd", city: "Coimbatore", state: "Tamil Nadu", pincode: "641012" },
        ctxNewCustomer,
      );
      const existingCtx: AgentContext = {
        env,
        config,
        workspaceId: "ws1",
        conversationId: "conv_w3",
        customerPhone: "919800000002",
        remoteJid: "919800000002@s.whatsapp.net",
        isGroup: false,
      };
      const existingProf = JSON.parse(await registry.run("get_customer_profile", {}, existingCtx));
      expect(existingProf.missingFields).toEqual([]);
      expect(existingProf.name).toBe("Ramesh Kumar");

      // Workflow 4: Calculate order -> Confirm -> Duplicate confirmation ignored idempotently
      const calc = JSON.parse(await registry.run("calculate_order", {}, ctxNewCustomer));
      expect(calc.totalPayable).toBe("₹1,050");
      expect(calc.deliveryCharges).toBe("₹0");

      const ord1 = JSON.parse(await registry.run("create_order", { confirmed: "true" }, ctxNewCustomer));
      const ord1Dup = JSON.parse(await registry.run("create_order", { confirmed: "true" }, ctxNewCustomer));
      expect(ord1.ok).toBe(true);
      expect(ord1Dup.duplicate).toBe(true);
      expect(ord1Dup.orderNumber).toBe(ord1.orderNumber);

      // Workflow 5: Stripe Dynamic QR + webhook verification
      const qr = JSON.parse(
        await registry.run(
          "create_payment_qr",
          { orderNumberOrId: ord1.orderNumber, customerApprovedPayment: "true" },
          ctxNewCustomer,
        ),
      );
      expect(qr.ok).toBe(true);
      expect(qr.provider).toBe("stripe");
      expect(qr.qrImageAttached).toBe(true);
      const whPayload = JSON.stringify({
        id: "evt_e2e_paid_1",
        type: "checkout.session.completed",
        created: 1735001234,
        data: {
          object: {
            id: qr.cfOrderId,
            object: "checkout.session",
            payment_status: "paid",
            payment_intent: "pi_e2e_wh_1",
            amount_total: 105000,
            currency: "inr",
          },
        },
      });
      const ts = 1735001234;
      const whRes = await processStripeWebhook(db, env, {
        rawBody: whPayload,
        signatureHeader: await signStripeWebhook(ts, whPayload, "whsec_e2e_sec"),
        nowSeconds: ts + 5,
      });
      expect(whRes.verified).toBe(true);
      expect(whRes.paidOrder?.paymentStatus).toBe("paid");

      // Workflow 7: Tracking honestly unavailable before dispatch -> returns verified tracking after admin update
      const trkBefore = JSON.parse(
        await registry.run("get_tracking_details", { orderNumberOrId: ord1.orderNumber }, ctxNewCustomer),
      );
      expect(trkBefore.trackingAvailable).toBe(false);
      await updateOrderStatusAndTracking(db, "ws1", ord1.orderId, {
        status: "shipped",
        trackingId: "ST-99881",
        trackingUrl: "https://track.example/ST-99881",
        courierName: "ST Courier",
      });
      const trkAfter = JSON.parse(
        await registry.run("get_tracking_details", { orderNumberOrId: ord1.orderNumber }, ctxNewCustomer),
      );
      expect(trkAfter.trackingAvailable).toBe(true);
      expect(trkAfter.trackingId).toBe("ST-99881");

      // Workflow 8 (delivered/shipped blocks auto-cancel)
      const cancelShipped = JSON.parse(
        await registry.run("cancel_order", { orderNumberOrId: ord1.orderNumber, reason: "Late" }, ctxNewCustomer),
      );
      expect(cancelShipped.cancelled).toBe(false);
      expect(cancelShipped.requiresManagerApproval).toBe(true);

      // Workflow 6 & 8b: Existing customer order fails payment once -> retries/verifies SUCCESS -> cancels pre-dispatch + Cashfree refund + restock
      await registry.run("manage_cart", { action: "add", skuOrTokens: "PLS-0214 x1" }, existingCtx);
      await registry.run("calculate_order", {}, existingCtx);
      const ord2 = JSON.parse(await registry.run("create_order", { confirmed: "true" }, existingCtx));
      await registry.run(
        "create_payment_qr",
        { orderNumberOrId: ord2.orderNumber, customerApprovedPayment: "true" },
        existingCtx,
      );

      const failVerify = JSON.parse(
        await registry.run("verify_payment", { orderNumberOrId: ord2.orderNumber }, existingCtx),
      );
      expect(failVerify.verifiedPaid).toBe(false);
      expect(failVerify.paymentStatus).toBe("pending");

      const okVerify = JSON.parse(
        await registry.run("verify_payment", { orderNumberOrId: ord2.orderNumber }, existingCtx),
      );
      expect(okVerify.verifiedPaid).toBe(true);

      const paidCancel = JSON.parse(
        await registry.run("cancel_order", { orderNumberOrId: ord2.orderNumber, reason: "Wrong size" }, existingCtx),
      );
      expect(paidCancel.cancelled).toBe(true);
      expect(paidCancel.refundInitiated).toBe(true);
      expect((await db.select().from(products).where(eq(products.id, "p_hotbox_a")).get())?.stockQuantity).toBe(9); // 10 - ord1(1) + ord2(1-1)

      // Workflow 9: Knowledge Base
      const kb = JSON.parse(await registry.run("search_knowledge_base", { query: "unboxing video" }, existingCtx));
      expect(kb.entries[0]?.content).toContain("24 hours");

      // Workflow 10: Cross-tenant & cross-customer isolation
      const crossWsCtx: AgentContext = {
        ...existingCtx,
        workspaceId: "ws2",
      };
      const crossSearch = JSON.parse(await registry.run("search_products", { query: "Hot Box" }, crossWsCtx));
      expect(crossSearch.count).toBe(0);
      const crossOrd = await registry.run("get_order_status", { orderNumberOrId: ord1.orderNumber }, existingCtx);
      expect(crossOrd).toContain("does not belong");
      expect((await db.select().from(orders).where(and(eq(orders.workspaceId, "ws2")))).length).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
      raw.close();
    }
  });
});
