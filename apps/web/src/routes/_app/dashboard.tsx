import { createFileRoute, useRouteContext } from "@tanstack/react-router"
import { DashboardOverview } from "@/features/dashboard/components/dashboard-overview"
import { requireRoutePermission, ROUTE_PERMISSIONS } from "@/lib/rbac"

export const Route = createFileRoute("/_app/dashboard")({
  staticData: { title: "Overview" },
  beforeLoad: requireRoutePermission(ROUTE_PERMISSIONS.dashboard),
  component: DashboardPage,
})

function DashboardPage() {
  const { workspaceId } = useRouteContext({ from: "/_app" })
  return <DashboardOverview workspaceId={workspaceId} />
}
