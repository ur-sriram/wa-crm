import * as React from "react"
import { WorkspaceSwitcher } from "@/features/workspaces/components/workspace-switcher"
import { NavMain } from "@/components/nav-main"
import { NavSecondary } from "@/components/nav-secondary"
import { NavUser } from "@/components/nav-user"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarRail,
} from "@workspace/ui/components/sidebar"
import {
  InboxIcon,
  UsersIcon,
  KanbanSquareIcon,
  SmartphoneIcon,
  MegaphoneIcon,
  SparklesIcon,
  Settings2Icon,
  LayoutDashboardIcon,
  ShoppingBagIcon,
  PackageIcon,
  WarehouseIcon,
  BookOpenIcon,
} from "lucide-react"
import type { AuthUser } from "@/lib/auth"
import { canAccessRoute, ROUTE_PERMISSIONS } from "@/lib/rbac"
import { useTicketCounts } from "@/features/pipeline/hooks/use-ticket-counts"

interface NavEntry {
  title: string
  url: string
  icon: React.ReactNode
  anyOf: readonly string[]
}

const NAV_MAIN_ITEMS: NavEntry[] = [
  { title: "Overview", url: "/dashboard", icon: <LayoutDashboardIcon />, anyOf: ROUTE_PERMISSIONS.dashboard },
  { title: "Inbox", url: "/inbox", icon: <InboxIcon />, anyOf: ROUTE_PERMISSIONS.inbox },
  { title: "Orders", url: "/orders", icon: <ShoppingBagIcon />, anyOf: ROUTE_PERMISSIONS.orders },
  { title: "Products", url: "/products", icon: <PackageIcon />, anyOf: ROUTE_PERMISSIONS.products },
  { title: "Inventory", url: "/inventory", icon: <WarehouseIcon />, anyOf: ROUTE_PERMISSIONS.inventory },
  { title: "Contacts", url: "/contacts", icon: <UsersIcon />, anyOf: ROUTE_PERMISSIONS.contacts },
  { title: "Knowledge", url: "/knowledge", icon: <BookOpenIcon />, anyOf: ROUTE_PERMISSIONS.knowledge },
  { title: "Pipeline", url: "/pipeline", icon: <KanbanSquareIcon />, anyOf: ROUTE_PERMISSIONS.pipeline },
  { title: "Broadcasts", url: "/broadcasts", icon: <MegaphoneIcon />, anyOf: ROUTE_PERMISSIONS.broadcasts },
  { title: "Automation", url: "/automation", icon: <SparklesIcon />, anyOf: ROUTE_PERMISSIONS.automation },
  { title: "Integrations", url: "/integrations", icon: <SmartphoneIcon />, anyOf: ROUTE_PERMISSIONS.integrations },
]

const NAV_SECONDARY_ITEMS: NavEntry[] = [
  { title: "Settings", url: "/settings", icon: <Settings2Icon />, anyOf: ROUTE_PERMISSIONS.settings },
]

function NavWithTicketCounts({
  items,
  workspaceId,
}: {
  items: { title: string; url: string; icon: React.ReactNode }[]
  workspaceId: string
}) {
  // Shared with the Pipeline board and kept fresh by `ticket-update`.
  const { pending } = useTicketCounts(workspaceId)
  return (
    <NavMain
      items={items.map((item) =>
        item.url === "/pipeline" ? { ...item, badge: pending } : item
      )}
    />
  )
}

export function AppSidebar({
  user,
  workspaceId,
  role,
  permissions = [],
  ...props
}: Omit<React.ComponentProps<typeof Sidebar>, "role"> & {
  user: AuthUser
  workspaceId?: string
  role?: string | null
  permissions?: readonly string[]
}) {
  const canSeePipeline = canAccessRoute(role, permissions, ROUTE_PERMISSIONS.pipeline)

  const navMain = NAV_MAIN_ITEMS.filter((item) =>
    canAccessRoute(role, permissions, item.anyOf)
  ).map(({ title, url, icon }) => ({ title, url, icon }))

  const navSecondary = NAV_SECONDARY_ITEMS.filter((item) =>
    canAccessRoute(role, permissions, item.anyOf)
  ).map(({ title, url, icon }) => ({ title, url, icon }))

  return (
    <Sidebar collapsible="icon" {...props}>
      <SidebarHeader>
        <WorkspaceSwitcher fallbackName="WhatsApp CRM" />
      </SidebarHeader>
      <SidebarContent>
        {/* Mount the realtime-aware count only for members allowed to see
            the Pipeline, and only with a real workspace id — the hook runs
            a permission-gated server query. No hook called conditionally. */}
        {canSeePipeline && workspaceId ? (
          <NavWithTicketCounts items={navMain} workspaceId={workspaceId} />
        ) : (
          <NavMain items={navMain} />
        )}
        {navSecondary.length > 0 && (
          <NavSecondary items={navSecondary} className="mt-auto" />
        )}
      </SidebarContent>
      <SidebarFooter>
        <NavUser user={user} />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  )
}
