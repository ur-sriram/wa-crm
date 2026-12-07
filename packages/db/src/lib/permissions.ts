/**
 * Catalog of permission strings a workspace's custom roles can grant and enforce
 * across routes, sidebar navigation, and server functions.
 */
export interface PermissionDef {
  key: string
  label: string
  description: string
}

export const PERMISSIONS: PermissionDef[] = [
  { key: "manage_members", label: "Manage team", description: "Create teammates, change roles, remove members." },
  { key: "manage_roles", label: "Manage roles", description: "Create and edit custom roles and their permissions." },
  { key: "manage_integrations", label: "Manage integrations", description: "Connect, disconnect or delete WhatsApp numbers." },
  { key: "manage_contacts", label: "Manage contacts", description: "View, edit, delete and bulk-import contacts." },
  { key: "send_messages", label: "Send messages", description: "Reply in the inbox and send scheduled messages." },
  { key: "manage_broadcasts", label: "Manage broadcasts", description: "Create and send broadcast campaigns." },
  { key: "manage_settings", label: "Manage automation & settings", description: "Knowledge base, auto-reply rules, AI agent and workspace settings." },
  { key: "view_inbox", label: "View inbox", description: "Read conversations and contact history." },
  { key: "assign_conversations", label: "Assign conversations", description: "Assign conversations to workspace members." },
  { key: "view_pipeline", label: "View support pipeline", description: "View escalated customer support tickets and pending counts." },
  { key: "manage_tickets", label: "Manage support tickets", description: "Raise support tickets and move tickets between Issue, Progress, and Completed." },
  { key: "view_commerce", label: "View commerce & orders", description: "View dashboard overview, products, inventory, and customer orders." },
  { key: "manage_products", label: "Manage products & inventory", description: "Create, edit, archive products and adjust stock levels." },
  { key: "manage_orders", label: "Manage orders & refunds", description: "Update order status, add tracking details, approve cancellations and refunds." },
  { key: "manage_commerce_settings", label: "Manage payment & store settings", description: "Configure store details, shipping, taxes, and payment rules." },
]

export const DEFAULT_ROLE_PRESETS: { name: string; description: string; permissions: string[] }[] = [
  {
    name: "Owner",
    description: "Full access to everything in this workspace.",
    permissions: PERMISSIONS.map((p) => p.key),
  },
  {
    name: "Admin",
    description: "Can manage the team, integrations and all CRM data.",
    permissions: PERMISSIONS.map((p) => p.key).filter((k) => k !== "manage_roles"),
  },
  {
    name: "Agent",
    description: "Handles conversations, support tickets, contacts, orders and broadcasts day to day.",
    permissions: [
      "view_inbox",
      "send_messages",
      "assign_conversations",
      "view_pipeline",
      "manage_tickets",
      "manage_contacts",
      "manage_broadcasts",
      "view_commerce",
      "manage_orders",
    ],
  },
  {
    name: "Viewer",
    description: "Read-only access to the inbox, support pipeline, and commerce overview.",
    permissions: ["view_inbox", "view_pipeline", "view_commerce"],
  },
]

/** Returns true when a role is allowed to perform the requested operation. */
export function hasPermission(roleName: string | null | undefined, permission: string, rolePermissions: string[] = []) {
  if (roleName?.toLowerCase() === "owner") return true
  return rolePermissions.includes(permission)
}

/** Returns true when a role holds at least one of the allowed permissions. */
export function hasAnyPermission(roleName: string | null | undefined, permissions: readonly string[], rolePermissions: string[] = []) {
  if (roleName?.toLowerCase() === "owner") return true
  return permissions.some((permission) => rolePermissions.includes(permission))
}

/** Only workspace members can be assigned CRM ownership. */
export function canAssignMember(memberWorkspaceId: string | null | undefined, workspaceId: string) {
  return !!memberWorkspaceId && memberWorkspaceId === workspaceId
}
