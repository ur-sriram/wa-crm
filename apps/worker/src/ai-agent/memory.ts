// D1-backed adaptation of waflare's 3-layer memory manager:
//   1. Customer profile (preferences extracted safely from the conversation)
//   2. Bounded working history (<= 8 verbatim turns / <= 2,000 chars)
//   3. Rolling summary + keyword/recency-recalled episodic facts
// All state lives in `agent_memories` keyed by (workspace_id, conversation_id),
// so it survives restarts and stays tenant-isolated. The pure helpers and the
// narrow D1Like interface let it be tested with a small in-memory fake.
import type { D1Like } from "./types";

export const MEMORY_LIMITS = {
  workingTurns: 8,
  workingChars: 2000,
  summaryChars: 600,
  maxFacts: 25,
  topFacts: 5,
  compactAfter: 6,
  /** Fixed-size tail scanned for compaction — O(1) in total chat length. */
  scanTurns: 32,
} as const;

export type TurnRole = "customer" | "agent";
export interface ConversationTurn { role: TurnRole; text: string; createdAt?: number }
export interface EpisodicFact { text: string; createdAt: number; keywords?: string[]; source?: string }
export interface CustomerProfile {
  preferredName?: string; language?: string; tone?: string; preferences?: string[]; [key: string]: unknown;
}
export interface MemoryContext {
  profile: CustomerProfile; rollingSummary: string; recalledFacts: EpisodicFact[];
  recentTurns: ConversationTurn[]; promptBlock: string;
}
export interface MemoryRowData {
  profile: CustomerProfile; rollingSummary: string; facts: EpisodicFact[];
  compactedMessageCount: number; lastCompactedAt: number | null;
}
export interface LoadMemoryInput {
  workspaceId: string; conversationId: string; query?: string;
  turns?: ConversationTurn[]; now?: Date;
}
export interface CompactMemoryInput {
  workspaceId: string; conversationId: string;
  /** Ordered oldest -> newest; a fixed-size tail is fine (see scanTurns). */
  turns: ConversationTurn[];
  /** Absolute turn count in the conversation, including turns not in the tail. */
  totalTurns?: number;
  contactId?: string | null; remoteJid?: string | null;
  now?: Date; ai?: (prompt: string) => Promise<string>;
}
export interface CompactMemoryResult extends MemoryRowData { compacted: boolean; compactedTurnCount: number }

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "been", "but", "by", "can", "do", "does", "for", "from",
  "get", "had", "has", "have", "he", "her", "him", "how", "i", "if", "in", "is", "it", "me", "my",
  "of", "on", "or", "our", "please", "she", "so", "that", "the", "their", "them", "then", "there",
  "they", "this", "to", "up", "us", "was", "we", "were", "what", "when", "where", "which", "who",
  "will", "with", "you", "your",
]);
// Memory is context/preferences only: live commerce facts are never stored.
const LIVE_DATA_RE =
  /(?:₹|rs\.?\s*\d|\bprice\b|\bcost\b|\bstock\b|\binventory\b|\border\s*(?:status|number|id|placed)\b|\btracking\b|\b(?:payment|paid|refund)\s*(?:status|confirm|done|link)\b|\bqr\b|\bcheckout\b)/i;

const cleanText = (value: string, max = 400) => value.replace(/\s+/g, " ").trim().slice(0, max);
function seconds(value: unknown, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
}
function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || !raw.trim()) return fallback;
  try { return (JSON.parse(raw) as T) ?? fallback; } catch { return fallback; }
}
/** Strips stale live-data sentences so memory can never be a price source. */
function sanitizeSummary(value: string): string {
  return cleanText(
    String(value).split(/(?<=[.!?])\s+|\s+\|\s+/).map((part) => part.trim())
      .filter((part) => part && !LIVE_DATA_RE.test(part)).join(" "),
    MEMORY_LIMITS.summaryChars,
  );
}
function asFactArray(raw: unknown, nowSec: number): EpisodicFact[] {
  const parsed = parseJson<unknown>(raw, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.map((item, index): EpisodicFact | null => {
    if (typeof item === "string") return { text: cleanText(item, 240), createdAt: nowSec - index, source: "conversation" };
    if (!item || typeof item !== "object") return null;
    const f = item as Record<string, unknown>;
    const text = cleanText(String(f.text ?? ""), 240);
    if (!text) return null;
    return {
      text, createdAt: seconds(f.createdAt ?? f.created_at, nowSec - index),
      keywords: Array.isArray(f.keywords) ? f.keywords.map((k) => String(k)).slice(0, 12) : undefined,
      source: typeof f.source === "string" ? f.source : "conversation",
    };
  }).filter((f): f is EpisodicFact => f !== null && !LIVE_DATA_RE.test(f.text));
}
async function readRow(db: D1Like, workspaceId: string, conversationId: string, nowSec: number): Promise<MemoryRowData | null> {
  let row: Record<string, unknown> | null = null;
  try {
    row = await db.prepare(
      `SELECT profile_json, rolling_summary, episodic_facts_json, compacted_message_count, last_compacted_at
         FROM agent_memories WHERE workspace_id = ? AND conversation_id = ? LIMIT 1`,
    ).bind(workspaceId, conversationId).first<Record<string, unknown>>();
  } catch { return null; }
  if (!row) return null;
  return {
    profile: parseJson<CustomerProfile>(row.profile_json, {}),
    rollingSummary: sanitizeSummary(String(row.rolling_summary ?? "")),
    facts: asFactArray(row.episodic_facts_json, nowSec),
    compactedMessageCount: Math.max(0, Number(row.compacted_message_count) || 0),
    lastCompactedAt: row.last_compacted_at ? seconds(row.last_compacted_at, nowSec) : null,
  };
}

/** Loads the bounded tail of a conversation, oldest -> newest. */
export async function loadRecentTurns(
  db: D1Like, workspaceId: string, conversationId: string, limit: number = MEMORY_LIMITS.scanTurns,
): Promise<ConversationTurn[]> {
  try {
    const res = await db.prepare(
      `SELECT direction, body, created_at FROM messages
        WHERE workspace_id = ? AND conversation_id = ? AND body IS NOT NULL AND body <> ''
        ORDER BY created_at DESC, id DESC LIMIT ?`,
    ).bind(workspaceId, conversationId, Math.max(1, Math.min(limit, 100)))
      .all<{ direction: string; body: string; created_at: number }>();
    return res.results.map((r): ConversationTurn => ({
      role: r.direction === "in" ? "customer" : "agent",
      text: String(r.body),
      createdAt: seconds(r.created_at, Math.floor(Date.now() / 1000)),
    })).filter((t) => t.text.trim()).reverse();
  } catch { return []; }
}

/** Keeps the newest turns inside both the turn and character budgets. */
export function boundWorkingHistory(
  turns: ConversationTurn[], maxTurns: number = MEMORY_LIMITS.workingTurns,
  maxChars: number = MEMORY_LIMITS.workingChars,
): ConversationTurn[] {
  const tail = turns.slice(-maxTurns);
  const kept: ConversationTurn[] = [];
  let chars = 0;
  for (let i = tail.length - 1; i >= 0; i--) {
    const text = tail[i].text.trim().slice(0, maxChars);
    const cost = text.length + 14; // "Customer: " / "Agent: " + newline
    if (kept.length > 0 && chars + cost > maxChars) break;
    kept.unshift({ ...tail[i], text });
    chars += cost;
  }
  return kept;
}

const tokenize = (value: string) => (value.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((t) => !STOP_WORDS.has(t));

/** waflare-style keyword-hit + recency scoring, deterministic on ties. */
export function recallRelevantFacts(
  facts: EpisodicFact[], query: string, now: Date = new Date(), limit: number = MEMORY_LIMITS.topFacts,
): EpisodicFact[] {
  const tokens = new Set(tokenize(query));
  const nowSec = Math.floor(now.getTime() / 1000);
  if (tokens.size === 0) return [...facts].sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
  return facts.map((fact, index) => {
    const haystack = new Set(tokenize(`${fact.text} ${(fact.keywords ?? []).join(" ")}`));
    let hits = 0;
    for (const token of tokens) if (haystack.has(token)) hits++;
    const ageDays = Math.max(0, (nowSec - fact.createdAt) / 86_400);
    return { fact, index, score: hits * 3 + Math.max(0, 2 - ageDays / 30) };
  }).sort((a, b) => b.score - a.score || b.fact.createdAt - a.fact.createdAt || a.index - b.index)
    .slice(0, limit).map((entry) => entry.fact);
}

/** Builds the `[CONVERSATION MEMORY]` prompt block. Empty context -> "". */
export function buildMemoryPromptBlock(ctx: MemoryContext): string {
  const lines: string[] = [];
  const entries = Object.entries(ctx.profile).filter(
    ([, v]) => v !== undefined && v !== null && v !== "" && (!Array.isArray(v) || v.length > 0),
  );
  if (entries.length) {
    lines.push(`Profile: ${entries.map(([k, v]) => `${k}=${Array.isArray(v) ? v.join(", ") : String(v)}`).join("; ")}`);
  }
  if (ctx.rollingSummary.trim()) lines.push(`Rolling summary: ${ctx.rollingSummary.trim()}`);
  if (ctx.recalledFacts.length) {
    lines.push("Relevant facts (context only, may be out of date):");
    for (const fact of ctx.recalledFacts) lines.push(`- ${cleanText(fact.text, 240)}`);
  }
  if (ctx.recentTurns.length) {
    lines.push("Recent turns (verbatim):");
    for (const turn of ctx.recentTurns) {
      lines.push(`${turn.role === "customer" ? "Customer" : "Agent"}: ${cleanText(turn.text, MEMORY_LIMITS.workingChars)}`);
    }
  }
  if (!lines.length) return "";
  return ["[CONVERSATION MEMORY — context and preferences ONLY]", ...lines,
    "Memory is never a source of truth for prices, stock, orders, payments or tracking — verify those with live tool calls.",
  ].join("\n");
}

/** Loads all three layers and renders the bounded prompt block. */
export async function loadMemoryContext(db: D1Like, input: LoadMemoryInput): Promise<MemoryContext> {
  const nowSec = Math.floor((input.now?.getTime() ?? Date.now()) / 1000);
  const [row, turns] = await Promise.all([
    readRow(db, input.workspaceId, input.conversationId, nowSec),
    input.turns ? Promise.resolve(input.turns) : loadRecentTurns(db, input.workspaceId, input.conversationId, MEMORY_LIMITS.workingTurns),
  ]);
  const recentTurns = boundWorkingHistory(turns);
  const recalledFacts = recallRelevantFacts(row?.facts ?? [], input.query ?? "", input.now ?? new Date());
  const context: MemoryContext = {
    profile: row?.profile ?? {}, rollingSummary: row?.rollingSummary ?? "",
    recalledFacts, recentTurns, promptBlock: "",
  };
  context.promptBlock = buildMemoryPromptBlock(context);
  return context;
}

function extractProfile(turns: ConversationTurn[], previous: CustomerProfile): CustomerProfile {
  const profile: CustomerProfile = { ...previous };
  if (!Array.isArray(profile.preferences)) profile.preferences = [];
  for (const turn of turns) {
    if (turn.role !== "customer") continue;
    const text = cleanText(turn.text, 500);
    const name = text.match(/\b(?:[Mm]y name is|[Cc]all me|[Ii](?:'m| am))\s+([A-Z][a-zA-Z'-]{1,30})\b/);
    if (name && !profile.preferredName) profile.preferredName = name[1];
    const lang = text.match(/\b(?:i (?:speak|prefer)|reply in|speak in)\s+(?:in\s+)?(english|hindi|tamil|telugu|kannada|malayalam|marathi|bengali|gujarati)\b/i);
    if (lang && !profile.language) profile.language = lang[1].toLowerCase();
    const pref = text.match(/\bi\s+(?:prefer|like|want|need|always|usually)\s+([^.!?]{3,80})/i);
    if (pref) {
      const value = cleanText(pref[1], 80);
      if (value && !LIVE_DATA_RE.test(value) && !profile.preferences.includes(value)) profile.preferences.push(value);
    }
  }
  profile.preferences = profile.preferences.slice(-8);
  return profile;
}

function deterministicFacts(turns: ConversationTurn[], nowSec: number): EpisodicFact[] {
  const facts: EpisodicFact[] = [];
  const patterns: Array<[RegExp, (m: RegExpMatchArray) => string]> = [
    [/\b(?:[Mm]y name is|[Cc]all me)\s+([A-Z][a-zA-Z'-]{1,30})\b/, (m) => `Preferred name: ${m[1]}`],
    [/\bi\s+(?:prefer|like|want|need)\s+([^.!?]{3,80})/i, (m) => `Preference: ${cleanText(m[1], 80)}`],
    [/\b(?:deliver|ship|send)\s+(?:it\s+)?to\s+([^.!?]{3,80})/i, (m) => `Delivery note: ${cleanText(m[1], 80)}`],
    [/\bmy\s+(?:city|area|location|pincode)\s+is\s+([^.!?]{3,60})/i, (m) => `Location: ${cleanText(m[1], 60)}`],
    [/\bi\s+(?:speak|prefer)\s+(?:in\s+)?(english|hindi|tamil|telugu|kannada|malayalam|marathi|bengali|gujarati)\b/i, (m) => `Language: ${m[1].toLowerCase()}`],
  ];
  for (const turn of turns) {
    if (turn.role !== "customer") continue;
    for (const [re, make] of patterns) {
      const match = turn.text.match(re);
      if (!match) continue;
      const text = make(match);
      if (text && !LIVE_DATA_RE.test(text) && !facts.some((f) => f.text.toLowerCase() === text.toLowerCase())) {
        facts.push({ text, createdAt: nowSec, source: "conversation" });
      }
    }
  }
  return facts;
}

async function compactSummary(previous: string, turns: ConversationTurn[], ai?: (prompt: string) => Promise<string>): Promise<string> {
  const fallback = turns.map((t) => `${t.role === "customer" ? "Customer" : "Agent"}: ${cleanText(t.text, 240)}`).join(" | ");
  let generated = "";
  if (ai) {
    try {
      generated = cleanText(await ai(
        "Summarize these older WhatsApp turns in ONE concise factual paragraph (max 600 characters). " +
        "Keep names and preferences. Do not invent prices, stock, order status or payment facts. " +
        `Return only the summary.\n\n${fallback.slice(0, 3000)}`,
      ), MEMORY_LIMITS.summaryChars);
    } catch { generated = ""; }
  }
  // Newest first: a rolling summary that only appended and capped at 600 chars
  // would freeze after the first compaction and silently drop later turns.
  const fresh = cleanText(generated || fallback, MEMORY_LIMITS.summaryChars);
  const prior = cleanText(previous, MEMORY_LIMITS.summaryChars);
  if (!prior) return sanitizeSummary(fresh);
  const room = MEMORY_LIMITS.summaryChars - fresh.length - 1;
  return sanitizeSummary(room > 0 ? `${fresh} ${prior.slice(0, room)}` : fresh);
}

async function compactFacts(
  existing: EpisodicFact[], turns: ConversationTurn[], nowSec: number, ai?: (prompt: string) => Promise<string>,
): Promise<EpisodicFact[]> {
  const found = deterministicFacts(turns, nowSec);
  if (ai) {
    try {
      const parsed = parseJson<{ facts?: unknown }>(await ai(
        'Extract stable customer preferences as {"facts":[{"text":"..."}]}. Skip prices, stock, orders, payments and tracking. ' +
        `Return only JSON.\n\n${turns.map((t) => `${t.role}: ${t.text.slice(0, 300)}`).join("\n").slice(0, 3000)}`,
      ), {});
      if (Array.isArray(parsed.facts)) {
        for (const value of parsed.facts.slice(0, MEMORY_LIMITS.maxFacts)) {
          const text = cleanText(typeof value === "string" ? value : String(value?.text ?? ""), 240);
          if (text && !LIVE_DATA_RE.test(text) && !found.some((f) => f.text.toLowerCase() === text.toLowerCase())) {
            found.push({ text, createdAt: nowSec, source: "conversation" });
          }
        }
      }
    } catch { /* deterministic extraction is the fallback */ }
  }
  const byText = new Map<string, EpisodicFact>();
  for (const fact of [...existing, ...found]) {
    if (LIVE_DATA_RE.test(fact.text)) continue;
    const key = fact.text.toLowerCase();
    const prior = byText.get(key);
    if (!prior || fact.createdAt >= prior.createdAt) byText.set(key, fact);
  }
  return [...byText.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, MEMORY_LIMITS.maxFacts);
}

/**
 * Records the latest turns and — once 6+ turns sit outside the 8-turn working
 * window — folds them into the rolling summary + bounded episodic facts.
 */
export async function recordAndCompactConversationMemory(
  db: D1Like, input: CompactMemoryInput,
): Promise<CompactMemoryResult> {
  const nowSec = Math.floor((input.now?.getTime() ?? Date.now()) / 1000);
  const row = await readRow(db, input.workspaceId, input.conversationId, nowSec);
  const profile = extractProfile(input.turns, row?.profile ?? {});
  // The caller passes a bounded tail, so indices into `turns` are relative and
  // would stall at `scanTurns - workingTurns`. Compare against an ABSOLUTE
  // turn count instead: the cursor keeps advancing however long the chat gets.
  const totalTurns = Math.max(input.turns.length, Math.floor(input.totalTurns ?? input.turns.length));
  const absoluteStart = Math.max(0, totalTurns - input.turns.length);
  const windowStart = Math.max(0, input.turns.length - MEMORY_LIMITS.workingTurns);
  const boundary = Math.min(totalTurns, absoluteStart + windowStart);
  const compactedCount = Math.max(0, row?.compactedMessageCount ?? 0);
  const prior = Math.min(compactedCount, boundary);
  const uncompacted = Math.max(0, boundary - prior);
  const compacted = uncompacted >= MEMORY_LIMITS.compactAfter;

  let rollingSummary = row?.rollingSummary ?? "";
  let facts = row?.facts ?? [];
  let compactedMessageCount = compactedCount;
  let lastCompactedAt = row?.lastCompactedAt ?? null;
  if (compacted) {
    const skip = Math.min(input.turns.length, Math.max(0, prior - absoluteStart));
    const toCompact = input.turns.slice(skip, skip + Math.min(uncompacted, input.turns.length - skip));
    rollingSummary = await compactSummary(rollingSummary, toCompact, input.ai);
    facts = await compactFacts(facts, toCompact, nowSec, input.ai);
    compactedMessageCount = boundary;
    lastCompactedAt = nowSec;
  }

  await db.prepare(
    `INSERT INTO agent_memories
       (id, workspace_id, conversation_id, contact_id, remote_jid, profile_json, rolling_summary,
        episodic_facts_json, compacted_message_count, last_compacted_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(workspace_id, conversation_id) DO UPDATE SET
       contact_id = COALESCE(excluded.contact_id, agent_memories.contact_id),
       remote_jid = COALESCE(excluded.remote_jid, agent_memories.remote_jid),
       profile_json = excluded.profile_json, rolling_summary = excluded.rolling_summary,
       episodic_facts_json = excluded.episodic_facts_json,
       compacted_message_count = excluded.compacted_message_count,
       last_compacted_at = excluded.last_compacted_at, updated_at = excluded.updated_at`,
  ).bind(
    crypto.randomUUID(), input.workspaceId, input.conversationId,
    input.contactId ?? null, input.remoteJid ?? null, JSON.stringify(profile),
    rollingSummary, JSON.stringify(facts), compactedMessageCount, lastCompactedAt, nowSec, nowSec,
  ).run();

  return { profile, rollingSummary, facts, compactedMessageCount, lastCompactedAt,
    compacted, compactedTurnCount: compacted ? uncompacted : 0 };
}
