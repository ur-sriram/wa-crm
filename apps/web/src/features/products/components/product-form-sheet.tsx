import { useEffect, useRef, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet"
import { Button } from "@workspace/ui/components/button"
import { Input } from "@workspace/ui/components/input"
import { Label } from "@workspace/ui/components/label"
import { Textarea } from "@workspace/ui/components/textarea"
import { Switch } from "@workspace/ui/components/switch"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select"
import { Loader2Icon, PlusIcon, TrashIcon, UploadIcon } from "lucide-react"
import { fileToBase64 } from "@/lib/file-utils"
import { serverUploadMedia } from "@/lib/wa-server"
import { waApi } from "@/lib/wa-api"
import { saveProduct } from "../hooks/use-products"
import type { ProductDto } from "../hooks/use-products"

interface VariantDraft {
  id?: string
  sku: string
  name: string
  priceRupees: string
  mrpRupees: string
  stockQuantity: string
  lowStockThreshold: string
  status: "active" | "inactive" | "unavailable"
}

function rupeesToPaise(val: string): number {
  const num = Number.parseFloat(val)
  if (!Number.isFinite(num) || num < 0) return 0
  return Math.round(num * 100)
}

function paiseToRupeesStr(cents: number | null | undefined): string {
  if (cents == null) return ""
  return (cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)
}

export function ProductFormSheet({
  workspaceId,
  product,
  open,
  onOpenChange,
}: {
  workspaceId: string
  product: ProductDto | null
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const queryClient = useQueryClient()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)

  const [sku, setSku] = useState("")
  const [name, setName] = useState("")
  const [division, setDivision] = useState("")
  const [category, setCategory] = useState("")
  const [brand, setBrand] = useState("")
  const [description, setDescription] = useState("")
  const [priceRupees, setPriceRupees] = useState("")
  const [mrpRupees, setMrpRupees] = useState("")
  const [stockQuantity, setStockQuantity] = useState("10")
  const [lowStockThreshold, setLowStockThreshold] = useState("5")
  const [status, setStatus] = useState<"active" | "inactive" | "unavailable" | "archived">("active")
  const [imageKey, setImageKey] = useState<string | null>(null)
  const [imageUrl, setImageUrl] = useState("")
  const [hasVariants, setHasVariants] = useState(false)
  const [variants, setVariants] = useState<VariantDraft[]>([])

  useEffect(() => {
    if (!open) return
    if (product) {
      setSku(product.sku)
      setName(product.name)
      setDivision(product.division ?? "")
      setCategory(product.category ?? "")
      setBrand(product.brand ?? "")
      setDescription(product.description ?? "")
      setPriceRupees(paiseToRupeesStr(product.priceCents))
      setMrpRupees(paiseToRupeesStr(product.originalPriceCents))
      setStockQuantity(String(product.stockQuantity))
      setLowStockThreshold(String(product.lowStockThreshold))
      setStatus(product.status)
      setImageKey(product.imageKey)
      setImageUrl(product.imageUrl ?? "")
      setHasVariants(product.hasVariants)
      setVariants(
        product.variants.map((v) => ({
          id: v.id,
          sku: v.sku,
          name: v.name,
          priceRupees: paiseToRupeesStr(v.priceCents),
          mrpRupees: paiseToRupeesStr(v.originalPriceCents),
          stockQuantity: String(v.stockQuantity),
          lowStockThreshold: String(v.lowStockThreshold),
          status: v.status === "archived" ? "inactive" : v.status,
        })),
      )
    } else {
      setSku("")
      setName("")
      setDivision("")
      setCategory("")
      setBrand("")
      setDescription("")
      setPriceRupees("")
      setMrpRupees("")
      setStockQuantity("10")
      setLowStockThreshold("5")
      setStatus("active")
      setImageKey(null)
      setImageUrl("")
      setHasVariants(false)
      setVariants([])
    }
  }, [open, product])

  const saveMutation = useMutation({
    mutationFn: () =>
      saveProduct({
        data: {
          workspaceId,
          id: product?.id,
          sku: sku.trim(),
          name: name.trim(),
          division: division.trim() || null,
          category: category.trim() || null,
          brand: brand.trim() || null,
          description: description.trim() || null,
          priceCents: rupeesToPaise(priceRupees),
          originalPriceCents: mrpRupees.trim() ? rupeesToPaise(mrpRupees) : null,
          stockQuantity: Math.max(0, Number.parseInt(stockQuantity || "0", 10) || 0),
          lowStockThreshold: Math.max(0, Number.parseInt(lowStockThreshold || "5", 10) || 0),
          imageKey,
          imageUrl: imageUrl.trim() || null,
          status,
          hasVariants,
          variants: hasVariants
            ? variants.map((v) => ({
                id: v.id,
                sku: v.sku.trim(),
                name: v.name.trim(),
                priceCents: rupeesToPaise(v.priceRupees),
                originalPriceCents: v.mrpRupees.trim() ? rupeesToPaise(v.mrpRupees) : null,
                stockQuantity: Math.max(0, Number.parseInt(v.stockQuantity || "0", 10) || 0),
                lowStockThreshold: Math.max(0, Number.parseInt(v.lowStockThreshold || "5", 10) || 0),
                status: v.status,
              }))
            : [],
        },
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["products", workspaceId] })
      queryClient.invalidateQueries({ queryKey: ["inventory", workspaceId] })
      queryClient.invalidateQueries({ queryKey: ["dashboard-metrics", workspaceId] })
      toast.success(product ? "Product updated" : "Product created")
      onOpenChange(false)
    },
    onError: (err: any) => toast.error(err?.message ?? "Couldn't save product."),
  })

  async function handleImageUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ""
    if (!file) return
    setUploading(true)
    try {
      const res = await serverUploadMedia({
        data: {
          fileBase64: await fileToBase64(file),
          fileName: file.name,
          fileMime: file.type || "image/png",
        },
      })
      setImageKey(res.mediaKey)
      toast.success("Product image uploaded")
    } catch (err: any) {
      toast.error(err?.message ?? "Image upload failed.")
    } finally {
      setUploading(false)
    }
  }

  function addVariantRow() {
    const baseSku = sku.trim().toUpperCase() || "SKU"
    setVariants((cur) => [
      ...cur,
      {
        sku: `${baseSku}-V${cur.length + 1}`,
        name: "",
        priceRupees: priceRupees || "0",
        mrpRupees,
        stockQuantity: "10",
        lowStockThreshold: lowStockThreshold || "5",
        status: "active",
      },
    ])
  }

  const previewSrc = imageKey ? waApi.mediaUrl(imageKey) : imageUrl.trim() || null

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>{product ? "Edit product" : "Add product"}</SheetTitle>
          <SheetDescription>
            Changes to prices, stock, and availability reflect immediately in WhatsApp AI searches.
          </SheetDescription>
        </SheetHeader>

        <form
          onSubmit={(e) => {
            e.preventDefault()
            saveMutation.mutate()
          }}
          className="flex flex-col gap-4 px-6 py-4"
        >
          <div className="flex items-center gap-4">
            <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border bg-muted">
              {previewSrc ? (
                <img src={previewSrc} alt={name || "Product"} className="size-full object-cover" />
              ) : (
                <span className="text-xs text-muted-foreground">No img</span>
              )}
            </div>
            <div className="flex flex-1 flex-col gap-2">
              <div className="flex gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  className="hidden"
                  onChange={handleImageUpload}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <UploadIcon />
                  {uploading ? "Uploading…" : "Upload image"}
                </Button>
                {imageKey && (
                  <Button type="button" variant="ghost" size="sm" onClick={() => setImageKey(null)}>
                    Clear upload
                  </Button>
                )}
              </div>
              <Input
                placeholder="Or paste CDN image URL (https://...)"
                value={imageUrl}
                onChange={(e) => setImageUrl(e.target.value)}
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="prod-sku">Product ID / SKU</Label>
              <Input
                id="prod-sku"
                placeholder="e.g. PLS-0214"
                value={sku}
                onChange={(e) => setSku(e.target.value)}
                required
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>Availability</Label>
              <Select
                value={status}
                onValueChange={(v) => setStatus(v as typeof status)}
              >
                <SelectTrigger>
                  <SelectValue>
                    {status === "active"
                      ? "Active"
                      : status === "inactive"
                        ? "Inactive"
                        : status === "unavailable"
                          ? "Unavailable"
                          : "Archived"}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="inactive">Inactive</SelectItem>
                  <SelectItem value="unavailable">Unavailable</SelectItem>
                  <SelectItem value="archived">Archived</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="prod-name">Product Name</Label>
            <Input
              id="prod-name"
              placeholder="e.g. PLS MERIVA Full Triply Gravy Pot (Langdi)"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="prod-brand">Brand</Label>
              <Input
                id="prod-brand"
                placeholder="e.g. PLS MERIVA"
                value={brand}
                onChange={(e) => setBrand(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="prod-category">Category</Label>
              <Input
                id="prod-category"
                placeholder="e.g. Hot Box & Lunch Box"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="prod-division">Division</Label>
              <Input
                id="prod-division"
                placeholder="Kitchen Cookware"
                value={division}
                onChange={(e) => setDivision(e.target.value)}
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="prod-desc">Description</Label>
            <Textarea
              id="prod-desc"
              className="min-h-20"
              placeholder="Materials, dimensions, compatibility, warranty..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div className="flex items-center justify-between rounded-xl border border-border p-3">
            <div>
              <Label className="text-sm font-medium">Multiple sizes / variants</Label>
              <p className="text-xs text-muted-foreground">
                Enable to track separate prices, SKUs, and stock per variant (e.g. Small, Medium, Large).
              </p>
            </div>
            <Switch
              checked={hasVariants}
              onCheckedChange={(checked) => {
                setHasVariants(checked)
                if (checked && variants.length === 0) addVariantRow()
              }}
            />
          </div>

          {!hasVariants ? (
            <div className="grid gap-3 sm:grid-cols-4">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="prod-price">Price (₹)</Label>
                <Input
                  id="prod-price"
                  type="number"
                  step="0.01"
                  min="0"
                  value={priceRupees}
                  onChange={(e) => setPriceRupees(e.target.value)}
                  required
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="prod-mrp">MRP (₹)</Label>
                <Input
                  id="prod-mrp"
                  type="number"
                  step="0.01"
                  min="0"
                  value={mrpRupees}
                  onChange={(e) => setMrpRupees(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="prod-stock">Stock Qty</Label>
                <Input
                  id="prod-stock"
                  type="number"
                  min="0"
                  value={stockQuantity}
                  onChange={(e) => setStockQuantity(e.target.value)}
                  required
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="prod-low">Low Alert</Label>
                <Input
                  id="prod-low"
                  type="number"
                  min="0"
                  value={lowStockThreshold}
                  onChange={(e) => setLowStockThreshold(e.target.value)}
                />
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-3 rounded-xl border border-border p-3">
              <div className="flex items-center justify-between">
                <Label className="text-sm font-semibold">Variants ({variants.length})</Label>
                <Button type="button" variant="outline" size="sm" onClick={addVariantRow}>
                  <PlusIcon />
                  Add variant
                </Button>
              </div>
              <div className="flex flex-col gap-2">
                {variants.map((v, idx) => (
                  <div
                    key={v.id ?? `new-${idx}`}
                    className="grid grid-cols-12 items-end gap-2 rounded-lg border border-border bg-muted/20 p-2"
                  >
                    <div className="col-span-4 flex flex-col gap-1">
                      <Label className="text-[11px]">Size / Option</Label>
                      <Input
                        placeholder="e.g. 20CM/1.8L"
                        value={v.name}
                        onChange={(e) =>
                          setVariants((cur) =>
                            cur.map((item, i) => (i === idx ? { ...item, name: e.target.value } : item)),
                          )
                        }
                        required
                      />
                    </div>
                    <div className="col-span-3 flex flex-col gap-1">
                      <Label className="text-[11px]">Variant SKU</Label>
                      <Input
                        placeholder="PMG20"
                        value={v.sku}
                        onChange={(e) =>
                          setVariants((cur) =>
                            cur.map((item, i) => (i === idx ? { ...item, sku: e.target.value } : item)),
                          )
                        }
                        required
                      />
                    </div>
                    <div className="col-span-2 flex flex-col gap-1">
                      <Label className="text-[11px]">Price (₹)</Label>
                      <Input
                        type="number"
                        step="0.01"
                        min="0"
                        value={v.priceRupees}
                        onChange={(e) =>
                          setVariants((cur) =>
                            cur.map((item, i) =>
                              i === idx ? { ...item, priceRupees: e.target.value } : item,
                            ),
                          )
                        }
                        required
                      />
                    </div>
                    <div className="col-span-2 flex flex-col gap-1">
                      <Label className="text-[11px]">Stock</Label>
                      <Input
                        type="number"
                        min="0"
                        value={v.stockQuantity}
                        onChange={(e) =>
                          setVariants((cur) =>
                            cur.map((item, i) =>
                              i === idx ? { ...item, stockQuantity: e.target.value } : item,
                            ),
                          )
                        }
                        required
                      />
                    </div>
                    <div className="col-span-1 flex justify-end">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label="Remove variant"
                        onClick={() => setVariants((cur) => cur.filter((_, i) => i !== idx))}
                      >
                        <TrashIcon className="size-4" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <SheetFooter className="pt-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saveMutation.isPending}>
              {saveMutation.isPending && <Loader2Icon className="animate-spin" />}
              {product ? "Save product" : "Create product"}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  )
}
