import { describe, expect, it } from "vitest";
import { commerceSettings, eq, orders } from "@workspace/db";
import { makeCommerceTestDb, nodeSqlite } from "./commerce-test-db";
import { createOrderFromCart } from "../commerce/order-service";
import {
  buildDelhiveryTrackingUrl,
  createDelhiveryShipment,
  extractIndianPincode,
  fetchDelhiveryTracking,
  mapDelhiveryStatus,
} from "../commerce/delhivery-client";
import {
  createDelhiveryShipmentForOrder,
  syncDelhiveryTrackingForOrder,
} from "../commerce/shipment-service";

const describeIf = nodeSqlite ? describe : describe.skip;

describe("delhivery-client", () => {
  it("extracts Indian pincodes, builds tracking links, and maps Delhivery scan statuses", () => {
    expect(extractIndianPincode("1/7 sith park road, Coimbatore, Tamil Nadu, 641111")).toBe("641111");
    expect(buildDelhiveryTrackingUrl("44911234567890")).toBe(
      "https://www.delhivery.com/track/package/44911234567890",
    );
    expect(mapDelhiveryStatus("Manifested", "Pending Pickup")).toEqual({
      orderStatus: "packed",
      deliveryStatus: "packed",
    });
    expect(mapDelhiveryStatus("In Transit")).toEqual({
      orderStatus: "shipped",
      deliveryStatus: "shipped",
    });
    expect(mapDelhiveryStatus("Out For Delivery")).toEqual({
      orderStatus: "out_for_delivery",
      deliveryStatus: "out_for_delivery",
    });
    expect(mapDelhiveryStatus("Delivered")).toEqual({
      orderStatus: "delivered",
      deliveryStatus: "delivered",
    });
  });

  it("validates pincode serviceability in test mode without creating live pickups, and posts CMU JSON in live/staging mode", async () => {
    const calledUrls: string[] = [];
    let cmuBody = "";
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      calledUrls.push(url);
      if (url.includes("/c/api/pin-codes/json/")) {
        return new Response(
          JSON.stringify({
            delivery_codes: [
              {
                postal_code: {
                  pin: 641111,
                  city: "Coimbatore",
                  state_code: "TN",
                  cod: "Y",
                  pre_paid: "Y",
                  remarks: "",
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/cmu/create.json")) {
        cmuBody = String(init?.body ?? "");
        return new Response(
          JSON.stringify({
            success: true,
            packages: [{ waybill: "84303710000066", status: "Success" }],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/api/v1/packages/json/")) {
        return new Response(
          JSON.stringify({
            ShipmentData: [
              {
                Shipment: {
                  AWB: "84303710000066",
                  Status: {
                    Status: "Out For Delivery",
                    StatusLocation: "Coimbatore_Hub (Tamil Nadu)",
                    StatusDateTime: "2026-12-07T15:00:00",
                  },
                  Scans: [
                    {
                      ScanDetail: {
                        Scan: "Out For Delivery",
                        ScannedLocation: "Coimbatore_Hub (Tamil Nadu)",
                        ScanDateTime: "2026-12-07T15:00:00",
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("Not found", { status: 404 });
    };

    // Test mode with live read-only token validates pincode ONLY and simulates safe test AWB
    const testRes = await createDelhiveryShipment(
      {
        mode: "test",
        token: "tok_live_readonly",
        pickupLocation: "PLS Super Bazar",
        fetchFn: mockFetch,
      },
      {
        orderId: "ord_test_1",
        orderNumber: "PLS-ORD-TEST-1",
        customerName: "Sriram",
        customerPhone: "919488364412",
        deliveryAddress: "1/7 sith park road, Coimbatore, Tamil Nadu, 641111",
        storeName: "PLS Super Bazar",
        productsDesc: "Hot Box x1",
        totalQty: 1,
        totalCents: 295000,
        isPaid: true,
      },
    );

    expect(testRes.simulated).toBe(true);
    expect(testRes.courierName).toBe("Delhivery (Test)");
    expect(testRes.waybill).toMatch(/^4491\d{10}$/);
    expect(testRes.trackingUrl).toBe(`https://www.delhivery.com/track/package/${testRes.waybill}`);
    expect(testRes.serviceability?.serviceable).toBe(true);
    expect(calledUrls.some((u) => u.includes("/api/cmu/create.json"))).toBe(false);

    // Live / staging mode posts exact CMU create payload
    const liveRes = await createDelhiveryShipment(
      {
        mode: "live",
        token: "tok_live",
        pickupLocation: "PLS Super Bazar",
        fetchFn: mockFetch,
      },
      {
        orderId: "ord_live_1",
        orderNumber: "PLS-ORD-LIVE-1",
        customerName: "Sriram",
        customerPhone: "919488364412",
        deliveryAddress: "1/7 sith park road, Coimbatore, Tamil Nadu, 641111",
        storeName: "PLS Super Bazar",
        productsDesc: "Hot Box x1",
        totalQty: 1,
        totalCents: 295000,
        isPaid: true,
      },
    );
    expect(liveRes.simulated).toBe(false);
    expect(liveRes.waybill).toBe("84303710000066");
    const cmuData = new URLSearchParams(cmuBody).get("data") ?? "";
    expect(cmuData).toContain("Pre-paid");
    expect(cmuData).toContain("PLS Super Bazar");

    const tracked = await fetchDelhiveryTracking(
      { mode: "live", token: "tok_live", fetchFn: mockFetch },
      { waybill: "84303710000066" },
    );
    expect(tracked.mappedDeliveryStatus).toBe("out_for_delivery");
    expect(tracked.location).toContain("Coimbatore_Hub");
  });
});

describeIf("delhivery shipment-service", () => {
  it("generates test waybill, saves clickable tracking URL to CRM order, and advances Delhivery test stages", async () => {
    const { db, raw } = makeCommerceTestDb();
    try {
      await db.insert(commerceSettings).values({
        workspaceId: "ws1",
        storeName: "PLS Super Bazar",
        delhiveryEnabled: true,
        delhiveryMode: "test",
        delhiveryPickupLocation: "PLS Super Bazar",
      });
      const { products } = await import("@workspace/db");
      await db.insert(products).values({
        id: "p_del_1",
        workspaceId: "ws1",
        sku: "PLS-0018",
        name: "LLM Hot Box",
        priceCents: 295000,
        stockQuantity: 10,
        status: "active",
      });
      const { order } = await createOrderFromCart(db, "ws1", {
        customerPhone: "919488364412",
        items: [{ sku: "PLS-0018", quantity: 1 }],
        customerName: "Sriram",
        deliveryAddress: "1/7 sith park road, Coimbatore, Tamil Nadu, 641111",
        state: "Tamil Nadu",
        pincode: "641111",
      });

      const created = await createDelhiveryShipmentForOrder(db, {}, "ws1", {
        orderIdOrNumber: order.id,
        actorType: "admin",
        fetchFn: async () => new Response("{}", { status: 200 }),
      });

      expect(created.reused).toBe(false);
      expect(created.simulated).toBe(true);
      expect(created.trackingUrl).toContain("https://www.delhivery.com/track/package/4491");
      expect(created.order.courierName).toBe("Delhivery (Test)");
      expect(created.order.status).toBe("packed");

      // Idempotent second call reuses AWB
      const reused = await createDelhiveryShipmentForOrder(db, {}, "ws1", {
        orderIdOrNumber: order.orderNumber,
      });
      expect(reused.reused).toBe(true);
      expect(reused.waybill).toBe(created.waybill);

      // Advance Delhivery test stage through In Transit -> Out For Delivery -> Delivered
      const shipped = await syncDelhiveryTrackingForOrder(db, {}, "ws1", {
        orderIdOrNumber: order.id,
        advanceTestStage: true,
      });
      expect(shipped.order.status).toBe("shipped");
      expect(shipped.order.deliveryStatus).toBe("shipped");
      expect(shipped.order.dispatchedAt).toBeTruthy();

      const ofd = await syncDelhiveryTrackingForOrder(db, {}, "ws1", {
        orderIdOrNumber: order.id,
        advanceTestStage: true,
      });
      expect(ofd.order.deliveryStatus).toBe("out_for_delivery");

      const delivered = await syncDelhiveryTrackingForOrder(db, {}, "ws1", {
        orderIdOrNumber: order.id,
        advanceTestStage: true,
      });
      expect(delivered.order.status).toBe("delivered");
      expect(delivered.order.deliveryStatus).toBe("delivered");
      expect(delivered.order.deliveredAt).toBeTruthy();

      const finalRow = await db.select().from(orders).where(eq(orders.id, order.id)).get();
      expect(finalRow?.trackingUrl).toBe(created.trackingUrl);
    } finally {
      raw.close();
    }
  });
});
