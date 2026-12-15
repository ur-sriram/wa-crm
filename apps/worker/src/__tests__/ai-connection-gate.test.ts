import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeFakeD1 } from "../ai-agent/__tests__/fake-d1";
import { floorSecondsMs } from "../workspace-connection";

const spies = vi.hoisted(() => ({
  findAutoReply: vi.fn(async () => null),
  dispatchWebhookEvent: vi.fn(async () => {}),
  parseBaileysMessage: vi.fn(),
  syncIncomingMessage: vi.fn(async () => "c1"),
  syncMessagesBatch: vi.fn(async () => ({ synced: 1, failed: 0 })),
  isContactBlocked: vi.fn(async () => false),
  indexMessageForSearch: vi.fn(async () => {}),
  maybeAiAutoReplyWithMedia: vi.fn(async () => ({ text: "AI reply" })),
  loadAgentConfig: vi.fn(async () => ({ enabled: true, enabledAt: null as number | null })),
  simulateReadBeforeReply: vi.fn(async () => {}),
  simulateTyping: vi.fn(async () => {}),
}));

vi.mock("../automation", () => ({
  findAutoReply: spies.findAutoReply,
  dispatchWebhookEvent: spies.dispatchWebhookEvent,
}));
vi.mock("../db/sync", () => ({
  parseBaileysMessage: spies.parseBaileysMessage,
  syncIncomingMessage: spies.syncIncomingMessage,
  syncMessagesBatch: spies.syncMessagesBatch,
  isContactBlocked: spies.isContactBlocked,
}));
vi.mock("../media", () => ({ downloadAndStoreMedia: vi.fn(async () => null) }));
vi.mock("../lib/media-storage", () => ({ createMediaStorage: vi.fn(() => ({})) }));
vi.mock("../search", () => ({ indexMessageForSearch: spies.indexMessageForSearch }));
vi.mock("../ai-autoreply", () => ({ maybeAiAutoReplyWithMedia: spies.maybeAiAutoReplyWithMedia }));
vi.mock("../ai-agent/config", () => ({ loadAgentConfig: spies.loadAgentConfig }));
vi.mock("../session/outbound-guard", () => ({
  simulateReadBeforeReply: spies.simulateReadBeforeReply,
  simulateTyping: spies.simulateTyping,
}));

const { processLiveMessage } = await import("../session/message-events");

function makeCtx(fake: ReturnType<typeof makeFakeD1>): any {
  return {
    db: {},
    env: { DB: fake.db },
    socket: { sendMessage: vi.fn(async () => ({ key: { id: "out1" } })) },
    sessionIdName: "s1",
    workspaceId: "ws1",
    log: vi.fn(),
    broadcast: vi.fn(),
    allowAutoReply: () => true,
  };
}

describe("WhatsApp & AI connection gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("truncates enabledAt to whole-second resolution to match Baileys timestamps", () => {
    expect(floorSecondsMs(1_700_000_000_987)).toBe(1_700_000_000_000);
  });

  it("cuts off both keyword auto-reply and AI when enabled is false", async () => {
    const fake = makeFakeD1();
    spies.loadAgentConfig.mockResolvedValue({ enabled: false, enabledAt: null });
    spies.parseBaileysMessage.mockResolvedValue({
      waMessageId: "in1",
      remoteJid: "971500000001@s.whatsapp.net",
      fromMe: false,
      type: "text",
      body: "hi",
      timestampMs: Date.now(),
    });

    await processLiveMessage(makeCtx(fake), { key: { id: "in1" } }, "notify");

    expect(spies.syncIncomingMessage).toHaveBeenCalledTimes(1);
    expect(spies.findAutoReply).not.toHaveBeenCalled();
    expect(spies.maybeAiAutoReplyWithMedia).not.toHaveBeenCalled();
  });

  it("ignores previous unread/offline messages sent before enabledAt while syncing them silently", async () => {
    const fake = makeFakeD1();
    const enabledAt = floorSecondsMs(Date.now());
    spies.loadAgentConfig.mockResolvedValue({ enabled: true, enabledAt });
    spies.parseBaileysMessage.mockResolvedValue({
      waMessageId: "old1",
      remoteJid: "971500000001@s.whatsapp.net",
      fromMe: false,
      type: "text",
      body: "missed while disconnected",
      timestampMs: enabledAt - 10_000,
    });

    const ctx = makeCtx(fake);
    await processLiveMessage(ctx, { key: { id: "old1" } }, "append");
    await processLiveMessage(ctx, { key: { id: "old1" } }, "notify");

    expect(spies.syncIncomingMessage).toHaveBeenCalledTimes(2);
    expect(ctx.broadcast).toHaveBeenCalledTimes(2);
    expect(spies.findAutoReply).not.toHaveBeenCalled();
    expect(spies.maybeAiAutoReplyWithMedia).not.toHaveBeenCalled();
  });

  it("replies normally to incoming messages sent at or after enabledAt", async () => {
    const fake = makeFakeD1();
    const enabledAt = floorSecondsMs(Date.now());
    spies.loadAgentConfig.mockResolvedValue({ enabled: true, enabledAt });
    spies.parseBaileysMessage.mockResolvedValue({
      waMessageId: "new1",
      remoteJid: "971500000001@s.whatsapp.net",
      fromMe: false,
      type: "text",
      body: "hello after turning on",
      timestampMs: enabledAt,
    });

    await processLiveMessage(makeCtx(fake), { key: { id: "new1" } }, "notify");
    await new Promise((resolve) => setTimeout(resolve, 750));

    expect(spies.findAutoReply).toHaveBeenCalledTimes(1);
    expect(spies.maybeAiAutoReplyWithMedia).toHaveBeenCalledTimes(1);
  });
});
