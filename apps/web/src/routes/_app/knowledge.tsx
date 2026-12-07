import { createFileRoute, useRouteContext } from "@tanstack/react-router"
import { requireRoutePermission, ROUTE_PERMISSIONS } from "@/lib/rbac"
import { KnowledgeManager } from "@/features/knowledge/components/knowledge-manager"

export const Route = createFileRoute("/_app/knowledge")({
  staticData: { title: "Knowledge Base" },
  beforeLoad: requireRoutePermission(ROUTE_PERMISSIONS.knowledge),
  component: KnowledgePage,
})

function KnowledgePage() {
  const { workspaceId } = useRouteContext({ from: "/_app" })
  return <KnowledgeManager workspaceId={workspaceId} />
}
