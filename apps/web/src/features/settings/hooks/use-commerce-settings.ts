import { createServerFn } from "@tanstack/react-start"
import { env } from "cloudflare:workers"
import { z } from "zod"
import {
  auditLogs,
  commerceSettings,
  createDb,
  eq,
  waSessions,
} from "@workspace/db"
import { requirePermission } from "@/lib/auth"
import { withSafeErrors } from "@/lib/errors"

function getDb() {
  return createDb(env.DB)
}

export interface CommerceSettingsDto {
  workspaceId: string
  storeName: string
  storeAddress: string
  supportPhone: string
  supportEmail: string
  storeWebsite: string
  skuPrefix: string
  orderPrefix: string
  currency: string
  countryCode: string
  taxRateBps: number
  deliveryFeeCents: number
  freeDeliveryThresholdCents: number
  freeDeliveryStates: string[]
  catalogueMediaKey: string
  catalogueTextIntro: string
  reservationTtlMinutes: number
  autoCancelAllowedStages: string[]
  shoppingMode: "hybrid" | "conversational" | "catalogue"
  upiEnabled: boolean
  paymentGateway: "stripe" | "cashfree"
  stripeEnv: "test" | "live"
  cashfreeEnv: "sandbox" | "production"
  delhiveryEnabled: boolean
  delhiveryMode: "test" | "live"
  delhiveryPickupLocation: string
  defaultWaSessionId: string
}

export const getCommerceSettingsFn = createServerFn()
  .validator((data: { workspaceId: string }) => data)
  .handler(
    withSafeErrors(async ({ data }) => {
      await requirePermission(data.workspaceId, "view_commerce")
      const db = getDb()
      const [row, sessions] = await Promise.all([
        db
          .select()
          .from(commerceSettings)
          .where(eq(commerceSettings.workspaceId, data.workspaceId))
          .get(),
        db
          .select({ id: waSessions.id, label: waSessions.label, status: waSessions.status })
          .from(waSessions)
          .where(eq(waSessions.workspaceId, data.workspaceId))
          .all(),
      ])

      const settings: CommerceSettingsDto = {
        workspaceId: data.workspaceId,
        storeName: row?.storeName ?? "PLS Super Bazar",
        storeAddress:
          row?.storeAddress ??
          "1G, Near Pudupalam Bus Stop, Sivananda Colony, Coimbatore – 641012, Tamil Nadu, India",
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
        freeDeliveryStates: row?.freeDeliveryStatesJson ?? ["Tamil Nadu"],
        catalogueMediaKey: row?.catalogueMediaKey ?? "",
        catalogueTextIntro:
          row?.catalogueTextIntro ??
          "Browse our catalogue and send product IDs like PLS-0214 or PLS-0214, PLS-0345 x2.",
        reservationTtlMinutes: row?.reservationTtlMinutes ?? 30,
        autoCancelAllowedStages: row?.autoCancelAllowedStagesJson ?? [
          "pending_confirmation",
          "awaiting_payment",
          "payment_pending",
          "paid",
          "processing",
        ],
        shoppingMode: row?.shoppingMode ?? "hybrid",
        upiEnabled: row?.upiEnabled ?? true,
        paymentGateway: row?.paymentGateway ?? "stripe",
        stripeEnv: row?.stripeEnv ?? "test",
        cashfreeEnv: row?.cashfreeEnv ?? "sandbox",
        delhiveryEnabled: row?.delhiveryEnabled ?? true,
        delhiveryMode: row?.delhiveryMode ?? "test",
        delhiveryPickupLocation: row?.delhiveryPickupLocation ?? "",
        defaultWaSessionId: row?.defaultWaSessionId ?? "",
      }

      return { settings, sessions }
    }, "Couldn't load commerce settings.")
  )

const updateSchema = z.object({
  workspaceId: z.string().min(1),
  storeName: z.string().trim().min(1).max(120),
  storeAddress: z.string().trim().max(400),
  supportPhone: z.string().trim().max(40),
  supportEmail: z.string().trim().max(120),
  storeWebsite: z.string().trim().max(240),
  skuPrefix: z.string().trim().min(1).max(12),
  orderPrefix: z.string().trim().min(1).max(16),
  currency: z.string().trim().min(3).max(6),
  countryCode: z.string().trim().min(1).max(5),
  taxRateBps: z.number().int().min(0).max(5000),
  deliveryFeeCents: z.number().int().min(0),
  freeDeliveryThresholdCents: z.number().int().min(0),
  freeDeliveryStates: z.array(z.string().trim().min(1)),
  // Optional so a settings save that doesn't manage the catalogue PDF (the
  // picker was removed from this panel) cannot accidentally clear the stored
  // key that WhatsApp `get_catalogue` still sends.
  catalogueMediaKey: z.string().trim().max(400).optional(),
  catalogueTextIntro: z.string().trim().max(1000),
  reservationTtlMinutes: z.number().int().min(5).max(1440),
  autoCancelAllowedStages: z.array(z.string()),
  shoppingMode: z.enum(["hybrid", "conversational", "catalogue"]),
  upiEnabled: z.boolean(),
  paymentGateway: z.enum(["stripe", "cashfree"]).optional().default("stripe"),
  stripeEnv: z.enum(["test", "live"]).optional().default("test"),
  cashfreeEnv: z.enum(["sandbox", "production"]).optional().default("sandbox"),
  delhiveryEnabled: z.boolean().optional().default(true),
  delhiveryMode: z.enum(["test", "live"]).optional().default("test"),
  delhiveryPickupLocation: z.string().trim().max(120).optional().default(""),
  defaultWaSessionId: z.string().trim(),
})

export const updateCommerceSettingsFn = createServerFn({ method: "POST" })
  .validator((data: unknown) => updateSchema.parse(data))
  .handler(
    withSafeErrors(async ({ data }) => {
      const { userId } = await requirePermission(data.workspaceId, "manage_commerce_settings")
      const db = getDb()
      const now = new Date()

      // Never overwrite the catalogue PDF reference unless a caller explicitly
      // supplies a new key. This keeps `get_catalogue` working after the
      // Media Gallery picker was removed from Commerce settings.
      const existing = await db
        .select({ catalogueMediaKey: commerceSettings.catalogueMediaKey })
        .from(commerceSettings)
        .where(eq(commerceSettings.workspaceId, data.workspaceId))
        .get()

      const values = {
        workspaceId: data.workspaceId,
        storeName: data.storeName,
        storeAddress: data.storeAddress || null,
        supportPhone: data.supportPhone || null,
        supportEmail: data.supportEmail || null,
        storeWebsite: data.storeWebsite || null,
        skuPrefix: data.skuPrefix.toUpperCase(),
        orderPrefix: data.orderPrefix.toUpperCase(),
        currency: data.currency.toUpperCase(),
        countryCode: data.countryCode,
        taxRateBps: data.taxRateBps,
        deliveryFeeCents: data.deliveryFeeCents,
        freeDeliveryThresholdCents: data.freeDeliveryThresholdCents,
        freeDeliveryStatesJson: data.freeDeliveryStates,
        catalogueMediaKey: data.catalogueMediaKey?.trim() || existing?.catalogueMediaKey || null,
        catalogueTextIntro: data.catalogueTextIntro || null,
        reservationTtlMinutes: data.reservationTtlMinutes,
        autoCancelAllowedStagesJson: data.autoCancelAllowedStages,
        shoppingMode: data.shoppingMode,
        upiEnabled: data.upiEnabled,
        paymentGateway: data.paymentGateway,
        stripeEnv: data.stripeEnv,
        cashfreeEnv: data.cashfreeEnv,
        delhiveryEnabled: data.delhiveryEnabled,
        delhiveryMode: data.delhiveryMode,
        delhiveryPickupLocation: data.delhiveryPickupLocation.trim() || null,
        defaultWaSessionId: data.defaultWaSessionId || null,
        updatedAt: now,
      }

      await db.batch([
        db
          .insert(commerceSettings)
          .values(values)
          .onConflictDoUpdate({
            target: commerceSettings.workspaceId,
            set: values,
          }),
        db.insert(auditLogs).values({
          workspaceId: data.workspaceId,
          actorType: "admin",
          actorId: userId,
          action: "commerce_settings.updated",
          entityType: "commerce_settings",
          entityId: data.workspaceId,
          metadataJson: JSON.stringify({
            shoppingMode: data.shoppingMode,
            paymentGateway: data.paymentGateway,
            stripeEnv: data.stripeEnv,
            upiEnabled: data.upiEnabled,
            delhiveryEnabled: data.delhiveryEnabled,
            delhiveryMode: data.delhiveryMode,
          }),
        }),
      ])

      return { ok: true }
    }, "Couldn't save commerce settings.")
  )
