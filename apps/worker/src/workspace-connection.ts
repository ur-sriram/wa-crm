import { createDb, eq, agentConfigs, waSessions } from "@workspace/db";
import type { Env } from "./index";
import { invalidateConfigCache } from "./ai-agent/config";

/**
 * Truncates epoch ms to whole-second resolution to match Baileys'
 * `messageTimestamp * 1000` precision so messages sent right after enabling
 * aren't dropped by sub-second comparison skew.
 */
export function floorSecondsMs(nowMs = Date.now()): number {
  return Math.floor(nowMs / 1000) * 1000;
}

/**
 * Propagates a workspace's WhatsApp/AI connection state (or config edit) to all
 * WhatsAppSession Durable Objects owned by that workspace and broadcasts a
 * realtime `agent-config` event to open CRM browser tabs.
 */
export async function syncWorkspaceSessions(
  env: Env,
  workspaceId: string,
  action: "connect" | "disconnect" | "invalidate-config",
  opts?: {
    excludeSessionId?: string;
    emitAgentConfig?: { enabled: boolean; enabledAt: number | null };
  },
): Promise<void> {
  const db = createDb(env.DB);
  const sessions = await db
    .select({ id: waSessions.id })
    .from(waSessions)
    .where(eq(waSessions.workspaceId, workspaceId))
    .all();

  if (sessions.length === 0) return;

  await Promise.allSettled(
    sessions.map(async (session) => {
      if (session.id === opts?.excludeSessionId) return;
      const stub = env.WHATSAPP_SESSION.get(env.WHATSAPP_SESSION.idFromName(session.id));
      if (action === "connect") {
        await stub.fetch("http://do/connect", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Session-Workspace": workspaceId,
          },
          body: JSON.stringify({ onlyIfPaired: true, preserveSyncSettings: true }),
        });
      } else if (action === "disconnect") {
        await stub.fetch("http://do/disconnect", {
          method: "POST",
          headers: { "X-Session-Workspace": workspaceId },
        });
      } else {
        await stub.fetch("http://do/internal/invalidate-config", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Session-Workspace": workspaceId,
          },
          body: JSON.stringify({ workspaceId }),
        });
      }
    }),
  );

  if (opts?.emitAgentConfig) {
    const firstStub = env.WHATSAPP_SESSION.get(env.WHATSAPP_SESSION.idFromName(sessions[0].id));
    await firstStub
      .fetch("http://do/internal/emit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "agent-config",
          workspaceId,
          enabled: opts.emitAgentConfig.enabled,
          enabledAt: opts.emitAgentConfig.enabledAt,
        }),
      })
      .catch(() => {});
  }
}

/**
 * Called when a WhatsApp session finishes connecting (`connection === "open"`).
 * If the workspace master connection switch is currently OFF, turns it ON
 * with `enabledAt` set to now so future messages (and not prior backlog) are
 * handled, then notifies any other paired sessions and open CRM tabs.
 */
export async function ensureWorkspaceConnectionEnabledOnOpen(
  env: Env,
  workspaceId: string,
  openedSessionId: string,
): Promise<void> {
  const db = createDb(env.DB);
  const existing = await db
    .select({ enabled: agentConfigs.enabled })
    .from(agentConfigs)
    .where(eq(agentConfigs.workspaceId, workspaceId))
    .get();

  if (existing?.enabled) return;

  const enabledAt = floorSecondsMs();
  await db
    .insert(agentConfigs)
    .values({ workspaceId, enabled: true, enabledAt })
    .onConflictDoUpdate({
      target: agentConfigs.workspaceId,
      set: { enabled: true, enabledAt, updatedAt: new Date() },
    });

  await invalidateConfigCache(env, workspaceId);
  await syncWorkspaceSessions(env, workspaceId, "connect", {
    excludeSessionId: openedSessionId,
    emitAgentConfig: { enabled: true, enabledAt },
  });
}
