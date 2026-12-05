import { createServerFn } from "@tanstack/react-start"
import { env } from "cloudflare:workers"
import { z } from "zod"
import {
  and,
  auditLogs,
  contacts,
  createDb,
  customers,
  desc,
  eq,
  or,
  orders,
  sql,
} from "@workspace/db"
import { normalizePhoneNumber } from "@workspace/db/phone"
import { requirePermission } from "@/lib/auth"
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

export interface CustomerDto {
  id: string
  workspaceId: string
  phoneNumber: string
  name: string | null
  deliveryContactPhone: string | null
  deliveryAddress: string | null
  city: string | null
  state: string | null
  pincode: string | null
  landmark: string | null
  preferences: Record<string, string>
  totalOrders: number
  totalSpendCents: number
  lastOrderAt: number | null
  createdAt: number
  updatedAt: number
}

export interface CustomerOrderSummaryDto {
  id: string
  orderNumber: string
  status: string
  paymentStatus: string
  deliveryStatus: string
  totalCents: number
  currency: string
  trackingId: string | null
  createdAt: number
}

function mapCustomer(row: typeof customers.$inferSelect): CustomerDto {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    phoneNumber: row.phoneNumber,
    name: row.name,
    deliveryContactPhone: row.deliveryContactPhone,
    deliveryAddress: row.deliveryAddress,
    city: row.city,
    state: row.state,
    pincode: row.pincode,
    landmark: row.landmark,
    preferences: row.preferences ?? {},
    totalOrders: row.totalOrders,
    totalSpendCents: row.totalSpendCents,
    lastOrderAt: toEpochSeconds(row.lastOrderAt),
    createdAt: toEpochSeconds(row.createdAt) ?? 0,
    updatedAt: toEpochSeconds(row.updatedAt) ?? 0,
  }
}

export const getCustomersPage = createServerFn()
  .validator(
    (data: {
      workspaceId: string
      q?: string
      sort?: "newest" | "last_order"
      cursor?: string | null
      limit?: number
    }) => data
  )
  .handler(
    withSafeErrors(async ({ data }) => {
      await requirePermission(data.workspaceId, "view_commerce")
      const db = getDb()
      const limit = cursorLimit(data.limit)
      const q = (data.q ?? "").trim().slice(0, 100)
      const sort = data.sort ?? "newest"
      const cursor = decodeCursor(data.cursor, ["n", "s"] as const)

      const pat = q ? likePattern(q) : null
      const searchCond = pat
        ? or(
            sql`${customers.name} LIKE ${pat} ESCAPE '\\'`,
            sql`${customers.phoneNumber} LIKE ${pat} ESCAPE '\\'`,
            sql`${customers.deliveryAddress} LIKE ${pat} ESCAPE '\\'`,
            sql`${customers.city} LIKE ${pat} ESCAPE '\\'`,
            sql`${customers.pincode} LIKE ${pat} ESCAPE '\\'`,
          )
        : undefined

      const keyExpr =
        sort === "last_order"
          ? sql<number>`(CASE WHEN ${customers.lastOrderAt} IS NULL THEN 0 ELSE ${customers.lastOrderAt} END)`
          : sql<number>`${customers.createdAt}`

      const cursorCond = cursor
        ? sql`${keyExpr} <= ${cursor[0]} AND (${keyExpr} < ${cursor[0]} OR ${customers.id} < ${cursor[1]})`
        : undefined

      const rows = await db
        .select({ row: customers, sortT: keyExpr })
        .from(customers)
        .where(and(eq(customers.workspaceId, data.workspaceId), searchCond, cursorCond))
        .orderBy(desc(keyExpr), desc(customers.id))
        .limit(limit + 1)
        .all()

      const totals = cursor
        ? null
        : searchCond
          ? await cappedCount(
              db,
              db
                .select({ one: sql`1` })
                .from(customers)
                .where(and(eq(customers.workspaceId, data.workspaceId), searchCond))
            )
          : await readCount(db, data.workspaceId, COUNTER.customers)

      const page = toCursorPage(
        rows.map((r) => ({ ...mapCustomer(r.row), sortT: Number(r.sortT) || 0 })),
        limit,
        (r) => [r.sortT, r.id] as const
      )
      return {
        ...page,
        total: totals?.total ?? null,
        totalCapped: totals?.totalCapped ?? false,
      }
    }, "Couldn't load customers.")
  )

export const getCustomerDetail = createServerFn()
  .validator(
    (data: { workspaceId: string; customerId?: string; phoneNumber?: string }) => data
  )
  .handler(
    withSafeErrors(async ({ data }) => {
      await requirePermission(data.workspaceId, "view_commerce")
      const db = getDb()

      let row: typeof customers.$inferSelect | undefined
      if (data.customerId) {
        row = await db
          .select()
          .from(customers)
          .where(
            and(eq(customers.id, data.customerId), eq(customers.workspaceId, data.workspaceId))
          )
          .get()
      } else if (data.phoneNumber) {
        const cleaned = data.phoneNumber.replace(/@s\.whatsapp\.net$/i, "")
        const norm = normalizePhoneNumber(cleaned, "91")
        const phoneCandidates = norm.ok ? [norm.digits, cleaned] : [cleaned]
        row = await db
          .select()
          .from(customers)
          .where(
            and(
              eq(customers.workspaceId, data.workspaceId),
              or(...phoneCandidates.map((p) => eq(customers.phoneNumber, p)))
            )
          )
          .get()
      }

      if (!row) return { customer: null, orders: [], linkedContactId: null }

      const [orderRows, contactRow] = await Promise.all([
        db
          .select({
            id: orders.id,
            orderNumber: orders.orderNumber,
            status: orders.status,
            paymentStatus: orders.paymentStatus,
            deliveryStatus: orders.deliveryStatus,
            totalCents: orders.totalCents,
            currency: orders.currency,
            trackingId: orders.trackingId,
            createdAt: orders.createdAt,
          })
          .from(orders)
          .where(and(eq(orders.workspaceId, data.workspaceId), eq(orders.customerId, row.id)))
          .orderBy(desc(orders.createdAt))
          .limit(30)
          .all(),
        db
          .select({ id: contacts.id })
          .from(contacts)
          .where(and(eq(contacts.workspaceId, data.workspaceId), eq(contacts.customerId, row.id)))
          .get(),
      ])

      return {
        customer: mapCustomer(row),
        linkedContactId: contactRow?.id ?? null,
        orders: orderRows.map(
          (o): CustomerOrderSummaryDto => ({
            id: o.id,
            orderNumber: o.orderNumber,
            status: o.status,
            paymentStatus: o.paymentStatus,
            deliveryStatus: o.deliveryStatus,
            totalCents: o.totalCents,
            currency: o.currency,
            trackingId: o.trackingId,
            createdAt: toEpochSeconds(o.createdAt) ?? 0,
          })
        ),
      }
    }, "Couldn't load customer profile.")
  )

const upsertCustomerSchema = z.object({
  workspaceId: z.string().min(1),
  customerId: z.string().optional(),
  phoneNumber: z.string().trim().min(5).max(32),
  name: z.string().trim().max(120).nullable().optional(),
  deliveryContactPhone: z.string().trim().max(32).nullable().optional(),
  deliveryAddress: z.string().trim().max(500).nullable().optional(),
  city: z.string().trim().max(120).nullable().optional(),
  state: z.string().trim().max(120).nullable().optional(),
  pincode: z.string().trim().max(20).nullable().optional(),
  landmark: z.string().trim().max(200).nullable().optional(),
  preferences: z.record(z.string(), z.string()).optional(),
})

export const upsertCustomerProfile = createServerFn({ method: "POST" })
  .validator((data: unknown) => upsertCustomerSchema.parse(data))
  .handler(
    withSafeErrors(async ({ data }) => {
      const { userId } = await requirePermission(data.workspaceId, "manage_contacts")
      const db = getDb()

      const norm = normalizePhoneNumber(data.phoneNumber.replace(/@s\.whatsapp\.net$/i, ""), "91")
      if (!norm.ok) {
        throw new UserFacingError(`Invalid phone number (${norm.reason}).`)
      }

      const existing = data.customerId
        ? await db
            .select()
            .from(customers)
            .where(
              and(eq(customers.id, data.customerId), eq(customers.workspaceId, data.workspaceId))
            )
            .get()
        : await db
            .select()
            .from(customers)
            .where(
              and(eq(customers.workspaceId, data.workspaceId), eq(customers.phoneNumber, norm.digits))
            )
            .get()

      const now = new Date()
      if (existing) {
        const [updated] = await db.batch([
          db
            .update(customers)
            .set({
              name: data.name !== undefined ? data.name?.trim() || null : existing.name,
              deliveryContactPhone:
                data.deliveryContactPhone !== undefined
                  ? data.deliveryContactPhone?.trim() || null
                  : existing.deliveryContactPhone,
              deliveryAddress:
                data.deliveryAddress !== undefined
                  ? data.deliveryAddress?.trim() || null
                  : existing.deliveryAddress,
              city: data.city !== undefined ? data.city?.trim() || null : existing.city,
              state: data.state !== undefined ? data.state?.trim() || null : existing.state,
              pincode: data.pincode !== undefined ? data.pincode?.trim() || null : existing.pincode,
              landmark:
                data.landmark !== undefined ? data.landmark?.trim() || null : existing.landmark,
              preferences: data.preferences ?? existing.preferences,
              updatedAt: now,
            })
            .where(and(eq(customers.id, existing.id), eq(customers.workspaceId, data.workspaceId)))
            .returning(),
          db.insert(auditLogs).values({
            workspaceId: data.workspaceId,
            actorType: "admin",
            actorId: userId,
            action: "customer.updated",
            entityType: "customer",
            entityId: existing.id,
          }),
        ])

        if (data.name?.trim()) {
          await db
            .update(contacts)
            .set({ name: data.name.trim(), updatedAt: now })
            .where(
              and(eq(contacts.workspaceId, data.workspaceId), eq(contacts.customerId, existing.id))
            )
        }
        return mapCustomer(updated[0])
      }

      const [inserted] = await db.batch([
        db
          .insert(customers)
          .values({
            workspaceId: data.workspaceId,
            phoneNumber: norm.digits,
            name: data.name?.trim() || null,
            deliveryContactPhone: data.deliveryContactPhone?.trim() || norm.digits,
            deliveryAddress: data.deliveryAddress?.trim() || null,
            city: data.city?.trim() || null,
            state: data.state?.trim() || null,
            pincode: data.pincode?.trim() || null,
            landmark: data.landmark?.trim() || null,
            preferences: data.preferences ?? null,
          })
          .returning(),
        db.insert(auditLogs).values({
          workspaceId: data.workspaceId,
          actorType: "admin",
          actorId: userId,
          action: "customer.created",
          entityType: "customer",
          entityId: norm.digits,
        }),
      ])

      const row = inserted[0]
      await db
        .update(contacts)
        .set({ customerId: row.id, updatedAt: now })
        .where(and(eq(contacts.workspaceId, data.workspaceId), eq(contacts.phoneNumber, norm.digits)))

      return mapCustomer(row)
    }, "Couldn't save customer profile.")
  )
