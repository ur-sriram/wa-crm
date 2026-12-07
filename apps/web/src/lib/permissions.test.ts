import { describe, expect, it } from "vitest"
import {
  DEFAULT_ROLE_PRESETS,
  hasAnyPermission,
  hasPermission,
  PERMISSIONS,
} from "@workspace/db"
import {
  canAccessRoute,
  getDefaultHomeRoute,
  requireRoutePermission,
  ROUTE_PERMISSIONS,
} from "./rbac"
import { inviteMemberInput } from "./server-schemas"
import { inviteMemberSchema } from "./schemas"

function permissionsOf(roleName: string) {
  return DEFAULT_ROLE_PRESETS.find((p) => p.name === roleName)?.permissions ?? []
}

function thrownBy(fn: () => void): any {
  try {
    fn()
    return null
  } catch (err) {
    return err
  }
}

describe("RBAC permission catalog", () => {
  it("exposes the support-ticket permissions used by pipeline routes and hooks", () => {
    const keys = PERMISSIONS.map((p) => p.key)
    expect(keys).toContain("view_pipeline")
    expect(keys).toContain("manage_tickets")
    expect(ROUTE_PERMISSIONS.pipeline).toEqual(
      expect.arrayContaining(["view_pipeline", "manage_tickets"])
    )
  })

  it("keeps Owner all-powerful and scopes the presets correctly", () => {
    expect(hasPermission("Owner", "manage_roles", [])).toBe(true)
    expect(hasAnyPermission("owner", [], [])).toBe(true)
    expect(hasPermission("Viewer", "manage_tickets", permissionsOf("Viewer"))).toBe(false)
    expect(hasPermission("Viewer", "view_pipeline", permissionsOf("Viewer"))).toBe(true)
    expect(hasAnyPermission("Agent", ["view_pipeline", "manage_tickets"], permissionsOf("Agent"))).toBe(true)
    expect(hasAnyPermission("Agent", ["manage_settings"], permissionsOf("Agent"))).toBe(false)
  })
})

describe("route access + default home route", () => {
  it("lets a Viewer see the pipeline but not settings or broadcasts", () => {
    const viewer = permissionsOf("Viewer")
    expect(canAccessRoute("Viewer", viewer, ROUTE_PERMISSIONS.pipeline)).toBe(true)
    expect(canAccessRoute("Viewer", viewer, ROUTE_PERMISSIONS.settings)).toBe(false)
    expect(canAccessRoute("Viewer", viewer, ROUTE_PERMISSIONS.broadcasts)).toBe(false)
  })

  it("lands restricted members on their first permitted route", () => {
    expect(getDefaultHomeRoute("Viewer", permissionsOf("Viewer"))).toBe("/dashboard")
    expect(getDefaultHomeRoute("Viewer", ["view_inbox"])).toBe("/inbox")
    expect(getDefaultHomeRoute("Viewer", ["manage_settings"])).toBe("/automation")
    // Nobody permitted anywhere still has a safe, non-looping destination.
    expect(getDefaultHomeRoute("Viewer", [])).toBe("/account")
  })
})

describe("requireRoutePermission beforeLoad guard", () => {
  it("allows authorized members and personal account pages", () => {
    const pipelineGuard = requireRoutePermission(ROUTE_PERMISSIONS.pipeline)
    expect(
      thrownBy(() =>
        pipelineGuard({ context: { role: "Agent", permissions: permissionsOf("Agent") } })
      )
    ).toBeNull()

    const accountGuard = requireRoutePermission(ROUTE_PERMISSIONS.account)
    expect(thrownBy(() => accountGuard({ context: { role: "Viewer", permissions: [] } }))).toBeNull()
  })

  it("redirects unauthorized members to a route they can actually open", () => {
    const settingsGuard = requireRoutePermission(ROUTE_PERMISSIONS.settings)
    const err = thrownBy(() =>
      settingsGuard({ context: { role: "Viewer", permissions: permissionsOf("Viewer") } })
    )
    expect(err).toBeTruthy()
    expect(err.options?.to ?? err.to).toBe("/dashboard")
  })

  it("is defensive when context omits permissions", () => {
    const guard = requireRoutePermission(ROUTE_PERMISSIONS.pipeline)
    const err = thrownBy(() => guard({ context: {} }))
    expect(err).toBeTruthy()
    expect(err.options?.to ?? err.to).toBe("/account")
  })
})

describe("direct member provisioning schema", () => {
  it("requires a min-8 password, email and role, with an optional name", () => {
    const base = { email: "teammate@example.com", password: "longenough", role: "Agent" }
    expect(inviteMemberSchema.safeParse(base).success).toBe(true)
    expect(inviteMemberSchema.safeParse({ ...base, name: "Priya" }).success).toBe(true)
    expect(inviteMemberSchema.safeParse({ ...base, password: "short" }).success).toBe(false)
    expect(inviteMemberSchema.safeParse({ ...base, role: "" }).success).toBe(false)
    expect(
      inviteMemberInput.safeParse({ workspaceId: "ws_1", ...base }).success
    ).toBe(true)
    expect(
      inviteMemberInput.safeParse({ workspaceId: "ws_1", ...base, password: "short" }).success
    ).toBe(false)
  })
})
