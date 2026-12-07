import { useEffect, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Badge } from "@workspace/ui/components/badge"
import { Button } from "@workspace/ui/components/button"
import { Input } from "@workspace/ui/components/input"
import { Label } from "@workspace/ui/components/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select"
import { Separator } from "@workspace/ui/components/separator"
import { CheckCircle2Icon, CpuIcon, Loader2Icon, SaveIcon, ShieldAlertIcon, Trash2Icon, ZapIcon } from "lucide-react"
import { toast } from "sonner"
import {
  getAgentConfig,
  testAgentProvider,
  updateAgentConfig,
} from "@/features/agent/hooks/use-agent"
import type { AgentProvider } from "@/features/agent/hooks/use-agent"

const PROVIDER_META: Record<
  AgentProvider,
  {
    label: string
    description: string
    defaultGenerator: string
    defaultClassifier: string
    generatorPresets: string[]
    classifierPresets: string[]
    envHint: string
    defaultBaseUrl?: string
  }
> = {
  cloudflare: {
    label: "Cloudflare Workers AI (AI Gateway)",
    description: "Built-in Cloudflare edge inference via AI Gateway with Gemma 4 / Llama 3.3.",
    defaultGenerator: "@cf/google/gemma-4-26b-a4b-it",
    defaultClassifier: "@cf/meta/llama-3.2-3b-instruct",
    generatorPresets: [
      "@cf/google/gemma-4-26b-a4b-it",
      "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      "@cf/qwen/qwen2.5-72b-instruct",
      "@cf/meta/llama-3.1-8b-instruct-fast",
    ],
    classifierPresets: [
      "@cf/meta/llama-3.2-3b-instruct",
      "@cf/meta/llama-3.1-8b-instruct-fast",
    ],
    envHint: "Uses Worker AI binding directly (no API key required).",
  },
  gemini: {
    label: "Google Gemini",
    description: "Google Gemini REST API with native function calling (Gemini 2.5 Flash / Pro).",
    defaultGenerator: "gemini-2.5-flash",
    defaultClassifier: "gemini-2.5-flash",
    generatorPresets: ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"],
    classifierPresets: ["gemini-2.5-flash", "gemini-2.0-flash"],
    envHint: "Enter a Gemini API key below or set GEMINI_API_KEY in Worker secrets.",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
  },
  openai: {
    label: "OpenAI",
    description: "OpenAI Chat Completions API (GPT-4o / GPT-4.1 series).",
    defaultGenerator: "gpt-4o-mini",
    defaultClassifier: "gpt-4o-mini",
    generatorPresets: ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini", "gpt-4.1"],
    classifierPresets: ["gpt-4o-mini", "gpt-4.1-nano"],
    envHint: "Enter an OpenAI API key below or set OPENAI_API_KEY in Worker secrets.",
    defaultBaseUrl: "https://api.openai.com/v1",
  },
  openrouter: {
    label: "OpenRouter",
    description: "Unified OpenRouter gateway for Gemini, Claude, GPT, Llama, and Qwen models.",
    defaultGenerator: "google/gemini-2.5-flash",
    defaultClassifier: "meta-llama/llama-3.2-3b-instruct",
    generatorPresets: [
      "google/gemini-2.5-flash",
      "anthropic/claude-3.5-sonnet",
      "openai/gpt-4o-mini",
      "meta-llama/llama-3.3-70b-instruct",
    ],
    classifierPresets: ["meta-llama/llama-3.2-3b-instruct", "openai/gpt-4o-mini"],
    envHint: "Enter an OpenRouter API key below or set OPENROUTER_API_KEY in Worker secrets.",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
  },
  custom_openai: {
    label: "Custom OpenAI-Compatible Gateway",
    description: "Any OpenAI-compatible /chat/completions endpoint (Cloudflare AI Gateway Universal, Groq, vLLM).",
    defaultGenerator: "gpt-4o-mini",
    defaultClassifier: "gpt-4o-mini",
    generatorPresets: ["gpt-4o-mini", "llama-3.3-70b-versatile"],
    classifierPresets: ["gpt-4o-mini", "llama-3.1-8b-instant"],
    envHint: "Provide your gateway base URL and optional bearer API key.",
  },
}

export function AiProviderSettingsPanel({ workspaceId }: { workspaceId: string }) {
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: ["agent-config", workspaceId],
    queryFn: () => getAgentConfig({ data: { workspaceId } }),
  })

  const [provider, setProvider] = useState<AgentProvider>("cloudflare")
  const [generatorModel, setGeneratorModel] = useState(PROVIDER_META.cloudflare.defaultGenerator)
  const [classifierModel, setClassifierModel] = useState(PROVIDER_META.cloudflare.defaultClassifier)
  const [apiBaseUrl, setApiBaseUrl] = useState("")
  const [apiKeyInput, setApiKeyInput] = useState("")
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    const cfg = query.data
    if (!cfg || loaded) return
    setLoaded(true)
    setProvider(cfg.provider)
    setGeneratorModel(cfg.models.generator)
    setClassifierModel(cfg.models.classifier)
    setApiBaseUrl(cfg.apiBaseUrl ?? "")
  }, [query.data, loaded])

  function handleProviderChange(next: AgentProvider) {
    setProvider(next)
    const meta = PROVIDER_META[next]
    setGeneratorModel(meta.defaultGenerator)
    setClassifierModel(meta.defaultClassifier)
    setApiBaseUrl("")
  }

  const saveMutation = useMutation({
    mutationFn: (opts?: { clearApiKey?: boolean }) =>
      updateAgentConfig({
        data: {
          workspaceId,
          provider,
          generatorModel: generatorModel.trim() || PROVIDER_META[provider].defaultGenerator,
          classifierModel: classifierModel.trim() || PROVIDER_META[provider].defaultClassifier,
          apiBaseUrl: apiBaseUrl.trim() || null,
          ...(opts?.clearApiKey
            ? { clearApiKey: true }
            : apiKeyInput.trim()
              ? { apiKey: apiKeyInput.trim() }
              : {}),
        },
      }),
    onSuccess: (_res, opts) => {
      if (opts?.clearApiKey) {
        toast.success("Saved API key cleared")
      } else {
        setApiKeyInput("")
        toast.success("AI provider settings saved")
      }
      queryClient.invalidateQueries({ queryKey: ["agent-config", workspaceId] })
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Failed to save AI provider settings"),
  })

  const testMutation = useMutation({
    mutationFn: () =>
      testAgentProvider({
        data: {
          workspaceId,
          provider,
          apiBaseUrl: apiBaseUrl.trim() || null,
          apiKey: apiKeyInput.trim() || null,
          generatorModel: generatorModel.trim() || PROVIDER_META[provider].defaultGenerator,
          classifierModel: classifierModel.trim() || PROVIDER_META[provider].defaultClassifier,
        },
      }),
    onSuccess: (res) => {
      if (res.ok) {
        toast.success(`Connected to ${PROVIDER_META[res.provider].label} (${res.model})`)
      } else {
        toast.error(`Provider returned empty reply (${res.model})`)
      }
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Provider test failed"),
  })

  if (query.isLoading) {
    return (
      <div className="flex items-center justify-center py-12 text-muted-foreground">
        <Loader2Icon className="size-5 animate-spin" />
      </div>
    )
  }

  if (query.isError) {
    return (
      <div className="rounded-2xl border border-destructive/40 bg-destructive/5 p-6 text-sm text-destructive">
        Failed to load AI provider settings.
      </div>
    )
  }

  const meta = PROVIDER_META[provider]
  const cfg = query.data

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        saveMutation.mutate(undefined)
      }}
      className="flex flex-col gap-6 rounded-2xl border border-border bg-card p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <CpuIcon className="size-5" /> AI Provider &amp; LLM Gateway
          </h2>
          <p className="text-sm text-muted-foreground">
            Switch between Cloudflare Workers AI, Google Gemini, OpenAI, OpenRouter, or a custom
            OpenAI-compatible gateway for the WhatsApp AI sales agent.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={testMutation.isPending}
            onClick={() => testMutation.mutate()}
          >
            {testMutation.isPending ? (
              <Loader2Icon className="me-1.5 size-4 animate-spin" />
            ) : (
              <ZapIcon className="me-1.5 size-4" />
            )}
            Test Connection
          </Button>
          <Button type="submit" disabled={saveMutation.isPending}>
            {saveMutation.isPending ? (
              <Loader2Icon className="me-1.5 size-4 animate-spin" />
            ) : (
              <SaveIcon className="me-1.5 size-4" />
            )}
            Save AI Provider
          </Button>
        </div>
      </div>

      <Separator />

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="flex flex-col gap-1.5 md:col-span-2">
          <Label>LLM Provider / Gateway</Label>
          <Select value={provider} onValueChange={(v) => handleProviderChange(v ?? "cloudflare")}>
            <SelectTrigger>
              <SelectValue>{meta.label}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(PROVIDER_META) as AgentProvider[]).map((key) => (
                <SelectItem key={key} value={key}>
                  {PROVIDER_META[key].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">{meta.description}</p>
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ai-generator-model">Generator Model (Chat + Tool Calling)</Label>
          <Input
            id="ai-generator-model"
            list="ai-generator-presets"
            value={generatorModel}
            onChange={(e) => setGeneratorModel(e.target.value)}
            placeholder={meta.defaultGenerator}
            required
          />
          <datalist id="ai-generator-presets">
            {meta.generatorPresets.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
          <div className="flex flex-wrap gap-1 pt-0.5">
            {meta.generatorPresets.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setGeneratorModel(preset)}
                className="rounded-md border border-border bg-muted/40 px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-muted"
              >
                {preset}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ai-classifier-model">Intent Classifier Model</Label>
          <Input
            id="ai-classifier-model"
            list="ai-classifier-presets"
            value={classifierModel}
            onChange={(e) => setClassifierModel(e.target.value)}
            placeholder={meta.defaultClassifier}
            required
          />
          <datalist id="ai-classifier-presets">
            {meta.classifierPresets.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
          <div className="flex flex-wrap gap-1 pt-0.5">
            {meta.classifierPresets.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setClassifierModel(preset)}
                className="rounded-md border border-border bg-muted/40 px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-muted"
              >
                {preset}
              </button>
            ))}
          </div>
        </div>
      </div>

      {provider !== "cloudflare" && (
        <>
          <Separator />
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="ai-api-key">API Key (Write-Only)</Label>
                {cfg?.hasApiKey && (
                  <Badge variant="secondary" className="font-mono text-[11px]">
                    Saved: {cfg.apiKeyMask ?? "••••"}
                  </Badge>
                )}
              </div>
              <div className="flex gap-2">
                <Input
                  id="ai-api-key"
                  type="password"
                  autoComplete="off"
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  placeholder={cfg?.hasApiKey ? "Enter new key to replace saved key…" : "Paste provider API key…"}
                />
                {cfg?.hasApiKey && (
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    title="Clear saved API key"
                    disabled={saveMutation.isPending}
                    onClick={() => saveMutation.mutate({ clearApiKey: true })}
                  >
                    <Trash2Icon className="size-4" />
                  </Button>
                )}
              </div>
              <p className="text-xs text-muted-foreground">{meta.envHint}</p>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ai-base-url">
                Gateway / Base URL {provider === "custom_openai" ? "(Required)" : "(Optional Override)"}
              </Label>
              <Input
                id="ai-base-url"
                value={apiBaseUrl}
                onChange={(e) => setApiBaseUrl(e.target.value)}
                placeholder={meta.defaultBaseUrl ?? "https://api.groq.com/openai/v1"}
                required={provider === "custom_openai"}
              />
              <p className="text-xs text-muted-foreground">
                Leave blank for {meta.label}&rsquo;s official API endpoint, or paste a Cloudflare AI Gateway URL.
              </p>
            </div>
          </div>
        </>
      )}

      {testMutation.data && (
        <div className="flex items-start gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3 text-xs">
          <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-emerald-600" />
          <div>
            <span className="font-semibold">
              {PROVIDER_META[testMutation.data.provider].label} ({testMutation.data.model}):
            </span>{" "}
            {testMutation.data.reply}
          </div>
        </div>
      )}

      <div className="flex items-start gap-2 rounded-xl border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
        <ShieldAlertIcon className="mt-0.5 size-4 shrink-0" />
        <div>
          API keys saved here are stored server-side only and never sent back to browser clients.
          Outbound gateway URLs are SSRF-validated before any request is dispatched.
        </div>
      </div>
    </form>
  )
}
