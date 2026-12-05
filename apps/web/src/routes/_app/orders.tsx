import { createFileRoute, useRouteContext } from "@tanstack/react-router"
import { OrdersTable } from "@/features/orders/components/orders-table"

export const Route = createFileRoute("/_app/orders")({
  staticData: { title: "Orders" },
  validateSearch: (search: Record<string, unknown>): { orderId?: string } => ({
    orderId: typeof search.orderId === "string" && search.orderId ? search.orderId : undefined,
  }),
  component: OrdersPage,
})

function OrdersPage() {
  const { workspaceId } = useRouteContext({ from: "/_app" })
  const { orderId } = Route.useSearch()
  return <OrdersTable workspaceId={workspaceId} initialOrderId={orderId} />
}
