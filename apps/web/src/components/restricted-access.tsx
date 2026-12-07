import { Link } from "@tanstack/react-router"
import { Button } from "@workspace/ui/components/button"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@workspace/ui/components/empty"
import { ShieldAlertIcon } from "lucide-react"
import { getDefaultHomeRoute } from "@/lib/rbac"

export function RestrictedAccess({
  role,
  permissions,
  area = "this section",
}: {
  role: string | null | undefined
  permissions: readonly string[]
  area?: string
}) {
  const home = getDefaultHomeRoute(role, permissions)

  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <Empty className="max-w-md rounded-2xl border border-border bg-card p-8">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ShieldAlertIcon />
          </EmptyMedia>
          <EmptyTitle>Access restricted</EmptyTitle>
          <EmptyDescription>
            Your role ({role ?? "Member"}) does not include permission to view {area}. Ask a
            workspace owner or admin if you need access.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button render={<Link to={home} />} nativeButton={false} size="sm">
            Go to your workspace
          </Button>
        </EmptyContent>
      </Empty>
    </div>
  )
}
