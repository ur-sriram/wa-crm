import { useEffect, useState } from "react"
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select"
import { Loader2Icon } from "lucide-react"
import { adjustInventoryStock } from "../hooks/use-inventory"
import type { InventoryRowDto } from "../hooks/use-inventory"

export function StockAdjustSheet({
  workspaceId,
  item,
  onOpenChange,
}: {
  workspaceId: string
  item: InventoryRowDto | null
  onOpenChange: (open: boolean) => void
}) {
  const queryClient = useQueryClient()
  const [mode, setMode] = useState<"add" | "deduct" | "set">("add")
  const [quantity, setQuantity] = useState("10")
  const [reason, setReason] = useState("")

  useEffect(() => {
    if (item) {
      setMode("add")
      setQuantity("10")
      setReason("")
    }
  }, [item?.key])

  const adjustMutation = useMutation({
    mutationFn: () =>
      adjustInventoryStock({
        data: {
          workspaceId,
          productId: item!.productId,
          variantId: item!.variantId,
          mode,
          quantity: Math.max(0, Number.parseInt(quantity || "0", 10) || 0),
          reason: reason.trim(),
        },
      }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["inventory", workspaceId] })
      queryClient.invalidateQueries({ queryKey: ["inventory-movements", workspaceId] })
      queryClient.invalidateQueries({ queryKey: ["products", workspaceId] })
      queryClient.invalidateQueries({ queryKey: ["dashboard-metrics", workspaceId] })
      toast.success(`Stock updated to ${res.balanceAfter}`)
      onOpenChange(false)
    },
    onError: (err: any) => toast.error(err?.message ?? "Couldn't adjust stock."),
  })

  return (
    <Sheet open={!!item} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Adjust stock</SheetTitle>
          <SheetDescription>
            {item ? `${item.productName}${item.variantName ? ` — ${item.variantName}` : ""} (${item.sku})` : ""}
          </SheetDescription>
        </SheetHeader>

        {item && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              adjustMutation.mutate()
            }}
            className="flex flex-col gap-4 px-6 py-4"
          >
            <div className="rounded-xl border border-border bg-muted/30 p-3 text-sm">
              Current available stock: <span className="font-semibold tabular-nums">{item.stockQuantity}</span>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label>Adjustment type</Label>
              <Select value={mode} onValueChange={(v) => setMode(v as typeof mode)}>
                <SelectTrigger>
                  <SelectValue>
                    {mode === "add"
                      ? "Add stock (Restock)"
                      : mode === "deduct"
                        ? "Deduct stock"
                        : "Set exact count"}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="add">Add stock (Restock)</SelectItem>
                  <SelectItem value="deduct">Deduct stock</SelectItem>
                  <SelectItem value="set">Set exact count</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="adj-qty">Quantity</Label>
              <Input
                id="adj-qty"
                type="number"
                min="0"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                required
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="adj-reason">Reason (logged in movement ledger)</Label>
              <Input
                id="adj-reason"
                placeholder="e.g. New warehouse arrival, physical count correction"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                required
              />
            </div>

            <SheetFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!reason.trim() || adjustMutation.isPending}>
                {adjustMutation.isPending && <Loader2Icon className="animate-spin" />}
                Update stock
              </Button>
            </SheetFooter>
          </form>
        )}
      </SheetContent>
    </Sheet>
  )
}
