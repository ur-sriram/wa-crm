import { describe, it, expect } from "vitest";
import { hasProductIntent, normalizeProductQuery } from "@workspace/db";
import { formatProductSearchReply, parseToolArgs } from "../agent";

describe("parseToolArgs", () => {
  it("passes objects through", () => {
    expect(parseToolArgs({ orderId: "1" })).toEqual({ orderId: "1" });
  });

  it("parses JSON strings", () => {
    expect(parseToolArgs('{"reason":"urgent"}')).toEqual({ reason: "urgent" });
    expect(parseToolArgs('"just a string"')).toEqual({});
  });

  it("returns {} for garbage and undefined", () => {
    expect(parseToolArgs("not json")).toEqual({});
    expect(parseToolArgs(undefined)).toEqual({});
    expect(parseToolArgs(null)).toEqual({});
    expect(parseToolArgs(42)).toEqual({});
  });
});

describe("product question normalization", () => {
  it("strips conversational filler but keeps SKUs", () => {
    expect(normalizeProductQuery("do u have hotbox")).toBe("hotbox");
    expect(normalizeProductQuery("Do you have Hot Box?")).toBe("hot box");
    expect(normalizeProductQuery("I want PLS-0214 x2")).toBe("pls-0214 x2");
  });

  it("detects product intent without treating greetings as product questions", () => {
    expect(hasProductIntent("do u have hotbox")).toBe(true);
    expect(hasProductIntent("what is the price of PLS-0214")).toBe(true);
    expect(hasProductIntent("hi")).toBe(false);
    expect(hasProductIntent("so")).toBe(false);
    expect(hasProductIntent("yes")).toBe(false);
  });
});

describe("formatProductSearchReply", () => {
  const toolResult = JSON.stringify({
    count: 1,
    products: [
      {
        sku: "PLS-0159",
        name: "Murugan Evasilva Stainless Steel Hot Box Silver",
        price: "₹670",
        stockStatus: "in_stock",
        hasVariants: false,
      },
    ],
  });

  it("turns catalogue tool results into a useful WhatsApp answer", () => {
    const reply = formatProductSearchReply(toolResult);
    expect(reply).toContain("Murugan Evasilva Stainless Steel Hot Box Silver");
    expect(reply).toContain("PLS-0159");
    expect(reply).toContain("₹670");
    expect(reply).toContain("in stock");
  });

  it("returns null when the tool found nothing or failed", () => {
    expect(formatProductSearchReply('{"count":0,"products":[]}')).toBeNull();
    expect(formatProductSearchReply("Tool failed: timeout")).toBeNull();
    expect(formatProductSearchReply("not json")).toBeNull();
  });
});