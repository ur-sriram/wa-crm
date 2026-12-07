import { createFileRoute, useRouteContext } from "@tanstack/react-router"
import { requireRoutePermission, ROUTE_PERMISSIONS } from "@/lib/rbac"
import { ProductsTable } from "@/features/products/components/products-table"

export const Route = createFileRoute("/_app/products")({
  staticData: { title: "Products" },
  beforeLoad: requireRoutePermission(ROUTE_PERMISSIONS.products),
  component: ProductsPage,
})

function ProductsPage() {
  const { workspaceId } = useRouteContext({ from: "/_app" })
  return <ProductsTable workspaceId={workspaceId} />
}
