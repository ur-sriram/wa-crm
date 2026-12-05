import { useEffect, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import {
  formatMoney,
  ORDER_STATUS_LABELS,
  PAYMENT_STATUS_LABELS,
} from "@workspace/db"
import { Badge } from "@workspace/ui/components/badge"
import { Button } from "@workspace/ui/components/button"
import { Input } from "@workspace/ui/components/input"
import { Label } from "@workspace/ui/components/label"
import { Separator } from "@workspace/ui/components/separator"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet"
import { Textarea } from "@workspace/ui/components/textarea"
import { Loader2Icon, MapPinIcon, ShoppingBagIcon } from "lucide-react"
import { toast } from "sonner"
import { getCustomerDetail, upsertCustomerProfile } from "../hooks/use-customers"

export function CustomerDetailSheet({
  workspaceId,
  customerId,
  phoneNumber,
  open,
  onOpenChange,
}: {
  workspaceId: string
  customerId: string | null
  phoneNumber?: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const queryClient = useQueryClient()
  const detailQuery = useQuery({
    queryKey: ["customer-detail", workspaceId, customerId ?? phoneNumber],
    queryFn: () =>
      getCustomerDetail({
        data: {
          workspaceId,
          customerId: customerId ?? undefined,
          phoneNumber: phoneNumber ?? undefined,
        },
      }),
    enabled: open && (!!customerId || !!phoneNumber),
  })

  const customer = detailQuery.data?.customer ?? null
  const orderList = detailQuery.data?.orders ?? []

  const [name, setName] = useState("")
  const [phone, setPhone] = useState("")
  const [deliveryPhone, setDeliveryPhone] = useState("")
  const [address, setAddress] = useState("")
  const [city, setCity] = useState("")
  const [stateName, setStateName] = useState("")
  const [pincode, setPincode] = useState("")
  const [landmark, setLandmark] = useState("")
  const [preferencesText, setPreferencesText] = useState("")

  useEffect(() => {
    if (!open) return
    if (customer) {
      setName(customer.name ?? "")
      setPhone(customer.phoneNumber)
      setDeliveryPhone(customer.deliveryContactPhone ?? customer.phoneNumber)
      setAddress(customer.deliveryAddress ?? "")
      setCity(customer.city ?? "")
      setStateName(customer.state ?? "Tamil Nadu")
      setPincode(customer.pincode ?? "")
      setLandmark(customer.landmark ?? "")
      const prefLines = Object.entries(customer.preferences)
        .map(([k, v]) => `${k}: ${v}`)
        .join("\n")
      setPreferencesText(prefLines)
    } else {
      setName("")
      setPhone(phoneNumber ?? "")
      setDeliveryPhone(phoneNumber ?? "")
      setAddress("")
      setCity("")
      setStateName("Tamil Nadu")
      setPincode("")
      setLandmark("")
      setPreferencesText("")
    }
  }, [open, customer, phoneNumber])

  const saveMutation = useMutation({
    mutationFn: () => {
      const preferences: Record<string, string> = {}
      for (const line of preferencesText.split("\n")) {
        const idx = line.indexOf(":")
        if (idx > 0) {
          const k = line.slice(0, idx).trim()
          const v = line.slice(idx + 1).trim()
          if (k && v) preferences[k] = v
        }
      }
      return upsertCustomerProfile({
        data: {
          workspaceId,
          customerId: customer?.id,
          phoneNumber: phone.trim(),
          name: name.trim() || null,
          deliveryContactPhone: deliveryPhone.trim() || null,
          deliveryAddress: address.trim() || null,
          city: city.trim() || null,
          state: stateName.trim() || null,
          pincode: pincode.trim() || null,
          landmark: landmark.trim() || null,
          preferences,
        },
      })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["customers", workspaceId] })
      queryClient.invalidateQueries({
        queryKey: ["customer-detail", workspaceId, customerId ?? phoneNumber],
      })
      toast.success("Customer profile saved")
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Failed to save customer"),
  })

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{customer?.name ?? customer?.phoneNumber ?? "Customer Profile"}</SheetTitle>
          <SheetDescription>
            {customer
              ? `Registered ${new Date(customer.createdAt * 1000).toLocaleDateString()} · ${customer.totalOrders} order${customer.totalOrders === 1 ? "" : "s"} · Total Spend ${formatMoney(customer.totalSpendCents)}`
              : "Create or update CRM customer delivery details."}
          </SheetDescription>
        </SheetHeader>

        {detailQuery.isLoading ? (
          <div className="flex items-center justify-center py-12 text-muted-foreground">
            <Loader2Icon className="size-5 animate-spin" />
          </div>
        ) : (
          <div className="flex flex-col gap-5 px-6 py-4">
            <form
              onSubmit={(e) => {
                e.preventDefault()
                saveMutation.mutate()
              }}
              className="flex flex-col gap-3"
            >
              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="cust-name">Customer Name</Label>
                  <Input
                    id="cust-name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Full name"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="cust-phone">WhatsApp Number</Label>
                  <Input
                    id="cust-phone"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    disabled={!!customer}
                    required
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="cust-del-phone">Delivery Contact Phone</Label>
                <Input
                  id="cust-del-phone"
                  value={deliveryPhone}
                  onChange={(e) => setDeliveryPhone(e.target.value)}
                  placeholder="Alternate or same mobile number"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="cust-address" className="flex items-center gap-1">
                  <MapPinIcon className="size-3.5" /> Delivery Address
                </Label>
                <Textarea
                  id="cust-address"
                  rows={2}
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="Door no, street, locality..."
                />
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="cust-city">City</Label>
                  <Input
                    id="cust-city"
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    placeholder="Coimbatore"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="cust-state">State</Label>
                  <Input
                    id="cust-state"
                    value={stateName}
                    onChange={(e) => setStateName(e.target.value)}
                    placeholder="Tamil Nadu"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="cust-pin">Pincode</Label>
                  <Input
                    id="cust-pin"
                    value={pincode}
                    onChange={(e) => setPincode(e.target.value)}
                    placeholder="641012"
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="cust-landmark">Landmark</Label>
                <Input
                  id="cust-landmark"
                  value={landmark}
                  onChange={(e) => setLandmark(e.target.value)}
                  placeholder="Optional landmark"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="cust-prefs">Preferences (key: value per line)</Label>
                <Textarea
                  id="cust-prefs"
                  rows={2}
                  value={preferencesText}
                  onChange={(e) => setPreferencesText(e.target.value)}
                  placeholder={"preferred_brand: Cello\nlanguage: Tamil"}
                />
              </div>

              <div className="flex justify-end pt-1">
                <Button type="submit" size="sm" disabled={saveMutation.isPending}>
                  {saveMutation.isPending && <Loader2Icon className="me-1.5 size-3.5 animate-spin" />}
                  Save Customer Profile
                </Button>
              </div>
            </form>

            <Separator />

            <div className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between">
                <h4 className="flex items-center gap-1.5 text-sm font-semibold">
                  <ShoppingBagIcon className="size-4" /> Order History ({orderList.length})
                </h4>
              </div>
              {orderList.length === 0 ? (
                <p className="text-xs text-muted-foreground">No orders placed by this customer yet.</p>
              ) : (
                <div className="flex flex-col gap-2">
                  {orderList.map((ord) => (
                    <Link
                      key={ord.id}
                      to="/orders"
                      search={{ orderId: ord.id }}
                      onClick={() => onOpenChange(false)}
                      className="flex items-center justify-between rounded-xl border border-border px-3 py-2 text-sm transition-colors hover:bg-muted/40"
                    >
                      <div className="flex flex-col">
                        <span className="font-mono text-xs font-medium">{ord.orderNumber}</span>
                        <span className="text-xs text-muted-foreground">
                          {new Date(ord.createdAt * 1000).toLocaleDateString()}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge variant="outline" className="text-[11px]">
                          {(ORDER_STATUS_LABELS as Record<string, string>)[ord.status] ?? ord.status}
                        </Badge>
                        <Badge variant="secondary" className="text-[11px]">
                          {(PAYMENT_STATUS_LABELS as Record<string, string>)[ord.paymentStatus] ?? ord.paymentStatus}
                        </Badge>
                        <span className="font-semibold tabular-nums">
                          {formatMoney(ord.totalCents, ord.currency)}
                        </span>
                      </div>
                    </Link>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  )
}
