import { createFileRoute, useRouteContext } from "@tanstack/react-router"
import { PipelineBoard } from "@/features/pipeline/components/pipeline-board"
import { requireRoutePermission, ROUTE_PERMISSIONS } from "@/lib/rbac"

export const Route = createFileRoute("/_app/pipeline")({
  staticData: { title: "Pipeline" },
  beforeLoad: requireRoutePermission(ROUTE_PERMISSIONS.pipeline),
  component: PipelinePage,
})

function PipelinePage() {
  const { workspaceId } = useRouteContext({ from: "/_app" })
  return <PipelineBoard workspaceId={workspaceId} />
}
