import { createFileRoute, useRouteContext } from "@tanstack/react-router"
import { KnowledgeManager } from "@/features/knowledge/components/knowledge-manager"

export const Route = createFileRoute("/_app/knowledge")({
  staticData: { title: "Knowledge Base" },
  component: KnowledgePage,
})

function KnowledgePage() {
  const { workspaceId } = useRouteContext({ from: "/_app" })
  return <KnowledgeManager workspaceId={workspaceId} />
}
