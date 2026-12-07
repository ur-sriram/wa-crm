import { createServerFn } from "@tanstack/react-start"
import { env } from "cloudflare:workers"
import { z } from "zod"
import {
  and,
  auditLogs,
  createDb,
  desc,
  eq,
  knowledgeEntries,
  or,
  sql,
} from "@workspace/db"
import { requireAnyPermission, requirePermission } from "@/lib/auth"
import { toEpochSeconds } from "@/lib/dates"
import { UserFacingError, withSafeErrors } from "@/lib/errors"
import { callEngine } from "@/lib/wa-engine"

function getDb() {
  return createDb(env.DB)
}

export const KNOWLEDGE_CATEGORIES = [
  "business_intro",
  "store_address",
  "business_timings",
  "delivery_policy",
  "return_policy",
  "cancellation_policy",
  "refund_policy",
  "payment_methods",
  "warranty",
  "faq",
  "other",
] as const

export type KnowledgeCategory = (typeof KNOWLEDGE_CATEGORIES)[number]

export const KNOWLEDGE_CATEGORY_LABELS: Record<KnowledgeCategory, string> = {
  business_intro: "Business Overview",
  store_address: "Store Address & Contact",
  business_timings: "Business Timings",
  delivery_policy: "Delivery & Shipping",
  return_policy: "Returns & Replacements",
  cancellation_policy: "Cancellation Rules",
  refund_policy: "Refund Policy",
  payment_methods: "UPI & Payment Methods",
  warranty: "Warranty & Care",
  faq: "General FAQs",
  other: "Other Guides",
}

export interface KnowledgeEntryDto {
  id: string
  category: KnowledgeCategory
  title: string
  content: string
  docId: string
  enabled: boolean
  sortOrder: number
  createdAt: number
  updatedAt: number
}

function mapEntry(row: typeof knowledgeEntries.$inferSelect): KnowledgeEntryDto {
  return {
    id: row.id,
    category: row.category,
    title: row.title,
    content: row.content,
    docId: row.docId,
    enabled: row.enabled,
    sortOrder: row.sortOrder,
    createdAt: toEpochSeconds(row.createdAt) ?? 0,
    updatedAt: toEpochSeconds(row.updatedAt) ?? 0,
  }
}

export const getKnowledgeEntriesFn = createServerFn()
  .validator((data: { workspaceId: string; category?: string; q?: string }) => data)
  .handler(
    withSafeErrors(async ({ data }) => {
      await requireAnyPermission(data.workspaceId, ["manage_settings", "view_commerce"])
      const db = getDb()
      const q = (data.q ?? "").trim()
      const pat = q ? `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null

      const catCond =
        data.category && data.category !== "all"
          ? eq(knowledgeEntries.category, data.category as KnowledgeCategory)
          : undefined
      const searchCond = pat
        ? or(
            sql`${knowledgeEntries.title} LIKE ${pat} ESCAPE '\\'`,
            sql`${knowledgeEntries.content} LIKE ${pat} ESCAPE '\\'`,
          )
        : undefined

      const rows = await db
        .select()
        .from(knowledgeEntries)
        .where(and(eq(knowledgeEntries.workspaceId, data.workspaceId), catCond, searchCond))
        .orderBy(desc(knowledgeEntries.sortOrder), desc(knowledgeEntries.updatedAt))
        .limit(200)
        .all()

      return rows.map(mapEntry)
    }, "Couldn't load knowledge base entries.")
  )

const upsertSchema = z.object({
  workspaceId: z.string().min(1),
  id: z.string().optional(),
  category: z.enum(KNOWLEDGE_CATEGORIES),
  title: z.string().trim().min(1).max(200),
  content: z.string().trim().min(1).max(10_000),
  enabled: z.boolean().default(true),
  sortOrder: z.number().int().default(0),
})

export const upsertKnowledgeEntryFn = createServerFn({ method: "POST" })
  .validator((data: unknown) => upsertSchema.parse(data))
  .handler(
    withSafeErrors(async ({ data }) => {
      const { userId } = await requirePermission(data.workspaceId, "manage_automation")
      const db = getDb()
      const now = new Date()

      let saved: typeof knowledgeEntries.$inferSelect
      if (data.id) {
        const existing = await db
          .select()
          .from(knowledgeEntries)
          .where(
            and(eq(knowledgeEntries.id, data.id), eq(knowledgeEntries.workspaceId, data.workspaceId))
          )
          .get()
        if (!existing) throw new UserFacingError("Knowledge entry not found.")

        const [updated] = await db.batch([
          db
            .update(knowledgeEntries)
            .set({
              category: data.category,
              title: data.title,
              content: data.content,
              enabled: data.enabled,
              sortOrder: data.sortOrder,
              updatedAt: now,
            })
            .where(
              and(
                eq(knowledgeEntries.id, existing.id),
                eq(knowledgeEntries.workspaceId, data.workspaceId)
              )
            )
            .returning(),
          db.insert(auditLogs).values({
            workspaceId: data.workspaceId,
            actorType: "admin",
            actorId: userId,
            action: "knowledge.updated",
            entityType: "knowledge_entry",
            entityId: existing.id,
          }),
        ])
        saved = updated[0]
      } else {
        const entryId = crypto.randomUUID()
        const docId = `kb:${data.workspaceId}:${entryId}`
        const [inserted] = await db.batch([
          db
            .insert(knowledgeEntries)
            .values({
              id: entryId,
              workspaceId: data.workspaceId,
              category: data.category,
              title: data.title,
              content: data.content,
              docId,
              enabled: data.enabled,
              sortOrder: data.sortOrder,
            })
            .returning(),
          db.insert(auditLogs).values({
            workspaceId: data.workspaceId,
            actorType: "admin",
            actorId: userId,
            action: "knowledge.created",
            entityType: "knowledge_entry",
            entityId: entryId,
          }),
        ])
        saved = inserted[0]
      }

      let vectorSynced = false
      if (saved.enabled) {
        try {
          const res = await callEngine("/agent/ingest", data.workspaceId, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              workspaceId: data.workspaceId,
              source: `${KNOWLEDGE_CATEGORY_LABELS[saved.category]}: ${saved.title}`,
              text: `${saved.title}\n\n${saved.content}`,
              docId: saved.docId,
            }),
          })
          vectorSynced = res.ok
        } catch {
          vectorSynced = false
        }
      }

      return { entry: mapEntry(saved), vectorSynced }
    }, "Couldn't save knowledge entry.")
  )

export const deleteKnowledgeEntryFn = createServerFn({ method: "POST" })
  .validator((data: { workspaceId: string; id: string }) => data)
  .handler(
    withSafeErrors(async ({ data }) => {
      await requirePermission(data.workspaceId, "manage_automation")
      const db = getDb()
      await db
        .delete(knowledgeEntries)
        .where(
          and(eq(knowledgeEntries.id, data.id), eq(knowledgeEntries.workspaceId, data.workspaceId))
        )
      return { ok: true }
    }, "Couldn't delete knowledge entry.")
  )

export const syncAllKnowledgeFn = createServerFn({ method: "POST" })
  .validator((data: { workspaceId: string }) => data)
  .handler(
    withSafeErrors(async ({ data }) => {
      await requirePermission(data.workspaceId, "manage_automation")
      const db = getDb()
      const entries = await db
        .select()
        .from(knowledgeEntries)
        .where(
          and(eq(knowledgeEntries.workspaceId, data.workspaceId), eq(knowledgeEntries.enabled, true))
        )
        .all()

      let synced = 0
      for (const e of entries) {
        try {
          const res = await callEngine("/agent/ingest", data.workspaceId, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              workspaceId: data.workspaceId,
              source: `${KNOWLEDGE_CATEGORY_LABELS[e.category]}: ${e.title}`,
              text: `${e.title}\n\n${e.content}`,
              docId: e.docId,
            }),
          })
          if (res.ok) synced++
        } catch {
          // continue syncing remaining entries
        }
      }
      return { total: entries.length, synced }
    }, "Couldn't sync knowledge base to AI index.")
  )
