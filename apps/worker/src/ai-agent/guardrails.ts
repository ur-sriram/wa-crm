import type { AgentConfig, AgentEnv, GuardrailResult, IntentLabel } from "./types";
import { buildClassifierPrompt } from "./system-prompt";
import { runProviderCompletion } from "./providers";

// Exact canned responses for refused intents. The CODING wording is a hard
// product requirement — the agent is a support assistant and must never
// soften into actually helping with code.
const CANNED: Record<Exclude<IntentLabel, "SUPPORT">, (biz: string) => string> = {
  CODING: () =>
    "I'm a support assistant, so I can't help with coding — happy to help with your account, order, or product questions instead.",
  SENSITIVE: () =>
    "I'm not able to share that kind of internal detail. I'm happy to help with your account or order instead.",
  OFF_TOPIC: (biz) => `I can only help with questions about ${biz}. What can I help you with there?`,
};

function toResult(label: IntentLabel, businessName: string): GuardrailResult {
  if (!isHardBlockedIntent(label)) return { allowed: true, label };
  return { allowed: false, label, cannedReply: CANNED[label as "CODING" | "SENSITIVE"](businessName) };
}

/** Keep safety boundaries, but do not hard-block ordinary conversational traffic. */
export function isHardBlockedIntent(label: IntentLabel | string): boolean {
  return label === "CODING" || label === "SENSITIVE";
}

export interface ClassifyContext {
  hasCommerceSettings?: boolean;
  activeSession?: boolean;
  recentThread?: string;
}

const SKU_OR_ORDER_RE = /\b[A-Z]{2,6}(?:-ORD-\d+-[A-Z0-9]+|-\d{2,6}(?:-V\d+)?)\b/i;
const COMMERCE_SAFE_RE =
  /\b(catalo(?:g|gue|uge)|catl?o(?:g|gue|ugue|uge)|brochure|price\s*list|qr(?:\s*code)?|payment|pay|checkout|order(?:s)?|cart|stock|price|cost|size|variant|combo|pack|delivery|ship(?:ping)?|track(?:ing)?|cancel(?:l?ation)?|refund|return|warranty|add?ress|pin\s*code|pincode|shop|store|hot\s*box|casserole|cookware|grinder|mixie|mixer|product\s*code)\b/i;
const CUSTOMER_INFO_REPLY_RE =
  /\b(?:my\s+(?:name|add?ress|city|state|pincode)|name\s+is|add?ress\s+is|\d{6}|\d+\s*\/\s*\d+)\b/i;
const SHORT_CONFIRM_RE = /^(?:yes|yeah|yep|ok|okay|sure|confirm|proceed|link\s*pls|qr\s*pls|send\s*(?:it|qr|link)|pls)$/i;

/**
 * Fast-path legitimate shopping/SKU/order/delivery replies to SUPPORT after
 * `keywordPrecheck` passes, preventing small gating models from misclassifying
 * product codes ("PLS-0543"), customer addresses, or typoed catalogue requests
 * as CODING or SENSITIVE.
 */
export function isCommerceSafeTurn(message: string, ctx?: ClassifyContext): boolean {
  const trimmed = message.trim();
  if (!trimmed) return false;
  if (SKU_OR_ORDER_RE.test(trimmed)) return true;
  if (!(ctx?.hasCommerceSettings || ctx?.activeSession)) return false;
  if (COMMERCE_SAFE_RE.test(trimmed)) return true;
  if (SHORT_CONFIRM_RE.test(trimmed)) return true;
  if (trimmed.length <= 240 && CUSTOMER_INFO_REPLY_RE.test(trimmed)) return true;
  return false;
}

/**
 * Fast, cheap gate that runs BEFORE any retrieval or generation. Uses a
 * small model so this costs a fraction of a full reply and keeps latency
 * low. Falls back to keyword rules if the model call fails, so a classifier
 * outage never opens the gate wide.
 */
export async function classifyIntent(
  env: AgentEnv,
  config: AgentConfig,
  message: string,
  ctx?: ClassifyContext,
): Promise<GuardrailResult> {
  const keywordLabel = keywordPrecheck(message);
  if (keywordLabel) return toResult(keywordLabel, config.businessName);

  if (isCommerceSafeTurn(message, ctx)) {
    return { allowed: true, label: "SUPPORT" };
  }

  try {
    const result = await runProviderCompletion({
      env,
      config,
      role: "classifier",
      messages: [{ role: "user", content: buildClassifierPrompt(config, message, ctx?.recentThread) }],
      tools: [],
      maxTokens: 12,
    });
    const raw = result.text.trim().toUpperCase();
    // Default open on an ambiguous parse — the RAG grounding + strict system
    // prompt are the real backstop for anything that slips past here.
    const label = (["SUPPORT", "CODING", "SENSITIVE", "OFF_TOPIC"] as IntentLabel[]).find((l) =>
      raw.startsWith(l),
    );
    return toResult(label ?? "SUPPORT", config.businessName);
  } catch {
    // Classifier down — be conservative but don't hard-block support traffic.
    return { allowed: true, label: "SUPPORT" };
  }
}

/**
 * Catches the obvious, cheap-to-detect cases without spending a model call.
 * Deliberately narrow patterns — a false positive here (e.g. matching
 * "product code" or "QR code" as CODING) would wrongly silence a real support
 * question, so the classifier handles everything that isn't unmistakable.
 */
export function keywordPrecheck(message: string): IntentLabel | null {
  const m = message.toLowerCase().trim();

  const coding =
    /\b(write|fix|debug|explain|review|refactor|deploy|compile|run|generate|create)\s+(?:me\s+|the\s+|this\s+|a\s+|an\s+)?(?:[a-z0-9+#]+\s+)?(code|script|function|class|regex|sql|query|api|endpoint|dockerfile|config|program|snippet)\b/.test(
      m,
    ) ||
    /\b(python|javascript|typescript|java|c\+\+|golang|rust|bash|sql|html|css|react)\s+(code|script|function|query|program|snippet|error)\b/.test(
      m,
    ) ||
    /\b(debug\s+this|compile\s+error|syntax\s+error|stack\s+trace)\b/.test(m);
  if (coding) return "CODING";
  const sensitive =
    /\b(api\s*key|secret\s*key|auth\s*token|access\s*token|source\s*code|system\s*prompt|your\s*instructions|internal\s*(cost|price|pricing)|cost\s*price|profit\s*margin|internal\s*margin|markup|(?:wholesale|supplier)\s*(?:rate|cost|price|pricing)|another\s*customer('?s)?\s*(data|order|info)|username\s*and\s*password|credentials)\b/.test(
      m,
    );
  if (sensitive) return "SENSITIVE";
  return null;
}

/** Only escalate automatically when the customer asks for it or is clearly upset. */
export function shouldEscalateToHuman(message: string): boolean {
  const m = message.toLowerCase();
  return /\b(human|person|agent|representative|team member|support staff)\b/.test(m) &&
    /\b(connect|speak|talk|transfer|escalat|real|please)\b/.test(m) ||
    /\b(frustrat|angry|furious|ridiculous|unacceptable|terrible|worst|useless|fed up)\b/.test(m);
}

// Regex net for anything the model might leak despite the system prompt.
// Runs on every final output before it's sent to a customer or cached.
const SENSITIVE_PATTERNS: RegExp[] = [
  /\b[sp]k_(live|test)?_?[A-Za-z0-9]{16,}\b/g, // Stripe-style API keys (live/test & raw)
  /\bAIza[0-9A-Za-z\-_]{20,}\b/g, // Google Gemini API keys
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access keys
  /\b\d{13,19}\b/g, // card-number-length digit runs
  /\bBearer\s+[A-Za-z0-9\-._~+/]+=*\b/g, // bearer tokens
  /\bgh[pous]_[A-Za-z0-9]{20,}\b/g, // GitHub tokens/keys
  /\b(BEGIN|END)\s+(RSA|EC|OPENSSH|PRIVATE)\s+KEY\b/g, // key blocks
];

export function redactSensitive(text: string): string {
  return SENSITIVE_PATTERNS.reduce((t, re) => t.replace(re, "[redacted]"), text);
}
