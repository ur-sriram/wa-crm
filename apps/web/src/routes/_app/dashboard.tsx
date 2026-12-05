import { createFileRoute, useRouteContext } from "@tanstack/react-router"
import { DashboardOverview } from "@/features/dashboard/components/dashboard-overview"

export const Route = createFileRoute("/_app/dashboard")({
  staticData: { title: "Overview" },
  component: DashboardPage,
})

function DashboardPage() {
  const { workspaceId } = useRouteContext({ from: "/_app" })
  return <DashboardOverview workspaceId={workspaceId} />
}
