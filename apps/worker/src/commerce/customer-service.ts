import {
  and,
  contacts,
  customers,
  desc,
  eq,
  orders,
} from "@workspace/db";
import type { Db } from "@workspace/db";
import { normalizePhoneNumber } from "@workspace/db/phone";
import { buildAuditLogStatement } from "./audit";

export interface CustomerProfileView {
  customer: typeof customers.$inferSelect;
  recentOrders: Array<{
    id: string;
    orderNumber: string;
    status: string;
    paymentStatus: string;
    totalCents: number;
    currency: string;
    createdAt: Date;
  }>;
  missingFields: Array<"name" | "deliveryAddress">;
}

export function normalizeCustomerPhone(raw: string | null | undefined, defaultCountryCode = "91"): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/@s\.whatsapp\.net$/i, "");
  const res = normalizePhoneNumber(cleaned, defaultCountryCode);
  return res.ok ? res.digits : null;
}

/**
 * Resolves the CRM customer record for a verified WhatsApp phone number,
 * creating one lazily from the WhatsApp contact row if none exists yet.
 */
export async function getOrCreateCustomerByPhone(
  db: Db,
  workspaceId: string,
  params: {
    phone: string;
    defaultCountryCode?: string;
    fallbackName?: string | null;
    contactId?: string | null;
  },
): Promise<typeof customers.$inferSelect | null> {
  const digits = normalizeCustomerPhone(params.phone, params.defaultCountryCode ?? "91");
  if (!digits) return null;

  let customer = await db
    .select()
    .from(customers)
    .where(and(eq(customers.workspaceId, workspaceId), eq(customers.phoneNumber, digits)))
    .get();

  if (!customer) {
    // Check if an existing WhatsApp contact already carries a name for this phone.
    let contactName = params.fallbackName ?? null;
    if (!contactName && params.contactId) {
      const ct = await db
        .select({ name: contacts.name, verifiedName: contacts.verifiedName })
        .from(contacts)
        .where(and(eq(contacts.id, params.contactId), eq(contacts.workspaceId, workspaceId)))
        .get();
      contactName = ct?.name ?? ct?.verifiedName ?? null;
    }

    const insertedCustomers = await db
      .insert(customers)
      .values({
        workspaceId,
        phoneNumber: digits,
        name: contactName,
        deliveryContactPhone: digits,
      })
      .onConflictDoNothing()
      .returning()
      .all();
    customer = insertedCustomers.at(0);

    if (!customer) {
      customer = await db
        .select()
        .from(customers)
        .where(and(eq(customers.workspaceId, workspaceId), eq(customers.phoneNumber, digits)))
        .get();
    }
  }

  if (customer && params.contactId) {
    await db
      .update(contacts)
      .set({ customerId: customer.id, updatedAt: new Date() })
      .where(and(eq(contacts.id, params.contactId), eq(contacts.workspaceId, workspaceId)));
  }

  return customer ?? null;
}

export async function getCustomerProfileWithHistory(
  db: Db,
  workspaceId: string,
  phone: string,
  defaultCountryCode = "91",
): Promise<CustomerProfileView | null> {
  const customer = await getOrCreateCustomerByPhone(db, workspaceId, {
    phone,
    defaultCountryCode,
  });
  if (!customer) return null;

  const recentOrders = await db
    .select({
      id: orders.id,
      orderNumber: orders.orderNumber,
      status: orders.status,
      paymentStatus: orders.paymentStatus,
      totalCents: orders.totalCents,
      currency: orders.currency,
      createdAt: orders.createdAt,
    })
    .from(orders)
    .where(and(eq(orders.workspaceId, workspaceId), eq(orders.customerId, customer.id)))
    .orderBy(desc(orders.createdAt))
    .limit(5)
    .all();

  const missingFields: Array<"name" | "deliveryAddress"> = [];
  if (!customer.name?.trim()) missingFields.push("name");
  if (!customer.deliveryAddress?.trim()) missingFields.push("deliveryAddress");

  return { customer, recentOrders, missingFields };
}

export async function updateCustomerProfile(
  db: Db,
  workspaceId: string,
  customerId: string,
  updates: {
    name?: string | null;
    deliveryContactPhone?: string | null;
    deliveryAddress?: string | null;
    city?: string | null;
    state?: string | null;
    pincode?: string | null;
    landmark?: string | null;
    preferences?: Record<string, string> | null;
  },
  actorType: "admin" | "agent" = "agent",
  actorId?: string | null,
): Promise<typeof customers.$inferSelect> {
  const existing = await db
    .select()
    .from(customers)
    .where(and(eq(customers.id, customerId), eq(customers.workspaceId, workspaceId)))
    .get();
  if (!existing) throw new Error("Customer not found.");

  const set: Partial<typeof customers.$inferInsert> = { updatedAt: new Date() };
  if (updates.name !== undefined) set.name = updates.name?.trim() || null;
  if (updates.deliveryContactPhone !== undefined) {
    set.deliveryContactPhone = updates.deliveryContactPhone?.trim() || null;
  }
  if (updates.deliveryAddress !== undefined) set.deliveryAddress = updates.deliveryAddress?.trim() || null;
  if (updates.city !== undefined) set.city = updates.city?.trim() || null;
  if (updates.state !== undefined) set.state = updates.state?.trim() || null;
  if (updates.pincode !== undefined) set.pincode = updates.pincode?.trim() || null;
  if (updates.landmark !== undefined) set.landmark = updates.landmark?.trim() || null;
  if (updates.preferences !== undefined) {
    set.preferences = updates.preferences
      ? { ...(existing.preferences ?? {}), ...updates.preferences }
      : null;
  }

  const [updated] = await db.batch([
    db
      .update(customers)
      .set(set)
      .where(and(eq(customers.id, customerId), eq(customers.workspaceId, workspaceId)))
      .returning(),
    buildAuditLogStatement(db, {
      workspaceId,
      actorType,
      actorId: actorId ?? null,
      action: "customer.updated",
      entityType: "customer",
      entityId: customerId,
      metadata: { fields: Object.keys(set).filter((k) => k !== "updatedAt") },
    }),
  ]);

  // Also keep linked WhatsApp contact names aligned when a customer supplies their name.
  if (set.name) {
    await db
      .update(contacts)
      .set({ name: set.name, updatedAt: new Date() })
      .where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.customerId, customerId)));
  }

  return updated[0] ?? existing;
}
