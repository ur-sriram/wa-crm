// Anti-ban guardrails for EVERY outgoing WhatsApp message from a session
// (agent replies, API sends, scheduled sends, keyword/AI auto-replies,
// broadcasts). Broadcasts already have their own layer (lists, ceilings,
// warm-up daily cap, per-contact cooldown, circuit breakers -- see
// claude/broadcast-anti-spam-design-2026-09-23.md); this covers the paths
// that had no limit at all.
//
// These don't make an unofficial client safe -- only the official WhatsApp
// Business Platform is -- they stop this app from producing the patterns
// WhatsApp flags most: bursts, lots of first messages to strangers, and
// bot-to-bot reply loops.
import { warmUpMultiplier } from "@workspace/db";

export type SendKind = "manual" | "api" | "broadcast" | "scheduled" | "auto";

export function parseSendKind(value: string | null | undefined): SendKind {
  return value === "api" || value === "broadcast" || value === "scheduled" || value === "auto" ? value : "manual";
}

/** Classic token bucket: `capacity` burst, then `refillPerSec` sustained. */
export class TokenBucket {
  private tokens: number;
  private last: number;

  constructor(
    private readonly capacity: number,
    private readonly refillPerSec: number,
    now = Date.now()
  ) {
    this.tokens = capacity;
    this.last = now;
  }

  private refill(now: number) {
    this.tokens = Math.min(this.capacity, this.tokens + ((now - this.last) / 1000) * this.refillPerSec);
    this.last = now;
  }

  /** Takes a token and returns 0, or returns how many ms until one is free. */
  take(now = Date.now()): number {
    this.refill(now);
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return 0;
    }
    return Math.ceil(((1 - this.tokens) / this.refillPerSec) * 1000);
  }
}

/** Per-session outbound pace: bursts of 8, then ~24 messages/minute. */
export const OUTBOUND_BURST = 8;
export const OUTBOUND_PER_SEC = 0.4;
/** A send that would wait longer than this is refused instead (429). */
export const MAX_QUEUE_WAIT_MS = 5_000;

/**
 * Auto-replies (keyword rules + AI agent) are the classic ban trigger when
 * two bots answer each other forever. Per contact: at most 1 per minute and
 * 5 per hour; per session: at most 120 per hour.
 */
export class AutoReplyLimiter {
  private perContact = new Map<string, number[]>();
  private session: number[] = [];

  constructor(
    private readonly perContactMinGapMs = 60_000,
    private readonly perContactPerHour = 5,
    private readonly sessionPerHour = 120
  ) {}

  allow(jid: string, now = Date.now(), interactive = false): boolean {
    const hourAgo = now - 60 * 60_000;
    const history = (this.perContact.get(jid) ?? []).filter((t) => t > hourAgo);
    this.session = this.session.filter((t) => t > hourAgo);
    const minGapMs = interactive ? Math.min(this.perContactMinGapMs, 2_000) : this.perContactMinGapMs;
    const maxPerHour = interactive ? Math.max(this.perContactPerHour, 40) : this.perContactPerHour;
    const last = history.at(-1);
    if (last !== undefined && now - last < minGapMs) return false;
    if (history.length >= maxPerHour) return false;
    if (this.session.length >= this.sessionPerHour) return false;
    history.push(now);
    this.perContact.set(jid, history);
    this.session.push(now);
    if (this.perContact.size > 5_000) this.perContact.clear();
    return true;
  }
}

/**
 * Daily cap on *new* chats: first messages to numbers that have never
 * written to this number. Scaled by the same warm-up tiers as broadcasts,
 * so a freshly linked number can't start messaging strangers at full rate.
 */
export const BASE_NEW_CHATS_PER_DAY = 50;
export function newChatDailyCap(sessionCreatedAt: Date | null | undefined, now = new Date()) {
  return Math.max(5, Math.round(BASE_NEW_CHATS_PER_DAY * warmUpMultiplier(sessionCreatedAt, now)));
}

export function dayKey(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

// ── Typing simulation (ported from OpenWA message-send.service.ts) ──

export const DEFAULT_TYPING_MAX_MS = 5_000;

/**
 * Length-scaled, ±15% jittered typing duration (capped at `maxMs`), so
 * automated replies and agent sends don't appear instantaneous.
 */
export function computeTypingDelayMs(textLength: number, maxMs = DEFAULT_TYPING_MAX_MS): number {
  const clampedMax = Math.max(0, maxMs);
  if (clampedMax === 0) return 0;
  const planned = Math.min(clampedMax, 500 + Math.max(0, textLength) * 45);
  const jittered = Math.round(planned * (0.85 + Math.random() * 0.3));
  return Math.min(clampedMax, jittered);
}

export interface TypingPresenceSocket {
  sendPresenceUpdate?: (type: "composing" | "recording" | "paused", jid?: string) => Promise<void>;
}

/**
 * Best-effort typing/recording indicator before sending. Never throws or blocks
 * delivery if WhatsApp presence updates fail.
 */
export async function simulateTyping(
  socket: TypingPresenceSocket | null | undefined,
  jid: string,
  textLength: number,
  options?: { presence?: "composing" | "recording"; maxMs?: number; enabled?: boolean },
): Promise<void> {
  if (options?.enabled === false || !socket?.sendPresenceUpdate) return;
  try {
    await socket.sendPresenceUpdate(options?.presence ?? "composing", jid);
    const delayMs = computeTypingDelayMs(textLength, options?.maxMs);
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  } catch {
    // Best-effort: presence errors must never block message sending
  }
}

export const DEFAULT_READING_MAX_MS = 2_500;

/**
 * Length-scaled, ±15% jittered reading pause (capped at `maxMs`) after
 * marking an incoming message as read and before starting to type a reply.
 */
export function computeReadingDelayMs(incomingLength: number, maxMs = DEFAULT_READING_MAX_MS): number {
  const clampedMax = Math.max(0, maxMs);
  if (clampedMax === 0) return 0;
  const planned = Math.min(clampedMax, 400 + Math.max(0, incomingLength) * 15);
  const jittered = Math.round(planned * (0.85 + Math.random() * 0.3));
  return Math.min(clampedMax, jittered);
}

export interface ReadReceiptKey {
  remoteJid?: string | null;
  id?: string | null;
  fromMe?: boolean | null;
  participant?: string | null;
}

export interface ReadReceiptSocket {
  readMessages?: (keys: Array<{ remoteJid: string; id: string; fromMe?: boolean; participant?: string }>) => Promise<void>;
}

/**
 * Best-effort read receipt + brief human-like reading pause before typing an
 * auto-reply. Never throws or blocks sending if readMessages fails.
 */
export async function simulateReadBeforeReply(
  socket: ReadReceiptSocket | null | undefined,
  key: ReadReceiptKey | null | undefined,
  incomingLength: number,
  options?: { maxMs?: number; enabled?: boolean },
): Promise<void> {
  if (options?.enabled === false || !socket?.readMessages || !key?.remoteJid || !key.id) return;
  try {
    await socket.readMessages([
      {
        remoteJid: key.remoteJid,
        id: key.id,
        ...(typeof key.fromMe === "boolean" ? { fromMe: key.fromMe } : {}),
        ...(typeof key.participant === "string" ? { participant: key.participant } : {}),
      },
    ]);
    const delayMs = computeReadingDelayMs(incomingLength, options?.maxMs);
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  } catch {
    // Best-effort: read-receipt errors must never block auto-reply delivery
  }
}

// ── Outbound consecutive-failure breaker (ported from OpenWA send-pacing.service.ts) ──

export const DEFAULT_BREAKER_THRESHOLD = 5;
export const DEFAULT_BREAKER_COOLDOWN_MS = 15 * 60_000;

export interface BreakerSnapshot {
  consecutiveFailures: number;
  openedAt: number | null;
}

/**
 * Whether a send error reflects the account's standing with WhatsApp rather than
 * a caller/validation mistake (4xx except 403/429, or 501).
 */
export function countsTowardSendBreaker(err: unknown): boolean {
  if (err && typeof err === "object") {
    const anyErr = err as { status?: unknown; statusCode?: unknown; output?: { statusCode?: unknown } };
    const rawStatus = anyErr.status ?? anyErr.statusCode ?? anyErr.output?.statusCode;
    if (typeof rawStatus === "number") {
      if (rawStatus === 403 || rawStatus === 429) return true;
      if ((rawStatus >= 400 && rawStatus < 500) || rawStatus === 501) return false;
    }
  }
  return true;
}

/**
 * Trips after `threshold` consecutive WhatsApp send failures and pauses
 * outbound sends for `cooldownMs` to avoid hammering a flagged session.
 */
export class OutboundFailureBreaker {
  private consecutiveFailures: number;
  private openedAt: number | null;

  constructor(
    private readonly threshold = DEFAULT_BREAKER_THRESHOLD,
    private readonly cooldownMs = DEFAULT_BREAKER_COOLDOWN_MS,
    initial?: Partial<BreakerSnapshot>,
  ) {
    this.consecutiveFailures = Math.max(0, initial?.consecutiveFailures ?? 0);
    this.openedAt = typeof initial?.openedAt === "number" ? initial.openedAt : null;
  }

  /** Returns seconds remaining in cooldown, or 0 if closed. */
  check(now = Date.now()): number {
    if (this.openedAt === null) return 0;
    const elapsed = now - this.openedAt;
    if (elapsed < this.cooldownMs) {
      return Math.max(1, Math.ceil((this.cooldownMs - elapsed) / 1000));
    }
    this.openedAt = null;
    this.consecutiveFailures = 0;
    return 0;
  }

  /** Resets failure streak on success. Returns true if persisted state changed. */
  recordSuccess(): boolean {
    if (this.consecutiveFailures === 0 && this.openedAt === null) return false;
    this.consecutiveFailures = 0;
    this.openedAt = null;
    return true;
  }

  /** Records a send error if it counts toward the breaker. Returns true if state changed. */
  recordFailure(err: unknown, now = Date.now()): boolean {
    if (!countsTowardSendBreaker(err)) return false;
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.threshold && this.openedAt === null) {
      this.openedAt = now;
    }
    return true;
  }

  toJSON(): BreakerSnapshot {
    return { consecutiveFailures: this.consecutiveFailures, openedAt: this.openedAt };
  }
}
