// Type contract for the AI support agent. The agent only depends on the
// bindings it actually touches (structural subset of the worker's Env), so
// it never imports from ../index and there's no import cycle.
/**
 * Minimal structural slice of D1 used by the memory/ticket services. Keeping
 * it narrow makes those services unit-testable with a tiny in-memory fake and
 * lets them accept the real `D1Database` from the worker bindings unchanged.
 */
export interface D1LikeStatement {
  bind: (...values: any[]) => D1LikeStatement;
  all: <T = Record<string, unknown>>() => Promise<{ results: T[]; success?: boolean }>;
  first: <T = Record<string, unknown>>(column?: string) => Promise<T | null>;
  run: () => Promise<{ success?: boolean; results?: unknown[] }>;
}

export interface D1Like {
  prepare: (query: string) => D1LikeStatement;
}

export interface AgentEnv {
  AI: Ai;
  DB: D1Database;
  AGENT_VECTORIZE: VectorizeIndex; // wa-docs: grounding vectors for the agent
  REPLY_CACHE: KVNamespace; // cheap answer + short-lived config cache
  /**
   * AI Gateway id to route model calls through (defaults to the account's
   * auto-provisioned "default" gateway when unset).
   */
  AIG_GATEWAY_ID?: string;
  /**
   * Opt-in flag ("true") to persist raw request/response payloads in
   * Cloudflare AI Gateway logs. Defaults to false so customer message
   * bodies and RAG context are not retained in gateway logs.
   */
  AIG_COLLECT_LOG?: string;
  B2_ENDPOINT?: string;
  B2_BUCKET?: string;
  B2_KEY_ID?: string;
  B2_APPLICATION_KEY?: string;
  GEMINI_API_KEY?: string;
  OPENAI_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_SUCCESS_URL?: string;
  STRIPE_CANCEL_URL?: string;
  WORKER_PUBLIC_URL?: string;
  DELHIVERY_API_TOKEN?: string;
  DELHIVERY_STAGING_API_TOKEN?: string;
  DELHIVERY_PICKUP_LOCATION?: string;
  WHATSAPP_SESSION?: DurableObjectNamespace;
}

export type AgentProvider = "cloudflare" | "gemini" | "openai" | "openrouter" | "custom_openai";

export interface AgentModels {
  /** Small/cheap model used for intent gating — called on EVERY message. */
  classifier: string;
  /** Main reply model — supports Workers AI / external provider function calling. */
  generator: string;
  /** Embedding model for RAG — must match the AGENT_VECTORIZE index dims. */
  embedding: string;
}

export interface AgentConfig {
  workspaceId: string;
  enabled: boolean;
  /** Epoch ms when the WhatsApp/AI connection was last turned ON. */
  enabledAt?: number | null;
  provider?: AgentProvider;
  apiBaseUrl?: string;
  /** Internal server-only API key (never returned to browser clients). */
  apiKey?: string;
  hasApiKey?: boolean;
  apiKeyMask?: string | null;
  businessName: string;
  /** Short description of what this business's support scope covers. */
  scopeDescription: string;
  replyInGroups: boolean;
  models: AgentModels;
  maxContextChunks: number;
  /** 0-1 cosine floor — a chunk below this is never trusted as grounding. */
  similarityThreshold: number;
  cacheTtlSeconds: number;
  /** Optional custom system prompt instructions appended to the agent system prompt. */
  systemPrompt?: string;
}

export interface RetrievedChunk {
  id: string;
  text: string;
  score: number;
  source: string;
}

/** Internal schema of one function the model may call (Workers AI format). */
export interface ToolSchema {
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, { type: string; description: string }>;
    required?: string[];
  };
}

export interface ToolDefinition extends ToolSchema {
  handler: (args: Record<string, any>, ctx: AgentContext) => Promise<string>;
}

export interface AgentContext {
  env: AgentEnv;
  config: AgentConfig;
  workspaceId: string;
  /** D1 conversation id (present for WhatsApp-sourced messages). */
  conversationId?: string;
  /** Opaque WhatsApp-session id (used for conversation lookups). */
  waSessionId?: string;
  /** Resolved JID of the remote party (e.g. "1999...@s.whatsapp.net" or group JID). */
  remoteJid?: string;
  /** For group messages: the sender's JID (participant). For direct: same as remoteJid. */
  senderJid?: string;
  /** Bare digits of the customer's phone, used to scope personal data. */
  customerPhone?: string;
  isGroup: boolean;
  /** Outbound WhatsApp media attachments queued by commerce tools (e.g., UPI QR PNG, catalogue PDF). */
  queuedMediaAttachments?: Array<{ mediaKey: string; caption?: string }>;
}

export type IntentLabel = "SUPPORT" | "CODING" | "OFF_TOPIC" | "SENSITIVE";

export interface GuardrailResult {
  allowed: boolean;
  label: IntentLabel;
  cannedReply?: string;
}

export interface AgentReply {
  text: string;
  usedTools: string[];
  usedContext: RetrievedChunk[];
  blocked: boolean;
  blockReason?: IntentLabel;
  cached: boolean;
  mediaAttachments?: Array<{ mediaKey: string; caption?: string }>;
}

export interface AgentInput {
  message: string;
  conversationId?: string;
  waSessionId?: string;
  remoteJid?: string;
  senderJid?: string;
  customerPhone?: string;
  isGroup?: boolean;
}