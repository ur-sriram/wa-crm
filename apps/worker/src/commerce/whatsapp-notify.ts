import { and, commerceSettings, conversations, eq, sql, waSessions } from "@workspace/db";
import type { Db } from "@workspace/db";
import type { Env } from "../index";

export async function resolveWorkspaceWaSessionId(
  db: Db,
  workspaceId: string,
  preferredSessionId?: string | null,
  conversationId?: string | null,
): Promise<string | null> {
  if (preferredSessionId) {
    const owned = await db
      .select({ id: waSessions.id })
      .from(waSessions)
      .where(and(eq(waSessions.id, preferredSessionId), eq(waSessions.workspaceId, workspaceId)))
      .get();
    if (owned) return owned.id;
  }

  if (conversationId) {
    const conv = await db
      .select({ waSessionId: conversations.waSessionId })
      .from(conversations)
      .where(and(eq(conversations.id, conversationId), eq(conversations.workspaceId, workspaceId)))
      .get();
    if (conv?.waSessionId) return conv.waSessionId;
  }

  const settings = await db
    .select({ defaultWaSessionId: commerceSettings.defaultWaSessionId })
    .from(commerceSettings)
    .where(eq(commerceSettings.workspaceId, workspaceId))
    .get();
  if (settings?.defaultWaSessionId) return settings.defaultWaSessionId;

  const connected = await db
    .select({ id: waSessions.id })
    .from(waSessions)
    .where(and(eq(waSessions.workspaceId, workspaceId), sql`${waSessions.status} = 'connected'`))
    .limit(1)
    .get();
  if (connected) return connected.id;

  const anySession = await db
    .select({ id: waSessions.id })
    .from(waSessions)
    .where(eq(waSessions.workspaceId, workspaceId))
    .limit(1)
    .get();
  return anySession?.id ?? null;
}

export function formatWhatsappJid(phoneOrJid: string): string {
  if (phoneOrJid.includes("@")) return phoneOrJid;
  return `${phoneOrJid.replace(/\D/g, "")}@s.whatsapp.net`;
}

export async function sendWhatsappCommerceMessage(
  db: Db,
  env: Env,
  params: {
    workspaceId: string;
    phoneOrJid: string;
    text: string;
    mediaKey?: string | null;
    waSessionId?: string | null;
    conversationId?: string | null;
    sendKind?: "manual" | "auto";
  },
): Promise<{ sent: boolean; sessionId: string | null; error?: string }> {
  const sessionId = await resolveWorkspaceWaSessionId(
    db,
    params.workspaceId,
    params.waSessionId,
    params.conversationId,
  );
  if (!sessionId) {
    return { sent: false, sessionId: null, error: "No WhatsApp session available in workspace." };
  }

  const jid = formatWhatsappJid(params.phoneOrJid);
  try {
    const res = await env.WHATSAPP_SESSION.get(env.WHATSAPP_SESSION.idFromName(sessionId)).fetch(
      "http://do/send-template",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Send-Kind": params.sendKind ?? "auto",
        },
        body: JSON.stringify({
          to: jid,
          text: params.text,
          ...(params.mediaKey ? { mediaKey: params.mediaKey } : {}),
        }),
      },
    );
    if (!res.ok) {
      return { sent: false, sessionId, error: `DO send failed (${res.status})` };
    }
    return { sent: true, sessionId };
  } catch (err) {
    return {
      sent: false,
      sessionId,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
