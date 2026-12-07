import { useEffect, useMemo, useRef, useState } from "react"
import type { KeyboardEvent } from "react"
import { Button } from "@workspace/ui/components/button"
import { Textarea } from "@workspace/ui/components/textarea"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu"
import {
  PaperclipIcon,
  SendIcon,
  LoaderCircleIcon,
  PlusIcon,
  BarChart3Icon,
  MapPinIcon,
  UserRoundIcon,
} from "lucide-react"
import { toast } from "sonner"
import { EmojiPicker } from "./emoji-picker"
import { MediaSendDialog } from "./media-send-dialog"
import type { AttachmentType } from "./media-send-dialog"
import { ShareExtrasDialog } from "./share-extras-dialog"

export function MessageComposer({
  disabled,
  disabledReason,
  onSend,
  onSendMedia,
  onSendMediaKey,
  workspaceId,
  contact,
  draftKey,
  onSendPoll,
  onSendLocation,
  onSendContactCard,
  onTyping,
}: {
  disabled?: boolean
  disabledReason?: string
  onSend: (text: string) => Promise<unknown>
  onSendMedia?: (
    file: File,
    type: AttachmentType,
    caption?: string
  ) => Promise<unknown>
  onSendMediaKey?: (opts: {
    text?: string
    mediaKey: string
  }) => Promise<unknown>
  workspaceId?: string
  contact?: {
    name: string | null
    phoneNumber: string | null
    lifecycleStage: string | null
  } | null
  /** Retained for callers that still wire a template send hook; the composer
   * no longer exposes template picking, so this is intentionally unused. */
  onSendTemplate?: (opts: {
    templateId: string
    text?: string
    mediaKey: string
  }) => Promise<unknown>
  /** Key (e.g. the conversation id) whose draft this composer should persist. */
  draftKey?: string
  /** Poll / location / contact-card send options — shown as a "more" menu
   * next to the attach button when all three are supplied. */
  onSendPoll?: (opts: {
    name: string
    values: string[]
    selectableCount?: number
  }) => Promise<unknown>
  onSendLocation?: (opts: {
    latitude: number
    longitude: number
    name?: string
    address?: string
  }) => Promise<unknown>
  onSendContactCard?: (opts: {
    contacts: Array<{ displayName: string; vcard: string }>
  }) => Promise<unknown>
  /** Called on every keystroke — the caller (InboxLayout) debounces this
   * into WhatsApp "composing"/"paused" presence updates. */
  onTyping?: () => void
}) {
  const [text, setText] = useState("")
  const [sending, setSending] = useState(false)
  const [mediaDialogOpen, setMediaDialogOpen] = useState(false)
  const [shareDialogOpen, setShareDialogOpen] = useState(false)
  const [shareDialogTab, setShareDialogTab] = useState<"poll" | "location" | "contact">("poll")
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  // Keep one draft per conversation: text typed into the composer while
  // viewing conversation A must not bleed into conversation B, and should
  // come back when switching back before it's sent.
  const draftStore = useRef(new Map<string, string>())
  const textRef = useRef("")
  useEffect(() => {
    textRef.current = text
  }, [text])
  const activeDraftKey = useRef(draftKey ?? null)
  useEffect(() => {
    if (!draftKey) return
    const prev = activeDraftKey.current
    if (prev !== draftKey) {
      if (prev) {
        draftStore.current.set(prev, textRef.current)
      }
      activeDraftKey.current = draftKey
      setText(draftStore.current.get(draftKey) ?? "")
    }
  }, [draftKey])

  const placeholder = useMemo(() => {
    if (!contact?.name) return "Type a message…"
    const first = contact.name.split(/\s+/)[0]
    return `Message ${first}…`
  }, [contact?.name])

  async function submit() {
    const trimmed = text.trim()
    if (!trimmed || sending) return
    setSending(true)
    setText("") // clear immediately — the optimistic bubble in the thread is the feedback
    try {
      await onSend(trimmed)
      if (draftKey) draftStore.current.delete(draftKey)
    } catch (err: any) {
      toast.error(err?.message ?? "Message failed to send.")
      setText(trimmed) // give it back so nothing's lost
    } finally {
      setSending(false)
    }
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault()
      submit()
    }
  }

  // Inserts at the cursor (not just appended) so picking an emoji mid-word
  // behaves the way every chat app's picker does.
  function insertEmoji(emoji: string) {
    const el = textareaRef.current
    if (!el) {
      setText((t) => t + emoji)
      return
    }
    const start = el.selectionStart
    const end = el.selectionEnd
    const next = text.slice(0, start) + emoji + text.slice(end)
    setText(next)
    requestAnimationFrame(() => {
      el.focus()
      const pos = start + emoji.length
      el.setSelectionRange(pos, pos)
    })
  }

  async function handleSendFile(
    file: File,
    type: AttachmentType,
    caption?: string
  ) {
    if (!onSendMedia) return
    try {
      await onSendMedia(file, type, caption)
    } catch (err: any) {
      toast.error(err?.message ?? "Attachment failed to send.")
      throw err
    }
  }

  async function handleSendMediaKey(opts: { text?: string; mediaKey: string }) {
    if (!onSendMediaKey) return
    try {
      await onSendMediaKey(opts)
    } catch (err: any) {
      toast.error(err?.message ?? "Media failed to send.")
      throw err
    }
  }

  return (
    <div className="border-t border-border p-3">
      {disabled ? (
        <div className="rounded-xl bg-muted/50 px-3 py-2.5 text-center text-xs text-muted-foreground">
          {disabledReason ??
            "This session isn't connected — reconnect it from Sessions to reply."}
        </div>
      ) : (
        <div className="relative">
          <div className="flex items-end gap-1 rounded-3xl border border-border bg-background p-1.5 shadow-sm transition-colors focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30">
            <Button
              variant="ghost"
              size="icon"
              className="mb-0.5 shrink-0 text-muted-foreground"
              disabled={!onSendMedia && !onSendMediaKey}
              aria-label="Attach a file"
              title="Attach a file"
              onClick={() => setMediaDialogOpen(true)}
            >
              <PaperclipIcon />
            </Button>
            {(onSendPoll || onSendLocation || onSendContactCard) && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon"
                      className="mb-0.5 shrink-0 text-muted-foreground"
                      aria-label="Share more"
                      title="Share more"
                    />
                  }
                >
                  <PlusIcon />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" side="top">
                  {onSendPoll && (
                    <DropdownMenuItem
                      onClick={() => {
                        setShareDialogTab("poll")
                        setShareDialogOpen(true)
                      }}
                    >
                      <BarChart3Icon /> Poll
                    </DropdownMenuItem>
                  )}
                  {onSendLocation && (
                    <DropdownMenuItem
                      onClick={() => {
                        setShareDialogTab("location")
                        setShareDialogOpen(true)
                      }}
                    >
                      <MapPinIcon /> Location
                    </DropdownMenuItem>
                  )}
                  {onSendContactCard && (
                    <DropdownMenuItem
                      onClick={() => {
                        setShareDialogTab("contact")
                        setShareDialogOpen(true)
                      }}
                    >
                      <UserRoundIcon /> Contact
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            <Textarea
              ref={textareaRef}
              value={text}
              onChange={(e) => {
                setText(e.target.value)
                onTyping?.()
              }}
              onKeyDown={handleKeyDown}
              placeholder={placeholder}
              className="max-h-32 border-0 bg-transparent px-1 focus-visible:ring-0"
            />
            <div className="flex shrink-0 items-center">
              <EmojiPicker onPick={insertEmoji} />
              <Button
                size="icon"
                className="mr-0.5 mb-0.5 shrink-0"
                onClick={submit}
                disabled={!text.trim() || sending}
                aria-label="Send message"
                title="Send (Enter)"
              >
                {sending ? (
                  <LoaderCircleIcon className="animate-spin" />
                ) : (
                  <SendIcon />
                )}
              </Button>
            </div>
          </div>

          <div className="mt-1 flex items-center justify-between px-2 text-[10px] text-muted-foreground">
            <span>Enter to send · Shift+Enter for a new line</span>
          </div>
        </div>
      )}

      {workspaceId && (
        <MediaSendDialog
          open={mediaDialogOpen}
          onOpenChange={setMediaDialogOpen}
          workspaceId={workspaceId}
          onSendFile={handleSendFile}
          onSendMediaKey={handleSendMediaKey}
        />
      )}

      {workspaceId && (onSendPoll || onSendLocation || onSendContactCard) && (
        <ShareExtrasDialog
          key={shareDialogTab}
          open={shareDialogOpen}
          onOpenChange={setShareDialogOpen}
          workspaceId={workspaceId}
          defaultTab={shareDialogTab}
          onSendPoll={onSendPoll ?? (async () => {})}
          onSendLocation={onSendLocation ?? (async () => {})}
          onSendContacts={onSendContactCard ?? (async () => {})}
        />
      )}
    </div>
  )
}
