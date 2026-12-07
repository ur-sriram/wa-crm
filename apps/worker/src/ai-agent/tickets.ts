// Support-ticket service shared by the escalate_to_human tool, the agent's
// un-tooled handoff net and future manual ticket creation. One active ticket
// per (workspace, conversation) prevents burst duplicates; every create/move
// emits the `ticket-update` event consumed by the CRM realtime layer.
import { createDb } from "@workspace/db";
import { emitWorkspaceTicketUpdate } from "../commerce/whatsapp-notify";
import type { TicketUpdateEvent } from "../commerce/whatsapp-notify";
import { runProviderCompletion } from "./providers";
import { MEMORY_LIMITS, loadRecentTurns, recordAndCompactConversationMemory } from "./memory";
import { shouldEscalateToHuman } from "./guardrails";
import type { AgentConfig, AgentEnv, AgentInput, AgentReply, D1Like } from "./types";

export type TicketStatus = "issue" | "progress" | "completed";

export interface SupportTicket {
  id: string;
  ticketNumber: string;
  workspaceId: string;
  conversationId: string | null;
  contactId: string | null;
  remoteJid: string | null;
  customerName: string | null;
  customerPhone: string | null;
  reason: string;
  summary: string | null;
  status: TicketStatus;
  createdAt: number;
  updatedAt: number | null;
}

/** Raw D1 rows use snake_case; the service contract is camelCase. */
function toSupportTicket(row: Record<string, unknown> | null): SupportTicket | null {
  if (!row) return null;
  const str = (value: unknown) => (value == null ? null : String(value));
  return {
    id: String(row.id), ticketNumber: str(row.ticket_number) ?? "", workspaceId: String(row.workspace_id),
    conversationId: str(row.conversation_id), contactId: str(row.contact_id),
    remoteJid: str(row.remote_jid), customerName: str(row.customer_name),
    customerPhone: str(row.customer_phone), reason: str(row.reason) ?? "",
    summary: str(row.summary), status: (str(row.status) as TicketStatus | null) ?? "issue",
    createdAt: Number(row.created_at) || 0, updatedAt: row.updated_at == null ? null : Number(row.updated_at),
  };
}

export interface TicketInput {
  workspaceId: string;
  conversationId?: string | null;
  remoteJid?: string | null;
  contactId?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  reason: string;
  /** Older turns, used only for the AI issue summary. */
  transcript?: string;
  config?: AgentConfig;
  status?: TicketStatus;
  now?: Date;
}

export interface TicketOptions {
  /** Injectable in tests; production passes the worker env. */
  env?: Partial<AgentEnv>;
  ai?: (prompt: string) => Promise<string>;
  emit?: (event: TicketUpdateEvent) => void | Promise<void>;
  /** Returns 4 alphanumeric chars — injectable for deterministic tests. */
  random?: () => string;
}

const clean = (value: string, max = 200) => value.replace(/\s+/g, " ").trim().slice(0, max);

/** Absolute turn count so compaction can advance past a bounded scan tail. */
async function countConversationTurns(db: D1Like, workspaceId: string, conversationId: string): Promise<number> {
  try {
    const row = await db.prepare(
      `SELECT count(*) AS n FROM messages
        WHERE workspace_id = ? AND conversation_id = ? AND body IS NOT NULL AND body <> ''`,
    ).bind(workspaceId, conversationId).first<{ n: number }>();
    return Math.max(0, Number(row?.n ?? 0));
  } catch { return 0; }
}

/** `TKT-YYYYMMDD-XXXX` — the suffix is uppercase hex from CSPRNG bytes. */
export function generateTicketNumber(now: Date = new Date(), random?: () => string): string {
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(now.getUTCDate()).padStart(2, "0");
  const seed = random
    ? random()
    : Array.from(crypto.getRandomValues(new Uint8Array(2)), (b) => b.toString(16).padStart(2, "0")).join("");
  const suffix = seed.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4).padEnd(4, "X");
  return `TKT-${yyyy}${mm}${dd}-${suffix}`;
}

/** Catches "connected you to a human agent" style lines the model may emit without a tool call. */
export function hasHandoffPhrase(text: string): boolean {
  const t = text.toLowerCase();
  return [
    /\bconnected\s+you\s+(?:with|to)\s+(?:a|an|our|the)?\s*(?:human|real\s+person|person|agent|team\s+member|support\s+(?:staff|agent|team))\b/,
    /\b(?:let\s+me|i(?:'ll|\s+will)?)\s+(?:connect|transfer|put)\s+you\s+(?:with|to)\s+(?:a|an|our|the)?\s*(?:human|real\s+person|person|agent|team\s+member|support\s+(?:staff|agent|team))\b/,
    /\b(?:human|real\s+person|agent|team\s+member|support\s+(?:staff|agent|team))\s+(?:will|is\s+going\s+to)\s+(?:join|take\s+over|follow\s+up|help)\b/,
    /\b(?:escalat\w*|hand(?:ing|ed)?\s+off)\s+(?:this|your|the)\s+(?:chat|conversation|ticket|request)\b/,
    // Progressive phrasings: "I'm connecting you to a human agent", etc.
    /\bi(?:'m|\s+am)\s+(?:now\s+)?(?:connecting|transferring|handing\s+off|escalating)\s+you\s+(?:with|to)\s+(?:a|an|our|the)?\s*(?:human|real\s+person|person|agent|team\s+member|support\s+(?:staff|agent|team))\b/,
    /\b(?:connecting|transferring)\s+you\s+(?:with|to)\s+(?:a|an|our|the)?\s*(?:human|real\s+person|person|agent|team\s+member|support\s+(?:staff|agent|team))\b/,
    /\byou(?:'ve\s+been|'re|\s+are|\s+have\s+been)?\s+(?:now\s+)?connected\s+(?:with|to)\s+(?:a|an|our|the)?\s*(?:human|real\s+person|person|agent|team\s+member|support\s+(?:staff|agent|team))\b/,
    /\bi(?:'m|\s+am)\s+escalating\s+(?:this|it)\b/,
    /\bi(?:'ll|\s+will)\s+get\s+(?:someone|somebody)\s+(?:from\s+(?:our|the)\s+team\s+)?to\s+(?:call|contact|reach\s+out\s+to)\s+you\b/,
    /\blet\s+me\s+(?:check|confirm|consult|talk|speak)\s+with\s+(?:my|our|the)\s+(?:supervisor|manager|team\s+lead|senior)\b/,
    /\b(?:someone|somebody|a\s+(?:team\s+member|colleague|person))\s+(?:will|is\s+going\s+to)\s+take\s+(?:this|it)\s+from\s+here\b/,
  ].some((re) => re.test(t));
}

/** True only while a ticket is in `issue` or `progress` — drives the AI pause. */
export async function hasActiveSupportTicket(
  db: D1Like, workspaceId: string, conversationId?: string | null, remoteJid?: string | null,
): Promise<boolean> {
  const conditions = ["workspace_id = ?", "status IN ('issue', 'progress')"];
  const params: unknown[] = [workspaceId];
  if (conversationId && remoteJid) {
    conditions.push("(conversation_id = ? OR remote_jid = ?)");
    params.push(conversationId, remoteJid);
  } else if (conversationId) {
    conditions.push("conversation_id = ?");
    params.push(conversationId);
  } else if (remoteJid) {
    conditions.push("remote_jid = ?");
    params.push(remoteJid);
  } else return false;
  try {
    const row = await db.prepare(
      `SELECT id FROM agent_escalations WHERE ${conditions.join(" AND ")} LIMIT 1`,
    ).bind(...params).first<{ id: string }>();
    return Boolean(row?.id);
  } catch { return false; }
}

/** Keeps the ticket's updated_at warm while a human owns an active chat. */
export async function touchActiveTicket(
  db: D1Like, workspaceId: string, conversationId?: string | null, now = new Date(),
): Promise<void> {
  if (!conversationId) return;
  try {
    await db.prepare(
      `UPDATE agent_escalations SET updated_at = ?
         WHERE workspace_id = ? AND conversation_id = ? AND status IN ('issue', 'progress')`,
    ).bind(Math.floor(now.getTime() / 1000), workspaceId, conversationId).run();
  } catch { /* ticket bookkeeping never blocks message ingest */ }
}

/** Deterministic summary; also the fallback when no AI classifier is available. */
export function deterministicIssueSummary(reason: string, transcript = ""): string {
  const source = clean(reason || transcript || "Customer needs help from a human agent", 300);
  const sentence = source.split(/(?<=[.!?])\s+/)[0] || source;
  return clean(sentence, 200);
}

async function summarizeIssue(input: TicketInput, options: TicketOptions): Promise<string> {
  const fallback = deterministicIssueSummary(input.reason, input.transcript);
  const prompt =
    "Summarize this customer support escalation in ONE plain-text sentence (max 200 characters). " +
    "Use only the supplied text; never invent order, payment or stock facts. Return only the summary.\n\n" +
    `${input.reason}${input.transcript ? `\n\nConversation:\n${input.transcript.slice(0, 2000)}` : ""}`;
  if (options.ai) {
    try { return clean(await options.ai(prompt), 200) || fallback; } catch { /* fall through */ }
  }
  if (options.env?.AI && input.config) {
    try {
      const result = await runProviderCompletion({
        env: options.env as AgentEnv, config: input.config, role: "classifier",
        messages: [{ role: "user", content: prompt }], tools: [], maxTokens: 96,
      });
      return clean(result.text, 200) || fallback;
    } catch { /* fall through */ }
  }
  return fallback;
}

interface CustomerDetails {
  contactId: string | null; name: string | null; phone: string | null; jid: string | null;
}

async function enrichCustomer(db: D1Like, input: TicketInput): Promise<CustomerDetails> {
  let contactId = input.contactId ?? null;
  let name = input.customerName ?? null;
  let phone = input.customerPhone ?? null;
  let jid = input.remoteJid ?? null;
  if (input.conversationId && (!contactId || !jid)) {
    try {
      const conv = await db.prepare(
        "SELECT contact_id, remote_jid FROM conversations WHERE id = ? AND workspace_id = ? LIMIT 1",
      ).bind(input.conversationId, input.workspaceId).first<Record<string, unknown>>();
      if (conv) {
        contactId ??= conv.contact_id as string | null;
        jid ??= conv.remote_jid as string | null;
      }
    } catch { /* enrichment is best-effort */ }
  }
  if ((!name || !phone || !contactId) && (jid || phone)) {
    try {
      const contact = await db.prepare(
        "SELECT id, name, phone_number FROM contacts WHERE workspace_id = ? AND (jid = ? OR phone_number = ?) LIMIT 1",
      ).bind(input.workspaceId, jid ?? "", phone ?? "").first<Record<string, unknown>>();
      if (contact) {
        contactId ??= contact.id as string | null;
        name ??= contact.name as string | null;
        phone ??= contact.phone_number as string | null;
      }
    } catch { /* enrichment is best-effort */ }
  }
  if (!phone && jid && !jid.endsWith("@g.us")) phone = jid.split("@")[0].replace(/\D/g, "") || null;
  return { contactId, name, phone, jid };
}

async function findActiveTicket(db: D1Like, input: TicketInput): Promise<SupportTicket | null> {
  const conditions = ["workspace_id = ?", "status IN ('issue', 'progress')"];
  const params: unknown[] = [input.workspaceId];
  if (input.conversationId && input.remoteJid) {
    conditions.push("(conversation_id = ? OR remote_jid = ?)");
    params.push(input.conversationId, input.remoteJid);
  } else if (input.conversationId) {
    conditions.push("conversation_id = ?");
    params.push(input.conversationId);
  } else if (input.remoteJid) {
    conditions.push("remote_jid = ?");
    params.push(input.remoteJid);
  } else return null;
  try {
    const row = await db.prepare(
      `SELECT * FROM agent_escalations WHERE ${conditions.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT 1`,
    ).bind(...params).first<Record<string, unknown>>();
    return toSupportTicket(row);
  } catch { return null; }
}

async function readTicket(db: D1Like, id: string, workspaceId: string): Promise<SupportTicket | null> {
  try {
    const row = await db.prepare("SELECT * FROM agent_escalations WHERE id = ? AND workspace_id = ? LIMIT 1")
      .bind(id, workspaceId).first<Record<string, unknown>>();
    return toSupportTicket(row);
  } catch { return null; }
}

/**
 * Creates or refreshes a support ticket. Returns null only when there is no
 * conversation/JID to deduplicate against or D1 is unavailable.
 */
export async function createOrUpdateEscalationTicket(
  db: D1Like, input: TicketInput, options: TicketOptions = {},
): Promise<SupportTicket | null> {
  const now = input.now ?? new Date();
  const nowSec = Math.floor(now.getTime() / 1000);
  const existing = await findActiveTicket(db, input);
  const customer = await enrichCustomer(db, input);
  const summary = await summarizeIssue(input, options);
  const reason = clean(input.reason, 500);

  let ticketId: string;
  let status: TicketStatus;
  if (existing) {
    ticketId = existing.id;
    status = existing.status === "progress" ? "progress" : "issue";
    try {
      await db.prepare(
        `UPDATE agent_escalations SET reason = ?, summary = ?,
           customer_name = COALESCE(?, customer_name), customer_phone = COALESCE(?, customer_phone),
           contact_id = COALESCE(?, contact_id), updated_at = ?
         WHERE id = ? AND workspace_id = ?`,
      ).bind(reason, summary, customer.name, customer.phone, customer.contactId, nowSec, ticketId, input.workspaceId).run();
    } catch { return existing; }
  } else {
    ticketId = crypto.randomUUID();
    status = input.status ?? "issue";
    let ticketNumber = "";
    for (let attempt = 0; attempt < 5; attempt++) {
      ticketNumber = generateTicketNumber(now, options.random);
      try {
        const taken = await db.prepare(
          "SELECT id FROM agent_escalations WHERE workspace_id = ? AND ticket_number = ? LIMIT 1",
        ).bind(input.workspaceId, ticketNumber).first<{ id: string }>();
        if (!taken) break;
      } catch { break; }
      ticketNumber = "";
    }
    if (!ticketNumber) return null;
    try {
      await db.prepare(
        `INSERT INTO agent_escalations
           (id, workspace_id, ticket_number, conversation_id, contact_id, remote_jid,
            customer_name, customer_phone, reason, summary, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        ticketId, input.workspaceId, ticketNumber, input.conversationId ?? null, customer.contactId,
        customer.jid, customer.name, customer.phone, reason, summary, status, nowSec, nowSec,
      ).run();
    } catch { return null; }
  }

  const ticket = await readTicket(db, ticketId, input.workspaceId);
  if (!ticket) return null;
  const event: TicketUpdateEvent = {
    ticketId, conversationId: input.conversationId ?? ticket.conversationId ?? "",
    status, workspaceId: input.workspaceId,
  };
  if (options.emit) {
    try { await options.emit(event); } catch { /* emit is best-effort */ }
  } else if (options.env?.WHATSAPP_SESSION && options.env.DB) {
    await emitWorkspaceTicketUpdate(
      createDb(options.env.DB), options.env, input.workspaceId, event,
    );
  }
  return ticket;
}

export interface PostReplyOptions {
  ai?: (prompt: string) => Promise<string>;
}

/**
 * Runs after the agent replies: persists bounded memory (compacting when the
 * un-compacted tail reaches 6 turns) and catches handoffs the model performed
 * without an explicit tool call. Both halves fail independently and silently —
 * bookkeeping must never turn a delivered reply into an error.
 */
export async function runPostReplyWork(
  env: AgentEnv, config: AgentConfig, input: AgentInput, result: AgentReply, options: PostReplyOptions = {},
): Promise<void> {
  if (input.conversationId) {
    try {
      const turns = await loadRecentTurns(env.DB, config.workspaceId, input.conversationId, MEMORY_LIMITS.scanTurns);
      const hasReply = Boolean(result.text.trim());
      if (hasReply) {
        turns.push({ role: "agent", text: result.text, createdAt: Math.floor(Date.now() / 1000) });
      }
      const totalTurns = (await countConversationTurns(env.DB, config.workspaceId, input.conversationId)) + (hasReply ? 1 : 0);
      await recordAndCompactConversationMemory(env.DB, {
        workspaceId: config.workspaceId, conversationId: input.conversationId, turns, totalTurns,
        remoteJid: input.remoteJid, now: new Date(), ...(options.ai ? { ai: options.ai } : {}),
      });
    } catch { /* memory is best-effort */ }
  }
  const usedTool = result.usedTools.includes("escalate_to_human");
  if (!usedTool && !hasHandoffPhrase(result.text) && !shouldEscalateToHuman(input.message)) return;
  if (!input.conversationId && !input.remoteJid) return;
  try {
    await createOrUpdateEscalationTicket(env.DB, {
      workspaceId: config.workspaceId,
      conversationId: input.conversationId ?? null,
      remoteJid: input.remoteJid ?? null,
      customerPhone: input.customerPhone,
      reason: usedTool
        ? `Agent escalated: ${input.message.slice(0, 300)}`
        : `Handoff detected: ${input.message.slice(0, 300)}`,
      transcript: result.text ? `Customer: ${input.message}\nAgent: ${result.text}` : input.message,
      config,
    }, { env, ...(options.ai ? { ai: options.ai } : {}) });
  } catch { /* ticketing is best-effort */ }
}
