import { useEffect, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Button } from "@workspace/ui/components/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@workspace/ui/components/tabs"
import { Loader2Icon, StoreIcon } from "lucide-react"
import { toast } from "sonner"
import { getCommerceSettingsFn, updateCommerceSettingsFn } from "../hooks/use-commerce-settings"
import {
  CommerceDelhiveryTab,
  CommerceShippingTaxTab,
  CommerceStoreTab,
  CommerceStripeTab,
} from "./commerce-settings-tabs"
import type { CommerceFormState, CommerceSessionOption } from "./commerce-settings-tabs"

const DEFAULT_FORM: CommerceFormState = {
  storeName: "PLS Super Bazar",
  storeAddress: "",
  supportPhone: "",
  supportEmail: "",
  storeWebsite: "",
  skuPrefix: "PLS",
  orderPrefix: "PLS-ORD",
  currency: "INR",
  countryCode: "91",
  taxRatePct: "0",
  deliveryFeeInr: "0",
  freeThresholdInr: "999",
  freeStatesText: "Tamil Nadu",
  catalogueTextIntro: "",
  reservationTtl: "30",
  autoCancelStages: [
    "pending_confirmation",
    "awaiting_payment",
    "payment_pending",
    "paid",
    "processing",
  ],
  shoppingMode: "hybrid",
  upiEnabled: true,
  stripeEnv: "test",
  delhiveryEnabled: true,
  delhiveryMode: "test",
  delhiveryPickupLocation: "",
  defaultWaSessionId: "",
}

export function CommerceSettingsPanel({ workspaceId }: { workspaceId: string }) {
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: ["commerce-settings", workspaceId],
    queryFn: () => getCommerceSettingsFn({ data: { workspaceId } }),
  })

  const [form, setForm] = useState<CommerceFormState>(DEFAULT_FORM)

  function setField<TKey extends keyof CommerceFormState>(
    key: TKey,
    value: CommerceFormState[TKey]
  ) {
    setForm((prev) => ({ ...prev, [key]: value }))
  }

  useEffect(() => {
    const s = query.data?.settings
    if (!s) return
    setForm({
      storeName: s.storeName,
      storeAddress: s.storeAddress,
      supportPhone: s.supportPhone,
      supportEmail: s.supportEmail,
      storeWebsite: s.storeWebsite,
      skuPrefix: s.skuPrefix,
      orderPrefix: s.orderPrefix,
      currency: s.currency,
      countryCode: s.countryCode,
      taxRatePct: String((s.taxRateBps / 100).toFixed(2)).replace(/\.00$/, ""),
      deliveryFeeInr: String((s.deliveryFeeCents / 100).toFixed(2)).replace(/\.00$/, ""),
      freeThresholdInr: String((s.freeDeliveryThresholdCents / 100).toFixed(2)).replace(/\.00$/, ""),
      freeStatesText: s.freeDeliveryStates.join(", "),
      catalogueTextIntro: s.catalogueTextIntro,
      reservationTtl: String(s.reservationTtlMinutes),
      autoCancelStages: s.autoCancelAllowedStages,
      shoppingMode: s.shoppingMode,
      upiEnabled: s.upiEnabled,
      stripeEnv: s.stripeEnv,
      delhiveryEnabled: s.delhiveryEnabled,
      delhiveryMode: s.delhiveryMode,
      delhiveryPickupLocation: s.delhiveryPickupLocation,
      defaultWaSessionId: s.defaultWaSessionId,
    })
  }, [query.data])

  const saveMutation = useMutation({
    mutationFn: () =>
      updateCommerceSettingsFn({
        data: {
          workspaceId,
          storeName: form.storeName.trim(),
          storeAddress: form.storeAddress.trim(),
          supportPhone: form.supportPhone.trim(),
          supportEmail: form.supportEmail.trim(),
          storeWebsite: form.storeWebsite.trim(),
          skuPrefix: form.skuPrefix.trim() || "PLS",
          orderPrefix: form.orderPrefix.trim() || "PLS-ORD",
          currency: form.currency.trim() || "INR",
          countryCode: form.countryCode.trim() || "91",
          taxRateBps: Math.max(0, Math.round((Number(form.taxRatePct) || 0) * 100)),
          deliveryFeeCents: Math.max(0, Math.round((Number(form.deliveryFeeInr) || 0) * 100)),
          freeDeliveryThresholdCents: Math.max(0, Math.round((Number(form.freeThresholdInr) || 0) * 100)),
          freeDeliveryStates: form.freeStatesText.split(",").map((x) => x.trim()).filter(Boolean),
          // catalogueMediaKey is deliberately not sent: the server preserves
          // the existing PDF reference so get_catalogue keeps working.
          catalogueTextIntro: form.catalogueTextIntro.trim(),
          reservationTtlMinutes: Math.max(5, Number.parseInt(form.reservationTtl, 10) || 30),
          autoCancelAllowedStages: form.autoCancelStages,
          shoppingMode: form.shoppingMode,
          upiEnabled: form.upiEnabled,
          paymentGateway: "stripe",
          stripeEnv: form.stripeEnv,
          cashfreeEnv: "sandbox",
          delhiveryEnabled: form.delhiveryEnabled,
          delhiveryMode: form.delhiveryMode,
          delhiveryPickupLocation: form.delhiveryPickupLocation.trim(),
          defaultWaSessionId: form.defaultWaSessionId === "__none__" ? "" : form.defaultWaSessionId,
        },
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["commerce-settings", workspaceId] })
      toast.success("Commerce settings saved")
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

  const sessions: CommerceSessionOption[] = query.data?.sessions ?? []

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        saveMutation.mutate()
      }}
      className="flex flex-col gap-5 rounded-2xl border border-border bg-card p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <StoreIcon className="size-5" /> Commerce &amp; Payments
          </h2>
          <p className="text-sm text-muted-foreground">
            Store details, shipping rules, payment gateway and courier settings.
          </p>
        </div>
        <Button type="submit" disabled={saveMutation.isPending}>
          {saveMutation.isPending && <Loader2Icon className="me-1.5 size-4 animate-spin" />}
          Save Settings
        </Button>
      </div>

      <Tabs defaultValue="store" className="w-full">
        <TabsList className="grid w-full grid-cols-2 sm:grid-cols-4">
          <TabsTrigger value="store">Store</TabsTrigger>
          <TabsTrigger value="shipping">Shipping &amp; Tax</TabsTrigger>
          <TabsTrigger value="stripe">Stripe</TabsTrigger>
          <TabsTrigger value="delhivery">Delhivery</TabsTrigger>
        </TabsList>
        <TabsContent value="store" className="pt-4">
          <CommerceStoreTab form={form} setField={setField} sessions={sessions} />
        </TabsContent>
        <TabsContent value="shipping" className="pt-4">
          <CommerceShippingTaxTab form={form} setField={setField} />
        </TabsContent>
        <TabsContent value="stripe" className="pt-4">
          <CommerceStripeTab form={form} setField={setField} />
        </TabsContent>
        <TabsContent value="delhivery" className="pt-4">
          <CommerceDelhiveryTab form={form} setField={setField} />
        </TabsContent>
      </Tabs>
    </form>
  )
}
