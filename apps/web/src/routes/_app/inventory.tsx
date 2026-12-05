import { createFileRoute, useRouteContext } from "@tanstack/react-router"
import { InventoryTable } from "@/features/inventory/components/inventory-table"

export const Route = createFileRoute("/_app/inventory")({
  staticData: { title: "Inventory" },
  component: InventoryPage,
})

function InventoryPage() {
  const { workspaceId } = useRouteContext({ from: "/_app" })
  return <InventoryTable workspaceId={workspaceId} />
}
