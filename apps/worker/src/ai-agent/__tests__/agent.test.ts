import { describe, it, expect } from "vitest";
import { hasProductIntent, normalizeProductQuery } from "@workspace/db";
import { formatProductSearchReply, hasCatalogueIntent, parseToolArgs } from "../agent";
import { extractModelTurn } from "../providers";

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

describe("extractModelTurn & hasCatalogueIntent", () => {
  it("parses Gemma 4 OpenAI choices[0].message tool_calls and content", () => {
    const toolTurn = extractModelTurn({
      choices: [
        {
          finish_reason: "tool_calls",
          message: {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: {
                  name: "search_products",
                  arguments: '{"query":"hotbox"}',
                },
              },
            ],
          },
        },
      ],
    });
    expect(toolTurn.toolCalls).toEqual([
      { id: "call_1", name: "search_products", arguments: { query: "hotbox" } },
    ]);

    const textTurn = extractModelTurn({
      choices: [
        {
          finish_reason: "stop",
          message: {
            role: "assistant",
            content: "We have Hot Box 1000ml Classic (PLS-0214) for ₹450.",
          },
        },
      ],
    });
    expect(textTurn.toolCalls).toEqual([]);
    expect(textTurn.text).toContain("PLS-0214");
  });

  it("parses legacy Workers AI response and tool_calls", () => {
    const legacy = extractModelTurn({
      response: "Legacy reply",
      tool_calls: [{ name: "get_catalogue", arguments: { attachCatalogueFile: "true" } }],
    });
    expect(legacy.text).toBe("Legacy reply");
    expect(legacy.toolCalls[0]?.name).toBe("get_catalogue");
  });

  it("detects catalogue requests separately from product queries", () => {
    expect(hasCatalogueIntent("catalogue")).toBe(true);
    expect(hasCatalogueIntent("send me the catalog pdf")).toBe(true);
    expect(hasCatalogueIntent("do u have hotbox")).toBe(false);
  });
});