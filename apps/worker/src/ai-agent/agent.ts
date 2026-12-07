import type { AgentConfig, AgentContext, AgentEnv, AgentInput, AgentReply, RetrievedChunk, ToolSchema } from "./types";
import { classifyIntent, redactSensitive, shouldEscalateToHuman } from "./guardrails";
import {
  and, commerceSettings, createDb, eq, formatMoney, hasProductIntent,
  normalizeProductQuery, shoppingSessions,
} from "@workspace/db";
import { retrieveContext } from "./rag";
import { buildSystemPrompt } from "./system-prompt";
import { cachePrefixes } from "./config";
import { parseToolArgs, runProviderCompletion } from "./providers";
import type { AgentTurnMessage } from "./providers";
import { executeTool, buildDefaultRegistry, listWorkspaceWebhookTools, workspaceToolToSchema } from "./tools";
import { customerPhoneFromJid } from "./util";
import { loadMemoryContext, loadRecentTurns } from "./memory";
import { runPostReplyWork } from "./tickets";

const registry = buildDefaultRegistry();
const MAX_TURNS = 6; // multi-step shopping workflow depth
const MAX_REPLY_TOKENS = 2048;
const MAX_INPUT_CHARS = 4000;
const THREAD_MESSAGE_LIMIT = 8;

const NO_INFO_REPLY =
  "I don't have that information on hand. I'll flag this for a team member to follow up with you.";
const GREETING_REPLY = "Hi! How can I help you today?";
const CLARIFY_REPLY =
  "I can help with products, orders and store questions — tell me what you're looking for or share a product code (e.g. PLS-0214).";

/** Greetings stay greetings; other small talk must not get a canned greeting. */
function isGreeting(message: string): boolean {
  return /^(?:hi+|hello|hey|hiya|good (?:morning|afternoon|evening))\b[\s!.,?]*$/i.test(message.trim());
}

export function hasCatalogueIntent(message: string): boolean {
  return /\b(?:catalo(?:g|gue|uge)|catl?o(?:g|gue|ugue|uge)|brochure|pdf|price\s*list)\b/i.test(message);
}

export function hasStoreInfoIntent(message: string): boolean {
  return /\b(?:where\s+is\s+(?:the\s+|your\s+)?(?:shop|store|outlet|branch)|(?:shop|store)\s+(?:address|location|timings|hours)|opening\s+hours|contact\s+number|support\s+phone)\b/i.test(
    message,
  );
}

interface ProductSearchToolResult {
  count?: number;
  products?: Array<{ sku?: string; name?: string; price?: string; priceInr?: number;
    stockStatus?: string; hasVariants?: boolean }>;
}

/** Turns a `search_products` tool result into plain WhatsApp text, or null. */
export function formatProductSearchReply(raw: string, limit = 5): string | null {
  let parsed: ProductSearchToolResult;
  try { parsed = JSON.parse(raw) as ProductSearchToolResult; } catch { return null; }
  const items = Array.isArray(parsed.products) ? parsed.products.slice(0, limit) : [];
  if (items.length === 0) return null;
  const stockLabels: Record<string, string> = {
    in_stock: "in stock", low_stock: "limited stock", out_of_stock: "out of stock",
  };
  const lines = items.map((item, index) => {
    const price = item.price ?? (typeof item.priceInr === "number"
      ? formatMoney(Math.round(item.priceInr * 100)) : "price on request");
    const stock = stockLabels[item.stockStatus ?? ""] ?? "availability on request";
    const variants = item.hasVariants ? " — multiple sizes" : "";
    return `${index + 1}. ${item.name ?? "Product"} (${item.sku ?? "—"}) — ${price}, ${stock}${variants}`;
  });
  const firstSku = items[0]?.sku;
  const hint = firstSku
    ? `\nReply with a product code (e.g. ${firstSku}) to check sizes and stock, or say "catalogue" for more.`
    : "";
  return `Yes — here's what we have:\n${lines.join("\n")}${hint}`;
}

export interface AgentRunOptions {
  /** Hand post-reply memory compaction to the runtime instead of awaiting it. */
  waitUntil?: (promise: Promise<unknown>) => void;
  /** Set false for cheap probes that must not write memory/tickets. */
  compact?: boolean;
  /** Optional AI classifier for compaction; deterministic fallback otherwise. */
  ai?: (prompt: string) => Promise<string>;
}

/**
 * Full agent pipeline: exact-match cache → intent gate → RAG → generation →
 * tool gate → redaction/cache, plus bounded 3-layer memory and post-reply
 * compaction / handoff ticketing. Callers just send `reply.text` if present.
 */
export async function handleAgentMessage(
  env: AgentEnv, config: AgentConfig, input: AgentInput, options: AgentRunOptions = {},
): Promise<AgentReply> {
  const result = await runAgentMessage(env, config, input);
  if (options.compact === false || (result.blocked && result.blockReason && result.blockReason !== "SUPPORT")) {
    return result;
  }
  const work = runPostReplyWork(env, config, input, result, options);
  if (options.waitUntil) options.waitUntil(work);
  else await work;
  return result;
}

async function runAgentMessage(env: AgentEnv, config: AgentConfig, input: AgentInput): Promise<AgentReply> {
  if (!config.enabled) {
    return { text: "", usedTools: [], usedContext: [], blocked: true, blockReason: "OFF_TOPIC", cached: false };
  }
  const message = input.message.trim().slice(0, MAX_INPUT_CHARS);
  if (!message) return { text: "", usedTools: [], usedContext: [], blocked: false, cached: false };

  const customerPhone = input.customerPhone ??
    customerPhoneFromJid(input.isGroup ? input.senderJid : input.remoteJid) ?? undefined;
  const ctx: AgentContext = {
    env, config, workspaceId: config.workspaceId, conversationId: input.conversationId,
    waSessionId: input.waSessionId, remoteJid: input.remoteJid, senderJid: input.senderJid,
    customerPhone, isGroup: input.isGroup ?? false,
  };

  // ── 1) Commerce config + shopping session state ──
  const commerceState = await loadCommerceStateContext(env, config.workspaceId, input.conversationId);
  const skipReplyCache = commerceState.hasCommerceSettings || commerceState.activeSession;

  // ── 1a) Exact-match cache — bypassed for commerce/shopping workflows ──
  const cacheKey = `${cachePrefixes.replies}${config.workspaceId}:${normalize(message)}`;
  if (!skipReplyCache && config.cacheTtlSeconds > 0) {
    const cached = await env.REPLY_CACHE.get(cacheKey);
    if (cached) return { text: cached, usedTools: [], usedContext: [], blocked: false, cached: true };
  }

  // ── 1b) Bounded working history + 3-layer memory ──
  // The just-arrived inbound was already synced to D1; drop it from the tail
  // so the model sees previous turns only once. RAG still queries the tail.
  const rawTurns = input.conversationId
    ? await loadRecentTurns(env.DB, config.workspaceId, input.conversationId, THREAD_MESSAGE_LIMIT)
    : [];
  const last = rawTurns.at(-1);
  if (last && last.role === "customer" && last.text.trim() === message.trim()) rawTurns.pop();
  const memoryContext = input.conversationId
    ? await loadMemoryContext(env.DB, {
        workspaceId: config.workspaceId, conversationId: input.conversationId, query: message, turns: rawTurns,
      })
    : null;
  const verbatim = memoryContext?.recentTurns.map(
    (t) => `${t.role === "customer" ? "Customer" : "Agent"}: ${t.text}`,
  ).join("\n") ?? "";
  const query = verbatim ? `[Previous messages]\n${verbatim}\n\n${message}` : message;
  const fullThread = [commerceState.summaryText, memoryContext?.promptBlock].filter(Boolean).join("\n\n");

  // ── 2) Parallel guardrail gate, tool lookup and RAG retrieval ──
  const [gate, workspaceTools, context] = await Promise.all([
    classifyIntent(env, config, message, {
      hasCommerceSettings: commerceState.hasCommerceSettings,
      activeSession: commerceState.activeSession,
      recentThread: verbatim,
    }),
    listWorkspaceWebhookTools(env, config.workspaceId),
    retrieveContext(env, config, query).catch(() => [] as RetrievedChunk[]),
  ]);
  if (!gate.allowed) {
    const text = gate.cannedReply!;
    if (!skipReplyCache && config.cacheTtlSeconds > 0) await cache(env, config, cacheKey, text);
    return { text, usedTools: [], usedContext: [], blocked: true, blockReason: gate.label, cached: false };
  }

  const toolSchemas: ToolSchema[] = [
    ...registry.toToolSchemas(), ...workspaceTools.map(workspaceToolToSchema),
  ];
  const { text, usedTools } = await generateReply(ctx, message, context, toolSchemas, fullThread);
  if (usedTools.length === 0 || !text) {
    const fallback = await resolveDeterministicFallback(ctx, message, usedTools, context, text);
    if (fallback) return fallback;
    if (context.length === 0) {
      const mediaAttachments = ctx.queuedMediaAttachments?.length ? ctx.queuedMediaAttachments : undefined;
      if (isGreeting(message)) {
        return { text: text || GREETING_REPLY, usedTools, usedContext: [], blocked: false, cached: false, mediaAttachments };
      }
      return { text: text || CLARIFY_REPLY, usedTools, usedContext: [], blocked: false, cached: false, mediaAttachments };
    }
  }

  const safeText = redactSensitive(text || "Let me get a team member to help with that.");
  const mediaAttachments = ctx.queuedMediaAttachments?.length ? ctx.queuedMediaAttachments : undefined;
  if (context.length > 0 && !skipReplyCache && usedTools.length === 0 && config.cacheTtlSeconds > 0) {
    await cache(env, config, cacheKey, safeText);
  }
  return { text: safeText, usedTools, usedContext: context, blocked: false, cached: false, mediaAttachments };
}

async function resolveDeterministicFallback(
  ctx: AgentContext, message: string, usedTools: string[], usedContext: RetrievedChunk[], modelText: string,
): Promise<AgentReply | null> {
  if (shouldEscalateToHuman(message)) {
    await registry.run("escalate_to_human", {
      reason: `Customer requested help from a human or expressed frustration: ${message}`,
    }, ctx);
    const mediaAttachments = ctx.queuedMediaAttachments?.length ? ctx.queuedMediaAttachments : undefined;
    return {
      text: NO_INFO_REPLY, usedTools: [...new Set([...usedTools, "escalate_to_human"])],
      usedContext, blocked: false, cached: false, mediaAttachments,
    };
  }
  if (hasCatalogueIntent(message)) {
    const catRaw = await registry.run("get_catalogue", { attachCatalogueFile: "true" }, ctx);
    let catData: { storeName?: string; catalogueIntro?: string; catalogueFileAttached?: boolean } = {};
    try { catData = JSON.parse(catRaw); } catch {}
    const mediaAttachments = ctx.queuedMediaAttachments?.length ? ctx.queuedMediaAttachments : undefined;
    if (catData.catalogueFileAttached) {
      return {
        text: modelText || `Here is the ${catData.storeName ?? "store"} product catalogue! ${catData.catalogueIntro ?? "Reply with a product code (e.g. PLS-0214) or quantities (e.g. PLS-0214 x2) to check availability and order."}`,
        usedTools: [...new Set([...usedTools, "get_catalogue"])], usedContext, blocked: false,
        cached: false, mediaAttachments,
      };
    }
  }
  if (hasStoreInfoIntent(message) && !usedTools.includes("search_knowledge_base")) {
    const kbRaw = await registry.run("search_knowledge_base", { query: message }, ctx);
    try {
      const kbData = JSON.parse(kbRaw) as {
        storeInfo?: { storeName?: string; storeAddress?: string; supportPhone?: string; storeWebsite?: string } | null;
        entries?: Array<{ title?: string; content?: string }>;
      };
      const parts: string[] = [];
      if (kbData.storeInfo?.storeAddress) {
        parts.push(`${kbData.storeInfo.storeName || "Store"} address: ${kbData.storeInfo.storeAddress}${kbData.storeInfo.supportPhone ? ` (Phone: ${kbData.storeInfo.supportPhone})` : ""}`);
      } else if (kbData.entries?.[0]?.content) parts.push(kbData.entries[0].content);
      if (parts.length > 0) {
        const mediaAttachments = ctx.queuedMediaAttachments?.length ? ctx.queuedMediaAttachments : undefined;
        return {
          text: modelText || parts.join("\n"), usedTools: [...new Set([...usedTools, "search_knowledge_base"])],
          usedContext, blocked: false, cached: false, mediaAttachments,
        };
      }
    } catch {}
  }
  if (hasProductIntent(message)) {
    const toolResult = await registry.run("search_products", { query: normalizeProductQuery(message) }, ctx);
    const productReply = formatProductSearchReply(toolResult);
    if (productReply) {
      const mediaAttachments = ctx.queuedMediaAttachments?.length ? ctx.queuedMediaAttachments : undefined;
      return {
        text: productReply, usedTools: [...new Set([...usedTools, "search_products"])],
        usedContext, blocked: false, cached: false, mediaAttachments,
      };
    }
  }
  return null;
}

async function loadCommerceStateContext(
  env: AgentEnv, workspaceId: string, conversationId?: string,
): Promise<{ hasCommerceSettings: boolean; activeSession: boolean; summaryText: string }> {
  try {
    const db = createDb(env.DB);
    const settings = await db.select({
      shoppingMode: commerceSettings.shoppingMode, skuPrefix: commerceSettings.skuPrefix,
      catalogueMediaKey: commerceSettings.catalogueMediaKey,
      freeDeliveryThresholdCents: commerceSettings.freeDeliveryThresholdCents,
      storeName: commerceSettings.storeName, storeAddress: commerceSettings.storeAddress,
      supportPhone: commerceSettings.supportPhone,
    }).from(commerceSettings).where(eq(commerceSettings.workspaceId, workspaceId)).get();

    const session = conversationId ? await db.select({
      stage: shoppingSessions.stage, cartJson: shoppingSessions.cartJson,
      activeOrderId: shoppingSessions.activeOrderId,
    }).from(shoppingSessions).where(and(
      eq(shoppingSessions.workspaceId, workspaceId), eq(shoppingSessions.conversationId, conversationId),
    )).get() : undefined;

    const lines: string[] = [];
    if (settings) {
      lines.push(`[STORE SHOPPING CONFIG] store=${settings.storeName}, mode=${settings.shoppingMode}, sku_prefix=${settings.skuPrefix}, catalogue_pdf=${settings.catalogueMediaKey ? "available" : "none"}, free_shipping_above=₹${Math.round(settings.freeDeliveryThresholdCents / 100)}${settings.storeAddress ? `, store_address=${settings.storeAddress}` : ""}${settings.supportPhone ? `, support_phone=${settings.supportPhone}` : ""}`);
    }
    const cartItems = session?.cartJson ?? [];
    if (session && (cartItems.length > 0 || session.activeOrderId || session.stage !== "browsing")) {
      lines.push(`[ACTIVE SHOPPING SESSION] stage=${session.stage}, active_order_id=${session.activeOrderId ?? "none"}, cart=${JSON.stringify(cartItems)}`);
    }
    return {
      hasCommerceSettings: Boolean(settings),
      activeSession: Boolean(session && (cartItems.length > 0 || session.activeOrderId || session.stage !== "browsing")),
      summaryText: lines.join("\n"),
    };
  } catch { return { hasCommerceSettings: false, activeSession: false, summaryText: "" }; }
}

async function generateReply(
  ctx: AgentContext, message: string, context: RetrievedChunk[], toolSchemas: ToolSchema[], thread = "",
): Promise<{ text: string; usedTools: string[] }> {
  const systemPrompt = buildSystemPrompt(ctx.config, context, context.length > 0);
  const userContent = thread ? `${thread}\n\n${message}` : message;
  const chatMessages: AgentTurnMessage[] = [
    { role: "system", content: systemPrompt }, { role: "user", content: userContent },
  ];
  const usedTools: string[] = [];
  let finalText = "";
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const turnResult = await runProviderCompletion({
      env: ctx.env, config: ctx.config, role: "generator", messages: chatMessages,
      tools: toolSchemas, maxTokens: MAX_REPLY_TOKENS,
    });
    if (turnResult.toolCalls.length === 0) { finalText = turnResult.text; break; }
    chatMessages.push({
      role: "assistant", content: turnResult.text || null, toolCalls: turnResult.toolCalls,
    });
    for (const call of turnResult.toolCalls) {
      const output = await executeTool(ctx.env, ctx.workspaceId, call.name, call.arguments, ctx, registry);
      usedTools.push(call.name);
      chatMessages.push({ role: "tool", toolCallId: call.id, name: call.name, content: output });
    }
  }
  return { text: finalText, usedTools };
}

export { parseToolArgs };

function normalize(message: string): string {
  return message.trim().toLowerCase().replace(/\s+/g, " ");
}

function cache(env: AgentEnv, config: AgentConfig, key: string, value: string): Promise<void> {
  return env.REPLY_CACHE.put(key, value, { expirationTtl: config.cacheTtlSeconds }).catch(() => {});
}
