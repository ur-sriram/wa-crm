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
  inArray,
  inventoryMovements,
  ne,
  orderItems,
  products,
  productVariants,
  sql,
} from "@workspace/db"
import { requireCurrentPermission, requirePermission } from "@/lib/auth"
import { COUNTER, cappedCount, readCount } from "@/lib/counts"
import { cursorLimit, decodeCursor, toCursorPage } from "@/lib/cursor"
import { toEpochSeconds } from "@/lib/dates"
import { UserFacingError, withSafeErrors } from "@/lib/errors"

function getDb() {
  return createDb(env.DB)
}

function likePattern(q: string) {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
}

export interface ProductVariantDto {
  id: string
  productId: string
  sku: string
  name: string
  attributes: Record<string, string>
  priceCents: number
  originalPriceCents: number | null
  stockQuantity: number
  lowStockThreshold: number
  imageKey: string | null
  imageUrl: string | null
  status: "active" | "inactive" | "unavailable" | "archived"
  stockStatus: "in_stock" | "low_stock" | "out_of_stock" | "inactive"
  position: number
}

export interface ProductDto {
  id: string
  sku: string
  name: string
  division: string | null
  category: string | null
  collections: string[]
  brand: string | null
  description: string | null
  priceCents: number
  originalPriceCents: number | null
  stockQuantity: number
  lowStockThreshold: number
  imageKey: string | null
  imageUrl: string | null
  productUrl: string | null
  status: "active" | "inactive" | "unavailable" | "archived"
  stockStatus: "in_stock" | "low_stock" | "out_of_stock" | "inactive"
  hasVariants: boolean
  createdAt: number
  updatedAt: number
  variants: ProductVariantDto[]
}

const variantInputSchema = z.object({
  id: z.string().optional(),
  sku: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(160),
  attributes: z.record(z.string(), z.string()).optional(),
  priceCents: z.number().int().min(0),
  originalPriceCents: z.number().int().min(0).nullable().optional(),
  stockQuantity: z.number().int().min(0),
  lowStockThreshold: z.number().int().min(0).default(5),
  status: z.enum(["active", "inactive", "unavailable"]).default("active"),
})

const saveProductSchema = z.object({
  workspaceId: z.string().min(1),
  id: z.string().optional(),
  sku: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(240),
  division: z.string().trim().max(120).nullable().optional(),
  category: z.string().trim().max(120).nullable().optional(),
  collections: z.array(z.string().trim().max(120)).max(25).optional(),
  brand: z.string().trim().max(120).nullable().optional(),
  description: z.string().max(4000).nullable().optional(),
  priceCents: z.number().int().min(0),
  originalPriceCents: z.number().int().min(0).nullable().optional(),
  stockQuantity: z.number().int().min(0),
  lowStockThreshold: z.number().int().min(0).default(5),
  imageKey: z.string().max(512).nullable().optional(),
  imageUrl: z.string().max(1024).nullable().optional(),
  productUrl: z.string().max(1024).nullable().optional(),
  status: z.enum(["active", "inactive", "unavailable", "archived"]).default("active"),
  hasVariants: z.boolean().default(false),
  variants: z.array(variantInputSchema).max(50).optional(),
})

export const getProductsPage = createServerFn()
  .validator(
    (data: {
      workspaceId: string
      q?: string
      category?: string
      status?: "all" | "active" | "inactive" | "unavailable" | "archived" | "low_stock"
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
      const category = (data.category ?? "").trim()
      const status = data.status ?? "all"

      const conds = [eq(products.workspaceId, data.workspaceId)]
      if (status === "all") {
        conds.push(ne(products.status, "archived"))
      } else if (status === "low_stock") {
        conds.push(eq(products.status, "active"))
        conds.push(sql`${products.stockQuantity} <= ${products.lowStockThreshold}`)
      } else {
        conds.push(eq(products.status, status))
      }

      if (category) {
        conds.push(eq(products.category, category))
      }

      if (q) {
        const pat = likePattern(q)
        conds.push(
          sql`(${products.sku} LIKE ${pat} ESCAPE '\\' OR ${products.name} LIKE ${pat} ESCAPE '\\' OR ${products.brand} LIKE ${pat} ESCAPE '\\' OR ${products.category} LIKE ${pat} ESCAPE '\\')`,
        )
      }

      const whereAll = and(
        ...conds,
        cursor ? sql`(${products.createdAt}, ${products.id}) < (${cursor[0]}, ${cursor[1]})` : undefined,
      )

      const rows = await db
        .select({ product: products, sortT: sql<number>`${products.createdAt}` })
        .from(products)
        .where(whereAll)
        .orderBy(desc(products.createdAt), desc(products.id))
        .limit(limit + 1)
        .all()

      const page = toCursorPage(rows, limit, (r) => [Number(r.sortT), r.product.id])
      const productIds = page.items.map((r) => r.product.id)

      const variantsByProduct = new Map<string, ProductVariantDto[]>()
      if (productIds.length > 0) {
        for (let i = 0; i < productIds.length; i += 80) {
          const chunk = productIds.slice(i, i + 80)
          const vRows = await db
            .select()
            .from(productVariants)
            .where(
              and(
                eq(productVariants.workspaceId, data.workspaceId),
                inArray(productVariants.productId, chunk),
                ne(productVariants.status, "archived"),
              ),
            )
            .orderBy(asc(productVariants.position), asc(productVariants.name))
            .all()
          for (const v of vRows) {
            const list = variantsByProduct.get(v.productId) ?? []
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
              imageKey: v.imageKey ?? null,
              imageUrl: v.imageUrl ?? null,
              status: v.status,
              stockStatus: classifyStockStatus({
                status: v.status,
                stockQuantity: v.stockQuantity,
                lowStockThreshold: v.lowStockThreshold,
              }),
              position: v.position,
            })
            variantsByProduct.set(v.productId, list)
          }
        }
      }

      const hasFilters = Boolean(q || category || status !== "all")
      const totals = cursor
        ? null
        : hasFilters
          ? await cappedCount(db, db.select({ one: sql`1` }).from(products).where(and(...conds)))
          : await readCount(db, data.workspaceId, COUNTER.products)

      const items: ProductDto[] = page.items.map(({ product: p }) => {
        const vars = variantsByProduct.get(p.id) ?? []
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
          stockQuantity: p.stockQuantity,
          lowStockThreshold: p.lowStockThreshold,
          imageKey: p.imageKey ?? null,
          imageUrl: p.imageUrl ?? null,
          productUrl: p.productUrl ?? null,
          status: p.status,
          stockStatus: classifyStockStatus({
            status: p.status,
            stockQuantity: p.stockQuantity,
            lowStockThreshold: p.lowStockThreshold,
          }),
          hasVariants: p.hasVariants && vars.length > 0,
          createdAt: toEpochSeconds(p.createdAt) ?? 0,
          updatedAt: toEpochSeconds(p.updatedAt) ?? 0,
          variants: vars,
        }
      })

      return {
        items,
        hasMore: page.hasMore,
        nextCursor: page.nextCursor,
        total: totals?.total ?? null,
        totalCapped: totals?.totalCapped ?? false,
      }
    }),
  )

export const getProductCategories = createServerFn()
  .validator((data: { workspaceId: string }) => data)
  .handler(
    withSafeErrors(async ({ data }) => {
      await requirePermission(data.workspaceId, "view_commerce")
      const db = getDb()
      const rows = await db
        .select({ category: products.category })
        .from(products)
        .where(and(eq(products.workspaceId, data.workspaceId), ne(products.status, "archived")))
        .groupBy(products.category)
        .orderBy(asc(products.category))
        .all()
      return rows.map((r) => r.category).filter((c): c is string => !!c)
    }),
  )

export const saveProduct = createServerFn({ method: "POST" })
  .validator((data: unknown) => saveProductSchema.parse(data))
  .handler(
    withSafeErrors(async ({ data }) => {
      const { userId } = await requirePermission(data.workspaceId, "manage_products")
      const db = getDb()

      const skuUpper = data.sku.toUpperCase()
      const existingSku = await db
        .select({ id: products.id })
        .from(products)
        .where(and(eq(products.workspaceId, data.workspaceId), eq(sql`upper(${products.sku})`, skuUpper)))
        .get()
      if (existingSku && existingSku.id !== data.id) {
        throw new UserFacingError(`Product ID / SKU "${skuUpper}" already exists.`)
      }

      const variantList = data.hasVariants ? data.variants ?? [] : []
      if (data.hasVariants && variantList.length === 0) {
        throw new UserFacingError("Add at least one variant when multi-variant mode is enabled.")
      }

      const variantSkus = new Set<string>()
      for (const v of variantList) {
        const vSku = v.sku.toUpperCase()
        if (variantSkus.has(vSku)) {
          throw new UserFacingError(`Duplicate variant SKU "${vSku}" in form.`)
        }
        variantSkus.add(vSku)
        const conflict = await db
          .select({ id: productVariants.id, productId: productVariants.productId })
          .from(productVariants)
          .where(and(eq(productVariants.workspaceId, data.workspaceId), eq(sql`upper(${productVariants.sku})`, vSku)))
          .get()
        if (conflict && conflict.id !== v.id) {
          throw new UserFacingError(`Variant SKU "${vSku}" is already used by another item.`)
        }
      }

      const effectivePriceCents =
        variantList.length > 0
          ? Math.min(...variantList.map((v) => v.priceCents))
          : data.priceCents
      const effectiveStock =
        variantList.length > 0
          ? variantList.reduce((s, v) => s + (v.status === "active" ? v.stockQuantity : 0), 0)
          : data.stockQuantity

      const productId = data.id ?? crypto.randomUUID()
      const now = new Date()

      if (data.id) {
        const prev = await db
          .select()
          .from(products)
          .where(and(eq(products.id, data.id), eq(products.workspaceId, data.workspaceId)))
          .get()
        if (!prev) throw new UserFacingError("Product not found.")

        await db
          .update(products)
          .set({
            sku: skuUpper,
            name: data.name,
            division: data.division ?? null,
            category: data.category ?? null,
            collectionsJson: data.collections ?? [],
            brand: data.brand ?? null,
            description: data.description ?? null,
            priceCents: effectivePriceCents,
            originalPriceCents: data.originalPriceCents ?? null,
            stockQuantity: effectiveStock,
            lowStockThreshold: data.lowStockThreshold,
            imageKey: data.imageKey ?? null,
            imageUrl: data.imageUrl ?? null,
            productUrl: data.productUrl ?? null,
            status: data.status,
            hasVariants: variantList.length > 0,
            updatedAt: now,
          })
          .where(and(eq(products.id, productId), eq(products.workspaceId, data.workspaceId)))

        if (!data.hasVariants && prev.stockQuantity !== effectiveStock) {
          await db.insert(inventoryMovements).values({
            workspaceId: data.workspaceId,
            productId,
            actorUserId: userId,
            type: "adjustment",
            quantityDelta: effectiveStock - prev.stockQuantity,
            balanceAfter: effectiveStock,
            reason: "Product edit stock update",
          })
        }
      } else {
        await db.insert(products).values({
          id: productId,
          workspaceId: data.workspaceId,
          sku: skuUpper,
          name: data.name,
          division: data.division ?? null,
          category: data.category ?? null,
          collectionsJson: data.collections ?? [],
          brand: data.brand ?? null,
          description: data.description ?? null,
          priceCents: effectivePriceCents,
          originalPriceCents: data.originalPriceCents ?? null,
          stockQuantity: effectiveStock,
          lowStockThreshold: data.lowStockThreshold,
          imageKey: data.imageKey ?? null,
          imageUrl: data.imageUrl ?? null,
          productUrl: data.productUrl ?? null,
          status: data.status,
          hasVariants: variantList.length > 0,
          createdAt: now,
          updatedAt: now,
        })

        if (!data.hasVariants && effectiveStock > 0) {
          await db.insert(inventoryMovements).values({
            workspaceId: data.workspaceId,
            productId,
            actorUserId: userId,
            type: "restock",
            quantityDelta: effectiveStock,
            balanceAfter: effectiveStock,
            reason: "Initial stock on product creation",
          })
        }
      }

      // Sync variants if multi-variant mode is enabled (archive removed variants instead of hard-deleting).
      const existingVariants = await db
        .select()
        .from(productVariants)
        .where(and(eq(productVariants.workspaceId, data.workspaceId), eq(productVariants.productId, productId)))
        .all()
      const existingById = new Map(existingVariants.map((v) => [v.id, v]))
      const keptIds = new Set<string>()

      for (let i = 0; i < variantList.length; i++) {
        const v = variantList[i]
        const existing = v.id ? existingById.get(v.id) : undefined
        if (existing) {
          keptIds.add(existing.id)
          await db
            .update(productVariants)
            .set({
              sku: v.sku.toUpperCase(),
              name: v.name,
              attributesJson: v.attributes ?? {},
              priceCents: v.priceCents,
              originalPriceCents: v.originalPriceCents ?? null,
              stockQuantity: v.stockQuantity,
              lowStockThreshold: v.lowStockThreshold,
              status: v.status,
              position: i,
              updatedAt: now,
            })
            .where(and(eq(productVariants.id, existing.id), eq(productVariants.workspaceId, data.workspaceId)))

          if (existing.stockQuantity !== v.stockQuantity) {
            await db.insert(inventoryMovements).values({
              workspaceId: data.workspaceId,
              productId,
              variantId: existing.id,
              actorUserId: userId,
              type: "adjustment",
              quantityDelta: v.stockQuantity - existing.stockQuantity,
              balanceAfter: v.stockQuantity,
              reason: `Variant ${v.name} stock updated in product editor`,
            })
          }
        } else {
          const variantId = crypto.randomUUID()
          keptIds.add(variantId)
          await db.insert(productVariants).values({
            id: variantId,
            workspaceId: data.workspaceId,
            productId,
            sku: v.sku.toUpperCase(),
            name: v.name,
            attributesJson: v.attributes ?? {},
            priceCents: v.priceCents,
            originalPriceCents: v.originalPriceCents ?? null,
            stockQuantity: v.stockQuantity,
            lowStockThreshold: v.lowStockThreshold,
            status: v.status,
            position: i,
            createdAt: now,
            updatedAt: now,
          })
          if (v.stockQuantity > 0) {
            await db.insert(inventoryMovements).values({
              workspaceId: data.workspaceId,
              productId,
              variantId,
              actorUserId: userId,
              type: "restock",
              quantityDelta: v.stockQuantity,
              balanceAfter: v.stockQuantity,
              reason: `Initial stock for variant ${v.name}`,
            })
          }
        }
      }

      const removedIds = existingVariants
        .filter((v) => !keptIds.has(v.id) && v.status !== "archived")
        .map((v) => v.id)
      if (removedIds.length > 0) {
        await db
          .update(productVariants)
          .set({ status: "archived", updatedAt: now })
          .where(and(eq(productVariants.workspaceId, data.workspaceId), inArray(productVariants.id, removedIds)))
      }

      await db.insert(auditLogs).values({
        workspaceId: data.workspaceId,
        actorType: "admin",
        actorId: userId,
        action: data.id ? "product.updated" : "product.created",
        entityType: "product",
        entityId: productId,
        metadataJson: JSON.stringify({ sku: skuUpper, variants: variantList.length }),
      })

      return { ok: true, id: productId }
    }, "Couldn't save the product. Please try again."),
  )

export const setProductStatus = createServerFn({ method: "POST" })
  .validator((data: { productId: string; status: "active" | "inactive" | "unavailable" | "archived" }) => data)
  .handler(
    withSafeErrors(async ({ data }) => {
      const workspaceId = await requireCurrentPermission("manage_products")
      const db = getDb()
      await db
        .update(products)
        .set({ status: data.status, updatedAt: new Date() })
        .where(and(eq(products.id, data.productId), eq(products.workspaceId, workspaceId)))
      return { ok: true }
    }, "Couldn't update the product status."),
  )

export const deleteOrArchiveProduct = createServerFn({ method: "POST" })
  .validator((data: { productId: string }) => data)
  .handler(
    withSafeErrors(async ({ data }) => {
      const workspaceId = await requireCurrentPermission("manage_products")
      const db = getDb()

      // Never delete products referenced by historical order items — archive instead.
      const usedInOrder = await db
        .select({ id: orderItems.id })
        .from(orderItems)
        .where(and(eq(orderItems.workspaceId, workspaceId), eq(orderItems.productId, data.productId)))
        .limit(1)
        .get()

      if (usedInOrder) {
        await db
          .update(products)
          .set({ status: "archived", updatedAt: new Date() })
          .where(and(eq(products.id, data.productId), eq(products.workspaceId, workspaceId)))
        return { ok: true, archived: true }
      }

      await db
        .delete(products)
        .where(and(eq(products.id, data.productId), eq(products.workspaceId, workspaceId)))
      return { ok: true, archived: false }
    }, "Couldn't remove the product."),
  )
