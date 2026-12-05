import { describe, expect, it } from "vitest"
import {
  calculateOrderAmounts,
  classifyStockStatus,
  evaluateCancellationEligibility,
  formatMoney,
  ORDER_STATUSES,
  parseSkuTokens,
} from "@workspace/db"
import { COUNTER } from "@/lib/counts"

describe("web commerce UI helpers", () => {
  it("formats INR values, validates Tamil Nadu shipping threshold, and exposes commerce entity counters", () => {
    expect(formatMoney(99900)).toBe("₹999")
    expect(formatMoney(175050)).toBe("₹1,750.50")

    const tnFree = calculateOrderAmounts([{ unitPriceCents: 100000, quantity: 1 }], {
      taxRateBps: 0,
      deliveryFeeCents: 6000,
      freeDeliveryThresholdCents: 99900,
      freeDeliveryStates: ["Tamil Nadu"],
      deliveryState: "Tamil Nadu",
    })
    expect(tnFree.deliveryChargeCents).toBe(0)
    expect(tnFree.totalCents).toBe(100000)

    const outsideTn = calculateOrderAmounts([{ unitPriceCents: 100000, quantity: 1 }], {
      taxRateBps: 0,
      deliveryFeeCents: 6000,
      freeDeliveryThresholdCents: 99900,
      freeDeliveryStates: ["Tamil Nadu"],
      deliveryState: "Kerala",
    })
    expect(outsideTn.deliveryChargeCents).toBe(6000)
    expect(outsideTn.totalCents).toBe(106000)

    expect(parseSkuTokens("PLS-0214, 2 x PMG28")).toEqual([
      { sku: "PLS-0214", quantity: 1 },
      { sku: "PMG28", quantity: 2 },
    ])

    expect(
      classifyStockStatus({ status: "active", stockQuantity: 2, lowStockThreshold: 5 }),
    ).toBe("low_stock")
    expect(ORDER_STATUSES).toContain("payment_pending")
    expect(COUNTER.orders).toBe("orders")
    expect(COUNTER.productsLowStock).toBe("products_low_stock")
    expect(evaluateCancellationEligibility("shipped", "paid").requiresManagerApproval).toBe(true)
  })
})
