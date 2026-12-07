import { useEffect, useState } from "react"
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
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
  SheetTrigger,
} from "@workspace/ui/components/sheet"
import { EyeIcon, EyeOffIcon, KeyRoundIcon, Loader2Icon, UserPlusIcon } from "lucide-react"
import { inviteMemberSchema } from "@/lib/schemas"
import type { InviteMemberInput } from "@/lib/schemas"

interface RoleOption {
  id: string
  name: string
}

function generateStrongPassword() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%"
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  return Array.from(bytes, (b) => chars[b % chars.length]).join("")
}

export function InviteMemberDialog({
  roles,
  onInvite,
}: {
  roles: RoleOption[]
  onInvite: (data: {
    name?: string
    email: string
    password: string
    role: string
  }) => Promise<unknown>
}) {
  const [open, setOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [showPassword, setShowPassword] = useState(false)

  // `roles[0]` can be undefined if the workspace has no custom roles yet
  // -- plain indexing doesn't say so in `roles`' type, but an empty array
  // genuinely happens here.
  const defaultRole =
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    roles.find((r) => r.name === "Agent")?.name ?? roles[0]?.name ?? ""

  const form = useForm<InviteMemberInput>({
    resolver: zodResolver(inviteMemberSchema),
    defaultValues: { name: "", email: "", password: "", role: defaultRole },
  })

  useEffect(() => {
    if (!form.getValues("role") && defaultRole) {
      form.setValue("role", defaultRole)
    }
  }, [defaultRole, form])

  async function onSubmit(data: InviteMemberInput) {
    setSubmitting(true)
    try {
      await onInvite({
        name: data.name?.trim() || undefined,
        email: data.email.trim(),
        password: data.password,
        role: data.role,
      })
      form.reset({ name: "", email: "", password: "", role: defaultRole })
      setShowPassword(false)
      setOpen(false)
    } catch {
      // Global mutation handler toasts the error
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger render={<Button size="sm" />}>
        <UserPlusIcon />
        Add member
      </SheetTrigger>
      <SheetContent side="right">
        <SheetHeader>
          <SheetTitle>Add team member</SheetTitle>
          <SheetDescription>
            Create login credentials and assign a role immediately — no pending email confirmation
            needed.
          </SheetDescription>
        </SheetHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="flex flex-col gap-4 px-6 py-4">
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Name (optional)</FormLabel>
                  <FormControl>
                    <Input
                      id="invite-name"
                      placeholder="e.g. Priya Sharma"
                      autoFocus
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="email"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Email</FormLabel>
                  <FormControl>
                    <Input
                      id="invite-email"
                      type="email"
                      placeholder="teammate@company.com"
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="password"
              render={({ field }) => (
                <FormItem>
                  <div className="flex items-center justify-between gap-2">
                    <FormLabel>Password</FormLabel>
                    <button
                      type="button"
                      onClick={() => {
                        form.setValue("password", generateStrongPassword(), {
                          shouldValidate: true,
                        })
                        setShowPassword(true)
                      }}
                      className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                    >
                      <KeyRoundIcon className="size-3" />
                      Generate
                    </button>
                  </div>
                  <FormControl>
                    <div className="relative">
                      <Input
                        id="invite-password"
                        type={showPassword ? "text" : "password"}
                        placeholder="Min 8 characters"
                        autoComplete="new-password"
                        className="pr-9"
                        {...field}
                      />
                      <button
                        type="button"
                        aria-label={showPassword ? "Hide password" : "Show password"}
                        onClick={() => setShowPassword((v) => !v)}
                        className="absolute inset-y-0 right-2 flex items-center text-muted-foreground hover:text-foreground"
                      >
                        {showPassword ? (
                          <EyeOffIcon className="size-4" />
                        ) : (
                          <EyeIcon className="size-4" />
                        )}
                      </button>
                    </div>
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="role"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Role</FormLabel>
                  <Select value={field.value} onValueChange={(v) => field.onChange(v ?? "")}>
                    <FormControl>
                      <SelectTrigger id="invite-role" className="w-full">
                        <SelectValue placeholder="Choose a role">
                          {field.value || "Choose a role"}
                        </SelectValue>
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {roles.map((r) => (
                        <SelectItem key={r.id} value={r.name}>
                          {r.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
            <SheetFooter>
              <Button type="submit" disabled={submitting}>
                {submitting && <Loader2Icon className="animate-spin" />}
                {submitting ? "Creating member…" : "Add member"}
              </Button>
            </SheetFooter>
          </form>
        </Form>
      </SheetContent>
    </Sheet>
  )
}
