import { assertSafeOutboundUrlWithDns } from "@workspace/db";
import type { AgentConfig, AgentEnv, AgentProvider, ToolSchema } from "./types";
import { FALLBACK_GENERATOR, gatewayRunOptions } from "./gateway";

export interface NormalizedToolCall {
  id: string;
  name: string;
  arguments: Record<string, any>;
}

export type AgentTurnMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string | null; toolCalls?: NormalizedToolCall[] }
  | { role: "tool"; toolCallId: string; name: string; content: string };

export interface ProviderTurnResult {
  text: string;
  toolCalls: NormalizedToolCall[];
}

export const PROVIDER_DEFAULTS: Record<
  AgentProvider,
  { generator: string; classifier: string; label: string; baseUrl?: string }
> = {
  cloudflare: {
    label: "Cloudflare Workers AI",
    generator: "@cf/google/gemma-4-26b-a4b-it",
    classifier: "@cf/meta/llama-3.2-3b-instruct",
  },
  gemini: {
    label: "Google Gemini",
    generator: "gemini-2.5-flash",
    classifier: "gemini-2.5-flash",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  },
  openai: {
    label: "OpenAI",
    generator: "gpt-4o-mini",
    classifier: "gpt-4o-mini",
    baseUrl: "https://api.openai.com/v1",
  },
  openrouter: {
    label: "OpenRouter",
    generator: "google/gemini-2.5-flash",
    classifier: "meta-llama/llama-3.2-3b-instruct",
    baseUrl: "https://openrouter.ai/api/v1",
  },
  custom_openai: {
    label: "Custom OpenAI-Compatible Gateway",
    generator: "gpt-4o-mini",
    classifier: "gpt-4o-mini",
  },
};

export function parseToolArgs(argumentsRaw: any): Record<string, any> {
  if (argumentsRaw && typeof argumentsRaw === "object" && !Array.isArray(argumentsRaw)) {
    return argumentsRaw;
  }
  if (typeof argumentsRaw === "string") {
    try {
      const parsed = JSON.parse(argumentsRaw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

/**
 * Parses either OpenAI Chat Completions (`choices[0].message`) or legacy Workers AI
 * (`response` / `tool_calls`) payloads into a uniform turn result.
 */
export function extractModelTurn(result: any): ProviderTurnResult {
  const choiceMsg = result?.choices?.[0]?.message;
  if (choiceMsg && typeof choiceMsg === "object") {
    const rawCalls: any[] = Array.isArray(choiceMsg.tool_calls) ? choiceMsg.tool_calls : [];
    const toolCalls: NormalizedToolCall[] = rawCalls
      .map((call, idx) => {
        const fn = call?.function ?? call;
        const name = String(fn?.name ?? "").trim();
        if (!name) return null;
        return {
          id: String(call?.id ?? `call_${idx}_${crypto.randomUUID().slice(0, 8)}`),
          name,
          arguments: parseToolArgs(fn?.arguments),
        };
      })
      .filter((c): c is NormalizedToolCall => c !== null);

    const text =
      typeof choiceMsg.content === "string"
        ? choiceMsg.content.trim()
        : Array.isArray(choiceMsg.content)
          ? choiceMsg.content
              .map((p: any) => (typeof p?.text === "string" ? p.text : ""))
              .join("")
              .trim()
          : "";
    return { text, toolCalls };
  }

  const legacyCalls: any[] = Array.isArray(result?.tool_calls) ? result.tool_calls : [];
  const toolCalls: NormalizedToolCall[] = legacyCalls
    .map((call, idx) => {
      const fn = call?.function ?? call;
      const name = String(fn?.name ?? "").trim();
      if (!name) return null;
      return {
        id: String(call?.id ?? `call_${idx}_${crypto.randomUUID().slice(0, 8)}`),
        name,
        arguments: parseToolArgs(fn?.arguments),
      };
    })
    .filter((c): c is NormalizedToolCall => c !== null);

  return {
    text: String(result?.response ?? "").trim(),
    toolCalls,
  };
}

function toOpenAiMessages(messages: AgentTurnMessage[]): any[] {
  return messages.map((m) => {
    if (m.role === "assistant") {
      if (m.toolCalls && m.toolCalls.length > 0) {
        return {
          role: "assistant",
          content: m.content ?? null,
          tool_calls: m.toolCalls.map((c) => ({
            id: c.id,
            type: "function",
            function: {
              name: c.name,
              arguments: JSON.stringify(c.arguments),
            },
          })),
        };
      }
      return { role: "assistant", content: m.content ?? "" };
    }
    if (m.role === "tool") {
      return {
        role: "tool",
        tool_call_id: m.toolCallId,
        name: m.name,
        content: m.content,
      };
    }
    return { role: m.role, content: m.content };
  });
}

function toOpenAiTools(toolSchemas: ToolSchema[]) {
  return toolSchemas.map((t) => ({
    type: "function" as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));
}

function resolveExternalApiKey(env: AgentEnv, config: AgentConfig, provider: AgentProvider): string {
  const custom = config.apiKey?.trim();
  if (custom) return custom;
  if (provider === "gemini") return env.GEMINI_API_KEY?.trim() || "";
  if (provider === "openai") return env.OPENAI_API_KEY?.trim() || "";
  if (provider === "openrouter") return env.OPENROUTER_API_KEY?.trim() || "";
  return env.OPENAI_API_KEY?.trim() || "";
}

async function resolveSafeBaseUrl(rawUrl: string): Promise<string> {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  const check = await assertSafeOutboundUrlWithDns(trimmed);
  if (!check.ok) {
    throw new Error(check.error || "Invalid or unsafe provider gateway URL.");
  }
  return trimmed;
}

function parseJsonObjectForGemini(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return { result: parsed };
  } catch {
    return { result: raw };
  }
}

async function runGeminiCompletion(params: {
  env: AgentEnv;
  config: AgentConfig;
  model: string;
  messages: AgentTurnMessage[];
  tools: ToolSchema[];
  maxTokens: number;
}): Promise<ProviderTurnResult> {
  const apiKey = resolveExternalApiKey(params.env, params.config, "gemini");
  if (!apiKey) {
    throw new Error("Gemini API key is not configured. Add it in Settings -> AI Provider or GEMINI_API_KEY secret.");
  }
  const baseUrl = params.config.apiBaseUrl?.trim()
    ? await resolveSafeBaseUrl(params.config.apiBaseUrl)
    : PROVIDER_DEFAULTS.gemini.baseUrl!;

  const systemParts: Array<{ text: string }> = [];
  const contents: Array<{ role: "user" | "model"; parts: any[] }> = [];

  for (const m of params.messages) {
    if (m.role === "system") {
      if (m.content.trim()) systemParts.push({ text: m.content });
      continue;
    }
    if (m.role === "user") {
      contents.push({ role: "user", parts: [{ text: m.content }] });
      continue;
    }
    if (m.role === "assistant") {
      const parts: any[] = [];
      if (m.content && m.content.trim()) parts.push({ text: m.content });
      if (m.toolCalls?.length) {
        for (const call of m.toolCalls) {
          parts.push({ functionCall: { name: call.name, args: call.arguments } });
        }
      }
      if (parts.length > 0) contents.push({ role: "model", parts });
      continue;
    }
    // m.role === "tool"
    const fnPart = {
      functionResponse: {
        name: m.name,
        response: parseJsonObjectForGemini(m.content),
      },
    };
    const last = contents.at(-1);
    if (last && last.role === "user" && last.parts.some((p) => p.functionResponse)) {
      last.parts.push(fnPart);
    } else {
      contents.push({ role: "user", parts: [fnPart] });
    }
  }

  const body: Record<string, unknown> = {
    contents,
    generationConfig: { maxOutputTokens: params.maxTokens },
  };
  if (systemParts.length > 0) {
    body.systemInstruction = { parts: systemParts };
  }
  if (params.tools.length > 0) {
    body.tools = [
      {
        functionDeclarations: params.tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: {
            type: "object",
            properties: t.parameters.properties,
            ...(t.parameters.required?.length ? { required: t.parameters.required } : {}),
          },
        })),
      },
    ];
  }

  const modelId = params.model.replace(/^models\//, "");
  const endpoint = `${baseUrl}/models/${encodeURIComponent(modelId)}:generateContent`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify(body),
  });

  const payload = (await res.json().catch(() => null)) as any;
  if (!res.ok) {
    const errMsg = payload?.error?.message ?? `Gemini API failed (${res.status})`;
    throw new Error(errMsg);
  }

  const parts: any[] = payload?.candidates?.[0]?.content?.parts ?? [];
  const textParts: string[] = [];
  const toolCalls: NormalizedToolCall[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (typeof p?.text === "string" && p.text.trim()) {
      textParts.push(p.text.trim());
    }
    if (p?.functionCall?.name) {
      toolCalls.push({
        id: `gem_${i}_${crypto.randomUUID().slice(0, 8)}`,
        name: String(p.functionCall.name),
        arguments: parseToolArgs(p.functionCall.args),
      });
    }
  }

  return {
    text: textParts.join("\n").trim(),
    toolCalls,
  };
}

async function runOpenAiCompatCompletion(params: {
  env: AgentEnv;
  config: AgentConfig;
  provider: "openai" | "openrouter" | "custom_openai";
  model: string;
  messages: AgentTurnMessage[];
  tools: ToolSchema[];
  maxTokens: number;
}): Promise<ProviderTurnResult> {
  const rawBase = params.config.apiBaseUrl?.trim();
  const baseUrl = rawBase
    ? await resolveSafeBaseUrl(rawBase)
    : PROVIDER_DEFAULTS[params.provider].baseUrl;
  if (!baseUrl) {
    throw new Error("Custom OpenAI-compatible gateway URL is required.");
  }
  const apiKey = resolveExternalApiKey(params.env, params.config, params.provider);
  if (!apiKey && params.provider !== "custom_openai") {
    throw new Error(`API key is not configured for ${PROVIDER_DEFAULTS[params.provider].label}.`);
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;

  const body: Record<string, unknown> = {
    model: params.model,
    messages: toOpenAiMessages(params.messages),
    max_tokens: params.maxTokens,
  };
  if (params.tools.length > 0) {
    body.tools = toOpenAiTools(params.tools);
    body.tool_choice = "auto";
  }

  const endpoint = baseUrl.endsWith("/chat/completions") ? baseUrl : `${baseUrl}/chat/completions`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });

  const payload = (await res.json().catch(() => null)) as any;
  if (!res.ok) {
    const errMsg = payload?.error?.message ?? `Provider request failed (${res.status})`;
    throw new Error(errMsg);
  }
  return extractModelTurn(payload);
}

async function runCloudflareCompletion(params: {
  env: AgentEnv;
  config: AgentConfig;
  model: string;
  feature: "generator" | "classifier";
  messages: AgentTurnMessage[];
  tools: ToolSchema[];
  maxTokens: number;
}): Promise<ProviderTurnResult> {
  const body: Record<string, unknown> = {
    messages: toOpenAiMessages(params.messages),
    max_tokens: params.maxTokens,
  };
  if (params.tools.length > 0) {
    body.tools = toOpenAiTools(params.tools);
  }

  const runOptions = gatewayRunOptions(params.env, params.config.workspaceId, params.feature);

  let result: any;
  try {
    result = await params.env.AI.run(params.model as any, body, runOptions);
  } catch (err) {
    if (params.feature === "generator" && FALLBACK_GENERATOR !== params.model) {
      result = await params.env.AI.run(FALLBACK_GENERATOR as any, body, runOptions);
    } else {
      throw err;
    }
  }

  let parsed = extractModelTurn(result);
  if (
    params.feature === "generator" &&
    !parsed.text &&
    parsed.toolCalls.length === 0 &&
    FALLBACK_GENERATOR !== params.model
  ) {
    const fallbackResult = await params.env.AI.run(FALLBACK_GENERATOR as any, body, runOptions);
    parsed = extractModelTurn(fallbackResult);
  }
  return parsed;
}

export async function runProviderCompletion(params: {
  env: AgentEnv;
  config: AgentConfig;
  role: "generator" | "classifier";
  messages: AgentTurnMessage[];
  tools?: ToolSchema[];
  maxTokens: number;
}): Promise<ProviderTurnResult> {
  const provider = params.config.provider ?? "cloudflare";
  const model =
    params.role === "classifier"
      ? params.config.models.classifier || PROVIDER_DEFAULTS[provider].classifier
      : params.config.models.generator || PROVIDER_DEFAULTS[provider].generator;
  const tools = params.tools ?? [];

  if (provider === "gemini") {
    return runGeminiCompletion({
      env: params.env,
      config: params.config,
      model,
      messages: params.messages,
      tools,
      maxTokens: params.maxTokens,
    });
  }
  if (provider === "openai" || provider === "openrouter" || provider === "custom_openai") {
    return runOpenAiCompatCompletion({
      env: params.env,
      config: params.config,
      provider,
      model,
      messages: params.messages,
      tools,
      maxTokens: params.maxTokens,
    });
  }
  return runCloudflareCompletion({
    env: params.env,
    config: params.config,
    model,
    feature: params.role,
    messages: params.messages,
    tools,
    maxTokens: params.maxTokens,
  });
}

export async function testProviderConnection(
  env: AgentEnv,
  config: AgentConfig,
): Promise<{ ok: boolean; provider: AgentProvider; model: string; reply: string }> {
  const provider = config.provider ?? "cloudflare";
  const model = config.models.generator || PROVIDER_DEFAULTS[provider].generator;
  const res = await runProviderCompletion({
    env,
    config,
    role: "generator",
    messages: [
      { role: "system", content: "Reply with exactly: OK" },
      { role: "user", content: "Health check" },
    ],
    tools: [],
    maxTokens: 32,
  });
  return {
    ok: Boolean(res.text),
    provider,
    model,
    reply: res.text || "(empty response)",
  };
}
