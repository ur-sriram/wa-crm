import { describe, expect, it } from "vitest";
import {
  and,
  commerceSettings,
  customers,
  eq,
  inventoryMovements,
  invoices,
  products,
  productVariants,
  shoppingSessions,
} from "@workspace/db";
import { makeCommerceTestDb, nodeSqlite } from "./commerce-test-db";
import {
  calculateOrderFromItems,
  cancelUnpaidOrPreDispatchOrder,
  createOrderFromCart,
  expireStaleReservations,
  getOrderDetail,
  MissingCustomerFieldsError,
  updateOrderStatusAndTracking,
} from "../commerce/order-service";
import { formatWhatsappInvoiceText, renderInvoiceHtml } from "../commerce/invoice-service";

const describeIf = nodeSqlite ? describe : describe.skip;

async function seedCatalogAndSettings(db: ReturnType<typeof makeCommerceTestDb>["db"]) {
  await db.insert(commerceSettings).values({
    workspaceId: "ws1",
    storeName: "PLS Super Bazar",
    storeAddress: "1G, Sivananda Colony, Coimbatore – 641012, Tamil Nadu",
    supportPhone: "+91 85248 78666",
    deliveryFeeCents: 6000, // ₹60
    freeDeliveryThresholdCents: 99900, // ₹999
    freeDeliveryStatesJson: ["Tamil Nadu"],
    taxRateBps: 0,
    reservationTtlMinutes: 30,
  });

  await db.insert(products).values([
    {
      id: "prod_1",
      workspaceId: "ws1",
      sku: "PLS-0214",
      name: "Hot Box Insulated Casserole",
      brand: "Cello",
      priceCents: 55000, // ₹550
      stockQuantity: 10,
      lowStockThreshold: 2,
      status: "active",
      hasVariants: false,
    },
    {
      id: "prod_2",
      workspaceId: "ws1",
      sku: "PLS-0345",
      name: "Vacuum Insulated Steel Bottle",
      brand: "Milton",
      priceCents: 60000,
      stockQuantity: 8,
      lowStockThreshold: 2,
      status: "active",
      hasVariants: true,
    },
  ]);

  await db.insert(productVariants).values([
    {
      id: "var_1",
      workspaceId: "ws1",
      productId: "prod_2",
      sku: "PMG28",
      name: "1000ml Matte Blue",
      priceCents: 65000, // ₹650
      stockQuantity: 5,
      lowStockThreshold: 1,
      status: "active",
      position: 0,
    },
    {
      id: "var_2",
      workspaceId: "ws1",
      productId: "prod_2",
      sku: "PMK16",
      name: "500ml Silver",
      priceCents: 45000,
      stockQuantity: 3,
      lowStockThreshold: 1,
      status: "active",
      position: 1,
    },
  ]);
}

describeIf("order-service and invoice-service", () => {
  it("calculates deterministic DB totals with Tamil Nadu free shipping rule", async () => {
    const { db, raw } = makeCommerceTestDb();
    try {
      await seedCatalogAndSettings(db);

      // ₹550 + ₹650 = ₹1200 >= ₹999 -> free in Tamil Nadu, ₹60 in Karnataka
      const tnCalc = await calculateOrderFromItems(db, "ws1", {
        items: [
          { sku: "PLS-0214", quantity: 1 },
          { sku: "PMG28", quantity: 1 },
        ],
        deliveryState: "Tamil Nadu",
      });
      expect(tnCalc.amounts.subtotalCents).toBe(120000);
      expect(tnCalc.amounts.deliveryChargeCents).toBe(0);
      expect(tnCalc.amounts.totalCents).toBe(120000);

      const kaCalc = await calculateOrderFromItems(db, "ws1", {
        items: [
          { sku: "PLS-0214", quantity: 1 },
          { sku: "PMG28", quantity: 1 },
        ],
        deliveryState: "Karnataka",
      });
      expect(kaCalc.amounts.deliveryChargeCents).toBe(6000);
      expect(kaCalc.amounts.totalCents).toBe(126000);

      // Below ₹999 inside TN still charges ₹60
      const smallTn = await calculateOrderFromItems(db, "ws1", {
        items: [{ sku: "PLS-0214", quantity: 1 }],
        deliveryState: "Tamil Nadu",
      });
      expect(smallTn.amounts.deliveryChargeCents).toBe(6000);
      expect(smallTn.amounts.totalCents).toBe(61000);
    } finally {
      raw.close();
    }
  });

  it("enforces missing customer fields, reserves stock atomically, generates immutable invoice, and deduplicates repeat confirmation", async () => {
    const { db, raw } = makeCommerceTestDb();
    try {
      await seedCatalogAndSettings(db);
      await db.insert(shoppingSessions).values({
        workspaceId: "ws1",
        conversationId: "conv_1",
        cartJson: [{ productId: "prod_1", sku: "PLS-0214", productName: "Hot Box", quantity: 2 }],
        stage: "awaiting_confirmation",
      });

      await expect(
        createOrderFromCart(db, "ws1", {
          customerPhone: "919876543210",
          items: [{ sku: "PLS-0214", quantity: 2 }],
        }),
      ).rejects.toThrow(MissingCustomerFieldsError);

      const created = await createOrderFromCart(db, "ws1", {
        customerPhone: "919876543210",
        conversationId: "conv_1",
        items: [
          { sku: "PLS-0214", quantity: 2 },
          { sku: "PMG28", quantity: 1 },
        ],
        customerName: "Priya N",
        deliveryAddress: "24 RS Puram",
        city: "Coimbatore",
        state: "Tamil Nadu",
        pincode: "641002",
        idempotencyKey: "confirm-conv1-hash1",
      });

      expect(created.duplicate).toBe(false);
      expect(created.order.subtotalCents).toBe(175000); // 2*550 + 650 = 1750
      expect(created.order.deliveryChargeCents).toBe(0);
      expect(created.order.totalCents).toBe(175000);
      expect(created.items).toHaveLength(2);
      expect(created.invoice).not.toBeNull();

      // Verify atomic stock decrement on both product and variant + parent rollup
      const p1 = await db.select().from(products).where(eq(products.id, "prod_1")).get();
      const v1 = await db.select().from(productVariants).where(eq(productVariants.id, "var_1")).get();
      const p2 = await db.select().from(products).where(eq(products.id, "prod_2")).get();
      expect(p1?.stockQuantity).toBe(8);
      expect(v1?.stockQuantity).toBe(4);
      expect(p2?.stockQuantity).toBe(7); // 4 + 3

      // Repeat confirmation with same idempotencyKey must NOT create a 2nd order or re-reserve stock
      const repeated = await createOrderFromCart(db, "ws1", {
        customerPhone: "919876543210",
        items: [
          { sku: "PLS-0214", quantity: 2 },
          { sku: "PMG28", quantity: 1 },
        ],
        idempotencyKey: "confirm-conv1-hash1",
      });
      expect(repeated.duplicate).toBe(true);
      expect(repeated.order.id).toBe(created.order.id);
      const p1AfterRepeat = await db.select().from(products).where(eq(products.id, "prod_1")).get();
      expect(p1AfterRepeat?.stockQuantity).toBe(8);

      // Update product price in DB; immutable invoice & order item snapshots must remain untouched
      await db.update(products).set({ priceCents: 99900 }).where(eq(products.id, "prod_1"));
      const invRow = await db.select().from(invoices).where(eq(invoices.orderId, created.order.id)).get();
      expect(invRow?.snapshotJson.totalCents).toBe(175000);
      expect(formatWhatsappInvoiceText(invRow!.snapshotJson)).toContain(created.order.orderNumber);
      expect(renderInvoiceHtml(invRow!.snapshotJson)).toContain("Priya N");

      const cust = await db.select().from(customers).where(eq(customers.id, created.order.customerId)).get();
      expect(cust?.totalOrders).toBe(1);
    } finally {
      raw.close();
    }
  });

  it("updates tracking, cancels pre-payment with stock release, and expires stale reservations", async () => {
    const { db, raw } = makeCommerceTestDb();
    try {
      await seedCatalogAndSettings(db);
      const { order } = await createOrderFromCart(db, "ws1", {
        customerPhone: "919876543211",
        items: [{ sku: "PLS-0214", quantity: 3 }],
        customerName: "Arun",
        deliveryAddress: "Gandhipuram",
        state: "Tamil Nadu",
        pincode: "641012",
      });

      let p1 = await db.select().from(products).where(eq(products.id, "prod_1")).get();
      expect(p1?.stockQuantity).toBe(7);

      const tracked = await updateOrderStatusAndTracking(db, "ws1", order.id, {
        status: "shipped",
        trackingId: "ST-COURIER-991",
        trackingUrl: "https://track.example/ST-COURIER-991",
        courierName: "ST Courier",
        actorUserId: "usr_admin",
      });
      expect(tracked.deliveryStatus).toBe("shipped");
      expect(tracked.dispatchedAt).not.toBeNull();

      // Pre-payment cancellation still allowed even after tracking if unpaid, releasing stock
      const cancelled = await cancelUnpaidOrPreDispatchOrder(db, "ws1", {
        orderIdOrNumber: order.orderNumber,
        reason: "Customer changed mind",
      });
      expect(cancelled.cancelled).toBe(true);
      p1 = await db.select().from(products).where(eq(products.id, "prod_1")).get();
      expect(p1?.stockQuantity).toBe(10);

      const detail = await getOrderDetail(db, "ws1", order.orderNumber);
      expect(detail?.order.status).toBe("cancelled");
      expect(detail?.movements.some((m) => m.type === "release")).toBe(true);

      // Test stale reservation expiry
      const ord2 = await createOrderFromCart(db, "ws1", {
        customerPhone: "919876543212",
        items: [{ sku: "PMK16", quantity: 2 }],
        customerName: "Divya",
        deliveryAddress: "Peelamedu",
        state: "Tamil Nadu",
        pincode: "641004",
      });
      p1 = await db.select().from(products).where(eq(products.id, "prod_2")).get();
      expect(p1?.stockQuantity).toBe(6); // 8 - 2

      const futureNow = new Date(Date.now() + 60 * 60_000);
      const released = await expireStaleReservations(db, futureNow);
      expect(released).toBe(1);

      const v2 = await db.select().from(productVariants).where(eq(productVariants.id, "var_2")).get();
      expect(v2?.stockQuantity).toBe(3);

      const movements = await db
        .select()
        .from(inventoryMovements)
        .where(and(eq(inventoryMovements.workspaceId, "ws1"), eq(inventoryMovements.orderId, ord2.order.id)))
        .all();
      expect(movements.map((m) => m.type).sort()).toEqual(["release", "reserve"]);
    } finally {
      raw.close();
    }
  });
});
