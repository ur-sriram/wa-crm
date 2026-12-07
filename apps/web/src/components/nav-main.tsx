import { Link } from "@tanstack/react-router"
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@workspace/ui/components/sidebar"

export function NavMain({
  items,
}: {
  items: {
    title: string
    url: string
    icon?: React.ReactNode
    badge?: number
  }[]
}) {
  return (
    <SidebarGroup>
      <SidebarGroupContent className="flex flex-col gap-2">
        <SidebarMenu>
          {items.map((item) => (
            <SidebarMenuItem key={item.title}>
              {/* Link, not <a> — client-side nav with intent-preload means
                  hovering already warmed the route's query cache. */}
              <SidebarMenuButton
                tooltip={item.title}
                render={
                  <Link to={item.url} activeProps={{ "data-active": true }} />
                }
              >
                {item.icon}
                <span>{item.title}</span>
              </SidebarMenuButton>
              {typeof item.badge === "number" && item.badge > 0 && (
                <SidebarMenuBadge className="rounded-full bg-amber-500 px-1.5 text-[11px] font-semibold text-white">
                  {item.badge > 99 ? "99+" : item.badge}
                </SidebarMenuBadge>
              )}
            </SidebarMenuItem>
          ))}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  )
}
