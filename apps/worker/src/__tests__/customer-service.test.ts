import { describe, expect, it } from "vitest";
import { and, contacts, customers, eq, orders } from "@workspace/db";
import { makeCommerceTestDb, nodeSqlite } from "./commerce-test-db";
import {
  getCustomerProfileWithHistory,
  getOrCreateCustomerByPhone,
  normalizeCustomerPhone,
  updateCustomerProfile,
} from "../commerce/customer-service";

const describeIf = nodeSqlite ? describe : describe.skip;

describeIf("customer-service", () => {
  it("normalizes Indian phone formats and WhatsApp JIDs cleanly", () => {
    expect(normalizeCustomerPhone("9876543210")).toBe("919876543210");
    expect(normalizeCustomerPhone("919876543210@s.whatsapp.net")).toBe("919876543210");
    expect(normalizeCustomerPhone("+91 98765 43210")).toBe("919876543210");
    expect(normalizeCustomerPhone("invalid")).toBeNull();
  });

  it("lazily creates a customer from a WhatsApp contact and links contact.customerId", async () => {
    const { db, raw } = makeCommerceTestDb();
    try {
      await db.insert(contacts).values({
        id: "ct_1",
        workspaceId: "ws1",
        waSessionId: "s1",
        jid: "919876543210@s.whatsapp.net",
        phoneNumber: "919876543210",
        name: "Anitha",
      });

      const created = await getOrCreateCustomerByPhone(db, "ws1", {
        phone: "9876543210",
        contactId: "ct_1",
      });

      expect(created?.phoneNumber).toBe("919876543210");
      expect(created?.name).toBe("Anitha");
      expect(created?.deliveryContactPhone).toBe("919876543210");

      const linkedContact = await db
        .select({ customerId: contacts.customerId })
        .from(contacts)
        .where(and(eq(contacts.id, "ct_1"), eq(contacts.workspaceId, "ws1")))
        .get();
      expect(linkedContact?.customerId).toBe(created!.id);
    } finally {
      raw.close();
    }
  });

  it("returns missing fields, recent orders scoped by workspace, and updates profile + linked contact name", async () => {
    const { db, raw } = makeCommerceTestDb();
    try {
      raw.exec(`INSERT INTO organization (id, name, slug, created_at) VALUES ('ws2', 'Other Store', 'other', 0)`);

      const ct = await getOrCreateCustomerByPhone(db, "ws1", {
        phone: "919800001111",
      });
      expect(ct).not.toBeNull();

      const profileBefore = await getCustomerProfileWithHistory(db, "ws1", "919800001111");
      expect(profileBefore?.missingFields).toEqual(["name", "deliveryAddress"]);

      await db.insert(orders).values({
        id: "ord_1",
        workspaceId: "ws1",
        orderNumber: "PLS-ORD-0001",
        customerId: ct!.id,
        status: "paid",
        paymentStatus: "paid",
        subtotalCents: 120000,
        discountCents: 0,
        deliveryChargeCents: 0,
        taxCents: 0,
        totalCents: 120000,
        customerNameSnapshot: "Karthik",
        customerPhoneSnapshot: "919800001111",
        deliveryAddressSnapshot: "12 Cross Cut Road",
        deliveryStateSnapshot: "Tamil Nadu",
      });

      const otherCustomer = await getOrCreateCustomerByPhone(db, "ws2", {
        phone: "919800001111",
        fallbackName: "Other Tenant Customer",
      });
      expect(otherCustomer?.id).not.toBe(ct!.id);

      await db.insert(contacts).values({
        id: "ct_link",
        workspaceId: "ws1",
        waSessionId: "s1",
        jid: "919800001111@s.whatsapp.net",
        phoneNumber: "919800001111",
      });
      await getOrCreateCustomerByPhone(db, "ws1", {
        phone: "919800001111",
        contactId: "ct_link",
      });

      const updated = await updateCustomerProfile(
        db,
        "ws1",
        ct!.id,
        {
          name: "Karthik R",
          deliveryAddress: "12 Cross Cut Road, Coimbatore",
          city: "Coimbatore",
          state: "Tamil Nadu",
          pincode: "641012",
          preferences: { brand: "Prestige" },
        },
        "admin",
        "usr_1",
      );

      expect(updated.name).toBe("Karthik R");
      expect(updated.pincode).toBe("641012");
      expect(updated.preferences).toEqual({ brand: "Prestige" });

      const merged = await updateCustomerProfile(db, "ws1", ct!.id, {
        preferences: { packaging: "gift" },
      });
      expect(merged.preferences).toEqual({ brand: "Prestige", packaging: "gift" });

      const profileAfter = await getCustomerProfileWithHistory(db, "ws1", "919800001111");
      expect(profileAfter?.missingFields).toEqual([]);
      expect(profileAfter?.recentOrders).toHaveLength(1);
      expect(profileAfter?.recentOrders[0]?.orderNumber).toBe("PLS-ORD-0001");

      const contactAfter = await db
        .select({ name: contacts.name })
        .from(contacts)
        .where(eq(contacts.id, "ct_link"))
        .get();
      expect(contactAfter?.name).toBe("Karthik R");

      const otherRow = await db
        .select()
        .from(customers)
        .where(and(eq(customers.workspaceId, "ws2"), eq(customers.id, otherCustomer!.id)))
        .get();
      expect(otherRow?.deliveryAddress).toBeNull();
    } finally {
      raw.close();
    }
  });
});
