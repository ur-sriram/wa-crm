import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { formatMoney } from "@workspace/db"
import { Badge } from "@workspace/ui/components/badge"
import { Button } from "@workspace/ui/components/button"
import { MapPinIcon, ShoppingBagIcon } from "lucide-react"
import { getCustomerDetail } from "../hooks/use-customers"
import { CustomerDetailSheet } from "./customer-detail-sheet"

export function InboxCustomerCard({
  workspaceId,
  phoneNumber,
}: {
  workspaceId: string
  phoneNumber: string | null | undefined
}) {
  const [sheetOpen, setSheetOpen] = useState(false)
  const cleanPhone = phoneNumber?.replace(/@s\.whatsapp\.net$/i, "") ?? null

  const query = useQuery({
    queryKey: ["customer-detail", workspaceId, cleanPhone],
    queryFn: () => getCustomerDetail({ data: { workspaceId, phoneNumber: cleanPhone! } }),
    enabled: !!cleanPhone,
  })

  if (!cleanPhone) return null

  const customer = query.data?.customer ?? null
  const recentOrders = query.data?.orders ?? []

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border bg-muted/25 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-xs font-semibold">
          <ShoppingBagIcon className="size-3.5 text-muted-foreground" />
          Customer CRM &amp; Orders
        </span>
        <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => setSheetOpen(true)}>
          {customer ? "Edit CRM" : "Add CRM"}
        </Button>
      </div>

      {customer ? (
        <div className="flex flex-col gap-1.5 text-xs">
          <div className="flex items-center justify-between text-muted-foreground">
            <span>{customer.totalOrders} order{customer.totalOrders === 1 ? "" : "s"}</span>
            <span className="font-medium text-foreground tabular-nums">
              {formatMoney(customer.totalSpendCents)}
            </span>
          </div>
          {customer.deliveryAddress ? (
            <div className="flex items-start gap-1 text-muted-foreground">
              <MapPinIcon className="mt-0.5 size-3 shrink-0" />
              <span className="line-clamp-2">
                {[customer.deliveryAddress, customer.city, customer.state, customer.pincode]
                  .filter(Boolean)
                  .join(", ")}
              </span>
            </div>
          ) : (
            <Badge variant="outline" className="w-fit text-[10px] text-amber-600">
              Delivery address missing
            </Badge>
          )}
          {recentOrders.slice(0, 2).map((ord) => (
            <div
              key={ord.id}
              className="flex items-center justify-between rounded-md bg-background/80 px-2 py-1 text-[11px]"
            >
              <span className="font-mono">{ord.orderNumber}</span>
              <span className="capitalize text-muted-foreground">{ord.status.replace(/_/g, " ")}</span>
              <span className="font-medium tabular-nums">{formatMoney(ord.totalCents, ord.currency)}</span>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {query.isLoading
            ? "Loading customer profile…"
            : "No CRM commerce profile yet. Auto-created during chat checkout."}
        </p>
      )}

      <CustomerDetailSheet
        workspaceId={workspaceId}
        customerId={customer?.id ?? null}
        phoneNumber={cleanPhone}
        open={sheetOpen}
        onOpenChange={setSheetOpen}
      />
    </div>
  )
}
