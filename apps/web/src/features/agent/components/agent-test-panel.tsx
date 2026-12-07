import { useState } from "react"
import { useQuery, useMutation } from "@tanstack/react-query"
import { Button } from "@workspace/ui/components/button"
import { Input } from "@workspace/ui/components/input"
import { Panel } from "@workspace/ui/components/panel"
import { Badge } from "@workspace/ui/components/badge"
import { Loader2Icon, RotateCcwIcon, SendIcon, SparklesIcon } from "lucide-react"
import {
  getAgentConfig,
  testAgentReply,
} from "@/features/agent/hooks/use-agent"
import type { AgentReplyResult } from "@/features/agent/hooks/use-agent"

const SAMPLE_PROMPTS = [
  "do u have hotbox",
  "where is the shop",
  "catalogue",
  "PLS-0543",
  "confirm order",
  "I already paid UTR 999888",
]

interface SimulatedTurn {
  id: string
  user: string
  reply: AgentReplyResult
}

export function AgentTestPanel({ workspaceId }: { workspaceId: string }) {
  const configQuery = useQuery({
    queryKey: ["agent-config", workspaceId],
    queryFn: () => getAgentConfig({ data: { workspaceId } }),
    staleTime: 30_000,
  })

  const [message, setMessage] = useState("")
  const [simConvId, setSimConvId] = useState(() => `sim_${crypto.randomUUID().slice(0, 8)}`)
  const [history, setHistory] = useState<SimulatedTurn[]>([])

  const testMutation = useMutation({
    mutationFn: async (msg: string) => {
      const reply = await testAgentReply({
        data: { workspaceId, message: msg, conversationId: simConvId },
      })
      return { user: msg, reply }
    },
    onSuccess: (turn) => {
      setHistory((prev) => [...prev, { id: crypto.randomUUID(), ...turn }])
      setMessage("")
    },
  })

  const enabled = configQuery.data?.enabled ?? false
  const canRun = enabled && message.trim().length > 0 && !testMutation.isPending

  function run(overrideMsg?: string) {
    const target = (overrideMsg ?? message).trim()
    if (!enabled || !target || testMutation.isPending) return
    testMutation.mutate(target)
  }

  function resetConversation() {
    setHistory([])
    setSimConvId(`sim_${crypto.randomUUID().slice(0, 8)}`)
  }

  return (
    <Panel className="p-4 sm:p-5">
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <SparklesIcon className="size-4 text-primary" />
              <h2 className="text-lg font-semibold">Conversation Simulator</h2>
              {configQuery.data && (
                <Badge variant="outline" className="font-mono text-[11px]">
                  {configQuery.data.provider} · {configQuery.data.models.generator}
                </Badge>
              )}
            </div>
            <p className="text-sm text-muted-foreground">
              Test multi-turn customer conversations through the live pipeline — intent gate,
              knowledge base, product search, cart, Stripe QR, and tool grounding.
            </p>
          </div>
          {history.length > 0 && (
            <Button type="button" variant="ghost" size="sm" onClick={resetConversation}>
              <RotateCcwIcon className="me-1.5 size-3.5" />
              New chat
            </Button>
          )}
        </div>

        <div className="flex flex-wrap gap-1.5">
          {SAMPLE_PROMPTS.map((sample) => (
            <button
              key={sample}
              type="button"
              disabled={!enabled || testMutation.isPending}
              onClick={() => run(sample)}
              className="rounded-full border border-border bg-muted/40 px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted disabled:opacity-50"
            >
              {sample}
            </button>
          ))}
        </div>

        <div className="flex gap-2">
          <Input
            placeholder='e.g. "do u have hotbox" or "where is the shop"'
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") run()
            }}
          />
          <Button onClick={() => run()} disabled={!canRun}>
            {testMutation.isPending ? (
              <Loader2Icon className="animate-spin" />
            ) : (
              <SendIcon />
            )}
            Send
          </Button>
        </div>

        {!enabled && (
          <p className="text-xs text-muted-foreground">
            The agent is off — turn it on in the panel above to test it.
          </p>
        )}

        {history.length > 0 && (
          <div className="flex max-h-96 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-muted/20 p-3">
            {history.map((turn) => (
              <div key={turn.id} className="flex flex-col gap-2">
                <div className="self-end rounded-xl bg-primary px-3 py-1.5 text-sm text-primary-foreground">
                  {turn.user}
                </div>
                <ReplyResult result={turn.reply} />
              </div>
            ))}
          </div>
        )}

        {testMutation.isError && (
          <p className="text-sm text-destructive">
            {testMutation.error.message}
          </p>
        )}
      </div>
    </Panel>
  )
}

function ReplyResult({ result }: { result: AgentReplyResult }) {
  /* eslint-disable @typescript-eslint/no-unnecessary-condition */
  return (
    <div className="flex flex-col gap-2 self-start rounded-xl border border-border bg-card p-3">
      <div className="flex flex-wrap items-center gap-1.5">
        {result.cached && <Badge variant="outline">Cached</Badge>}
        {result.blocked && (
          <Badge variant="secondary">Refused — {result.blockReason}</Badge>
        )}
        {result.usedTools?.length > 0 && (
          <Badge variant="outline">
            Tools: {result.usedTools.join(", ")}
          </Badge>
        )}
        {result.usedContext?.length > 0 && (
          <Badge variant="outline">
            {result.usedContext.length} source
            {result.usedContext.length === 1 ? "" : "s"}
          </Badge>
        )}
        {result.mediaAttachments?.length ? (
          <Badge variant="secondary">
            {result.mediaAttachments.length} attachment(s)
          </Badge>
        ) : null}
        {!result.blocked && !result.usedTools?.length && !result.usedContext?.length && (
          <Badge variant="outline">Prompt only</Badge>
        )}
      </div>
      {/* eslint-enable @typescript-eslint/no-unnecessary-condition */}
      <p className="whitespace-pre-wrap text-sm">{result.text || "(no reply)"}</p>
    </div>
  )
}
