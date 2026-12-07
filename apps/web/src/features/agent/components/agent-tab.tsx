import { AgentConfigPanel } from "@/features/agent/components/agent-config-panel"
import { AgentTestPanel } from "@/features/agent/components/agent-test-panel"
import type { AgentSubView } from "@/components/automation-nav"

export function AgentSection({
  workspaceId,
}: {
  workspaceId: string
  /** Kept for route-search compatibility; the agent has a single setup view. */
  view: AgentSubView
}) {
  return (
    <div className="flex flex-col gap-6">
      <AgentConfigPanel workspaceId={workspaceId} />
      <AgentTestPanel workspaceId={workspaceId} />
    </div>
  )
}
