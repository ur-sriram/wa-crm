import { describe, expect, it } from "vitest";
import {
  MEMORY_LIMITS, boundWorkingHistory, buildMemoryPromptBlock, loadMemoryContext,
  recallRelevantFacts, recordAndCompactConversationMemory,
} from "../memory";
import type { ConversationTurn } from "../memory";
import { buildSystemPrompt } from "../system-prompt";
import type { AgentConfig } from "../types";
import { makeFakeD1 } from "./fake-d1";

const now = new Date("2026-12-08T10:00:00Z");
const nowSec = Math.floor(now.getTime() / 1000);

function seedTurns(fake: ReturnType<typeof makeFakeD1>, count: number, start = 1) {
  for (let i = start; i < start + count; i++) {
    fake.messages.push({
      id: `m${i}`, workspace_id: "ws1", conversation_id: "c1",
      direction: i % 4 === 0 ? "out" : "in",
      body: i % 4 === 0 ? `Agent answer ${i}` : `Customer turn ${i}`,
      created_at: nowSec - (count - i) * 60,
    });
  }
}

describe("3-layer memory", () => {
  it("keeps a 36-turn chat bounded to 8 verbatim turns and a small prompt", async () => {
    const fake = makeFakeD1();
    seedTurns(fake, 36);
    const ctx = await loadMemoryContext(fake.db, { workspaceId: "ws1", conversationId: "c1", query: "turn 35", now });
    expect(ctx.recentTurns).toHaveLength(8);
    expect(ctx.recentTurns.at(-1)?.text).toContain("Agent answer 36");
    expect(ctx.promptBlock).toContain("[CONVERSATION MEMORY");
    expect(ctx.promptBlock).toContain("Recent turns (verbatim):");
    expect(ctx.promptBlock).not.toContain("Customer turn 1\n");
    expect(ctx.promptBlock.length).toBeLessThan(4000);
    expect(boundWorkingHistory(ctx.recentTurns).every((t) => t.text.length <= MEMORY_LIMITS.workingChars)).toBe(true);
  });

  it("enforces the 2,000-char working-history cap even with very long turns", () => {
    const turns = Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 ? "agent" : "customer", text: `turn${i} ${"x".repeat(500)}`, createdAt: nowSec + i,
    })) as Array<{ role: "customer" | "agent"; text: string; createdAt: number }>;
    const bounded = boundWorkingHistory(turns);
    expect(bounded.length).toBeLessThanOrEqual(8);
    expect(bounded.map((t) => t.text).join("\n").length).toBeLessThanOrEqual(MEMORY_LIMITS.workingChars);
    expect(bounded.at(-1)?.text).toContain("turn11");
  });

  it("scores keyword hits + recency and returns the top 5 facts", () => {
    const facts = [
      { text: "Preferred name: Anand", createdAt: nowSec - 100 },
      { text: "Location: Coimbatore", createdAt: nowSec - 200 },
      { text: "Preference: tamil replies", createdAt: nowSec - 300 },
      { text: "Delivery note: coimbatore address", createdAt: nowSec - 400 },
      { text: "Preference: steel hot boxes", createdAt: nowSec - 500 },
      { text: "Language: telugu", createdAt: nowSec - 600 },
      { text: "Preference: wooden spoons", createdAt: nowSec - 700 },
      { text: "Preference: gift wrapping", createdAt: nowSec - 800 },
    ];
    const recalled = recallRelevantFacts(facts, "tamil delivery to coimbatore", now);
    expect(recalled).toHaveLength(5);
    expect(recalled[0].text).toBe("Delivery note: coimbatore address");
    expect(recalled.slice(0, 3).map((f) => f.text)).toEqual(expect.arrayContaining([
      "Preference: tamil replies", "Delivery note: coimbatore address", "Location: Coimbatore",
    ]));
    // Recent facts win ties among zero-hit candidates.
    expect(recallRelevantFacts(facts, "unrelated", now)).toHaveLength(5);
    expect(recallRelevantFacts(facts, "unrelated", now)[0].text).toBe("Preferred name: Anand");
  });

  it("compacts once 6+ turns sit outside the 8-turn window and caps summary/facts", async () => {
    const fake = makeFakeD1();
    const turns: ConversationTurn[] = Array.from({ length: 20 }, (_, i): ConversationTurn => ({
      role: i % 4 === 0 ? "agent" : "customer",
      text: i % 4 === 0 ? `Agent answer ${i}` : i === 1
        ? "My name is Anand. I prefer tamil replies and delivery to Coimbatore."
        : `Customer turn ${i}`,
      createdAt: nowSec - (20 - i) * 60,
    }));
    const first = await recordAndCompactConversationMemory(fake.db, {
      workspaceId: "ws1", conversationId: "c1", turns, now,
      ai: async () => "Anand prefers Tamil replies and delivery to Coimbatore.",
    });
    expect(first.compacted).toBe(true);
    expect(first.compactedTurnCount).toBe(12);
    expect(first.rollingSummary.length).toBeLessThanOrEqual(MEMORY_LIMITS.summaryChars);
    expect(first.rollingSummary).toContain("Anand prefers Tamil");
    expect(first.facts.length).toBeLessThanOrEqual(MEMORY_LIMITS.maxFacts);
    expect(first.profile.preferredName).toBe("Anand");
    expect(first.facts.some((f) => f.text.includes("Coimbatore"))).toBe(true);

    const again = await recordAndCompactConversationMemory(fake.db, {
      workspaceId: "ws1", conversationId: "c1", turns, now,
    });
    expect(again.compacted).toBe(false); // nothing new beyond the window

    const longer = [...turns, ...Array.from({ length: 6 }, (_, i) => ({
      role: "customer" as const, text: `Extra preference ${i} about packaging`, createdAt: nowSec + (i + 1) * 60,
    }))];
    const third = await recordAndCompactConversationMemory(fake.db, {
      workspaceId: "ws1", conversationId: "c1", turns: longer, now,
    });
    expect(third.compacted).toBe(true);
    expect(third.rollingSummary).toContain("Customer turn");
    expect(third.rollingSummary.length).toBeLessThanOrEqual(MEMORY_LIMITS.summaryChars);
  });

  it("keeps compacting past the 32-turn scan tail instead of stalling", async () => {
    const fake = makeFakeD1();
    const all: ConversationTurn[] = Array.from({ length: 52 }, (_, i): ConversationTurn => ({
      role: i % 2 === 0 ? "customer" : "agent",
      text: i === 39 ? "Delivery note: please leave parcels at the back gate" : `Turn ${i + 1}`,
      createdAt: nowSec - (52 - i) * 60,
    }));
    let result: Awaited<ReturnType<typeof recordAndCompactConversationMemory>> | undefined;
    // The real caller always passes a fixed-size tail plus the absolute total.
    for (let total = 32; total <= all.length; total++) {
      result = await recordAndCompactConversationMemory(fake.db, {
        workspaceId: "ws1", conversationId: "c1",
        turns: all.slice(total - MEMORY_LIMITS.scanTurns, total), totalTurns: total, now,
      });
    }
    expect(result?.compactedMessageCount).toBeGreaterThan(MEMORY_LIMITS.scanTurns - MEMORY_LIMITS.workingTurns);
    expect(fake.memories[0]?.rolling_summary).toContain("back gate");
  });

  it("never surfaces stale price facts and hardens the system prompt against them", async () => {
    const fake = makeFakeD1();
    fake.memories.push({
      id: "mem1", workspace_id: "ws1", conversation_id: "c1",
      profile_json: '{"preferredName":"Anand"}',
      rolling_summary: "Earlier the price was ₹450 for a hot box.",
      episodic_facts_json: JSON.stringify([
        { text: "Stale price: ₹450 for PLS-0214", createdAt: nowSec },
        { text: "Preference: tamil replies", createdAt: nowSec - 10 },
      ]),
      compacted_message_count: 0, last_compacted_at: null, created_at: nowSec, updated_at: nowSec,
    });
    const ctx = await loadMemoryContext(fake.db, { workspaceId: "ws1", conversationId: "c1", query: "price of hot box", now });
    expect(ctx.recalledFacts.some((f) => f.text.includes("450"))).toBe(false);
    expect(ctx.promptBlock).not.toContain("₹450");
    expect(ctx.promptBlock).toContain("Memory is never a source of truth for prices");

    const config: AgentConfig = {
      workspaceId: "ws1", enabled: true, businessName: "Acme", scopeDescription: "retail",
      replyInGroups: false, models: { classifier: "c", generator: "g", embedding: "e" },
      maxContextChunks: 4, similarityThreshold: 0.72, cacheTtlSeconds: 3600,
    };
    const prompt = buildSystemPrompt(config, [], false);
    expect(prompt).toContain("CONVERSATION MEMORY IS CONTEXT ONLY");
    expect(prompt).toContain("MUST come from a live tool call");
    expect(prompt).toContain("prices, stock/availability, order status, payment status");
    expect(buildMemoryPromptBlock({ ...ctx, profile: {}, rollingSummary: "", recalledFacts: [], recentTurns: [] })).toBe("");
  });
});
