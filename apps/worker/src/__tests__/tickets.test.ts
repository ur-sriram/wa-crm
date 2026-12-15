import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeFakeD1 } from "../ai-agent/__tests__/fake-d1";
import {
  createOrUpdateEscalationTicket, generateTicketNumber, hasActiveSupportTicket,
  hasHandoffPhrase, runPostReplyWork, touchActiveTicket,
} from "../ai-agent/tickets";
import { buildDefaultRegistry } from "../ai-agent/tools";
import type { AgentConfig, AgentContext, AgentEnv } from "../ai-agent/types";

// processLiveMessage is exercised for real below; only its I/O collaborators
// are stubbed so the AI-pause gate can be observed without Baileys/D1 setup.
const spies = vi.hoisted(() => ({
  findAutoReply: vi.fn(async () => null),
  dispatchWebhookEvent: vi.fn(async () => {}),
  parseBaileysMessage: vi.fn(),
  syncIncomingMessage: vi.fn(async () => "c1"),
  syncMessagesBatch: vi.fn(async () => ({ synced: 1, failed: 0 })),
  isContactBlocked: vi.fn(async () => false),
  indexMessageForSearch: vi.fn(async () => {}),
  maybeAiAutoReplyWithMedia: vi.fn(async () => ({ text: "AI reply" })),
  loadAgentConfig: vi.fn(async () => ({ enabled: true, enabledAt: null })),
  simulateReadBeforeReply: vi.fn(async () => {}),
  simulateTyping: vi.fn(async () => {}),
  runProviderCompletion: vi.fn(async () => ({ text: "", toolCalls: [] })),
}));
vi.mock("../ai-agent/providers", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runProviderCompletion: spies.runProviderCompletion,
}));
vi.mock("../automation", () => ({
  findAutoReply: spies.findAutoReply, dispatchWebhookEvent: spies.dispatchWebhookEvent,
}));
vi.mock("../db/sync", () => ({
  parseBaileysMessage: spies.parseBaileysMessage, syncIncomingMessage: spies.syncIncomingMessage,
  syncMessagesBatch: spies.syncMessagesBatch, isContactBlocked: spies.isContactBlocked,
}));
vi.mock("../media", () => ({ downloadAndStoreMedia: vi.fn(async () => null) }));
vi.mock("../lib/media-storage", () => ({ createMediaStorage: vi.fn(() => ({})) }));
vi.mock("../search", () => ({ indexMessageForSearch: spies.indexMessageForSearch }));
vi.mock("../ai-autoreply", () => ({ maybeAiAutoReplyWithMedia: spies.maybeAiAutoReplyWithMedia }));
vi.mock("../ai-agent/config", () => ({ loadAgentConfig: spies.loadAgentConfig }));
vi.mock("../session/outbound-guard", () => ({
  simulateReadBeforeReply: spies.simulateReadBeforeReply, simulateTyping: spies.simulateTyping,
}));

const { processLiveMessage } = await import("../session/message-events");

const now = new Date("2026-12-08T10:00:00Z");
const nowSec = Math.floor(now.getTime() / 1000);
const config: AgentConfig = {
  workspaceId: "ws1", enabled: true, businessName: "Acme", scopeDescription: "retail",
  replyInGroups: false, models: { classifier: "c", generator: "g", embedding: "e" },
  maxContextChunks: 4, similarityThreshold: 0.72, cacheTtlSeconds: 0,
};

function seedCustomer(db: ReturnType<typeof makeFakeD1>) {
  db.contacts.push({
    id: "ct1", workspace_id: "ws1", jid: "971500000001@s.whatsapp.net",
    phone_number: "971500000001", name: "Alice",
  });
  db.conversations.push({
    id: "c1", workspace_id: "ws1", contact_id: "ct1", remote_jid: "971500000001@s.whatsapp.net",
  });
}

function baseInput(reason = "Payment failed for my order. Need help.") {
  return {
    workspaceId: "ws1", conversationId: "c1", remoteJid: "971500000001@s.whatsapp.net",
    customerPhone: "971500000001", reason, now,
  };
}

/**
 * makeFakeD1's escalation lookup ANDs conversation_id and remote_jid, while
 * the service now matches either identifier. Intercept only that SELECT so
 * the OR behaviour is exercised without changing the shared fake.
 */
function orAwareFake() {
  const fake = makeFakeD1();
  const db = {
    prepare: (sql: string) => {
      const normalized = sql.replace(/\s+/g, " ").trim();
      if (normalized.includes("FROM agent_escalations") && /conversation_id = \? OR remote_jid = \?/i.test(normalized)) {
        let params: unknown[] = [];
        const statement = {
          bind(...values: unknown[]) { params = values; return statement; },
          async first<T>() {
            const [workspaceId, conversationId, remoteJid] = params;
            const rows = fake.escalations
              .filter((r) => r.workspace_id === workspaceId
                && ["issue", "progress"].includes(String(r.status))
                && ((conversationId && r.conversation_id === conversationId)
                  || (remoteJid && r.remote_jid === remoteJid)))
              .sort((a, b) => Number(b.created_at) - Number(a.created_at)
                || String(b.id).localeCompare(String(a.id)));
            return (rows[0] as T) ?? null;
          },
          async all<T>() { return { results: [] as T[], success: true }; },
          async run() { return { success: true, results: [] }; },
        };
        return statement;
      }
      return fake.db.prepare(sql);
    },
  };
  return { ...fake, db };
}

describe("support tickets", () => {
  beforeEach(() => vi.clearAllMocks());

  it("formats TKT-YYYYMMDD-XXXX and detects un-tooled handoff phrases", () => {
    expect(generateTicketNumber(now, () => "ab12")).toBe("TKT-20261208-AB12");
    expect(generateTicketNumber(now, () => "z!9")).toBe("TKT-20261208-Z9XX");
    expect(hasHandoffPhrase("I've connected you to a human agent.")).toBe(true);
    expect(hasHandoffPhrase("Let me connect you with a human.")).toBe(true);
    expect(hasHandoffPhrase("A team member will take over from here.")).toBe(true);
    expect(hasHandoffPhrase("I'm connecting you to a human agent.")).toBe(true);
    expect(hasHandoffPhrase("I am transferring you to a support agent now.")).toBe(true);
    expect(hasHandoffPhrase("I'm escalating this to a human.")).toBe(true);
    expect(hasHandoffPhrase("You are connected to an agent.")).toBe(true);
    expect(hasHandoffPhrase("You've been connected with a real person.")).toBe(true);
    expect(hasHandoffPhrase("I'll get someone from our team to call you.")).toBe(true);
    expect(hasHandoffPhrase("Let me check with my supervisor.")).toBe(true);
    expect(hasHandoffPhrase("Someone will take this from here.")).toBe(true);
    expect(hasHandoffPhrase("Here is the catalogue, reply with a product code.")).toBe(false);
    expect(hasHandoffPhrase("Let me check our catalogue for that item.")).toBe(false);
  });

  it("deduplicates active tickets, enriches the customer and emits ticket-update", async () => {
    const fake = makeFakeD1();
    seedCustomer(fake);
    const emit = vi.fn();
    const first = await createOrUpdateEscalationTicket(fake.db, baseInput(), {
      random: () => "ab12", emit,
    });
    expect(first).not.toBeNull();
    expect(first!.ticketNumber).toBe("TKT-20261208-AB12");
    expect(first!.status).toBe("issue");
    expect(first!.customerName).toBe("Alice");
    expect(first!.customerPhone).toBe("971500000001");
    expect(first!.contactId).toBe("ct1");
    expect(first!.summary).toBe("Payment failed for my order.");
    expect(emit).toHaveBeenCalledWith({
      ticketId: first!.id, conversationId: "c1", status: "issue", workspaceId: "ws1",
    });

    const second = await createOrUpdateEscalationTicket(fake.db, baseInput("Still waiting for a refund."), {
      random: () => "cd34", emit,
    });
    expect(second!.id).toBe(first!.id);
    expect(second!.ticketNumber).toBe(first!.ticketNumber);
    expect(fake.escalations).toHaveLength(1);
    expect(fake.escalations[0].reason).toBe("Still waiting for a refund.");
    expect(emit).toHaveBeenCalledTimes(2);
  });

  it("uses the AI summary when available and the deterministic one otherwise", async () => {
    const fake = makeFakeD1();
    seedCustomer(fake);
    const ticket = await createOrUpdateEscalationTicket(fake.db, baseInput("Need help with my order"), {
      random: () => "0001", emit: () => {}, ai: async () => "Customer needs order assistance.",
    });
    expect(ticket!.summary).toBe("Customer needs order assistance.");
    expect(ticket!.ticketNumber).toMatch(/^TKT-\d{8}-[A-Z0-9]{4}$/);
  });

  it("passes the agent config from escalate_to_human so the issue summary uses the model", async () => {
    const fake = makeFakeD1();
    seedCustomer(fake);
    const env = { DB: fake.db, AI: {} } as unknown as AgentEnv;
    spies.runProviderCompletion.mockResolvedValueOnce({
      text: "Refund never arrived after ten days.", toolCalls: [],
    });
    const ctx = {
      env, config, workspaceId: "ws1", conversationId: "c1",
      remoteJid: "971500000001@s.whatsapp.net", customerPhone: "971500000001", isGroup: false,
    } as AgentContext;

    const result = await buildDefaultRegistry().run(
      "escalate_to_human", { reason: "Customer asked to speak with a person" }, ctx,
    );
    expect(result).toContain("Escalated to a human agent");
    expect(spies.runProviderCompletion).toHaveBeenCalledTimes(1);
    expect(fake.escalations).toHaveLength(1);
    expect(fake.escalations[0].summary).toBe("Refund never arrived after ten days.");

    // Deterministic fallback stays intact when the model call fails.
    spies.runProviderCompletion.mockRejectedValueOnce(new Error("model unavailable"));
    const fallbackFake = makeFakeD1();
    seedCustomer(fallbackFake);
    await buildDefaultRegistry().run(
      "escalate_to_human", { reason: "Order status is unclear." },
      { ...ctx, env: { DB: fallbackFake.db, AI: {} } as unknown as AgentEnv },
    );
    expect(fallbackFake.escalations).toHaveLength(1);
    expect(fallbackFake.escalations[0].summary).toBe("Order status is unclear.");
  });

  it("tracks active status and touches updated_at on inbound messages", async () => {
    const fake = makeFakeD1();
    seedCustomer(fake);
    const ticket = await createOrUpdateEscalationTicket(fake.db, baseInput(), {
      random: () => "ab12", emit: () => {},
    });
    expect(await hasActiveSupportTicket(fake.db, "ws1", "c1")).toBe(true);
    expect(await hasActiveSupportTicket(fake.db, "ws1", "different-conv")).toBe(false);
    await touchActiveTicket(fake.db, "ws1", "c1", new Date(now.getTime() + 60_000));
    expect(Number(fake.escalations[0].updated_at)).toBe(nowSec + 60);
    fake.escalations[0].status = "completed";
    expect(await hasActiveSupportTicket(fake.db, "ws1", "c1")).toBe(false);
  });

  it("dedupes a JID-only ticket against a later conversation-aware message", async () => {
    const fake = orAwareFake();
    seedCustomer(fake);
    const jid = "971500000001@s.whatsapp.net";
    const first = await createOrUpdateEscalationTicket(
      fake.db,
      { ...baseInput(), conversationId: null, reason: "Customer asked for a human" },
      { random: () => "ab12", emit: () => {} },
    );
    expect(first!.conversationId).toBeNull();
    expect(first!.remoteJid).toBe(jid);

    const second = await createOrUpdateEscalationTicket(fake.db, baseInput("Still waiting for a refund."), {
      random: () => "cd34", emit: () => {},
    });
    expect(second!.id).toBe(first!.id);
    expect(fake.escalations).toHaveLength(1);
    expect(fake.escalations[0].reason).toBe("Still waiting for a refund.");
    expect(await hasActiveSupportTicket(fake.db, "ws1", "c1", jid)).toBe(true);
    expect(await hasActiveSupportTicket(fake.db, "ws1", null, jid)).toBe(true);
    expect(await hasActiveSupportTicket(fake.db, "ws2", "c1", jid)).toBe(false);
    expect(await hasActiveSupportTicket(fake.db, "ws1", "other-conv", "other@s.whatsapp.net")).toBe(false);
  });

  it("creates a ticket from an un-tooled handoff phrase in the final reply", async () => {
    const fake = makeFakeD1();
    seedCustomer(fake);
    const env = { DB: fake.db } as unknown as AgentEnv;
    await runPostReplyWork(env, config, {
      message: "My order is wrong", conversationId: "c1", remoteJid: "971500000001@s.whatsapp.net",
    }, {
      text: "I've connected you to a human agent who will follow up.",
      usedTools: [], usedContext: [], blocked: false, cached: false,
    });
    expect(fake.escalations).toHaveLength(1);
    expect(String(fake.escalations[0].reason)).toContain("Handoff detected");
    expect(fake.memories).toHaveLength(1);
  });
});

describe("AI auto-reply pause", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    spies.parseBaileysMessage.mockResolvedValue({
      waMessageId: "in1", remoteJid: "971500000001@s.whatsapp.net", fromMe: false,
      type: "text", body: "hello", pushName: "Alice", timestampMs: Date.now(),
    });
  });

  const msg = () => ({
    key: { id: "in1", remoteJid: "971500000001@s.whatsapp.net" },
    message: { conversation: "hello" },
    messageTimestamp: Math.floor(Date.now() / 1000),
  });

  function ctxFor(fake: ReturnType<typeof makeFakeD1>): any {
    return {
      db: {}, env: { DB: fake.db }, socket: { sendMessage: vi.fn(async () => ({ key: { id: "out1" } })) },
      sessionIdName: "s1", workspaceId: "ws1", log: vi.fn(), broadcast: vi.fn(),
      allowAutoReply: () => true,
    };
  }

  it("stays silent while a ticket is active and resumes once completed", async () => {
    const fake = makeFakeD1();
    seedCustomer(fake);
    const ticket = await createOrUpdateEscalationTicket(fake.db, baseInput(), {
      random: () => "ab12", emit: () => {},
    });
    await processLiveMessage(ctxFor(fake), msg(), "notify");
    expect(spies.maybeAiAutoReplyWithMedia).not.toHaveBeenCalled();
    expect(fake.escalations[0].updated_at).toBeDefined();

    fake.escalations.find((t) => t.id === ticket!.id)!.status = "completed";
    await processLiveMessage(ctxFor(fake), msg(), "notify");
    // The inbound coalescing window delays the actual agent invocation.
    await new Promise((resolve) => setTimeout(resolve, 750));
    expect(spies.maybeAiAutoReplyWithMedia).toHaveBeenCalledTimes(1);
  });

  it("pauses AI when the active ticket was created with only a JID", async () => {
    const fake = orAwareFake();
    seedCustomer(fake);
    await createOrUpdateEscalationTicket(
      fake.db,
      { ...baseInput(), conversationId: null, reason: "Customer asked for a human" },
      { random: () => "ab12", emit: () => {} },
    );
    await processLiveMessage(ctxFor(fake), msg(), "notify");
    expect(spies.maybeAiAutoReplyWithMedia).not.toHaveBeenCalled();
  });
});
