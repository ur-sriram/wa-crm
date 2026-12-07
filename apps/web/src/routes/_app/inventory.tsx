import { createFileRoute, useRouteContext } from "@tanstack/react-router"
import { requireRoutePermission, ROUTE_PERMISSIONS } from "@/lib/rbac"
import { InventoryTable } from "@/features/inventory/components/inventory-table"

export const Route = createFileRoute("/_app/inventory")({
  staticData: { title: "Inventory" },
  beforeLoad: requireRoutePermission(ROUTE_PERMISSIONS.inventory),
  component: InventoryPage,
})

function InventoryPage() {
  const { workspaceId } = useRouteContext({ from: "/_app" })
  return <InventoryTable workspaceId={workspaceId} />
}
