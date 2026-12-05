import { createServerFn } from "@tanstack/react-start"
import { env } from "cloudflare:workers"
import { z } from "zod"
import {
  and,
  asc,
  auditLogs,
  classifyStockStatus,
  createDb,
  desc,
  eq,
  inventoryMovements,
  ne,
  products,
  productVariants,
  sql,
} from "@workspace/db"
import { requirePermission } from "@/lib/auth"
import { COUNTER, readCount } from "@/lib/counts"
import { cursorLimit, decodeCursor, toCursorPage } from "@/lib/cursor"
import { toEpochSeconds } from "@/lib/dates"
import { UserFacingError, withSafeErrors } from "@/lib/errors"

function getDb() {
  return createDb(env.DB)
}

function likePattern(q: string) {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
}

export interface InventoryRowDto {
  key: string
  productId: string
  variantId: string | null
  sku: string
  productName: string
  variantName: string | null
  category: string | null
  stockQuantity: number
  lowStockThreshold: number
  status: string
  stockStatus: "in_stock" | "low_stock" | "out_of_stock" | "inactive"
  updatedAt: number
}

export interface InventoryMovementDto {
  id: string
  productId: string
  variantId: string | null
  productName: string
  sku: string
  variantName: string | null
  orderId: string | null
  type: "restock" | "adjustment" | "reserve" | "deduct" | "release" | "refund_restock"
  quantityDelta: number
  balanceAfter: number
  reason: string | null
  createdAt: number
}

export const getInventoryOverview = createServerFn()
  .validator(
    (data: {
      workspaceId: string
      q?: string
      onlyLowStock?: boolean
      cursor?: string | null
      limit?: number
    }) => data,
  )
  .handler(
    withSafeErrors(async ({ data }) => {
      await requirePermission(data.workspaceId, "view_commerce")
      const db = getDb()
      const limit = cursorLimit(data.limit, 25)
      const cursor = decodeCursor(data.cursor, ["n", "s"] as const)
      const q = (data.q ?? "").trim().slice(0, 100)

      const conds = [eq(products.workspaceId, data.workspaceId), ne(products.status, "archived")]
      if (data.onlyLowStock) {
        conds.push(eq(products.status, "active"))
        conds.push(sql`${products.stockQuantity} <= ${products.lowStockThreshold}`)
      }
      if (q) {
        const pat = likePattern(q)
        conds.push(sql`(${products.sku} LIKE ${pat} ESCAPE '\\' OR ${products.name} LIKE ${pat} ESCAPE '\\')`)
      }

      const rows = await db
        .select({ product: products, sortT: sql<number>`${products.stockQuantity}` })
        .from(products)
        .where(
          and(
            ...conds,
            cursor ? sql`(${products.stockQuantity}, ${products.id}) > (${cursor[0]}, ${cursor[1]})` : undefined,
          ),
        )
        .orderBy(asc(products.stockQuantity), asc(products.id))
        .limit(limit + 1)
        .all()

      const page = toCursorPage(rows, limit, (r) => [Number(r.sortT), r.product.id])
      const items: InventoryRowDto[] = []

      for (const { product: p } of page.items) {
        if (p.hasVariants) {
          const vars = await db
            .select()
            .from(productVariants)
            .where(
              and(
                eq(productVariants.workspaceId, data.workspaceId),
                eq(productVariants.productId, p.id),
                ne(productVariants.status, "archived"),
              ),
            )
            .orderBy(asc(productVariants.position))
            .all()
          if (vars.length > 0) {
            for (const v of vars) {
              items.push({
                key: v.id,
                productId: p.id,
                variantId: v.id,
                sku: v.sku,
                productName: p.name,
                variantName: v.name,
                category: p.category ?? null,
                stockQuantity: v.stockQuantity,
                lowStockThreshold: v.lowStockThreshold,
                status: v.status,
                stockStatus: classifyStockStatus({
                  status: v.status,
                  stockQuantity: v.stockQuantity,
                  lowStockThreshold: v.lowStockThreshold,
                }),
                updatedAt: toEpochSeconds(v.updatedAt) ?? 0,
              })
            }
            continue
          }
        }
        items.push({
          key: p.id,
          productId: p.id,
          variantId: null,
          sku: p.sku,
          productName: p.name,
          variantName: null,
          category: p.category ?? null,
          stockQuantity: p.stockQuantity,
          lowStockThreshold: p.lowStockThreshold,
          status: p.status,
          stockStatus: classifyStockStatus({
            status: p.status,
            stockQuantity: p.stockQuantity,
            lowStockThreshold: p.lowStockThreshold,
          }),
          updatedAt: toEpochSeconds(p.updatedAt) ?? 0,
        })
      }

      const lowStockCount = cursor ? null : await readCount(db, data.workspaceId, COUNTER.productsLowStock)
      const totalProducts = cursor ? null : await readCount(db, data.workspaceId, COUNTER.products)

      return {
        items,
        hasMore: page.hasMore,
        nextCursor: page.nextCursor,
        lowStockTotal: lowStockCount?.total ?? null,
        totalProducts: totalProducts?.total ?? null,
      }
    }),
  )

export const getInventoryMovementsPage = createServerFn()
  .validator((data: { workspaceId: string; cursor?: string | null; limit?: number }) => data)
  .handler(
    withSafeErrors(async ({ data }) => {
      await requirePermission(data.workspaceId, "view_commerce")
      const db = getDb()
      const limit = cursorLimit(data.limit, 25)
      const cursor = decodeCursor(data.cursor, ["n", "s"] as const)

      const rows = await db
        .select({
          m: inventoryMovements,
          productName: products.name,
          productSku: products.sku,
          variantName: productVariants.name,
          variantSku: productVariants.sku,
          sortT: sql<number>`${inventoryMovements.createdAt}`,
        })
        .from(inventoryMovements)
        .innerJoin(products, eq(inventoryMovements.productId, products.id))
        .leftJoin(productVariants, eq(inventoryMovements.variantId, productVariants.id))
        .where(
          and(
            eq(inventoryMovements.workspaceId, data.workspaceId),
            cursor
              ? sql`(${inventoryMovements.createdAt}, ${inventoryMovements.id}) < (${cursor[0]}, ${cursor[1]})`
              : undefined,
          ),
        )
        .orderBy(desc(inventoryMovements.createdAt), desc(inventoryMovements.id))
        .limit(limit + 1)
        .all()

      const page = toCursorPage(rows, limit, (r) => [Number(r.sortT), r.m.id])
      const items: InventoryMovementDto[] = page.items.map((r) => ({
        id: r.m.id,
        productId: r.m.productId,
        variantId: r.m.variantId ?? null,
        productName: r.productName,
        sku: r.variantSku ?? r.productSku,
        variantName: r.variantName ?? null,
        orderId: r.m.orderId ?? null,
        type: r.m.type,
        quantityDelta: r.m.quantityDelta,
        balanceAfter: r.m.balanceAfter,
        reason: r.m.reason ?? null,
        createdAt: toEpochSeconds(r.m.createdAt) ?? 0,
      }))

      return { items, hasMore: page.hasMore, nextCursor: page.nextCursor }
    }),
  )

const adjustSchema = z.object({
  workspaceId: z.string().min(1),
  productId: z.string().min(1),
  variantId: z.string().nullable().optional(),
  mode: z.enum(["add", "deduct", "set"]),
  quantity: z.number().int().min(0).max(100_000),
  reason: z.string().trim().min(1).max(300),
})

export const adjustInventoryStock = createServerFn({ method: "POST" })
  .validator((data: unknown) => adjustSchema.parse(data))
  .handler(
    withSafeErrors(async ({ data }) => {
      const { userId } = await requirePermission(data.workspaceId, "manage_products")
      const db = getDb()

      let currentStock = 0
      if (data.variantId) {
        const v = await db
          .select({ stockQuantity: productVariants.stockQuantity })
          .from(productVariants)
          .where(and(eq(productVariants.id, data.variantId), eq(productVariants.workspaceId, data.workspaceId)))
          .get()
        if (!v) throw new UserFacingError("Variant not found.")
        currentStock = v.stockQuantity
      } else {
        const p = await db
          .select({ stockQuantity: products.stockQuantity })
          .from(products)
          .where(and(eq(products.id, data.productId), eq(products.workspaceId, data.workspaceId)))
          .get()
        if (!p) throw new UserFacingError("Product not found.")
        currentStock = p.stockQuantity
      }

      const nextStock =
        data.mode === "set"
          ? data.quantity
          : data.mode === "add"
            ? currentStock + data.quantity
            : Math.max(0, currentStock - data.quantity)
      const delta = nextStock - currentStock
      const movType = data.mode === "add" ? "restock" : "adjustment"
      const now = new Date()

      if (data.variantId) {
        await db
          .update(productVariants)
          .set({ stockQuantity: nextStock, updatedAt: now })
          .where(and(eq(productVariants.id, data.variantId), eq(productVariants.workspaceId, data.workspaceId)))

        const sumRow = await db
          .select({ total: sql<number>`coalesce(sum(${productVariants.stockQuantity}), 0)` })
          .from(productVariants)
          .where(
            and(
              eq(productVariants.workspaceId, data.workspaceId),
              eq(productVariants.productId, data.productId),
              eq(productVariants.status, "active"),
            ),
          )
          .get()

        await db
          .update(products)
          .set({ stockQuantity: Number(sumRow?.total ?? 0), updatedAt: now })
          .where(and(eq(products.id, data.productId), eq(products.workspaceId, data.workspaceId)))
      } else {
        await db
          .update(products)
          .set({ stockQuantity: nextStock, updatedAt: now })
          .where(and(eq(products.id, data.productId), eq(products.workspaceId, data.workspaceId)))
      }

      await db.batch([
        db.insert(inventoryMovements).values({
          workspaceId: data.workspaceId,
          productId: data.productId,
          variantId: data.variantId ?? null,
          actorUserId: userId,
          type: movType,
          quantityDelta: delta,
          balanceAfter: nextStock,
          reason: data.reason,
        }),
        db.insert(auditLogs).values({
          workspaceId: data.workspaceId,
          actorType: "admin",
          actorId: userId,
          action: "stock.adjusted",
          entityType: data.variantId ? "product_variant" : "product",
          entityId: data.variantId ?? data.productId,
          metadataJson: JSON.stringify({ delta, balanceAfter: nextStock, reason: data.reason }),
        }),
      ])

      return { ok: true, balanceAfter: nextStock, delta }
    }, "Couldn't adjust stock."),
  )
