import { createFileRoute, redirect } from "@tanstack/react-router"
import { getCurrentUser } from "@/lib/auth"
import { getDefaultHomeRoute } from "@/lib/rbac"

export const Route = createFileRoute("/")({
  beforeLoad: async () => {
    const current = await getCurrentUser()
    if (!current) throw redirect({ to: "/login" })
    if (!current.workspaceId) throw redirect({ to: "/create-workspace" })
    throw redirect({ to: getDefaultHomeRoute(current.role, current.permissions) })
  },
})
