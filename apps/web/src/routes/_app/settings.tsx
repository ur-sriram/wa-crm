import { createFileRoute, useRouteContext } from "@tanstack/react-router"
import { useEffect, useState } from "react"
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query"
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@workspace/ui/components/tabs"
import { toast } from "sonner"
import { getWorkspaceSettings } from "@/features/settings/hooks/use-settings"
import { CommerceSettingsPanel } from "@/features/settings/components/commerce-settings-panel"
import { AiProviderSettingsPanel } from "@/features/settings/components/ai-provider-settings-panel"
import { WhatsappConnectionCard } from "@/features/settings/components/whatsapp-connection-card"
import { requireRoutePermission, ROUTE_PERMISSIONS } from "@/lib/rbac"
import {
  getRoles,
  createRole,
  updateRole,
  deleteRole,
  getMembers,
  updateMemberRole,
  removeMember,
  getInvitations,
  inviteMember,
  cancelInvitation,
  PERMISSIONS,
  getTeams,
  createTeam,
  setTeamMembers,
} from "@/features/team/hooks/use-team"
import { MembersList } from "@/features/team/components/members-list"
import { RolesList } from "@/features/team/components/roles-list"
import { InviteMemberDialog } from "@/features/team/components/invite-member-dialog"
import { InvitationsList } from "@/features/team/components/invitations-list"
import { TeamsList } from "@/features/team/components/teams-list"
import { Panel } from "@workspace/ui/components/panel"
import {
  AvatarListSkeleton,
  CardGridSkeleton,
} from "@/components/skeletons"

// Workspace-level settings only (name, team, commerce, AI provider). Personal
// settings -- profile, notifications -- live at /account instead, reached from
// the user menu, not from here: this page is about the workspace, not any one
// person in it.
export const Route = createFileRoute("/_app/settings")({
  staticData: { title: "Settings" },
  beforeLoad: requireRoutePermission(ROUTE_PERMISSIONS.settings),
  validateSearch: (search: Record<string, unknown>): { tab?: "workspace" | "commerce" | "ai" | "team" } => {
    const tab = search.tab
    return tab === "commerce" || tab === "ai" || tab === "team" ? { tab } : {}
  },
  component: SettingsPage,
})

function SettingsPage() {
  const { workspaceId, user } = useRouteContext({
    from: "/_app",
  })
  const queryClient = useQueryClient()
  const { tab: requestedTab } = Route.useSearch()
  const [tab, setTab] = useState<"workspace" | "commerce" | "ai" | "team">(requestedTab ?? "workspace")
  useEffect(() => {
    if (requestedTab) setTab(requestedTab)
  }, [requestedTab])

  const workspaceQuery = useQuery({
    queryKey: ["workspace-settings", workspaceId],
    queryFn: () => getWorkspaceSettings({ data: { workspaceId } }),
    staleTime: 60_000,
  })

  const membersQuery = useQuery({
    queryKey: ["members", workspaceId],
    queryFn: () => getMembers({ data: { workspaceId } }),
    staleTime: 15_000,
  })

  const rolesQuery = useQuery({
    queryKey: ["roles", workspaceId],
    queryFn: () => getRoles({ data: { workspaceId } }),
    staleTime: 15_000,
  })
  const teamsQuery = useQuery({
    queryKey: ["teams", workspaceId],
    queryFn: () => getTeams({ data: { workspaceId } }),
  })

  const invitationsQuery = useQuery({
    queryKey: ["invitations", workspaceId],
    queryFn: () => getInvitations({ data: { workspaceId } }),
    staleTime: 15_000,
  })

  const createRoleMutation = useMutation({
    mutationFn: (data: {
      name: string
      description: string
      permissions: string[]
    }) => createRole({ data: { workspaceId, ...data } }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["roles", workspaceId] })
      toast.success("Role created")
    },
    onError: (err: any) =>
      toast.error(err?.message ?? "Couldn't create the role."),
  })

  const updateRoleMutation = useMutation({
    mutationFn: (vars: {
      roleId: string
      name: string
      description: string
      permissions: string[]
    }) => updateRole({ data: { workspaceId, ...vars } }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["roles", workspaceId] })
      toast.success("Role updated")
    },
    onError: (err: any) =>
      toast.error(err?.message ?? "Couldn't update the role."),
  })

  const deleteRoleMutation = useMutation({
    mutationFn: (roleId: string) =>
      deleteRole({ data: { roleId, workspaceId } }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["roles", workspaceId] })
      toast.success("Role deleted")
    },
    onError: (err: any) =>
      toast.error(err?.message ?? "Couldn't delete the role."),
  })

  const updateMemberRoleMutation = useMutation({
    mutationFn: (vars: { memberId: string; role: string }) =>
      updateMemberRole({ data: { workspaceId, ...vars } }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["members", workspaceId] })
      toast.success("Role updated")
    },
  })

  const createTeamMutation = useMutation({
    mutationFn: (name: string) => createTeam({ data: { workspaceId, name } }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["teams", workspaceId] }); toast.success("Team created") },
  })
  const saveTeamMembersMutation = useMutation({
    mutationFn: (vars: { teamId: string; userIds: string[] }) => setTeamMembers({ data: { workspaceId, ...vars } }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["teams", workspaceId] }); toast.success("Team members updated") },
  })

  const removeMemberMutation = useMutation({
    mutationFn: (memberId: string) => removeMember({ data: { workspaceId, memberId } }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["members", workspaceId] })
      toast.success("Member removed")
    },
  })

  const inviteMemberMutation = useMutation({
    mutationFn: (vars: { name?: string; email: string; password: string; role: string }) =>
      inviteMember({ data: { workspaceId, inviterId: user.id, ...vars } }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["members", workspaceId] })
      queryClient.invalidateQueries({ queryKey: ["invitations", workspaceId] })
      toast.success("Team member created")
    },
    onError: (err: any) =>
      toast.error(err?.message ?? "Couldn't send the invitation."),
  })

  const cancelInvitationMutation = useMutation({
    mutationFn: (invitationId: string) =>
      cancelInvitation({ data: { workspaceId, invitationId } }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["invitations", workspaceId] })
      toast.success("Invitation canceled")
    },
    onError: (err: any) =>
      toast.error(err?.message ?? "Couldn't cancel the invitation."),
  })

  return (
    <div className="flex flex-1 flex-col gap-4">
      <Tabs value={tab} onValueChange={(value) => setTab(value ?? "workspace")}>
        <TabsList className="max-w-full overflow-x-auto">
          <TabsTrigger value="workspace">Workspace</TabsTrigger>
          <TabsTrigger value="commerce">Commerce &amp; Stripe</TabsTrigger>
          <TabsTrigger value="ai">AI Provider</TabsTrigger>
          <TabsTrigger value="team">Team</TabsTrigger>
        </TabsList>

        <TabsContent value="workspace" className="flex flex-col gap-4">
          <WhatsappConnectionCard workspaceId={workspaceId} />

          <div>
            <h2 className="text-lg font-semibold">
              {workspaceQuery.data?.workspace?.name ?? "Workspace"}
            </h2>
            <p className="text-sm text-muted-foreground">
              Basic details for this workspace. Manage who has access and what
              they can do from the Team tab.
            </p>
          </div>
          <Panel className="divide-y divide-border">
            <div className="flex items-center justify-between gap-3 p-5">
              <span className="text-sm text-muted-foreground">Name</span>
              <span className="text-sm font-medium">
                {workspaceQuery.data?.workspace?.name ?? "—"}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3 p-5">
              <span className="text-sm text-muted-foreground">Members</span>
              <span className="text-sm font-medium">
                {membersQuery.data?.length ?? 0}
              </span>
            </div>
          </Panel>
        </TabsContent>

        <TabsContent value="team" className="flex flex-col gap-6">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-lg font-semibold">Team</h2>
              <p className="text-sm text-muted-foreground">
                Invite teammates and control what each role can do.
              </p>
            </div>
            <InviteMemberDialog
              roles={rolesQuery.data ?? []}
              onInvite={(data) => inviteMemberMutation.mutateAsync(data)}
            />
          </div>

          {invitationsQuery.isLoading ? (
            <Panel>
              <AvatarListSkeleton rows={2} withAvatar={false} />
            </Panel>
          ) : (
            <InvitationsList
              invitations={invitationsQuery.data ?? []}
              onCancel={(id) => cancelInvitationMutation.mutate(id)}
            />
          )}

          <div className="flex flex-col gap-2">
            <p className="px-1 text-xs font-medium text-muted-foreground">
              Members
            </p>
            <Panel>
              {membersQuery.isLoading ? (
                <AvatarListSkeleton rows={3} />
              ) : (
                <MembersList
                  members={membersQuery.data ?? []}
                  roles={rolesQuery.data ?? []}
                  currentUserId={user.id}
                  onChangeRole={(memberId, role) =>
                    updateMemberRoleMutation.mutate({ memberId, role })
                  }
                  onRemove={(memberId) => removeMemberMutation.mutate(memberId)}
                />
              )}
            </Panel>
          </div>

          <div className="flex flex-col gap-2">
            <p className="px-1 text-xs font-medium text-muted-foreground">
              Roles
            </p>
            {rolesQuery.isLoading ? (
              <CardGridSkeleton count={4} columns="sm:grid-cols-2" />
            ) : (
              <RolesList
                roles={rolesQuery.data ?? []}
                permissions={PERMISSIONS}
                onCreate={(values) => createRoleMutation.mutate(values)}
                onUpdate={(roleId, values) =>
                  updateRoleMutation.mutate({ roleId, ...values })
                }
                onDelete={(roleId) => deleteRoleMutation.mutate(roleId)}
              />
            )}
          </div>

          <div className="flex flex-col gap-2">
            <p className="px-1 text-xs font-medium text-muted-foreground">
              Assignment teams
            </p>
            <TeamsList
              teams={teamsQuery.data ?? []}
              members={membersQuery.data ?? []}
              onCreate={(name) => createTeamMutation.mutate(name)}
              onSaveMembers={(teamId, userIds) => saveTeamMembersMutation.mutate({ teamId, userIds })}
            />
          </div>
        </TabsContent>

        <TabsContent value="commerce" className="flex flex-col gap-4">
          <CommerceSettingsPanel workspaceId={workspaceId} />
        </TabsContent>

        <TabsContent value="ai" className="flex flex-col gap-4">
          <WhatsappConnectionCard workspaceId={workspaceId} compact />
          <AiProviderSettingsPanel workspaceId={workspaceId} />
        </TabsContent>
      </Tabs>
    </div>
  )
}
