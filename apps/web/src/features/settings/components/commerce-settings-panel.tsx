import { useEffect, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Button } from "@workspace/ui/components/button"
import { Checkbox } from "@workspace/ui/components/checkbox"
import { Input } from "@workspace/ui/components/input"
import { Label } from "@workspace/ui/components/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select"
import { Separator } from "@workspace/ui/components/separator"
import { Textarea } from "@workspace/ui/components/textarea"
import { FileTextIcon, FolderOpenIcon, Loader2Icon, ShieldAlertIcon, StoreIcon, XIcon } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@workspace/ui/components/badge"
import { MediaPickerDialog } from "@/features/media/components/media-picker-dialog"
import { UploadAssetButton } from "@/features/media/components/upload-asset-button"
import { createMediaAsset } from "@/features/media/hooks/use-media-assets"
import {
  getCommerceSettingsFn,
  updateCommerceSettingsFn,
} from "../hooks/use-commerce-settings"

const AUTO_CANCEL_OPTIONS = [
  { id: "pending_confirmation", label: "Pending Confirmation" },
  { id: "awaiting_payment", label: "Awaiting Payment" },
  { id: "payment_pending", label: "Payment Pending" },
  { id: "paid", label: "Paid (Before Packing)" },
  { id: "processing", label: "Processing" },
] as const

export function CommerceSettingsPanel({ workspaceId }: { workspaceId: string }) {
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: ["commerce-settings", workspaceId],
    queryFn: () => getCommerceSettingsFn({ data: { workspaceId } }),
  })

  const [storeName, setStoreName] = useState("PLS Super Bazar")
  const [storeAddress, setStoreAddress] = useState("")
  const [supportPhone, setSupportPhone] = useState("")
  const [supportEmail, setSupportEmail] = useState("")
  const [storeWebsite, setStoreWebsite] = useState("")
  const [skuPrefix, setSkuPrefix] = useState("PLS")
  const [orderPrefix, setOrderPrefix] = useState("PLS-ORD")
  const [currency, setCurrency] = useState("INR")
  const [countryCode, setCountryCode] = useState("91")
  const [taxRatePct, setTaxRatePct] = useState("0")
  const [deliveryFeeInr, setDeliveryFeeInr] = useState("0")
  const [freeThresholdInr, setFreeThresholdInr] = useState("999")
  const [freeStatesText, setFreeStatesText] = useState("Tamil Nadu")
  const [catalogueMediaKey, setCatalogueMediaKey] = useState("")
  const [catalogueTextIntro, setCatalogueTextIntro] = useState("")
  const [reservationTtl, setReservationTtl] = useState("30")
  const [autoCancelStages, setAutoCancelStages] = useState<string[]>([
    "pending_confirmation",
    "awaiting_payment",
    "payment_pending",
    "paid",
    "processing",
  ])
  const [shoppingMode, setShoppingMode] = useState<"hybrid" | "conversational" | "catalogue">(
    "hybrid"
  )
  const [upiEnabled, setUpiEnabled] = useState(true)
  const [stripeEnv, setStripeEnv] = useState<"test" | "live">("test")
  const [delhiveryEnabled, setDelhiveryEnabled] = useState(true)
  const [delhiveryMode, setDelhiveryMode] = useState<"test" | "live">("test")
  const [delhiveryPickupLocation, setDelhiveryPickupLocation] = useState("")
  const [defaultWaSessionId, setDefaultWaSessionId] = useState("")
  const [pickerOpen, setPickerOpen] = useState(false)

  useEffect(() => {
    const s = query.data?.settings
    if (!s) return
    setStoreName(s.storeName)
    setStoreAddress(s.storeAddress)
    setSupportPhone(s.supportPhone)
    setSupportEmail(s.supportEmail)
    setStoreWebsite(s.storeWebsite)
    setSkuPrefix(s.skuPrefix)
    setOrderPrefix(s.orderPrefix)
    setCurrency(s.currency)
    setCountryCode(s.countryCode)
    setTaxRatePct(String((s.taxRateBps / 100).toFixed(2)).replace(/\.00$/, ""))
    setDeliveryFeeInr(String((s.deliveryFeeCents / 100).toFixed(2)).replace(/\.00$/, ""))
    setFreeThresholdInr(
      String((s.freeDeliveryThresholdCents / 100).toFixed(2)).replace(/\.00$/, "")
    )
    setFreeStatesText(s.freeDeliveryStates.join(", "))
    setCatalogueMediaKey(s.catalogueMediaKey)
    setCatalogueTextIntro(s.catalogueTextIntro)
    setReservationTtl(String(s.reservationTtlMinutes))
    setAutoCancelStages(s.autoCancelAllowedStages)
    setShoppingMode(s.shoppingMode)
    setUpiEnabled(s.upiEnabled)
    setStripeEnv(s.stripeEnv)
    setDelhiveryEnabled(s.delhiveryEnabled)
    setDelhiveryMode(s.delhiveryMode)
    setDelhiveryPickupLocation(s.delhiveryPickupLocation)
    setDefaultWaSessionId(s.defaultWaSessionId)
  }, [query.data])

  const saveMutation = useMutation({
    mutationFn: () =>
      updateCommerceSettingsFn({
        data: {
          workspaceId,
          storeName: storeName.trim(),
          storeAddress: storeAddress.trim(),
          supportPhone: supportPhone.trim(),
          supportEmail: supportEmail.trim(),
          storeWebsite: storeWebsite.trim(),
          skuPrefix: skuPrefix.trim() || "PLS",
          orderPrefix: orderPrefix.trim() || "PLS-ORD",
          currency: currency.trim() || "INR",
          countryCode: countryCode.trim() || "91",
          taxRateBps: Math.max(0, Math.round((Number(taxRatePct) || 0) * 100)),
          deliveryFeeCents: Math.max(0, Math.round((Number(deliveryFeeInr) || 0) * 100)),
          freeDeliveryThresholdCents: Math.max(
            0,
            Math.round((Number(freeThresholdInr) || 0) * 100)
          ),
          freeDeliveryStates: freeStatesText
            .split(",")
            .map((x) => x.trim())
            .filter(Boolean),
          catalogueMediaKey: catalogueMediaKey.trim(),
          catalogueTextIntro: catalogueTextIntro.trim(),
          reservationTtlMinutes: Math.max(5, Number.parseInt(reservationTtl, 10) || 30),
          autoCancelAllowedStages: autoCancelStages,
          shoppingMode,
          upiEnabled,
          paymentGateway: "stripe",
          stripeEnv,
          cashfreeEnv: "sandbox",
          delhiveryEnabled,
          delhiveryMode,
          delhiveryPickupLocation: delhiveryPickupLocation.trim(),
          defaultWaSessionId: defaultWaSessionId === "__none__" ? "" : defaultWaSessionId,
        },
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["commerce-settings", workspaceId] })
      toast.success("Commerce & payment settings saved")
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Failed to save settings"),
  })

  if (query.isError) {
    return (
      <div className="rounded-2xl border border-destructive/40 bg-destructive/5 p-6 text-sm text-destructive">
        Failed to load commerce settings. Ensure database migrations are applied and refresh.
      </div>
    )
  }

  if (query.isLoading) {
    return (
      <div className="flex items-center justify-center py-12 text-muted-foreground">
        <Loader2Icon className="size-5 animate-spin" />
      </div>
    )
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        saveMutation.mutate()
      }}
      className="flex flex-col gap-6 rounded-2xl border border-border bg-card p-6"
    >
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <StoreIcon className="size-5" /> Store, Billing &amp; Stripe Payment Settings
          </h2>
          <p className="text-sm text-muted-foreground">
            Configure PLS Super Bazar store details, shipping thresholds, Media Gallery catalogue, and
            Stripe Dynamic QR checkout behavior.
          </p>
        </div>
        <Button type="submit" disabled={saveMutation.isPending}>
          {saveMutation.isPending && <Loader2Icon className="me-1.5 size-4 animate-spin" />}
          Save Commerce Settings
        </Button>
      </div>

      <Separator />

      {/* Store Info */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="cs-name">Store Display Name</Label>
          <Input
            id="cs-name"
            value={storeName}
            onChange={(e) => setStoreName(e.target.value)}
            required
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="cs-phone">Customer Care Phone</Label>
          <Input
            id="cs-phone"
            value={supportPhone}
            onChange={(e) => setSupportPhone(e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="cs-email">Support Email</Label>
          <Input
            id="cs-email"
            value={supportEmail}
            onChange={(e) => setSupportEmail(e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="cs-web">Store Website</Label>
          <Input
            id="cs-web"
            value={storeWebsite}
            onChange={(e) => setStoreWebsite(e.target.value)}
          />
        </div>
        <div className="col-span-full flex flex-col gap-1.5">
          <Label htmlFor="cs-address">Store Physical Address (for Invoices &amp; KB)</Label>
          <Textarea
            id="cs-address"
            rows={2}
            value={storeAddress}
            onChange={(e) => setStoreAddress(e.target.value)}
          />
        </div>
      </div>

      <Separator />

      {/* Shopping Mode & Catalogue */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="flex flex-col gap-1.5">
          <Label>WhatsApp AI Shopping Mode</Label>
          <Select
            value={shoppingMode}
            onValueChange={(v) => setShoppingMode((v ?? "hybrid"))}
          >
            <SelectTrigger>
              <SelectValue>
                {shoppingMode === "hybrid"
                  ? "Hybrid (Conversational + Catalogue)"
                  : shoppingMode === "conversational"
                    ? "Conversational Only"
                    : "Catalogue-First (Send PDF + SKUs)"}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="hybrid">Hybrid (Conversational + Catalogue)</SelectItem>
              <SelectItem value="conversational">Conversational Only</SelectItem>
              <SelectItem value="catalogue">Catalogue-First (Send PDF + SKUs)</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="cs-sku-prefix">Catalogue SKU Prefix</Label>
          <Input
            id="cs-sku-prefix"
            value={skuPrefix}
            onChange={(e) => setSkuPrefix(e.target.value)}
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="cs-ord-prefix">Order Number Prefix</Label>
          <Input
            id="cs-ord-prefix"
            value={orderPrefix}
            onChange={(e) => setOrderPrefix(e.target.value)}
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <Label>Default WhatsApp Notification Number</Label>
          <Select
            value={defaultWaSessionId || "__none__"}
            onValueChange={(v) => setDefaultWaSessionId(v ?? "__none__")}
          >
            <SelectTrigger>
              <SelectValue>
                {!defaultWaSessionId || defaultWaSessionId === "__none__"
                  ? "Auto (first connected number)"
                  : (() => {
                      const found = (query.data?.sessions ?? []).find(
                        (s) => s.id === defaultWaSessionId
                      )
                      return found ? `${found.label} (${found.status})` : "Auto (first connected number)"
                    })()}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">Auto (first connected number)</SelectItem>
              {(query.data?.sessions ?? []).map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.label} ({s.status})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="md:col-span-2 flex flex-col gap-1.5">
          <Label>Catalogue PDF (Stored in Database / Media Gallery)</Label>
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-muted/20 p-2.5">
            {catalogueMediaKey ? (
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <FileTextIcon className="size-4 shrink-0 text-primary" />
                <span className="truncate text-sm font-medium">
                  {catalogueMediaKey.split("/").pop() || catalogueMediaKey}
                </span>
                <Badge variant="secondary" className="shrink-0 text-[11px]">
                  In Gallery DB
                </Badge>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  title="Unlink catalogue"
                  onClick={() => setCatalogueMediaKey("")}
                >
                  <XIcon className="size-3.5" />
                </Button>
              </div>
            ) : (
              <span className="flex-1 text-xs text-muted-foreground">
                No catalogue selected — pick from Media Gallery or upload once to reuse automatically.
              </span>
            )}
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setPickerOpen(true)}>
                <FolderOpenIcon className="me-1.5 size-3.5" />
                Pick from Gallery
              </Button>
              <UploadAssetButton
                onUploaded={async (asset) => {
                  await createMediaAsset({
                    data: {
                      workspaceId,
                      mediaKey: asset.mediaKey,
                      mediaMime: asset.mediaMime,
                      mediaType: asset.mediaType,
                      fileName: asset.fileName,
                      fileSizeBytes: asset.fileSizeBytes,
                    },
                  }).catch(() => {})
                  queryClient.invalidateQueries({ queryKey: ["media-assets", workspaceId] })
                  setCatalogueMediaKey(asset.mediaKey)
                  toast.success("Catalogue saved to Media Gallery — click Save Commerce Settings")
                }}
              />
            </div>
          </div>
          <MediaPickerDialog
            workspaceId={workspaceId}
            open={pickerOpen}
            onOpenChange={setPickerOpen}
            defaultFilter="document"
            pickedToast="Catalogue added to Media Gallery and selected"
            onPick={(asset) => {
              setCatalogueMediaKey(asset.mediaKey)
              toast.success("Catalogue selected from Media Gallery — click Save Commerce Settings")
            }}
          />
        </div>

        <div className="col-span-full flex flex-col gap-1.5">
          <Label htmlFor="cs-cat-intro">Catalogue Mode Intro Message</Label>
          <Textarea
            id="cs-cat-intro"
            rows={2}
            value={catalogueTextIntro}
            onChange={(e) => setCatalogueTextIntro(e.target.value)}
          />
        </div>
      </div>

      <Separator />

      {/* Billing & Delivery */}
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="cs-currency">Currency</Label>
          <Input
            id="cs-currency"
            value={currency}
            onChange={(e) => setCurrency(e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="cs-tax">Tax Rate (%)</Label>
          <Input
            id="cs-tax"
            type="number"
            step="0.01"
            min="0"
            value={taxRatePct}
            onChange={(e) => setTaxRatePct(e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="cs-delfee">Standard Delivery Fee ({currency})</Label>
          <Input
            id="cs-delfee"
            type="number"
            step="0.01"
            min="0"
            value={deliveryFeeInr}
            onChange={(e) => setDeliveryFeeInr(e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="cs-freethresh">Free Delivery Above ({currency})</Label>
          <Input
            id="cs-freethresh"
            type="number"
            step="0.01"
            min="0"
            value={freeThresholdInr}
            onChange={(e) => setFreeThresholdInr(e.target.value)}
          />
        </div>
        <div className="col-span-2 flex flex-col gap-1.5">
          <Label htmlFor="cs-freestates">Free Delivery Eligible States (comma-separated)</Label>
          <Input
            id="cs-freestates"
            value={freeStatesText}
            onChange={(e) => setFreeStatesText(e.target.value)}
            placeholder="Tamil Nadu (leave blank for all states)"
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="cs-cc">Default Country Code</Label>
          <Input
            id="cs-cc"
            value={countryCode}
            onChange={(e) => setCountryCode(e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="cs-ttl">Stock Reservation TTL (min)</Label>
          <Input
            id="cs-ttl"
            type="number"
            min="5"
            value={reservationTtl}
            onChange={(e) => setReservationTtl(e.target.value)}
          />
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <Label>AI Auto-Cancellation Allowed Order Stages</Label>
        <div className="flex flex-wrap gap-4">
          {AUTO_CANCEL_OPTIONS.map((opt) => {
            const checked = autoCancelStages.includes(opt.id)
            return (
              <label key={opt.id} className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={checked}
                  onCheckedChange={(isChecked) => {
                    setAutoCancelStages((prev) =>
                      isChecked
                        ? [...new Set([...prev, opt.id])]
                        : prev.filter((item) => item !== opt.id)
                    )
                  }}
                />
                {opt.label}
              </label>
            )
          })}
        </div>
      </div>

      <Separator />

      {/* Stripe Dynamic QR Gateway */}
      <div className="flex flex-col gap-3">
        <h3 className="text-sm font-semibold">Stripe Dynamic QR Payment Gateway</h3>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label>Stripe Environment</Label>
            <Select
              value={stripeEnv}
              onValueChange={(v) => setStripeEnv((v ?? "test"))}
            >
              <SelectTrigger>
                <SelectValue>
                  {stripeEnv === "live"
                    ? "Live (Production Payments)"
                    : "Test Mode (Stripe Sandbox)"}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="test">Test Mode (Stripe Sandbox)</SelectItem>
                <SelectItem value="live">Live (Production Payments)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-end pb-2">
            <label className="flex items-center gap-2 text-sm font-medium">
              <Checkbox checked={upiEnabled} onCheckedChange={(c) => setUpiEnabled(!!c)} />
              Enable Stripe Dynamic QR &amp; Checkout Link on WhatsApp
            </label>
          </div>
        </div>
        <div className="flex items-start gap-2 rounded-xl border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
          <ShieldAlertIcon className="mt-0.5 size-4 shrink-0" />
          <div>
            API secrets (<code>STRIPE_SECRET_KEY</code>, <code>STRIPE_WEBHOOK_SECRET</code>) are
            stored strictly in Cloudflare Worker secrets (or <code>apps/worker/.dev.vars</code>{" "}
            locally) and are never exposed to client browsers. Point your Stripe webhook endpoint
            to <code>{`<worker-url>/webhooks/stripe`}</code> (listening for{" "}
            <code>checkout.session.completed</code>, <code>checkout.session.expired</code>, and{" "}
            <code>charge.refunded</code>).
          </div>
        </div>
      </div>

      <Separator />

      {/* Delhivery Shipping & Tracking */}
      <div className="flex flex-col gap-3">
        <h3 className="text-sm font-semibold">Delhivery Shipping &amp; Tracking</h3>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="flex flex-col gap-1.5">
            <Label>Delhivery Environment</Label>
            <Select
              value={delhiveryMode}
              onValueChange={(v) => setDelhiveryMode((v ?? "test"))}
            >
              <SelectTrigger>
                <SelectValue>
                  {delhiveryMode === "live"
                    ? "Live (Production Delhivery API)"
                    : "Test Mode (Staging / Simulator)"}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="test">Test Mode (Staging / Simulator)</SelectItem>
                <SelectItem value="live">Live (Production Delhivery API)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="cs-delhivery-wh">Pickup Warehouse Name</Label>
            <Input
              id="cs-delhivery-wh"
              value={delhiveryPickupLocation}
              onChange={(e) => setDelhiveryPickupLocation(e.target.value)}
              placeholder="e.g. PLS Super Bazar"
            />
          </div>
          <div className="flex items-end pb-2">
            <label className="flex items-center gap-2 text-sm font-medium">
              <Checkbox
                checked={delhiveryEnabled}
                onCheckedChange={(c) => setDelhiveryEnabled(!!c)}
              />
              Enable Delhivery AWB &amp; Tracking Generation
            </label>
          </div>
        </div>
        <div className="flex items-start gap-2 rounded-xl border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
          <ShieldAlertIcon className="mt-0.5 size-4 shrink-0" />
          <div>
            <code>DELHIVERY_API_TOKEN</code> is stored strictly in Cloudflare Worker secrets (or{" "}
            <code>apps/worker/.dev.vars</code> locally). In <strong>Test Mode</strong>, pincode
            serviceability and waybill lookups validate safely without dispatching real physical
            pickups unless <code>DELHIVERY_STAGING_API_TOKEN</code> or <strong>Live</strong> mode
            is selected.
          </div>
        </div>
      </div>
    </form>
  )
}
