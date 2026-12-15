import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { Badge } from "@workspace/ui/components/badge"
import { Panel } from "@workspace/ui/components/panel"
import { Skeleton } from "@workspace/ui/components/skeleton"
import { Switch } from "@workspace/ui/components/switch"
import { ArrowUpRightIcon, Loader2Icon, PowerIcon } from "lucide-react"
import { toast } from "sonner"
import { getAgentConfig, updateAgentConfig } from "@/features/agent/hooks/use-agent"
import { getSessions } from "@/features/integrations/hooks/use-sessions"

/**
 * Workspace-wide master switch for the WhatsApp <-> AI/CRM connection.
 * Syncs with `agent_configs.enabled`: turning OFF cuts active WhatsApp sockets
 * and disables AI + keyword auto-replies; turning ON reconnects paired sessions
 * and sets `enabledAt` so only future incoming messages are answered.
 */
export function WhatsappConnectionCard({
  workspaceId,
  compact = false,
}: {
  workspaceId: string
  compact?: boolean
}) {
  const queryClient = useQueryClient()

  const configQuery = useQuery({
    queryKey: ["agent-config", workspaceId],
    queryFn: () => getAgentConfig({ data: { workspaceId } }),
    staleTime: 30_000,
  })

  const sessionsQuery = useQuery({
    queryKey: ["sessions", workspaceId],
    queryFn: () => getSessions({ data: { workspaceId } }),
    staleTime: 15_000,
  })

  const toggleMutation = useMutation({
    mutationFn: (enabled: boolean) =>
      updateAgentConfig({
        data: { workspaceId, enabled },
      }),
    onMutate: async (enabled) => {
      await queryClient.cancelQueries({ queryKey: ["agent-config", workspaceId] })
      const previous = queryClient.getQueryData(["agent-config", workspaceId])
      queryClient.setQueryData(["agent-config", workspaceId], (old: any) =>
        old ? { ...old, enabled } : old
      )
      return { previous }
    },
    onSuccess: (res: any, enabled) => {
      if (res?.config) {
        queryClient.setQueryData(["agent-config", workspaceId], res.config)
      }
      queryClient.invalidateQueries({ queryKey: ["agent-config", workspaceId] })
      queryClient.invalidateQueries({ queryKey: ["sessions", workspaceId] })
      toast.success(
        enabled
          ? "WhatsApp & AI connected — only future messages will be answered."
          : "WhatsApp & AI disconnected — sockets closed and replies paused."
      )
    },
    onError: (err, _enabled, context) => {
      if (context?.previous) {
        queryClient.setQueryData(["agent-config", workspaceId], context.previous)
      }
      toast.error(
        err instanceof Error ? err.message : "Couldn't update WhatsApp & AI connection."
      )
    },
  })

  if (configQuery.isLoading) {
    return (
      <Panel className="flex items-center justify-between gap-4 p-4 sm:p-5">
        <div className="flex flex-col gap-2">
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-3.5 w-80" />
        </div>
        <Skeleton className="h-6 w-10 rounded-full" />
      </Panel>
    )
  }

  const enabled = configQuery.data?.enabled ?? false
  const sessions = sessionsQuery.data ?? []
  const connectedCount = sessions.filter((s) => s.status === "connected").length
  const linkedCount = sessions.filter((s) => s.phoneNumber || s.connectedJid).length

  return (
    <Panel className="p-4 sm:p-5">
      <div className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-1.5 pr-2">
          <div className="flex flex-wrap items-center gap-2">
            <PowerIcon className="size-4 text-primary" />
            <h3 className="text-base font-semibold">WhatsApp &amp; AI Connection</h3>
            <Badge variant={enabled ? "default" : "outline"}>
              {enabled ? "Connected" : "Cut off"}
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            {enabled
              ? "WhatsApp sockets and AI/auto-replies are active for new incoming messages."
              : "Full cut-off: WhatsApp sockets are disconnected and AI/auto-replies will not answer anything. Turning ON reconnects paired numbers and ignores prior unread messages."}
          </p>
          {!compact && (
            <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              <span>
                {sessions.length === 0
                  ? "No WhatsApp numbers added yet."
                  : `${connectedCount} of ${sessions.length} session${sessions.length === 1 ? "" : "s"} connected${linkedCount > 0 ? ` (${linkedCount} linked)` : ""}`}
              </span>
              <Link
                to="/integrations"
                className="inline-flex items-center gap-0.5 font-medium text-primary hover:underline"
              >
                Manage numbers
                <ArrowUpRightIcon className="size-3" />
              </Link>
            </div>
          )}
        </div>

        <div className="flex shrink-0 flex-col items-end gap-1">
          <div className="flex items-center gap-2">
            {toggleMutation.isPending && (
              <Loader2Icon className="size-3.5 animate-spin text-muted-foreground" />
            )}
            <Switch
              checked={enabled}
              disabled={toggleMutation.isPending || configQuery.isError}
              onCheckedChange={(checked) => toggleMutation.mutate(checked)}
              aria-label="Toggle WhatsApp and AI connection"
            />
          </div>
          <span className="text-xs text-muted-foreground">
            {enabled ? "Active" : "Disconnected"}
          </span>
        </div>
      </div>
    </Panel>
  )
}
