import {
  and,
  asc,
  classifyStockStatus,
  commerceSettings,
  desc,
  eq,
  inArray,
  inventoryMovements,
  ne,
  normalizeProductQuery,
  or,
  parseSkuTokens,
  products,
  productVariants,
  sql,
} from "@workspace/db";
import type { Db, ParsedSkuToken } from "@workspace/db";
import { buildAuditLogStatement } from "./audit";

export type StockStatus = "in_stock" | "low_stock" | "out_of_stock" | "inactive" | "unavailable";

export interface CatalogVariantView {
  id: string;
  productId: string;
  sku: string;
  name: string;
  attributes: Record<string, string>;
  priceCents: number;
  originalPriceCents: number | null;
  stockQuantity: number;
  lowStockThreshold: number;
  status: string;
  stockStatus: StockStatus;
  imageKey: string | null;
  imageUrl: string | null;
}

export interface CatalogProductView {
  id: string;
  sku: string;
  name: string;
  division: string | null;
  category: string | null;
  collections: string[];
  brand: string | null;
  description: string | null;
  priceCents: number;
  originalPriceCents: number | null;
  stockQuantity: number;
  lowStockThreshold: number;
  status: string;
  stockStatus: StockStatus;
  hasVariants: boolean;
  imageKey: string | null;
  imageUrl: string | null;
  productUrl: string | null;
  variants: CatalogVariantView[];
}

export interface ResolvedCommerceSettings {
  workspaceId: string;
  storeName: string;
  storeAddress: string | null;
  supportPhone: string | null;
  supportEmail: string | null;
  storeWebsite: string | null;
  skuPrefix: string;
  orderPrefix: string;
  currency: string;
  countryCode: string;
  taxRateBps: number;
  deliveryFeeCents: number;
  freeDeliveryThresholdCents: number;
  freeDeliveryStates: string[];
  catalogueMediaKey: string | null;
  catalogueTextIntro: string | null;
  reservationTtlMinutes: number;
  autoCancelAllowedStages: string[];
  shoppingMode: "hybrid" | "conversational" | "catalogue";
  upiEnabled: boolean;
  paymentGateway: "stripe" | "cashfree";
  stripeEnv: "test" | "live";
  cashfreeEnv: "sandbox" | "production";
  delhiveryEnabled: boolean;
  delhiveryMode: "test" | "live";
  delhiveryPickupLocation: string | null;
  defaultWaSessionId: string | null;
}

export async function getCommerceSettings(db: Db, workspaceId: string): Promise<ResolvedCommerceSettings> {
  const row = await db
    .select()
    .from(commerceSettings)
    .where(eq(commerceSettings.workspaceId, workspaceId))
    .get();

  return {
    workspaceId,
    storeName: row?.storeName ?? "PLS Super Bazar",
    storeAddress: row?.storeAddress ?? "1G, Near Pudupalam Bus Stop, Sivananda Colony, Coimbatore – 641012, Tamil Nadu, India",
    supportPhone: row?.supportPhone ?? "+91 85248 78666",
    supportEmail: row?.supportEmail ?? "plsshopecustomercare@gmail.com",
    storeWebsite: row?.storeWebsite ?? "https://www.plsshope.com/",
    skuPrefix: row?.skuPrefix ?? "PLS",
    orderPrefix: row?.orderPrefix ?? "PLS-ORD",
    currency: row?.currency ?? "INR",
    countryCode: row?.countryCode ?? "91",
    taxRateBps: row?.taxRateBps ?? 0,
    deliveryFeeCents: row?.deliveryFeeCents ?? 0,
    freeDeliveryThresholdCents: row?.freeDeliveryThresholdCents ?? 99900,
    freeDeliveryStates: Array.isArray(row?.freeDeliveryStatesJson) ? row.freeDeliveryStatesJson : ["Tamil Nadu"],
    catalogueMediaKey: row?.catalogueMediaKey ?? null,
    catalogueTextIntro: row?.catalogueTextIntro ?? null,
    reservationTtlMinutes: row?.reservationTtlMinutes ?? 30,
    autoCancelAllowedStages: Array.isArray(row?.autoCancelAllowedStagesJson)
      ? row.autoCancelAllowedStagesJson
      : ["pending_confirmation", "awaiting_payment", "payment_pending", "paid", "processing"],
    shoppingMode: row?.shoppingMode ?? "hybrid",
    upiEnabled: row?.upiEnabled ?? true,
    paymentGateway: row?.paymentGateway ?? "stripe",
    stripeEnv: row?.stripeEnv ?? "test",
    cashfreeEnv: row?.cashfreeEnv ?? "sandbox",
    delhiveryEnabled: row?.delhiveryEnabled ?? true,
    delhiveryMode: row?.delhiveryMode ?? "test",
    delhiveryPickupLocation: row?.delhiveryPickupLocation ?? null,
    defaultWaSessionId: row?.defaultWaSessionId ?? null,
  };
}

function escapeLike(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

function mapProductViews(
  productRows: Array<typeof products.$inferSelect>,
  variantRows: Array<typeof productVariants.$inferSelect>,
): CatalogProductView[] {
  const variantsByProduct = new Map<string, CatalogVariantView[]>();
  for (const v of variantRows) {
    if (v.status === "archived") continue;
    const list = variantsByProduct.get(v.productId) ?? [];
    list.push({
      id: v.id,
      productId: v.productId,
      sku: v.sku,
      name: v.name,
      attributes: v.attributesJson ?? {},
      priceCents: v.priceCents,
      originalPriceCents: v.originalPriceCents ?? null,
      stockQuantity: v.stockQuantity,
      lowStockThreshold: v.lowStockThreshold,
      status: v.status,
      stockStatus: classifyStockStatus({
        status: v.status,
        stockQuantity: v.stockQuantity,
        lowStockThreshold: v.lowStockThreshold,
      }),
      imageKey: v.imageKey ?? null,
      imageUrl: v.imageUrl ?? null,
    });
    variantsByProduct.set(v.productId, list);
  }

  return productRows.map((p) => {
    const vars = variantsByProduct.get(p.id) ?? [];
    const totalStock = p.hasVariants && vars.length > 0
      ? vars.reduce((sum, v) => sum + (v.status === "active" ? v.stockQuantity : 0), 0)
      : p.stockQuantity;

    return {
      id: p.id,
      sku: p.sku,
      name: p.name,
      division: p.division ?? null,
      category: p.category ?? null,
      collections: Array.isArray(p.collectionsJson) ? p.collectionsJson : [],
      brand: p.brand ?? null,
      description: p.description ?? null,
      priceCents: p.priceCents,
      originalPriceCents: p.originalPriceCents ?? null,
      stockQuantity: totalStock,
      lowStockThreshold: p.lowStockThreshold,
      status: p.status,
      stockStatus: classifyStockStatus({
        status: p.status,
        stockQuantity: totalStock,
        lowStockThreshold: p.lowStockThreshold,
      }),
      hasVariants: p.hasVariants && vars.length > 0,
      imageKey: p.imageKey ?? null,
      imageUrl: p.imageUrl ?? null,
      productUrl: p.productUrl ?? null,
      variants: vars,
    };
  });
}

async function hydrateProducts(
  db: Db,
  workspaceId: string,
  productRows: Array<typeof products.$inferSelect>,
): Promise<CatalogProductView[]> {
  if (productRows.length === 0) return [];
  const productIds = productRows.map((p) => p.id);
  const variantRows: Array<typeof productVariants.$inferSelect> = [];
  // D1 caps bound params at 100 per statement -> chunk inArray in batches of 80.
  for (let i = 0; i < productIds.length; i += 80) {
    const chunk = productIds.slice(i, i + 80);
    const rows = await db
      .select()
      .from(productVariants)
      .where(and(eq(productVariants.workspaceId, workspaceId), inArray(productVariants.productId, chunk)))
      .orderBy(asc(productVariants.position), asc(productVariants.name))
      .all();
    variantRows.push(...rows);
  }
  return mapProductViews(productRows, variantRows);
}

export async function searchProducts(
  db: Db,
  workspaceId: string,
  params: {
    query?: string;
    category?: string;
    brand?: string;
    maxPriceCents?: number;
    inStockOnly?: boolean;
    limit?: number;
  },
): Promise<CatalogProductView[]> {
  const limit = Math.min(25, Math.max(1, params.limit ?? 10));
  const conds = [eq(products.workspaceId, workspaceId), ne(products.status, "archived")];

  if (params.category?.trim()) {
    const pat = escapeLike(params.category.trim());
    conds.push(
      or(
        sql`${products.category} LIKE ${pat} ESCAPE '\\'`,
        sql`${products.division} LIKE ${pat} ESCAPE '\\'`,
        sql`${products.collectionsJson} LIKE ${pat} ESCAPE '\\'`,
      )!,
    );
  }
  if (params.brand?.trim()) {
    const pat = escapeLike(params.brand.trim());
    conds.push(sql`${products.brand} LIKE ${pat} ESCAPE '\\'`);
  }
  if (typeof params.maxPriceCents === "number" && Number.isFinite(params.maxPriceCents)) {
    conds.push(sql`${products.priceCents} <= ${Math.max(0, Math.round(params.maxPriceCents))}`);
  }
  if (params.inStockOnly) {
    conds.push(eq(products.status, "active"));
    conds.push(sql`${products.stockQuantity} > 0`);
  }

  const rawQuery = params.query?.trim();
  if (rawQuery) {
    // Also match variant SKUs directly (e.g. "PMG28").
    const matchingVariantRows = await db
      .select({ productId: productVariants.productId })
      .from(productVariants)
      .where(
        and(
          eq(productVariants.workspaceId, workspaceId),
          ne(productVariants.status, "archived"),
          or(
            eq(sql`upper(${productVariants.sku})`, rawQuery.toUpperCase()),
            sql`${productVariants.name} LIKE ${escapeLike(rawQuery)} ESCAPE '\\'`,
          ),
        ),
      )
      .limit(20)
      .all();
    const variantProductIds = [...new Set(matchingVariantRows.map((v) => v.productId))];

    // "do u have hotbox" -> "hotbox"; keep SKUs verbatim. Match any token
    // (not all) so incidental filler never suppresses a real product name.
    const normalized = normalizeProductQuery(rawQuery);
    const tokens = normalized ? normalized.split(" ") : [rawQuery];
    const tokenConds = tokens.map((tok) => {
      const pat = escapeLike(tok);
      return or(
        eq(sql`upper(${products.sku})`, tok.toUpperCase()),
        sql`${products.name} LIKE ${pat} ESCAPE '\\'`,
        sql`${products.brand} LIKE ${pat} ESCAPE '\\'`,
        sql`${products.category} LIKE ${pat} ESCAPE '\\'`,
        sql`${products.division} LIKE ${pat} ESCAPE '\\'`,
        sql`${products.collectionsJson} LIKE ${pat} ESCAPE '\\'`,
        sql`${products.description} LIKE ${pat} ESCAPE '\\'`,
      )!;
    });

    // Colloquial compound words ("hotbox") must still find "Hot Box" rows.
    const compact = normalized.replace(/[^a-z0-9]/gi, "");
    if (compact.length >= 3) {
      tokenConds.push(
        sql`lower(replace(${products.name}, ' ', '')) LIKE ${escapeLike(compact)} ESCAPE '\\'`,
      );
    }

    const textSearch = or(...tokenConds)!;
    if (variantProductIds.length > 0) {
      conds.push(or(textSearch, inArray(products.id, variantProductIds))!);
    } else {
      conds.push(textSearch);
    }
  }

  const rows = await db
    .select()
    .from(products)
    .where(and(...conds))
    .orderBy(desc(sql`CASE WHEN ${products.stockQuantity} > 0 AND ${products.status} = 'active' THEN 1 ELSE 0 END`), asc(products.sku))
    .limit(limit)
    .all();

  return hydrateProducts(db, workspaceId, rows);
}

export async function getProductDetails(
  db: Db,
  workspaceId: string,
  identifier: string,
): Promise<{ product: CatalogProductView; matchedVariant?: CatalogVariantView } | null> {
  const trimmed = identifier.trim();
  if (!trimmed) return null;
  const upper = trimmed.toUpperCase();

  let productRow = await db
    .select()
    .from(products)
    .where(
      and(
        eq(products.workspaceId, workspaceId),
        ne(products.status, "archived"),
        or(eq(products.id, trimmed), eq(sql`upper(${products.sku})`, upper)),
      ),
    )
    .get();

  let matchedVariantSku: string | null = null;
  if (!productRow) {
    const vRow = await db
      .select()
      .from(productVariants)
      .where(
        and(
          eq(productVariants.workspaceId, workspaceId),
          ne(productVariants.status, "archived"),
          or(eq(productVariants.id, trimmed), eq(sql`upper(${productVariants.sku})`, upper)),
        ),
      )
      .get();
    if (vRow) {
      matchedVariantSku = vRow.sku;
      productRow = await db
        .select()
        .from(products)
        .where(and(eq(products.workspaceId, workspaceId), eq(products.id, vRow.productId), ne(products.status, "archived")))
        .get();
    }
  }

  if (!productRow) return null;
  const hydratedList = await hydrateProducts(db, workspaceId, [productRow]);
  const hydrated = hydratedList.at(0);
  if (!hydrated) return null;
  const matchedVariant = matchedVariantSku
    ? hydrated.variants.find((v) => v.sku.toUpperCase() === matchedVariantSku.toUpperCase())
    : undefined;
  return { product: hydrated, matchedVariant };
}

export async function checkStock(
  db: Db,
  workspaceId: string,
  params: { skuOrId: string; variantIdOrName?: string; requestedQuantity?: number },
) {
  const details = await getProductDetails(db, workspaceId, params.skuOrId);
  if (!details) {
    return {
      found: false as const,
      stockStatus: "unavailable" as StockStatus,
      availableQuantity: 0,
      requestedQuantity: params.requestedQuantity ?? 1,
      canFulfill: false,
      message: `Product "${params.skuOrId}" was not found in the catalogue.`,
    };
  }

  const { product, matchedVariant } = details;
  const requested = Math.max(1, Math.floor(params.requestedQuantity ?? 1));

  if (product.status !== "active") {
    return {
      found: true as const,
      product,
      variant: matchedVariant ?? null,
      stockStatus: product.status === "unavailable" ? ("out_of_stock" as const) : ("inactive" as const),
      availableQuantity: 0,
      requestedQuantity: requested,
      canFulfill: false,
      message: `${product.name} (${product.sku}) is currently ${product.status}.`,
    };
  }

  if (product.hasVariants) {
    let variant = matchedVariant;
    if (!variant && params.variantIdOrName) {
      const needle = params.variantIdOrName.trim().toLowerCase();
      variant =
        product.variants.find((v) => v.id === params.variantIdOrName || v.sku.toLowerCase() === needle) ??
        product.variants.find((v) => v.name.toLowerCase() === needle) ??
        product.variants.find((v) => v.name.toLowerCase().includes(needle));
    }

    if (!variant) {
      if (product.variants.length === 1) {
        variant = product.variants[0];
      } else {
        return {
          found: true as const,
          product,
          variant: null,
          needsVariantSelection: true,
          stockStatus: product.stockStatus,
          availableQuantity: product.stockQuantity,
          requestedQuantity: requested,
          canFulfill: false,
          message: `${product.name} (${product.sku}) has ${product.variants.length} variants. Please choose one.`,
        };
      }
    }

    return {
      found: true as const,
      product,
      variant,
      stockStatus: variant.stockStatus,
      availableQuantity: variant.stockQuantity,
      requestedQuantity: requested,
      canFulfill: variant.status === "active" && variant.stockQuantity >= requested,
      message:
        variant.stockStatus === "in_stock" || variant.stockStatus === "low_stock"
          ? `${product.name} — ${variant.name} (${variant.sku}): ${variant.stockQuantity} in stock.`
          : `${product.name} — ${variant.name} (${variant.sku}) is ${variant.stockStatus}.`,
    };
  }

  return {
    found: true as const,
    product,
    variant: null,
    stockStatus: product.stockStatus,
    availableQuantity: product.stockQuantity,
    requestedQuantity: requested,
    canFulfill: product.stockQuantity >= requested,
    message:
      product.stockQuantity >= requested
        ? `${product.name} (${product.sku}): ${product.stockQuantity} in stock.`
        : `${product.name} (${product.sku}) has ${product.stockQuantity} available.`,
  };
}

export async function getCatalogue(
  db: Db,
  workspaceId: string,
  params: { category?: string; limit?: number; inStockOnly?: boolean },
) {
  const settings = await getCommerceSettings(db, workspaceId);
  const items = await searchProducts(db, workspaceId, {
    category: params.category,
    inStockOnly: params.inStockOnly ?? true,
    limit: params.limit ?? 20,
  });

  const categories = await db
    .select({ category: products.category, count: sql<number>`count(*)` })
    .from(products)
    .where(and(eq(products.workspaceId, workspaceId), eq(products.status, "active")))
    .groupBy(products.category)
    .orderBy(desc(sql`count(*)`))
    .limit(15)
    .all();

  return {
    settings,
    categories: categories.filter((c) => !!c.category).map((c) => ({ name: c.category!, count: Number(c.count) })),
    items,
  };
}

export type SkuValidationEntry =
  | {
      status: "resolved";
      inputSku: string;
      quantity: number;
      product: CatalogProductView;
      variant: CatalogVariantView | null;
    }
  | {
      status: "ambiguous";
      inputSku: string;
      quantity: number;
      product: CatalogProductView;
    }
  | {
      status: "insufficient_stock" | "out_of_stock" | "inactive" | "not_found";
      inputSku: string;
      quantity: number;
      availableQuantity?: number;
      product?: CatalogProductView;
      variant?: CatalogVariantView | null;
    };

export async function validateSkuSelections(
  db: Db,
  workspaceId: string,
  textOrTokens: string | ParsedSkuToken[],
  skuPrefix = "PLS",
): Promise<SkuValidationEntry[]> {
  const tokens = typeof textOrTokens === "string" ? parseSkuTokens(textOrTokens, skuPrefix) : textOrTokens;
  const results: SkuValidationEntry[] = [];
  for (const tok of tokens) {
    const check = await checkStock(db, workspaceId, {
      skuOrId: tok.sku,
      requestedQuantity: tok.quantity,
    });
    if (!check.found) {
      results.push({ status: "not_found", inputSku: tok.sku, quantity: tok.quantity });
      continue;
    }
    if ("needsVariantSelection" in check && check.needsVariantSelection) {
      results.push({ status: "ambiguous", inputSku: tok.sku, quantity: tok.quantity, product: check.product });
      continue;
    }
    if (check.stockStatus === "inactive") {
      results.push({
        status: "inactive",
        inputSku: tok.sku,
        quantity: tok.quantity,
        product: check.product,
        variant: check.variant,
      });
      continue;
    }
    if (check.availableQuantity <= 0 || check.stockStatus === "out_of_stock") {
      results.push({
        status: "out_of_stock",
        inputSku: tok.sku,
        quantity: tok.quantity,
        availableQuantity: 0,
        product: check.product,
        variant: check.variant,
      });
      continue;
    }
    if (!check.canFulfill) {
      results.push({
        status: "insufficient_stock",
        inputSku: tok.sku,
        quantity: tok.quantity,
        availableQuantity: check.availableQuantity,
        product: check.product,
        variant: check.variant,
      });
      continue;
    }
    results.push({
      status: "resolved",
      inputSku: tok.sku,
      quantity: tok.quantity,
      product: check.product,
      variant: check.variant,
    });
  }
  return results;
}

export class InsufficientStockError extends Error {
  constructor(
    message: string,
    public readonly sku: string,
    public readonly available: number,
  ) {
    super(message);
    this.name = "InsufficientStockError";
  }
}

export interface StockAdjustmentTarget {
  productId: string;
  variantId?: string | null;
  sku: string;
  quantity: number;
}

async function syncParentProductStock(db: Db, workspaceId: string, productId: string): Promise<void> {
  const agg = await db
    .select({ total: sql<number>`coalesce(sum(${productVariants.stockQuantity}), 0)` })
    .from(productVariants)
    .where(and(eq(productVariants.workspaceId, workspaceId), eq(productVariants.productId, productId), eq(productVariants.status, "active")))
    .get();
  await db
    .update(products)
    .set({ stockQuantity: Number(agg?.total ?? 0), updatedAt: new Date() })
    .where(and(eq(products.id, productId), eq(products.workspaceId, workspaceId)));
}

/**
 * Atomically reserves stock for all order line items. Uses conditional
 * `WHERE stock_quantity >= qty` updates and compensates any already-decremented
 * items if a later item fails, ensuring concurrent orders can never oversell.
 */
export async function reserveStockItems(
  db: Db,
  workspaceId: string,
  orderId: string,
  items: StockAdjustmentTarget[],
  actorUserId?: string | null,
): Promise<void> {
  const reserved: Array<{ item: StockAdjustmentTarget; balanceAfter: number }> = [];

  try {
    for (const item of items) {
      const qty = Math.max(1, Math.floor(item.quantity));
      if (item.variantId) {
        const updated = (await db
          .update(productVariants)
          .set({
            stockQuantity: sql`${productVariants.stockQuantity} - ${qty}`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(productVariants.id, item.variantId),
              eq(productVariants.workspaceId, workspaceId),
              eq(productVariants.status, "active"),
              sql`${productVariants.stockQuantity} >= ${qty}`,
            ),
          )
          .returning({ stockQuantity: productVariants.stockQuantity })
          .get()) as { stockQuantity: number } | undefined;
        if (!updated) {
          throw new InsufficientStockError(`Insufficient stock for SKU ${item.sku}.`, item.sku, 0);
        }
        reserved.push({ item, balanceAfter: updated.stockQuantity });
      } else {
        const updated = (await db
          .update(products)
          .set({
            stockQuantity: sql`${products.stockQuantity} - ${qty}`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(products.id, item.productId),
              eq(products.workspaceId, workspaceId),
              eq(products.status, "active"),
              sql`${products.stockQuantity} >= ${qty}`,
            ),
          )
          .returning({ stockQuantity: products.stockQuantity })
          .get()) as { stockQuantity: number } | undefined;
        if (!updated) {
          throw new InsufficientStockError(`Insufficient stock for SKU ${item.sku}.`, item.sku, 0);
        }
        reserved.push({ item, balanceAfter: updated.stockQuantity });
      }
    }
  } catch (err) {
    // Compensate any earlier lines in this order that succeeded before failure.
    for (const r of reserved) {
      const qty = Math.max(1, Math.floor(r.item.quantity));
      if (r.item.variantId) {
        await db
          .update(productVariants)
          .set({ stockQuantity: sql`${productVariants.stockQuantity} + ${qty}`, updatedAt: new Date() })
          .where(and(eq(productVariants.id, r.item.variantId), eq(productVariants.workspaceId, workspaceId)));
      } else {
        await db
          .update(products)
          .set({ stockQuantity: sql`${products.stockQuantity} + ${qty}`, updatedAt: new Date() })
          .where(and(eq(products.id, r.item.productId), eq(products.workspaceId, workspaceId)));
      }
    }
    throw err;
  }

  // Sync parent stock totals for variant items + record movements in one batch.
  const variantProductIds = [...new Set(reserved.filter((r) => !!r.item.variantId).map((r) => r.item.productId))];
  for (const pid of variantProductIds) {
    await syncParentProductStock(db, workspaceId, pid);
  }

  if (reserved.length > 0) {
    const stmts = [
      ...reserved.map((r) =>
        db.insert(inventoryMovements).values({
          workspaceId,
          productId: r.item.productId,
          variantId: r.item.variantId ?? null,
          orderId,
          actorUserId: actorUserId ?? null,
          type: "reserve",
          quantityDelta: -Math.max(1, Math.floor(r.item.quantity)),
          balanceAfter: r.balanceAfter,
          reason: `Reserved for order ${orderId}`,
        }),
      ),
      buildAuditLogStatement(db, {
        workspaceId,
        actorType: actorUserId ? "admin" : "agent",
        actorId: actorUserId ?? null,
        action: "stock.reserved",
        entityType: "order",
        entityId: orderId,
        metadata: { items: reserved.map((r) => ({ sku: r.item.sku, qty: r.item.quantity })) },
      }),
    ];
    await db.batch(stmts as unknown as [(typeof stmts)[number], ...(typeof stmts)[number][]]);
  }
}

export async function releaseStockItems(
  db: Db,
  workspaceId: string,
  orderId: string,
  items: StockAdjustmentTarget[],
  movementType: "release" | "refund_restock",
  reason: string,
  actorType: "admin" | "agent" | "webhook" | "system" = "system",
  actorId?: string | null,
): Promise<void> {
  if (items.length === 0) return;

  const released: Array<{ item: StockAdjustmentTarget; balanceAfter: number }> = [];
  const variantProductIds = new Set<string>();

  for (const item of items) {
    const qty = Math.max(1, Math.floor(item.quantity));
    if (item.variantId) {
      const updated = (await db
        .update(productVariants)
        .set({ stockQuantity: sql`${productVariants.stockQuantity} + ${qty}`, updatedAt: new Date() })
        .where(and(eq(productVariants.id, item.variantId), eq(productVariants.workspaceId, workspaceId)))
        .returning({ stockQuantity: productVariants.stockQuantity })
        .get()) as { stockQuantity: number } | undefined;
      if (updated) {
        variantProductIds.add(item.productId);
        released.push({ item, balanceAfter: updated.stockQuantity });
      }
    } else {
      const updated = (await db
        .update(products)
        .set({ stockQuantity: sql`${products.stockQuantity} + ${qty}`, updatedAt: new Date() })
        .where(and(eq(products.id, item.productId), eq(products.workspaceId, workspaceId)))
        .returning({ stockQuantity: products.stockQuantity })
        .get()) as { stockQuantity: number } | undefined;
      if (updated) {
        released.push({ item, balanceAfter: updated.stockQuantity });
      }
    }
  }

  for (const pid of variantProductIds) {
    await syncParentProductStock(db, workspaceId, pid);
  }

  if (released.length > 0) {
    const stmts = [
      ...released.map((r) =>
        db.insert(inventoryMovements).values({
          workspaceId,
          productId: r.item.productId,
          variantId: r.item.variantId ?? null,
          orderId,
          actorUserId: actorType === "admin" ? actorId ?? null : null,
          type: movementType,
          quantityDelta: Math.max(1, Math.floor(r.item.quantity)),
          balanceAfter: r.balanceAfter,
          reason,
        }),
      ),
      buildAuditLogStatement(db, {
        workspaceId,
        actorType,
        actorId: actorId ?? null,
        action: `stock.${movementType}`,
        entityType: "order",
        entityId: orderId,
        metadata: { reason, items: released.map((r) => ({ sku: r.item.sku, qty: r.item.quantity })) },
      }),
    ];
    await db.batch(stmts as unknown as [(typeof stmts)[number], ...(typeof stmts)[number][]]);
  }
}

export async function adjustStock(
  db: Db,
  workspaceId: string,
  params: {
    productId: string;
    variantId?: string | null;
    delta?: number;
    setQuantity?: number;
    type: "restock" | "adjustment";
    reason: string;
    actorUserId: string;
  },
): Promise<{ balanceAfter: number; delta: number }> {
  let balanceAfter = 0;
  let appliedDelta = 0;

  if (params.variantId) {
    const row = await db
      .select({ stockQuantity: productVariants.stockQuantity })
      .from(productVariants)
      .where(and(eq(productVariants.id, params.variantId), eq(productVariants.workspaceId, workspaceId)))
      .get();
    if (!row) throw new Error("Product variant not found.");

    const target =
      typeof params.setQuantity === "number"
        ? Math.max(0, Math.floor(params.setQuantity))
        : Math.max(0, row.stockQuantity + Math.trunc(params.delta ?? 0));
    appliedDelta = target - row.stockQuantity;
    const updated = await db
      .update(productVariants)
      .set({ stockQuantity: target, updatedAt: new Date() })
      .where(and(eq(productVariants.id, params.variantId), eq(productVariants.workspaceId, workspaceId)))
      .returning({ stockQuantity: productVariants.stockQuantity })
      .get();
    balanceAfter = updated.stockQuantity;
    await syncParentProductStock(db, workspaceId, params.productId);
  } else {
    const row = await db
      .select({ stockQuantity: products.stockQuantity })
      .from(products)
      .where(and(eq(products.id, params.productId), eq(products.workspaceId, workspaceId)))
      .get();
    if (!row) throw new Error("Product not found.");

    const target =
      typeof params.setQuantity === "number"
        ? Math.max(0, Math.floor(params.setQuantity))
        : Math.max(0, row.stockQuantity + Math.trunc(params.delta ?? 0));
    appliedDelta = target - row.stockQuantity;
    const updated = await db
      .update(products)
      .set({ stockQuantity: target, updatedAt: new Date() })
      .where(and(eq(products.id, params.productId), eq(products.workspaceId, workspaceId)))
      .returning({ stockQuantity: products.stockQuantity })
      .get();
    balanceAfter = updated.stockQuantity;
  }

  await db.batch([
    db.insert(inventoryMovements).values({
      workspaceId,
      productId: params.productId,
      variantId: params.variantId ?? null,
      actorUserId: params.actorUserId,
      type: params.type,
      quantityDelta: appliedDelta,
      balanceAfter,
      reason: params.reason,
    }),
    buildAuditLogStatement(db, {
      workspaceId,
      actorType: "admin",
      actorId: params.actorUserId,
      action: "stock.adjusted",
      entityType: params.variantId ? "product_variant" : "product",
      entityId: params.variantId ?? params.productId,
      metadata: { delta: appliedDelta, balanceAfter, reason: params.reason },
    }),
  ]);

  return { balanceAfter, delta: appliedDelta };
}
