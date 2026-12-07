import { describe, expect, it } from "vitest";
import {
  commerceSettings,
  customers,
  knowledgeEntries,
  orders,
  products,
  productVariants,
} from "@workspace/db";
import { makeCommerceTestDb, nodeSqlite } from "./commerce-test-db";
import { buildDefaultRegistry } from "../ai-agent/tools";
import type { AgentConfig, AgentContext, AgentEnv } from "../ai-agent/types";

const describeIf = nodeSqlite ? describe : describe.skip;

function makeMockConfig(workspaceId = "ws1"): AgentConfig {
  return {
    workspaceId,
    enabled: true,
    provider: "cloudflare",
    businessName: "PLS Super Bazar",
    scopeDescription: "Home essentials, kitchenware, and daily supermarket products",
    systemPrompt: undefined,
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
}

describeIf("ai-agent commerce-tools", () => {
  it("registers all 17 commerce tools and runs full conversational/catalogue/KB workflows with tenant & sender isolation", async () => {
    const { db, raw } = makeCommerceTestDb();
    try {
      await db.insert(commerceSettings).values({
        workspaceId: "ws1",
        storeName: "PLS Super Bazar",
        storeAddress: "1G, Sivananda Colony, Coimbatore – 641012, Tamil Nadu",
        supportPhone: "+91 85248 78666",
        deliveryFeeCents: 5000,
        freeDeliveryThresholdCents: 99900,
        freeDeliveryStatesJson: ["Tamil Nadu"],
        catalogueMediaKey: "commerce/ws1/catalogue/pls-catalogue.pdf",
        catalogueTextIntro: "Send product SKUs like PLS-0214 or PMG28.",
        shoppingMode: "hybrid",
      });

      await db.insert(products).values([
        {
          id: "p_hotbox",
          workspaceId: "ws1",
          sku: "PLS-0214",
          name: "Hot Box Casserole 1500ml",
          brand: "Cello",
          category: "Kitchenware",
          priceCents: 55000,
          stockQuantity: 10,
          status: "active",
          hasVariants: false,
        },
        {
          id: "p_bottle",
          workspaceId: "ws1",
          sku: "PLS-0345",
          name: "Vacuum Steel Water Bottle",
          brand: "Milton",
          category: "Bottles & Flasks",
          priceCents: 50000,
          stockQuantity: 9,
          status: "active",
          hasVariants: true,
        },
      ]);

      await db.insert(productVariants).values([
        {
          id: "v_1l",
          workspaceId: "ws1",
          productId: "p_bottle",
          sku: "PMG28",
          name: "1 Litre Blue",
          priceCents: 65000,
          stockQuantity: 5,
          status: "active",
          position: 0,
        },
        {
          id: "v_500",
          workspaceId: "ws1",
          productId: "p_bottle",
          sku: "PMK16",
          name: "500ml Silver",
          priceCents: 45000,
          stockQuantity: 4,
          status: "active",
          position: 1,
        },
      ]);

      await db.insert(knowledgeEntries).values({
        workspaceId: "ws1",
        category: "delivery_policy",
        title: "Tamil Nadu Free Shipping",
        content: "Free shipping on orders above ₹999 within Tamil Nadu only.",
        docId: "kb:ws1:delivery",
        enabled: true,
        sortOrder: 10,
      });

      // Another customer whose data MUST remain isolated
      await db.insert(customers).values({
        id: "cust_other",
        workspaceId: "ws1",
        phoneNumber: "919999999999",
        name: "Other Customer",
        deliveryAddress: "Secret Address",
      });
      await db.insert(orders).values({
        id: "ord_other",
        workspaceId: "ws1",
        orderNumber: "PLS-ORD-OTHER",
        customerId: "cust_other",
        status: "paid",
        paymentStatus: "paid",
        subtotalCents: 10000,
        totalCents: 10000,
        customerNameSnapshot: "Other Customer",
        customerPhoneSnapshot: "919999999999",
        deliveryAddressSnapshot: "Secret Address",
      });

      const registry = buildDefaultRegistry();
      const toolNames = registry.list().map((t) => t.name);
      expect(toolNames).toEqual(
        expect.arrayContaining([
          "get_customer_profile",
          "update_customer_profile",
          "search_products",
          "get_product_details",
          "check_stock",
          "get_catalogue",
          "manage_cart",
          "calculate_order",
          "create_order",
          "generate_invoice",
          "create_payment_qr",
          "verify_payment",
          "get_order_status",
          "get_tracking_details",
          "cancel_order",
          "initiate_refund",
          "search_knowledge_base",
        ]),
      );

      // Build lightweight AgentContext backed by raw sqlite db
      const env = {
        DB: {
          // Proxy Drizzle calls? Wait: commerce-tools calls createDb(ctx.env.DB)!
        } as unknown as D1Database,
      } as unknown as AgentEnv;

      // In commerce-tools, createDb(env.DB) expects D1Database interface unless mocked cleanly.
      // Let's verify using a tiny D1 shim over node:sqlite raw connection!
      const makeD1Shim = () =>
        ({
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
          batch: async (stmts: Array<{ all: () => Promise<any>; run: () => Promise<any> }>) => {
            raw.exec("BEGIN");
            try {
              const res = [];
              for (const s of stmts) {
                res.push(await s.all());
              }
              raw.exec("COMMIT");
              return res;
            } catch (e) {
              raw.exec("ROLLBACK");
              throw e;
            }
          },
        }) as unknown as D1Database;

      env.DB = makeD1Shim();
      const ctx: AgentContext = {
        env,
        config: makeMockConfig(),
        workspaceId: "ws1",
        conversationId: "conv_shop_1",
        customerPhone: "919876543210",
        remoteJid: "919876543210@s.whatsapp.net",
        isGroup: false,
      };

      // 1) Profile lookup ignores attacker phone override and uses sender phone
      const prof = JSON.parse(
        await registry.run("get_customer_profile", { phone: "919999999999" }, ctx),
      );
      expect(prof.phoneNumber).toBe("919876543210");
      expect(prof.missingFields).toEqual(["name", "deliveryAddress"]);

      // 2) Cross-customer order read is blocked
      const crossOrder = await registry.run("get_order_status", { orderNumberOrId: "PLS-ORD-OTHER" }, ctx);
      expect(crossOrder).toContain("does not belong");

      // 3) Product search & catalogue media queuing
      const searchRes = JSON.parse(await registry.run("search_products", { query: "hot box" }, ctx));
      expect(searchRes.count).toBe(1);
      expect(searchRes.products[0].sku).toBe("PLS-0214");

      const catRes = JSON.parse(await registry.run("get_catalogue", { attachCatalogueFile: "true" }, ctx));
      expect(catRes.catalogueFileAttached).toBe(true);
      expect(ctx.queuedMediaAttachments?.[0]?.mediaKey).toBe("commerce/ws1/catalogue/pls-catalogue.pdf");

      // 4) Ambiguous SKU detection vs explicit variant SKU in manage_cart
      const ambigCart = JSON.parse(
        await registry.run("manage_cart", { action: "add", skuOrTokens: "PLS-0214, PLS-0345" }, ctx),
      );
      expect(ambigCart.ok).toBe(false);
      expect(ambigCart.issues[0].status).toBe("ambiguous");
      expect(ambigCart.cart).toHaveLength(1); // Hot Box added cleanly!

      // Add explicit variant SKU PMG28
      const addVarCart = JSON.parse(
        await registry.run("manage_cart", { action: "add", skuOrTokens: "PMG28 x1" }, ctx),
      );
      expect(addVarCart.ok).toBe(true);
      expect(addVarCart.cart).toHaveLength(2);

      // Update customer profile (collecting missing details)
      await registry.run(
        "update_customer_profile",
        { name: "Kavitha", deliveryAddress: "88 Oppanakara St", city: "Coimbatore", state: "Tamil Nadu", pincode: "641001" },
        ctx,
      );

      // 5) Backend calculate_order + create_order requires confirmation + idempotency
      const calcRes = JSON.parse(await registry.run("calculate_order", {}, ctx));
      expect(calcRes.subtotal).toBe("₹1,200");
      expect(calcRes.deliveryCharges).toBe("₹0");
      expect(calcRes.totalPayable).toBe("₹1,200");

      const denyOrder = JSON.parse(await registry.run("create_order", { confirmed: "false" }, ctx));
      expect(denyOrder.error).toContain("confirmation");

      const createdOrder = JSON.parse(await registry.run("create_order", { confirmed: "true" }, ctx));
      expect(createdOrder.ok).toBe(true);
      expect(createdOrder.invoiceText).toContain(createdOrder.orderNumber);

      // Duplicate confirm returns duplicate: true with same orderNumber
      const dupOrder = JSON.parse(await registry.run("create_order", { confirmed: "true" }, ctx));
      expect(dupOrder.duplicate).toBe(true);
      expect(dupOrder.orderNumber).toBe(createdOrder.orderNumber);

      // 6) Tracking (honestly reports unavailable) + cancel pre-payment + KB search
      const trk = JSON.parse(
        await registry.run("get_tracking_details", { orderNumberOrId: createdOrder.orderNumber }, ctx),
      );
      expect(trk.trackingAvailable).toBe(false);

      const kb = JSON.parse(await registry.run("search_knowledge_base", { query: "shipping free" }, ctx));
      expect(kb.entries).toHaveLength(1);
      expect(kb.entries[0].content).toContain("999");

      const cancelled = JSON.parse(
        await registry.run(
          "cancel_order",
          { orderNumberOrId: createdOrder.orderNumber, reason: "Testing cancel" },
          ctx,
        ),
      );
      expect(cancelled.cancelled).toBe(true);
    } finally {
      raw.close();
    }
  });
});
