import { describe, expect, it } from "vitest";
import {
  calculateOrderAmounts,
  classifyStockStatus,
  evaluateCancellationEligibility,
  formatMoney,
  parseSkuTokens,
} from "@workspace/db";

describe("commerce shared helpers", () => {
  it("formats INR money cleanly", () => {
    expect(formatMoney(50000, "INR")).toBe("₹500");
    expect(formatMoney(274950, "INR")).toBe("₹2,749.50");
    expect(formatMoney(0, "INR")).toBe("₹0");
  });

  it("calculates order totals strictly in integer paise with Tamil Nadu free shipping >= 999", () => {
    // Below threshold in Tamil Nadu -> delivery applies
    const below = calculateOrderAmounts(
      [{ unitPriceCents: 45000, quantity: 2 }],
      {
        taxRateBps: 0,
        deliveryFeeCents: 6000,
        freeDeliveryThresholdCents: 99900,
        freeDeliveryStates: ["Tamil Nadu"],
        deliveryState: "Tamil Nadu",
      },
    );
    expect(below).toEqual({
      subtotalCents: 90000,
      discountCents: 0,
      deliveryChargeCents: 6000,
      taxCents: 0,
      totalCents: 96000,
    });

    // Above threshold in Tamil Nadu -> free shipping
    const freeTn = calculateOrderAmounts(
      [{ unitPriceCents: 50000, quantity: 2 }],
      {
        taxRateBps: 500, // 5%
        deliveryFeeCents: 6000,
        freeDeliveryThresholdCents: 99900,
        freeDeliveryStates: ["Tamil Nadu"],
        deliveryState: "tamil nadu",
      },
    );
    expect(freeTn).toEqual({
      subtotalCents: 100000,
      discountCents: 0,
      deliveryChargeCents: 0,
      taxCents: 5000,
      totalCents: 105000,
    });

    // Above threshold outside Tamil Nadu -> delivery still applies
    const otherState = calculateOrderAmounts(
      [{ unitPriceCents: 150000, quantity: 1 }],
      {
        taxRateBps: 0,
        deliveryFeeCents: 9000,
        freeDeliveryThresholdCents: 99900,
        freeDeliveryStates: ["Tamil Nadu"],
        deliveryState: "Karnataka",
      },
    );
    expect(otherState.deliveryChargeCents).toBe(9000);
    expect(otherState.totalCents).toBe(159000);
  });

  it("parses single and multiple catalogue/merchant SKUs with quantities", () => {
    expect(parseSkuTokens("PLS-0214")).toEqual([{ sku: "PLS-0214", quantity: 1 }]);
    expect(parseSkuTokens("pls-0214, PLS-0345 x2, 3*PMG28")).toEqual([
      { sku: "PLS-0214", quantity: 1 },
      { sku: "PLS-0345", quantity: 2 },
      { sku: "PMG28", quantity: 3 },
    ]);
    expect(parseSkuTokens("Please check PLS-UTL-0044 and DS084796")).toEqual([
      { sku: "PLS-UTL-0044", quantity: 1 },
      { sku: "DS084796", quantity: 1 },
    ]);
  });

  it("evaluates cancellation eligibility for unpaid and paid stages", () => {
    expect(evaluateCancellationEligibility("awaiting_payment", "unpaid")).toEqual({
      allowed: true,
      requiresRefund: false,
      requiresManagerApproval: false,
    });
    expect(evaluateCancellationEligibility("paid", "paid")).toEqual({
      allowed: true,
      requiresRefund: true,
      requiresManagerApproval: false,
    });
    expect(evaluateCancellationEligibility("shipped", "paid")).toMatchObject({
      allowed: false,
      requiresRefund: true,
      requiresManagerApproval: true,
    });
    expect(evaluateCancellationEligibility("delivered", "paid")).toMatchObject({
      allowed: false,
      requiresManagerApproval: true,
    });
  });

  it("classifies stock statuses accurately", () => {
    expect(classifyStockStatus({ status: "active", stockQuantity: 12, lowStockThreshold: 5 })).toBe("in_stock");
    expect(classifyStockStatus({ status: "active", stockQuantity: 3, lowStockThreshold: 5 })).toBe("low_stock");
    expect(classifyStockStatus({ status: "active", stockQuantity: 0, lowStockThreshold: 5 })).toBe("out_of_stock");
    expect(classifyStockStatus({ status: "inactive", stockQuantity: 10, lowStockThreshold: 5 })).toBe("inactive");
    expect(classifyStockStatus({ status: "unavailable", stockQuantity: 10, lowStockThreshold: 5 })).toBe("out_of_stock");
  });
});
