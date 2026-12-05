import { describe, expect, it, vi } from "vitest";
import {
  AutoReplyLimiter,
  OutboundFailureBreaker,
  TokenBucket,
  computeReadingDelayMs,
  computeTypingDelayMs,
  countsTowardSendBreaker,
  newChatDailyCap,
  parseSendKind,
  simulateReadBeforeReply,
  simulateTyping,
} from "../session/outbound-guard";

describe("outbound guard", () => {
  it("token bucket allows a burst, then paces", () => {
    const t0 = 1_000_000;
    const b = new TokenBucket(8, 0.4, t0);
    for (let i = 0; i < 8; i++) expect(b.take(t0)).toBe(0);
    const wait = b.take(t0);
    expect(wait).toBeGreaterThan(2000); // ~2.5 s for the next token
    expect(b.take(t0 + wait)).toBe(0);
  });

  it("auto-reply limiter breaks bot-to-bot loops", () => {
    const l = new AutoReplyLimiter();
    const t0 = 5_000_000;
    expect(l.allow("bot@s.whatsapp.net", t0)).toBe(true);
    expect(l.allow("bot@s.whatsapp.net", t0 + 5_000)).toBe(false); // < 1 min apart
    let allowed = 1;
    for (let i = 1; i <= 10; i++) if (l.allow("bot@s.whatsapp.net", t0 + i * 61_000)) allowed++;
    expect(allowed).toBe(5); // max 5 per hour per contact
    expect(l.allow("human@s.whatsapp.net", t0 + 5_000)).toBe(true); // other contacts unaffected
  });

  it("new-chat cap follows warm-up tiers", () => {
    const now = new Date("2026-09-26T00:00:00Z");
    const day = 24 * 60 * 60 * 1000;
    expect(newChatDailyCap(new Date(now.getTime() - 1 * day), now)).toBe(5); // 10% of 50
    expect(newChatDailyCap(new Date(now.getTime() - 60 * day), now)).toBe(50);
    expect(newChatDailyCap(null, now)).toBe(5);
  });

  it("send kind can't be spoofed into something unknown", () => {
    expect(parseSendKind("broadcast")).toBe("broadcast");
    expect(parseSendKind("admin")).toBe("manual");
    expect(parseSendKind(null)).toBe("manual");
  });

  it("computes length-scaled jittered typing delay within bounds", () => {
    for (let i = 0; i < 20; i++) {
      const short = computeTypingDelayMs(0, 5_000);
      expect(short).toBeGreaterThanOrEqual(425);
      expect(short).toBeLessThanOrEqual(575);

      const long = computeTypingDelayMs(1000, 5_000);
      expect(long).toBeGreaterThanOrEqual(4_250);
      expect(long).toBeLessThanOrEqual(5_000);
    }
    expect(computeTypingDelayMs(100, 0)).toBe(0);
  });

  it("simulateTyping sends presence update and swallows errors", async () => {
    const sendPresenceUpdate = vi.fn().mockResolvedValue(undefined);
    await simulateTyping({ sendPresenceUpdate }, "123@s.whatsapp.net", 10, { maxMs: 0 });
    expect(sendPresenceUpdate).toHaveBeenCalledWith("composing", "123@s.whatsapp.net");

    const failing = vi.fn().mockRejectedValue(new Error("presence unavailable"));
    await expect(simulateTyping({ sendPresenceUpdate: failing }, "123@s.whatsapp.net", 10, { maxMs: 0 })).resolves.toBeUndefined();
  });

  it("computes length-scaled jittered reading delay within bounds", () => {
    for (let i = 0; i < 20; i++) {
      const short = computeReadingDelayMs(0, 2_500);
      expect(short).toBeGreaterThanOrEqual(340);
      expect(short).toBeLessThanOrEqual(460);

      const long = computeReadingDelayMs(1000, 2_500);
      expect(long).toBeGreaterThanOrEqual(2_125);
      expect(long).toBeLessThanOrEqual(2_500);
    }
    expect(computeReadingDelayMs(100, 0)).toBe(0);
  });

  it("simulateReadBeforeReply marks message read and swallows errors", async () => {
    const readMessages = vi.fn().mockResolvedValue(undefined);
    await simulateReadBeforeReply(
      { readMessages },
      { remoteJid: "123@s.whatsapp.net", id: "msg-1", fromMe: false, participant: null },
      10,
      { maxMs: 0 },
    );
    expect(readMessages).toHaveBeenCalledWith([{ remoteJid: "123@s.whatsapp.net", id: "msg-1", fromMe: false }]);

    // Skips when key is incomplete
    readMessages.mockClear();
    await simulateReadBeforeReply({ readMessages }, { remoteJid: "123@s.whatsapp.net" }, 10, { maxMs: 0 });
    expect(readMessages).not.toHaveBeenCalled();

    // Swallows readMessages failure
    const failing = vi.fn().mockRejectedValue(new Error("read failed"));
    await expect(
      simulateReadBeforeReply({ readMessages: failing }, { remoteJid: "123@s.whatsapp.net", id: "msg-1" }, 10, { maxMs: 0 }),
    ).resolves.toBeUndefined();
  });

  it("countsTowardSendBreaker ignores client 4xx except 403/429", () => {
    expect(countsTowardSendBreaker({ status: 400 })).toBe(false);
    expect(countsTowardSendBreaker({ status: 404 })).toBe(false);
    expect(countsTowardSendBreaker({ status: 501 })).toBe(false);
    expect(countsTowardSendBreaker({ status: 403 })).toBe(true);
    expect(countsTowardSendBreaker({ status: 429 })).toBe(true);
    expect(countsTowardSendBreaker({ output: { statusCode: 500 } })).toBe(true);
    expect(countsTowardSendBreaker(new Error("timed out"))).toBe(true);
  });

  it("OutboundFailureBreaker trips at threshold, cools down, and resets on success", () => {
    const breaker = new OutboundFailureBreaker(3, 60_000);
    const t0 = 10_000_000;

    expect(breaker.check(t0)).toBe(0);
    // Client 400 does not count
    expect(breaker.recordFailure({ status: 400 }, t0)).toBe(false);
    expect(breaker.check(t0)).toBe(0);

    // 3 real failures trip the breaker
    expect(breaker.recordFailure(new Error("fail 1"), t0)).toBe(true);
    expect(breaker.recordFailure(new Error("fail 2"), t0 + 1_000)).toBe(true);
    expect(breaker.check(t0 + 1_000)).toBe(0);
    expect(breaker.recordFailure(new Error("fail 3"), t0 + 2_000)).toBe(true);

    expect(breaker.check(t0 + 2_000)).toBe(60);
    expect(breaker.check(t0 + 32_000)).toBe(30);

    // Hydration preserves open state
    const hydrated = new OutboundFailureBreaker(3, 60_000, breaker.toJSON());
    expect(hydrated.check(t0 + 32_000)).toBe(30);

    // Auto-closes after cooldown
    expect(breaker.check(t0 + 62_000)).toBe(0);

    // Success resets streak
    breaker.recordFailure(new Error("fail"), t0 + 70_000);
    expect(breaker.recordSuccess()).toBe(true);
    expect(breaker.toJSON()).toEqual({ consecutiveFailures: 0, openedAt: null });
  });
});
