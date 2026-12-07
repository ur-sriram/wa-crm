import { redirect } from "@tanstack/react-router"
import { hasAnyPermission } from "@workspace/db"

export const ROUTE_PERMISSIONS = {
  // Personal account pages are available to every signed-in member; the
  // empty list means "auth/workspace gate only" (see requireRoutePermission).
  account: [],
  dashboard: ["view_commerce"],
  inbox: ["view_inbox"],
  orders: ["view_commerce"],
  products: ["view_commerce"],
  inventory: ["view_commerce"],
  contacts: ["manage_contacts", "view_commerce"],
  knowledge: ["manage_settings"],
  pipeline: ["view_pipeline", "manage_tickets"],
  broadcasts: ["manage_broadcasts"],
  automation: ["manage_settings"],
  integrations: ["manage_integrations"],
  settings: ["manage_settings", "manage_commerce_settings", "manage_members", "manage_roles"],
  search: ["view_inbox"],
} as const

export const HOME_ROUTE_PRIORITY: ReadonlyArray<{
  path: "/dashboard" | "/inbox" | "/pipeline" | "/orders" | "/contacts" | "/broadcasts" | "/automation" | "/integrations" | "/knowledge" | "/settings"
  anyOf: readonly string[]
}> = [
  { path: "/dashboard", anyOf: ROUTE_PERMISSIONS.dashboard },
  { path: "/inbox", anyOf: ROUTE_PERMISSIONS.inbox },
  { path: "/pipeline", anyOf: ROUTE_PERMISSIONS.pipeline },
  { path: "/orders", anyOf: ROUTE_PERMISSIONS.orders },
  { path: "/contacts", anyOf: ROUTE_PERMISSIONS.contacts },
  { path: "/broadcasts", anyOf: ROUTE_PERMISSIONS.broadcasts },
  { path: "/automation", anyOf: ROUTE_PERMISSIONS.automation },
  { path: "/integrations", anyOf: ROUTE_PERMISSIONS.integrations },
  { path: "/knowledge", anyOf: ROUTE_PERMISSIONS.knowledge },
  { path: "/settings", anyOf: ROUTE_PERMISSIONS.settings },
]

export function canAccessRoute(
  role: string | null | undefined,
  permissions: readonly string[],
  requiredAnyOf: readonly string[]
): boolean {
  return hasAnyPermission(role, requiredAnyOf, [...permissions])
}

export function getDefaultHomeRoute(
  role: string | null | undefined,
  permissions: readonly string[]
): "/dashboard" | "/inbox" | "/pipeline" | "/orders" | "/contacts" | "/broadcasts" | "/automation" | "/integrations" | "/knowledge" | "/settings" | "/account" {
  for (const candidate of HOME_ROUTE_PRIORITY) {
    if (hasAnyPermission(role, candidate.anyOf, [...permissions])) {
      return candidate.path
    }
  }
  return "/account"
}

/**
 * Builds a TanStack Start `beforeLoad` guard for a route under `_app`.
 * `_app.tsx` puts `{ role, permissions }` into the route context after it
 * resolves the session, so children can gate themselves without another
 * round trip. Unauthorized callers are bounced to the first route their
 * role *can* reach (never to a page they'll be bounced out of again).
 *
 * Usage: `beforeLoad: requireRoutePermission(ROUTE_PERMISSIONS.pipeline)`
 */
export function requireRoutePermission(requiredAnyOf: readonly string[]) {
  return ({ context }: { context: { role?: string | null; permissions?: readonly string[] } }) => {
    const role = context.role
    const permissions = context.permissions ?? []
    // An empty list means "no extra permission beyond being signed in and
    // in a workspace" (both already enforced by `_app.tsx`'s beforeLoad).
    if (requiredAnyOf.length === 0 || canAccessRoute(role, permissions, requiredAnyOf)) return
    throw redirect({ to: getDefaultHomeRoute(role, permissions) })
  }
}
