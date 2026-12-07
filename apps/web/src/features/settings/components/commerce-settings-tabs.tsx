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
import { Textarea } from "@workspace/ui/components/textarea"

export interface CommerceFormState {
  storeName: string
  storeAddress: string
  supportPhone: string
  supportEmail: string
  storeWebsite: string
  skuPrefix: string
  orderPrefix: string
  currency: string
  countryCode: string
  taxRatePct: string
  deliveryFeeInr: string
  freeThresholdInr: string
  freeStatesText: string
  catalogueTextIntro: string
  reservationTtl: string
  autoCancelStages: string[]
  shoppingMode: "hybrid" | "conversational" | "catalogue"
  upiEnabled: boolean
  stripeEnv: "test" | "live"
  delhiveryEnabled: boolean
  delhiveryMode: "test" | "live"
  delhiveryPickupLocation: string
  defaultWaSessionId: string
}

export type SetCommerceField = <TKey extends keyof CommerceFormState>(
  key: TKey,
  value: CommerceFormState[TKey]
) => void

export interface CommerceSessionOption {
  id: string
  label: string
  status: string
}

const AUTO_CANCEL_OPTIONS = [
  { id: "pending_confirmation", label: "Pending Confirmation" },
  { id: "awaiting_payment", label: "Awaiting Payment" },
  { id: "payment_pending", label: "Payment Pending" },
  { id: "paid", label: "Paid (Before Packing)" },
  { id: "processing", label: "Processing" },
] as const

function Field({
  label,
  htmlFor,
  hint,
  wide,
  children,
}: {
  label: string
  htmlFor?: string
  hint?: string
  wide?: boolean
  children: React.ReactNode
}) {
  return (
    <div className={`flex flex-col gap-1.5 ${wide ? "md:col-span-2" : ""}`}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}

export function CommerceStoreTab({
  form,
  setField,
  sessions = [],
}: {
  form: CommerceFormState
  setField: SetCommerceField
  sessions?: CommerceSessionOption[]
}) {
  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Field label="Store Display Name" htmlFor="cs-name">
          <Input id="cs-name" value={form.storeName} onChange={(e) => setField("storeName", e.target.value)} required />
        </Field>
        <Field label="Customer Care Phone" htmlFor="cs-phone">
          <Input id="cs-phone" value={form.supportPhone} onChange={(e) => setField("supportPhone", e.target.value)} />
        </Field>
        <Field label="Support Email" htmlFor="cs-email">
          <Input id="cs-email" value={form.supportEmail} onChange={(e) => setField("supportEmail", e.target.value)} />
        </Field>
        <Field label="Store Website" htmlFor="cs-web">
          <Input id="cs-web" value={form.storeWebsite} onChange={(e) => setField("storeWebsite", e.target.value)} />
        </Field>
        <Field label="Store Physical Address (invoices & knowledge base)" htmlFor="cs-address" wide>
          <Textarea id="cs-address" rows={2} value={form.storeAddress} onChange={(e) => setField("storeAddress", e.target.value)} />
        </Field>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Field label="WhatsApp AI Shopping Mode">
          <Select value={form.shoppingMode} onValueChange={(v) => setField("shoppingMode", v ?? "hybrid")}>
            <SelectTrigger>
              <SelectValue>
                {form.shoppingMode === "hybrid"
                  ? "Hybrid (Conversational + Catalogue)"
                  : form.shoppingMode === "conversational"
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
        </Field>
        <Field label="Default WhatsApp Notification Number">
          <Select value={form.defaultWaSessionId || "__none__"} onValueChange={(v) => setField("defaultWaSessionId", v ?? "__none__")}>
            <SelectTrigger>
              <SelectValue>
                {!form.defaultWaSessionId || form.defaultWaSessionId === "__none__"
                  ? "Auto (first connected number)"
                  : (sessions.find((s) => s.id === form.defaultWaSessionId)?.label ?? "Auto (first connected number)")}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">Auto (first connected number)</SelectItem>
              {sessions.map((s) => (
                <SelectItem key={s.id} value={s.id}>{s.label} ({s.status})</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label="Catalogue SKU Prefix" htmlFor="cs-sku-prefix">
          <Input id="cs-sku-prefix" value={form.skuPrefix} onChange={(e) => setField("skuPrefix", e.target.value)} />
        </Field>
        <Field label="Order Number Prefix" htmlFor="cs-ord-prefix">
          <Input id="cs-ord-prefix" value={form.orderPrefix} onChange={(e) => setField("orderPrefix", e.target.value)} />
        </Field>
        <Field label="Catalogue Mode Intro Message" htmlFor="cs-cat-intro" wide>
          <Textarea id="cs-cat-intro" rows={2} value={form.catalogueTextIntro} onChange={(e) => setField("catalogueTextIntro", e.target.value)} />
        </Field>
      </div>

      <div className="flex flex-col gap-2">
        <Label>AI Auto-Cancellation Allowed Order Stages</Label>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {AUTO_CANCEL_OPTIONS.map((opt) => (
            <label key={opt.id} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={form.autoCancelStages.includes(opt.id)}
                onCheckedChange={(checked) =>
                  setField(
                    "autoCancelStages",
                    checked
                      ? [...new Set([...form.autoCancelStages, opt.id])]
                      : form.autoCancelStages.filter((item) => item !== opt.id)
                  )
                }
              />
              {opt.label}
            </label>
          ))}
        </div>
      </div>
    </div>
  )
}

export function CommerceShippingTaxTab({
  form,
  setField,
}: {
  form: CommerceFormState
  setField: SetCommerceField
}) {
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      <Field label="Currency" htmlFor="cs-currency">
        <Input id="cs-currency" value={form.currency} onChange={(e) => setField("currency", e.target.value)} />
      </Field>
      <Field label="Default Country Code" htmlFor="cs-cc">
        <Input id="cs-cc" value={form.countryCode} onChange={(e) => setField("countryCode", e.target.value)} />
      </Field>
      <Field label="Tax Rate (%)" htmlFor="cs-tax">
        <Input id="cs-tax" type="number" step="0.01" min="0" value={form.taxRatePct} onChange={(e) => setField("taxRatePct", e.target.value)} />
      </Field>
      <Field label={`Standard Delivery Fee (${form.currency})`} htmlFor="cs-delfee">
        <Input id="cs-delfee" type="number" step="0.01" min="0" value={form.deliveryFeeInr} onChange={(e) => setField("deliveryFeeInr", e.target.value)} />
      </Field>
      <Field label={`Free Delivery Above (${form.currency})`} htmlFor="cs-freethresh">
        <Input id="cs-freethresh" type="number" step="0.01" min="0" value={form.freeThresholdInr} onChange={(e) => setField("freeThresholdInr", e.target.value)} />
      </Field>
      <Field label="Stock Reservation TTL (minutes)" htmlFor="cs-ttl">
        <Input id="cs-ttl" type="number" min="5" value={form.reservationTtl} onChange={(e) => setField("reservationTtl", e.target.value)} />
      </Field>
      <Field
        label="Free Delivery Eligible States"
        htmlFor="cs-freestates"
        hint="Comma-separated. Leave blank to apply to all states."
        wide
      >
        <Input id="cs-freestates" value={form.freeStatesText} onChange={(e) => setField("freeStatesText", e.target.value)} placeholder="Tamil Nadu" />
      </Field>
    </div>
  )
}

export function CommerceStripeTab({
  form,
  setField,
}: {
  form: CommerceFormState
  setField: SetCommerceField
}) {
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      <Field label="Stripe Environment">
        <Select value={form.stripeEnv} onValueChange={(v) => setField("stripeEnv", v ?? "test")}>
          <SelectTrigger>
            <SelectValue>{form.stripeEnv === "live" ? "Live (Production Payments)" : "Test Mode (Sandbox)"}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="test">Test Mode (Sandbox)</SelectItem>
            <SelectItem value="live">Live (Production Payments)</SelectItem>
          </SelectContent>
        </Select>
      </Field>
      <div className="flex items-end pb-2">
        <label className="flex items-center gap-2 text-sm font-medium">
          <Checkbox checked={form.upiEnabled} onCheckedChange={(checked) => setField("upiEnabled", !!checked)} />
          Enable Stripe QR &amp; checkout links on WhatsApp
        </label>
      </div>
      <p className="text-xs text-muted-foreground md:col-span-2">
        Payment credentials are stored securely on the server and are never
        exposed in your browser. Payments are verified on the server before an
        order is marked paid.
      </p>
    </div>
  )
}

export function CommerceDelhiveryTab({
  form,
  setField,
}: {
  form: CommerceFormState
  setField: SetCommerceField
}) {
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      <Field label="Delhivery Environment">
        <Select value={form.delhiveryMode} onValueChange={(v) => setField("delhiveryMode", v ?? "test")}>
          <SelectTrigger>
            <SelectValue>{form.delhiveryMode === "live" ? "Live (Production Delhivery API)" : "Test Mode (Simulator)"}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="test">Test Mode (Simulator)</SelectItem>
            <SelectItem value="live">Live (Production Delhivery API)</SelectItem>
          </SelectContent>
        </Select>
      </Field>
      <Field label="Pickup Warehouse Name" htmlFor="cs-delhivery-wh">
        <Input id="cs-delhivery-wh" value={form.delhiveryPickupLocation} onChange={(e) => setField("delhiveryPickupLocation", e.target.value)} placeholder="e.g. Main Store" />
      </Field>
      <div className="flex items-end pb-2 md:col-span-2">
        <label className="flex items-center gap-2 text-sm font-medium">
          <Checkbox checked={form.delhiveryEnabled} onCheckedChange={(checked) => setField("delhiveryEnabled", !!checked)} />
          Enable Delhivery AWB &amp; tracking generation
        </label>
      </div>
      <p className="text-xs text-muted-foreground md:col-span-2">
        Shipping credentials are stored securely on the server. Test mode
        validates serviceability and waybills without dispatching real pickups.
      </p>
    </div>
  )
}
