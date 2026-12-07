import { useEffect, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import {
  DELIVERY_STATUS_LABELS,
  DELIVERY_STATUSES,
  formatMoney,
  ORDER_STATUS_LABELS,
  ORDER_STATUSES,
  PAYMENT_STATUS_LABELS
  
  
  
} from "@workspace/db"
import type {DeliveryStatus, InvoiceSnapshot, OrderStatus} from "@workspace/db";
import { Badge } from "@workspace/ui/components/badge"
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
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet"
import { Textarea } from "@workspace/ui/components/textarea"
import {
  ExternalLinkIcon,
  FileTextIcon,
  Loader2Icon,
  MessageSquareIcon,
  PackageCheckIcon,
  QrCodeIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  TruckIcon,
} from "lucide-react"
import { toast } from "sonner"
import { waApi } from "@/lib/wa-api"
import {
  cancelOrderAdminFn,
  createDelhiveryShipmentFn,
  getOrderDetailFn,
  syncDelhiveryTrackingFn,
  triggerOrderQrFn,
  updateOrderTrackingFn,
  verifyOrderPaymentFn,
} from "../hooks/use-orders"

function openPrintableInvoice(snapshot: InvoiceSnapshot) {
  const win = window.open("", "_blank", "noopener,noreferrer")
  if (!win) {
    toast.error("Please allow pop-ups to preview/print the invoice.")
    return
  }
  const esc = (s: string) =>
    s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
  const rows = snapshot.items
    .map(
      (i) =>
        `<tr><td>${esc(i.sku)}</td><td>${esc(i.variantName ? `${i.productName} (${i.variantName})` : i.productName)}</td><td style="text-align:right">${i.quantity}</td><td style="text-align:right">${esc(formatMoney(i.unitPriceCents, snapshot.currency))}</td><td style="text-align:right">${esc(formatMoney(i.lineTotalCents, snapshot.currency))}</td></tr>`
    )
    .join("")
  win.document.write(`<!doctype html><html><head><meta charset="utf-8"/><title>${esc(snapshot.invoiceNumber)}</title><style>body{font-family:system-ui,sans-serif;padding:24px;color:#111}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{padding:8px;border-bottom:1px solid #e5e7eb;text-align:left;font-size:13px}th{background:#f9fafb}</style></head><body><h2>${esc(snapshot.storeName)}</h2>${snapshot.storeAddress ? `<p>${esc(snapshot.storeAddress)}</p>` : ""}<p><strong>Invoice:</strong> ${esc(snapshot.invoiceNumber)} | <strong>Order:</strong> ${esc(snapshot.orderNumber)}</p><p><strong>Customer:</strong> ${esc(snapshot.customerName)} (${esc(snapshot.customerPhone)})<br/>${esc(snapshot.deliveryAddress)}</p><table><thead><tr><th>SKU</th><th>Item</th><th style="text-align:right">Qty</th><th style="text-align:right">Rate</th><th style="text-align:right">Amount</th></tr></thead><tbody>${rows}</tbody></table><p>Subtotal: ${esc(formatMoney(snapshot.subtotalCents, snapshot.currency))}<br/>Delivery: ${esc(formatMoney(snapshot.deliveryChargeCents, snapshot.currency))}<br/>Tax: ${esc(formatMoney(snapshot.taxCents, snapshot.currency))}<br/><strong>Total: ${esc(formatMoney(snapshot.totalCents, snapshot.currency))}</strong></p><script>window.print()</script></body></html>`)
  win.document.close()
}

export function OrderDetailSheet({
  workspaceId,
  orderId,
  open,
  onOpenChange,
}: {
  workspaceId: string
  orderId: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const queryClient = useQueryClient()
  const detailQuery = useQuery({
    queryKey: ["order-detail", workspaceId, orderId],
    queryFn: () => getOrderDetailFn({ data: { workspaceId, orderId: orderId! } }),
    enabled: open && !!orderId,
  })

  const detail = detailQuery.data

  const [status, setStatus] = useState<OrderStatus>("awaiting_payment")
  const [deliveryStatus, setDeliveryStatus] = useState<DeliveryStatus>("not_dispatched")
  const [courierName, setCourierName] = useState("")
  const [trackingId, setTrackingId] = useState("")
  const [trackingUrl, setTrackingUrl] = useState("")
  const [notes, setNotes] = useState("")
  const [notifyWhatsapp, setNotifyWhatsapp] = useState(true)
  const [cancelReason, setCancelReason] = useState("")

  useEffect(() => {
    if (!detail?.order) return
    setStatus(detail.order.status)
    setDeliveryStatus(detail.order.deliveryStatus)
    setCourierName(detail.order.courierName ?? "")
    setTrackingId(detail.order.trackingId ?? "")
    setTrackingUrl(detail.order.trackingUrl ?? "")
    setNotes(detail.order.notes ?? "")
    setCancelReason("")
  }, [detail?.order])

  function refreshAll() {
    queryClient.invalidateQueries({ queryKey: ["orders", workspaceId] })
    queryClient.invalidateQueries({ queryKey: ["order-detail", workspaceId, orderId] })
    queryClient.invalidateQueries({ queryKey: ["products", workspaceId] })
    queryClient.invalidateQueries({ queryKey: ["customers", workspaceId] })
    queryClient.invalidateQueries({ queryKey: ["dashboard-overview", workspaceId] })
  }

  const createDelhiveryMutation = useMutation({
    mutationFn: (forceNew: boolean) =>
      createDelhiveryShipmentFn({
        data: { workspaceId, orderId: orderId!, forceNew, sendWhatsapp: notifyWhatsapp },
      }),
    onSuccess: (res) => {
      setCourierName(res.courierName)
      setTrackingId(res.waybill)
      setTrackingUrl(res.trackingUrl)
      setStatus(res.status)
      setDeliveryStatus(res.deliveryStatus)
      refreshAll()
      toast.success(
        `Delhivery AWB ${res.waybill} generated${res.whatsappNotified ? " & sent on WhatsApp" : ""}`
      )
    },
    onError: (err) =>
      toast.error(err instanceof Error ? err.message : "Failed to create Delhivery shipment"),
  })

  const syncDelhiveryMutation = useMutation({
    mutationFn: (advanceTestStage: boolean) =>
      syncDelhiveryTrackingFn({
        data: { workspaceId, orderId: orderId!, sendWhatsapp: notifyWhatsapp, advanceTestStage },
      }),
    onSuccess: (res) => {
      setStatus(res.status)
      setDeliveryStatus(res.deliveryStatus)
      if (res.tracking.trackingUrl) setTrackingUrl(res.tracking.trackingUrl)
      refreshAll()
      toast.success(
        `Delhivery status: ${res.tracking.statusText}${res.whatsappNotified ? " (WhatsApp notified)" : ""}`
      )
    },
    onError: (err) =>
      toast.error(err instanceof Error ? err.message : "Failed to sync Delhivery tracking"),
  })

  const updateMutation = useMutation({
    mutationFn: () =>
      updateOrderTrackingFn({
        data: {
          workspaceId,
          orderId: orderId!,
          status,
          deliveryStatus,
          courierName: courierName.trim() || null,
          trackingId: trackingId.trim() || null,
          trackingUrl: trackingUrl.trim() || null,
          notes: notes.trim() || null,
          notifyWhatsapp,
        },
      }),
    onSuccess: (res) => {
      refreshAll()
      toast.success(
        res.whatsappNotified
          ? "Order updated and customer notified on WhatsApp"
          : "Order status and tracking updated"
      )
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Failed to update order"),
  })

  const qrMutation = useMutation({
    mutationFn: () =>
      triggerOrderQrFn({ data: { workspaceId, orderId: orderId!, sendWhatsapp: true } }),
    onSuccess: () => {
      refreshAll()
      toast.success("Stripe Dynamic QR generated")
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Failed to generate QR"),
  })

  const verifyMutation = useMutation({
    mutationFn: () => verifyOrderPaymentFn({ data: { workspaceId, orderId: orderId! } }),
    onSuccess: (res) => {
      refreshAll()
      toast.success(`Payment status: ${res.paymentStatus}`)
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Failed to verify payment"),
  })

  const cancelMutation = useMutation({
    mutationFn: () =>
      cancelOrderAdminFn({
        data: {
          workspaceId,
          orderId: orderId!,
          reason: cancelReason.trim() || "Cancelled by admin",
          initiateRefund: true,
          overrideManagerApproval: true,
        },
      }),
    onSuccess: (res) => {
      refreshAll()
      toast.success(res.message || "Order cancellation processed")
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Failed to cancel order"),
  })

  const order = detail?.order
  const latestPayment = detail?.payments[0]

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
        <SheetHeader>
          <SheetTitle className="flex flex-wrap items-center gap-2">
            <span className="font-mono">{order?.orderNumber ?? "Order"}</span>
            {order && (
              <>
                <Badge variant="outline">
                  {ORDER_STATUS_LABELS[order.status]}
                </Badge>
                <Badge variant="secondary">
                  {PAYMENT_STATUS_LABELS[order.paymentStatus]}
                </Badge>
              </>
            )}
          </SheetTitle>
          <SheetDescription>
            {order
              ? `Placed ${new Date(order.createdAt * 1000).toLocaleString()} · Total ${formatMoney(order.totalCents, order.currency)}`
              : "Loading order information…"}
          </SheetDescription>
        </SheetHeader>

        {detailQuery.isLoading || !detail || !order ? (
          <div className="flex items-center justify-center py-14 text-muted-foreground">
            <Loader2Icon className="size-5 animate-spin" />
          </div>
        ) : (
          <div className="flex flex-col gap-5 px-6 py-4">
            {/* Customer & Snapshot */}
            <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-border bg-muted/25 p-3.5 text-sm">
              <div className="flex flex-col gap-1">
                <span className="font-semibold">{order.customerNameSnapshot}</span>
                <span className="font-mono text-xs text-muted-foreground">
                  {order.customerPhoneSnapshot}
                </span>
                <span className="text-xs text-muted-foreground">
                  {order.deliveryAddressSnapshot}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {detail.invoice && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => openPrintableInvoice(detail.invoice!.snapshotJson)}
                  >
                    <FileTextIcon className="me-1.5 size-3.5" />
                    Invoice {detail.invoice.invoiceNumber}
                  </Button>
                )}
                {order.conversationId && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    nativeButton={false}
                    render={<Link to="/inbox" search={{ conversationId: order.conversationId }} />}
                  >
                    <MessageSquareIcon className="me-1.5 size-3.5" />
                    Open Chat
                  </Button>
                )}
              </div>
            </div>

            {/* Order Items */}
            <div className="flex flex-col gap-2">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Order Items
              </h4>
              <div className="overflow-hidden rounded-xl border border-border">
                <table className="w-full text-sm">
                  <thead className="bg-muted/40 text-xs text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 text-left">Item</th>
                      <th className="px-3 py-2 text-right">Qty</th>
                      <th className="px-3 py-2 text-right">Rate</th>
                      <th className="px-3 py-2 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.items.map((item) => (
                      <tr key={item.id} className="border-t border-border">
                        <td className="px-3 py-2">
                          <div className="font-medium">{item.productNameSnapshot}</div>
                          <div className="text-xs text-muted-foreground">
                            {item.skuSnapshot}
                            {item.variantNameSnapshot ? ` · ${item.variantNameSnapshot}` : ""}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">{item.quantity}</td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {formatMoney(item.unitPriceCents, order.currency)}
                        </td>
                        <td className="px-3 py-2 text-right font-medium tabular-nums">
                          {formatMoney(item.lineTotalCents, order.currency)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-col items-end gap-0.5 text-xs text-muted-foreground">
                <span>Subtotal: {formatMoney(order.subtotalCents, order.currency)}</span>
                {order.discountCents > 0 && (
                  <span>Discount: -{formatMoney(order.discountCents, order.currency)}</span>
                )}
                <span>
                  Delivery:{" "}
                  {order.deliveryChargeCents === 0
                    ? "Free"
                    : formatMoney(order.deliveryChargeCents, order.currency)}
                </span>
                {order.taxCents > 0 && (
                  <span>Tax: {formatMoney(order.taxCents, order.currency)}</span>
                )}
                <span className="pt-1 text-sm font-semibold text-foreground">
                  Total Payable: {formatMoney(order.totalCents, order.currency)}
                </span>
              </div>
            </div>

            <Separator />

            {/* Payment & UPI QR Section */}
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="flex items-center gap-1.5 text-sm font-semibold">
                  <QrCodeIcon className="size-4" /> Stripe Dynamic QR Payment
                </h4>
                <div className="flex flex-wrap gap-2">
                  {order.paymentStatus !== "paid" && order.status !== "cancelled" && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={qrMutation.isPending}
                      onClick={() => qrMutation.mutate()}
                    >
                      {qrMutation.isPending && <Loader2Icon className="me-1.5 size-3.5 animate-spin" />}
                      {latestPayment ? "Regenerate & Send QR" : "Generate & Send QR"}
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={verifyMutation.isPending || detail.payments.length === 0}
                    onClick={() => verifyMutation.mutate()}
                  >
                    {verifyMutation.isPending ? (
                      <Loader2Icon className="me-1.5 size-3.5 animate-spin" />
                    ) : (
                      <RefreshCwIcon className="me-1.5 size-3.5" />
                    )}
                    Verify Payment
                  </Button>
                </div>
              </div>

              {detail.payments.length === 0 ? (
                <p className="text-xs text-muted-foreground">No Stripe Checkout QR session created yet.</p>
              ) : (
                <div className="flex flex-col gap-2">
                  {detail.payments.map((p) => (
                    <div
                      key={p.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border p-3 text-xs"
                    >
                      <div className="flex items-center gap-3">
                        {p.qrImageKey && (
                          <img
                            src={waApi.mediaUrl(p.qrImageKey)}
                            alt="Stripe Dynamic QR"
                            className="size-16 rounded border border-border bg-white object-contain p-1"
                          />
                        )}
                        <div className="flex flex-col gap-0.5">
                          <span className="font-mono font-medium">{p.cfOrderId}</span>
                          {p.cfPaymentId && (
                            <span className="text-muted-foreground">
                              PaymentIntent: {p.cfPaymentId} {p.bankReference ? `· Ref ${p.bankReference}` : ""}
                            </span>
                          )}
                          {p.paymentUrl && (
                            <a
                              href={p.paymentUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-primary underline underline-offset-2"
                            >
                              Open Stripe Checkout Link
                            </a>
                          )}
                          {p.failureReason && (
                            <span className="text-destructive">{p.failureReason}</span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge variant="outline">{p.status}</Badge>
                        <span className="font-semibold tabular-nums">
                          {formatMoney(p.amountCents, p.currency)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {detail.refunds.length > 0 && (
                <div className="flex flex-col gap-1.5 rounded-xl border border-border bg-muted/20 p-3 text-xs">
                  <span className="font-semibold">Refund Records</span>
                  {detail.refunds.map((r) => (
                    <div key={r.id} className="flex items-center justify-between">
                      <span>
                        {r.cfRefundId} · {r.reason}
                      </span>
                      <Badge variant="outline">
                        {r.status} · {formatMoney(r.amountCents, order.currency)}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <Separator />

            {/* Delivery & Tracking Form */}
            <form
              onSubmit={(e) => {
                e.preventDefault()
                updateMutation.mutate()
              }}
              className="flex flex-col gap-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="flex items-center gap-1.5 text-sm font-semibold">
                  <TruckIcon className="size-4" /> Order &amp; Delivery Tracking
                </h4>
                {order.status !== "cancelled" && order.status !== "refunded" && (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={createDelhiveryMutation.isPending}
                      onClick={() => createDelhiveryMutation.mutate(false)}
                    >
                      {createDelhiveryMutation.isPending ? (
                        <Loader2Icon className="me-1.5 size-3.5 animate-spin" />
                      ) : (
                        <PackageCheckIcon className="me-1.5 size-3.5" />
                      )}
                      {trackingId ? "Delhivery AWB" : "Generate Delhivery AWB"}
                    </Button>
                    {trackingId && (
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled={syncDelhiveryMutation.isPending}
                        onClick={() => syncDelhiveryMutation.mutate(false)}
                      >
                        {syncDelhiveryMutation.isPending ? (
                          <Loader2Icon className="me-1.5 size-3.5 animate-spin" />
                        ) : (
                          <RefreshCwIcon className="me-1.5 size-3.5" />
                        )}
                        Sync Tracking
                      </Button>
                    )}
                    {trackingId && courierName.toLowerCase().includes("test") && deliveryStatus !== "delivered" && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={syncDelhiveryMutation.isPending}
                        onClick={() => syncDelhiveryMutation.mutate(true)}
                      >
                        Advance Test Stage
                      </Button>
                    )}
                  </div>
                )}
              </div>

              {trackingUrl && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/20 bg-primary/5 px-3 py-2 text-xs">
                  <div className="flex flex-col">
                    <span className="font-semibold text-foreground">
                      {courierName || "Courier"} · AWB {trackingId}
                    </span>
                    <span className="text-muted-foreground">
                      Delivery stage: {DELIVERY_STATUS_LABELS[deliveryStatus]}
                    </span>
                  </div>
                  <a
                    href={trackingUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-medium text-primary underline underline-offset-2"
                  >
                    Open Live Tracking Link <ExternalLinkIcon className="size-3.5" />
                  </a>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1.5">
                  <Label>Order Status</Label>
                  <Select value={status} onValueChange={(v) => setStatus(v as OrderStatus)}>
                    <SelectTrigger>
                      <SelectValue>{ORDER_STATUS_LABELS[status]}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {ORDER_STATUSES.map((s) => (
                        <SelectItem key={s} value={s}>
                          {ORDER_STATUS_LABELS[s]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="flex flex-col gap-1.5">
                  <Label>Delivery Status</Label>
                  <Select
                    value={deliveryStatus}
                    onValueChange={(v) => setDeliveryStatus(v as DeliveryStatus)}
                  >
                    <SelectTrigger>
                      <SelectValue>{DELIVERY_STATUS_LABELS[deliveryStatus]}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {DELIVERY_STATUSES.map((s) => (
                        <SelectItem key={s} value={s}>
                          {DELIVERY_STATUS_LABELS[s]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="ord-courier">Courier / Carrier</Label>
                  <Input
                    id="ord-courier"
                    value={courierName}
                    onChange={(e) => setCourierName(e.target.value)}
                    placeholder="e.g. ST Courier, DTDC"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="ord-tracking-id">Tracking ID</Label>
                  <Input
                    id="ord-tracking-id"
                    value={trackingId}
                    onChange={(e) => setTrackingId(e.target.value)}
                    placeholder="AWB / Docket number"
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="ord-tracking-url">Tracking URL</Label>
                <Input
                  id="ord-tracking-url"
                  value={trackingUrl}
                  onChange={(e) => setTrackingUrl(e.target.value)}
                  placeholder="https://..."
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="ord-notes">Internal / Delivery Notes</Label>
                <Textarea
                  id="ord-notes"
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>

              <div className="flex items-center justify-between pt-1">
                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Checkbox
                    checked={notifyWhatsapp}
                    onCheckedChange={(checked) => setNotifyWhatsapp(!!checked)}
                  />
                  Send status/tracking update on WhatsApp
                </label>

                <Button type="submit" size="sm" disabled={updateMutation.isPending}>
                  {updateMutation.isPending && (
                    <Loader2Icon className="me-1.5 size-3.5 animate-spin" />
                  )}
                  Save Status &amp; Tracking
                </Button>
              </div>
            </form>

            {order.status !== "cancelled" && order.status !== "refunded" && (
              <>
                <Separator />
                <div className="flex flex-col gap-2.5 rounded-xl border border-destructive/30 bg-destructive/5 p-3.5">
                  <h4 className="flex items-center gap-1.5 text-xs font-semibold text-destructive">
                    <RotateCcwIcon className="size-3.5" /> Cancellation &amp; Refund Control
                  </h4>
                  <div className="flex gap-2">
                    <Input
                      value={cancelReason}
                      onChange={(e) => setCancelReason(e.target.value)}
                      placeholder="Cancellation reason (required for audit log)"
                    />
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      disabled={cancelMutation.isPending}
                      onClick={() => cancelMutation.mutate()}
                    >
                      {cancelMutation.isPending && (
                        <Loader2Icon className="me-1.5 size-3.5 animate-spin" />
                      )}
                      {order.paymentStatus === "paid" ? "Cancel & Refund" : "Cancel Order"}
                    </Button>
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  )
}
