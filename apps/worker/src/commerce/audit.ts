import { auditLogs } from "@workspace/db";
import type { Db } from "@workspace/db";

export interface AuditLogInput {
  workspaceId: string;
  actorType: "admin" | "agent" | "webhook" | "system";
  actorId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * Records an immutable commerce/security audit trail entry in D1.
 * Best-effort wrapper available for non-critical reads/tools, while critical
 * order/payment mutations include the insert directly in their D1 batch.
 */
export function buildAuditLogStatement(db: Db, entry: AuditLogInput) {
  return db.insert(auditLogs).values({
    workspaceId: entry.workspaceId,
    actorType: entry.actorType,
    actorId: entry.actorId ?? null,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    metadataJson: entry.metadata ? JSON.stringify(entry.metadata) : null,
  });
}

export async function writeAuditLog(db: Db, entry: AuditLogInput): Promise<void> {
  try {
    await buildAuditLogStatement(db, entry);
  } catch {
    // Never fail an agent read tool because audit logging hiccuped.
  }
}
