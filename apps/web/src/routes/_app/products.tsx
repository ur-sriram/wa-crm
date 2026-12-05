import { createFileRoute, useRouteContext } from "@tanstack/react-router"
import { ProductsTable } from "@/features/products/components/products-table"

export const Route = createFileRoute("/_app/products")({
  staticData: { title: "Products" },
  component: ProductsPage,
})

function ProductsPage() {
  const { workspaceId } = useRouteContext({ from: "/_app" })
  return <ProductsTable workspaceId={workspaceId} />
}
