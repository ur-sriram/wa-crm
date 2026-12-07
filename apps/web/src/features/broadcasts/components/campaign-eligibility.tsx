import { Input } from "@workspace/ui/components/input"
import { AlertTriangleIcon, ClockIcon } from "lucide-react"

export interface CampaignEligibility {
  eligibleCount: number
  usable: boolean
  usableAfter: Date | string | null
  recentlyUsed: boolean
  ceiling: number
  overCeiling: boolean
}

export function CampaignEligibilityNotice({
  eligibility,
  sessionLimit,
  needsTypedConfirm,
  blockedByList,
  confirmText,
  onConfirmTextChange,
}: {
  eligibility: CampaignEligibility
  sessionLimit?: { remainingToday: number; warmUpPercent: number }
  needsTypedConfirm: boolean
  blockedByList: boolean
  confirmText: string
  onConfirmTextChange: (value: string) => void
}) {
  return (
    <>
      <div className="flex flex-col gap-1 rounded-md border p-3 text-xs">
        <p className="font-medium">
          {eligibility.eligibleCount} eligible recipient
          {eligibility.eligibleCount === 1 ? "" : "s"}
          <span className="font-normal text-muted-foreground">
            {" "}
            (after suppression, ownership, and cooldown filtering — not the
            list&apos;s raw size)
          </span>
        </p>
        {sessionLimit && eligibility.eligibleCount > sessionLimit.remainingToday && (
          <p className="flex items-start gap-1 text-muted-foreground">
            <ClockIcon className="mt-0.5 size-3.5 shrink-0" />
            <span>
              This number can send {sessionLimit.remainingToday} more today
              {sessionLimit.warmUpPercent < 100
                ? ` (still warming up, ${sessionLimit.warmUpPercent}% of the full limit)`
                : ""}
              . The other {eligibility.eligibleCount - sessionLimit.remainingToday} go out
              over the next few days.
            </span>
          </p>
        )}
        {!eligibility.usable && eligibility.usableAfter && (
          <p className="flex items-center gap-1 text-amber-600 dark:text-amber-500">
            <ClockIcon className="size-3.5" />
            {eligibility.recentlyUsed
              ? "This list was broadcast to recently — usable again at"
              : "This list is still aging — usable at"}{" "}
            {new Date(eligibility.usableAfter).toLocaleString()}.
          </p>
        )}
        {eligibility.overCeiling && (
          <p className="flex items-center gap-1 text-destructive">
            <AlertTriangleIcon className="size-3.5" />
            Exceeds this workspace&apos;s broadcast limit of {eligibility.ceiling}.
            Split into multiple lists/campaigns.
          </p>
        )}
        {eligibility.eligibleCount === 0 && (
          <p className="flex items-center gap-1 text-destructive">
            <AlertTriangleIcon className="size-3.5" />
            Everyone in this list is suppressed, on cooldown, or owned by
            another list.
          </p>
        )}
      </div>

      {needsTypedConfirm && !blockedByList && (
        <div className="flex flex-col gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/5 p-3">
          <label htmlFor="confirm-recipient-count" className="text-xs font-medium">
            This will message {eligibility.eligibleCount} people. Type{" "}
            <span className="font-mono">{eligibility.eligibleCount}</span> to confirm.
          </label>
          <Input
            id="confirm-recipient-count"
            inputMode="numeric"
            autoComplete="off"
            value={confirmText}
            onChange={(e) => onConfirmTextChange(e.target.value)}
            placeholder={String(eligibility.eligibleCount)}
            className="h-8"
          />
        </div>
      )}
    </>
  )
}
