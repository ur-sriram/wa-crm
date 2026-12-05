import { describe, expect, it, beforeEach } from "vitest";
import { products, productVariants, inventoryMovements } from "@workspace/db";
import {
  InsufficientStockError,
  adjustStock,
  checkStock,
  getProductDetails,
  releaseStockItems,
  reserveStockItems,
  searchProducts,
  validateSkuSelections,
} from "../commerce/catalog-service";
import { makeCommerceTestDb, nodeSqlite } from "./commerce-test-db";

describe.skipIf(!nodeSqlite)("catalog and atomic inventory service", () => {
  let ctx: ReturnType<typeof makeCommerceTestDb>;

  beforeEach(async () => {
    ctx = makeCommerceTestDb();
    await ctx.db.insert(products).values([
      {
        id: "prod-hotbox",
        workspaceId: "ws1",
        sku: "PLS-0032",
        name: "LLM Hot Box Stainless Steel Casserole",
        division: "Kitchen Storage & Dining",
        category: "Hot Box & Lunch Box",
        collectionsJson: ["Hot Box & Lunch Box", "Kitchen Storage"],
        brand: "LLM",
        description: "Heat retention stainless steel casserole",
        priceCents: 145000,
        originalPriceCents: 224000,
        stockQuantity: 12,
        lowStockThreshold: 5,
        status: "active",
        hasVariants: true,
      },
      {
        id: "prod-bottle",
        workspaceId: "ws1",
        sku: "PLS-0605",
        name: "Warmeo Rio Stainless Steel Water Bottle 1000 ML",
        division: "Kitchen Storage & Dining",
        category: "Water Bottles & Flasks",
        collectionsJson: ["Water Bottles & Flasks"],
        brand: "Warmeo",
        priceCents: 37500,
        originalPriceCents: 57500,
        stockQuantity: 2,
        lowStockThreshold: 5,
        status: "active",
        hasVariants: false,
      },
      {
        id: "prod-inactive",
        workspaceId: "ws1",
        sku: "PLS-0999",
        name: "Discontinued Kettle",
        category: "Small Appliances",
        priceCents: 99900,
        stockQuantity: 10,
        lowStockThreshold: 3,
        status: "inactive",
        hasVariants: false,
      },
    ]);

    await ctx.db.insert(productVariants).values([
      {
        id: "var-hb-small",
        workspaceId: "ws1",
        productId: "prod-hotbox",
        sku: "HB-S",
        name: "Small (1000ml)",
        priceCents: 145000,
        stockQuantity: 10,
        lowStockThreshold: 3,
        status: "active",
        position: 0,
      },
      {
        id: "var-hb-large",
        workspaceId: "ws1",
        productId: "prod-hotbox",
        sku: "HB-L",
        name: "Large (2500ml)",
        priceCents: 195000,
        stockQuantity: 2,
        lowStockThreshold: 3,
        status: "active",
        position: 1,
      },
    ]);
  });

  it("searches products by keyword, brand, max price, and SKU", async () => {
    const byKeyword = await searchProducts(ctx.db, "ws1", { query: "hot box" });
    expect(byKeyword).toHaveLength(1);
    expect(byKeyword[0].sku).toBe("PLS-0032");
    expect(byKeyword[0].variants).toHaveLength(2);

    const byBudget = await searchProducts(ctx.db, "ws1", { maxPriceCents: 50000, inStockOnly: true });
    expect(byBudget.map((p) => p.sku)).toEqual(["PLS-0605"]);

    const byVariantSku = await getProductDetails(ctx.db, "ws1", "hb-l");
    expect(byVariantSku?.product.id).toBe("prod-hotbox");
    expect(byVariantSku?.matchedVariant?.id).toBe("var-hb-large");
  });

  it("matches colloquial queries such as 'hotbox' and 'do u have hotbox'", async () => {
    for (const query of ["hotbox", "do u have hotbox", "hot box", "PLS-0032"]) {
      const results = await searchProducts(ctx.db, "ws1", { query });
      expect(results.map((p) => p.sku)).toContain("PLS-0032");
    }
  });

  it("distinguishes stock statuses and flags ambiguous multi-variant SKU selections", async () => {
    const hb = await checkStock(ctx.db, "ws1", { skuOrId: "PLS-0032" });
    expect(hb.found && "needsVariantSelection" in hb && hb.needsVariantSelection).toBe(true);

    const bottle = await checkStock(ctx.db, "ws1", { skuOrId: "PLS-0605" });
    expect(bottle.stockStatus).toBe("low_stock");

    const inactive = await checkStock(ctx.db, "ws1", { skuOrId: "PLS-0999" });
    expect(inactive.stockStatus).toBe("inactive");
    expect(inactive.canFulfill).toBe(false);

    const validation = await validateSkuSelections(ctx.db, "ws1", "PLS-0032, PLS-0605, PLS-4040");
    expect(validation.map((v) => v.status)).toEqual(["ambiguous", "resolved", "not_found"]);
  });

  it("reserves stock atomically, prevents concurrent overselling, and compensates partial batch failure", async () => {
    // Two concurrent reservations for 2 units of HB-L (only 2 in stock): only one succeeds.
    const results = await Promise.allSettled([
      reserveStockItems(ctx.db, "ws1", "ord-1", [
        { productId: "prod-hotbox", variantId: "var-hb-large", sku: "HB-L", quantity: 2 },
      ]),
      reserveStockItems(ctx.db, "ws1", "ord-2", [
        { productId: "prod-hotbox", variantId: "var-hb-large", sku: "HB-L", quantity: 2 },
      ]),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(InsufficientStockError);

    // Multi-item failure on item 2 must roll back item 1.
    await expect(
      reserveStockItems(ctx.db, "ws1", "ord-fail", [
        { productId: "prod-hotbox", variantId: "var-hb-small", sku: "HB-S", quantity: 3 },
        { productId: "prod-bottle", variantId: null, sku: "PLS-0605", quantity: 99 },
      ]),
    ).rejects.toBeInstanceOf(InsufficientStockError);

    const smallCheck = await checkStock(ctx.db, "ws1", { skuOrId: "HB-S" });
    expect(smallCheck.availableQuantity).toBe(10);

    // Release restores stock + writes inventory movement.
    await releaseStockItems(
      ctx.db,
      "ws1",
      "ord-1",
      [{ productId: "prod-hotbox", variantId: "var-hb-large", sku: "HB-L", quantity: 2 }],
      "release",
      "Order cancelled before payment",
    );
    const largeAfter = await checkStock(ctx.db, "ws1", { skuOrId: "HB-L" });
    expect(largeAfter.availableQuantity).toBe(2);

    // Manual adjustment syncs parent total & logs ledger.
    const adj = await adjustStock(ctx.db, "ws1", {
      productId: "prod-hotbox",
      variantId: "var-hb-small",
      delta: 5,
      type: "restock",
      reason: "Supplier shipment",
      actorUserId: "admin-1",
    });
    expect(adj).toEqual({ balanceAfter: 15, delta: 5 });

    const parentAfter = await getProductDetails(ctx.db, "ws1", "PLS-0032");
    expect(parentAfter?.product.stockQuantity).toBe(17);

    const movs = await ctx.db.select().from(inventoryMovements).all();
    expect(movs.length).toBeGreaterThanOrEqual(3);
  });
});
