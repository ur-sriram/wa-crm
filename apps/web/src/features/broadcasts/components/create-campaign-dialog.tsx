import { useEffect, useState } from "react"
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import type { z } from "zod"
import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { Button } from "@workspace/ui/components/button"
import { Input } from "@workspace/ui/components/input"
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@workspace/ui/components/form"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet"
import { MegaphoneIcon, Loader2Icon } from "lucide-react"
import { getSessions } from "@/features/integrations/hooks/use-sessions"
import { getContactLists, getListEligibility } from "@/features/contact-lists/hooks/use-contact-lists"
import { getSendingLimits } from "@/features/broadcasts/hooks/use-broadcasts"
import { createCampaignSchema } from "@/lib/schemas"
import { TYPE_TO_CONFIRM_THRESHOLD } from "../lib/confirm"
import type { CreateCampaignInput, BroadcastCampaignInput } from "@/lib/schemas"
import { CampaignEligibilityNotice } from "./campaign-eligibility"

export type { BroadcastCampaignInput } from "@/lib/schemas"

function toLocalInputValue(date: Date) {
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function CreateCampaignDialog({
  workspaceId,
  onCreate,
  open: openProp,
  onOpenChange: onOpenChangeProp,
  initialWaSessionId,
  initialContactListId,
  hideTrigger,
}: {
  workspaceId: string
  onCreate: (data: BroadcastCampaignInput) => Promise<unknown>
  open?: boolean
  onOpenChange?: (open: boolean) => void
  initialWaSessionId?: string
  initialContactListId?: string
  hideTrigger?: boolean
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const open = openProp ?? uncontrolledOpen
  const setOpen = onOpenChangeProp ?? setUncontrolledOpen
  const [submitting, setSubmitting] = useState(false)
  const [confirmText, setConfirmText] = useState("")

  const form = useForm<CreateCampaignInput>({
    resolver: zodResolver(createCampaignSchema),
    mode: "onTouched",
    defaultValues: {
      name: "",
      messageText: "",
      waSessionId: "",
      contactListId: "",
      scheduledAt: "",
    },
  })

  useEffect(() => {
    if (open) {
      if (initialWaSessionId) form.setValue("waSessionId", initialWaSessionId)
      if (initialContactListId) form.setValue("contactListId", initialContactListId)
    }
  }, [open])

  const {
    data: sessions = [],
    isLoading: sessionsLoading,
    isError: sessionsError,
  } = useQuery({
    queryKey: ["sessions", workspaceId],
    queryFn: () => getSessions({ data: { workspaceId } }),
    enabled: open,
  })

  const { data: allLists = [], isLoading: listsLoading } = useQuery({
    queryKey: ["contact-lists", workspaceId],
    queryFn: () => getContactLists({ data: { workspaceId } }),
    enabled: open,
  })
  const lists = allLists.filter((l) => l.status !== "archived")

  const watchContactListId = form.watch("contactListId")
  const watchWaSessionId = form.watch("waSessionId")

  const { data: sendingLimits = [] } = useQuery({
    queryKey: ["sending-limits", workspaceId],
    queryFn: () => getSendingLimits({ data: { workspaceId } }),
    enabled: open,
    staleTime: 60_000,
  })
  const sessionLimit = sendingLimits.find((l) => l.id === watchWaSessionId)
  const watchScheduledAt = form.watch("scheduledAt")

  const { data: eligibility, isFetching: eligibilityLoading } = useQuery({
    queryKey: ["list-eligibility", workspaceId, watchContactListId],
    queryFn: () => getListEligibility({ data: { workspaceId, listId: watchContactListId } }),
    enabled: open && Boolean(watchContactListId),
  })

  useEffect(() => setConfirmText(""), [watchContactListId, eligibility?.eligibleCount])

  const needsTypedConfirm = Boolean(
    eligibility && eligibility.eligibleCount >= TYPE_TO_CONFIRM_THRESHOLD
  )
  const typedConfirmOk =
    !needsTypedConfirm || Number(confirmText.trim()) === eligibility?.eligibleCount

  const minSendAt = toLocalInputValue(new Date(Date.now() + 60_000))
  const isPast =
    Boolean(watchScheduledAt) && new Date(watchScheduledAt!).getTime() <= Date.now()

  function reset() {
    form.reset()
    setConfirmText("")
  }

  const blockedByList = Boolean(
    eligibility && (eligibility.overCeiling || !eligibility.usable || eligibility.eligibleCount === 0)
  )

  async function onSubmit(data: z.infer<typeof createCampaignSchema>) {
    setSubmitting(true)
    try {
      await onCreate({
        waSessionId: data.waSessionId,
        name: data.name.trim(),
        messageText: data.messageText.trim(),
        contactListId: data.contactListId,
        scheduledAt: data.scheduledAt
          ? Math.floor(new Date(data.scheduledAt).getTime() / 1000)
          : undefined,
        confirmedRecipientCount: needsTypedConfirm ? eligibility?.eligibleCount : undefined,
      })
      reset()
      setOpen(false)
    } catch {
      // Global mutation handler toasts the error
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      {!hideTrigger && (
        <Button type="button" onClick={() => setOpen(true)}>
          <MegaphoneIcon />
          New Broadcast
        </Button>
      )}
      <SheetContent side="right" className="sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>Create Broadcast</SheetTitle>
          <SheetDescription>
            Broadcasts target a contact list, not raw contacts -- recipients are
            messaged one at a time with a randomized delay to keep the session
            safe.
          </SheetDescription>
        </SheetHeader>
        <Form {...form}>
          <form
            onSubmit={form.handleSubmit(onSubmit)}
            className="flex flex-1 flex-col gap-4 overflow-y-auto px-6 py-4"
          >
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Campaign name</FormLabel>
                  <FormControl>
                    <Input id="campaign-name" placeholder="e.g. September promo" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="waSessionId"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>WhatsApp session</FormLabel>
                  <Select
                    value={field.value}
                    onValueChange={(value) => field.onChange(value ?? "")}
                    disabled={sessionsLoading || sessionsError || sessions.length === 0}
                  >
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue>
                          {(v) =>
                            v
                              ? (sessions.find((s) => s.id === v)?.label ?? "")
                              : sessionsLoading
                                ? "Loading sessions..."
                                : sessionsError
                                  ? "Couldn't load sessions"
                                  : sessions.length === 0
                                    ? "No WhatsApp sessions yet"
                                    : "Select a session to send from"
                          }
                        </SelectValue>
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {sessions.map((s) => (
                        <SelectItem key={s.id} value={s.id}>{s.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {sessionsError ? (
                    <p className="text-xs text-destructive">
                      We couldn&apos;t load your WhatsApp sessions. Close and reopen this form to try again.
                    </p>
                  ) : sessions.length === 0 && !sessionsLoading ? (
                    <p className="text-xs text-muted-foreground">
                      Connect WhatsApp in{" "}
                      <Link to="/integrations" className="font-medium text-foreground underline underline-offset-2" onClick={() => setOpen(false)}>
                        Integrations
                      </Link>{" "}before creating a broadcast.
                    </p>
                  ) : null}
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="messageText"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Message</FormLabel>
                  <FormControl>
                    <textarea
                      id="campaign-message"
                      className="min-h-24 resize-none rounded-md border bg-transparent px-3 py-2 text-sm shadow-xs outline-none focus-visible:ring-3 focus-visible:ring-ring/30"
                      placeholder="Hi {{firstName}}, ... -- must include {{name}}, {{firstName}} or {{phone}} so each recipient gets a personalized message."
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="scheduledAt"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Send at (optional)</FormLabel>
                  <FormControl>
                    <Input id="campaign-schedule" type="datetime-local" min={minSendAt} {...field} />
                  </FormControl>
                  {isPast && (
                    <p role="alert" className="text-xs font-medium text-destructive">
                      Pick a time in the future.
                    </p>
                  )}
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="contactListId"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Contact list</FormLabel>
                  <Select
                    value={field.value}
                    onValueChange={(value) => field.onChange(value ?? "")}
                    disabled={listsLoading || lists.length === 0}
                  >
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue>
                          {(v) =>
                            v
                              ? (lists.find((l) => l.id === v)?.name ?? "")
                              : listsLoading
                                ? "Loading lists..."
                                : lists.length === 0
                                  ? "No contact lists yet"
                                  : "Select a contact list"
                          }
                        </SelectValue>
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {lists.map((l) => (
                        <SelectItem key={l.id} value={l.id}>{l.name} ({l.stats.owned} approved)</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {lists.length === 0 && !listsLoading ? (
                    <p className="text-xs text-muted-foreground">
                      Create a{" "}
                      <Link to="/contacts" search={{ tab: "lists" }} className="font-medium text-foreground underline underline-offset-2" onClick={() => setOpen(false)}>
                        contact list
                      </Link>{" "}first -- broadcasts can only target a list, never raw contacts.
                    </p>
                  ) : null}
                  <FormMessage />
                </FormItem>
              )}
            />

            {watchContactListId && eligibility && !eligibilityLoading && (
              <CampaignEligibilityNotice
                eligibility={eligibility}
                sessionLimit={sessionLimit}
                needsTypedConfirm={needsTypedConfirm}
                blockedByList={blockedByList}
                confirmText={confirmText}
                onConfirmTextChange={setConfirmText}
              />
            )}

            <SheetFooter>
              <Button
                type="submit"
                disabled={
                  submitting ||
                  !form.formState.isValid ||
                  isPast ||
                  blockedByList ||
                  eligibilityLoading ||
                  !typedConfirmOk
                }
              >
                {submitting && <Loader2Icon className="animate-spin" />}
                {submitting
                  ? "Creating..."
                  : watchScheduledAt
                    ? "Schedule broadcast"
                    : "Send now"}
              </Button>
            </SheetFooter>
          </form>
        </Form>
      </SheetContent>
    </Sheet>
  )
}
