// Tiny in-memory D1 stand-in for memory/ticket unit tests. It understands only
// the statements those services issue, which keeps tests deterministic and
// free of a real SQLite/native dependency.
export interface FakeDb {
  db: { prepare: (sql: string) => FakeStatement };
  memories: Record<string, unknown>[];
  messages: Record<string, unknown>[];
  escalations: Record<string, unknown>[];
  contacts: Record<string, unknown>[];
  conversations: Record<string, unknown>[];
}

export interface FakeStatement {
  bind: (...values: unknown[]) => FakeStatement;
  all: <T = Record<string, unknown>>() => Promise<{ results: T[]; success: boolean }>;
  first: <T = Record<string, unknown>>(column?: string) => Promise<T | null>;
  run: () => Promise<{ success: boolean; results: unknown[] }>;
}

export function makeFakeD1(): FakeDb {
  const memories: Record<string, unknown>[] = [];
  const messages: Record<string, unknown>[] = [];
  const escalations: Record<string, unknown>[] = [];
  const contacts: Record<string, unknown>[] = [];
  const conversations: Record<string, unknown>[] = [];
  const norm = (sql: string) => sql.replace(/\s+/g, " ").trim();

  function selectRows(sql: string, p: unknown[]): Record<string, unknown>[] {
    if (sql.includes("FROM agent_memories")) {
      return memories.filter((r) => r.workspace_id === p[0] && r.conversation_id === p[1]);
    }
    if (sql.includes("count(*) AS n") && sql.includes("FROM messages")) {
      return [{ n: messages.filter((r) => r.workspace_id === p[0] && r.conversation_id === p[1] && Boolean(r.body)).length }];
    }
    if (sql.includes("FROM messages")) {
      return messages
        .filter((r) => r.workspace_id === p[0] && r.conversation_id === p[1] && Boolean(r.body))
        .sort((a, b) => Number(b.created_at) - Number(a.created_at) || String(b.id).localeCompare(String(a.id)))
        .slice(0, Number(p[2] ?? 8))
        .map((r) => ({ direction: r.direction, body: r.body, created_at: r.created_at }));
    }
    if (sql.includes("FROM agent_escalations")) {
      if (sql.includes("id = ? AND workspace_id = ?")) {
        return escalations.filter((r) => r.id === p[0] && r.workspace_id === p[1]).slice(0, 1);
      }
      let idx = 0;
      const workspaceId = p[idx++];
      let conversationId: unknown;
      let remoteJid: unknown;
      let ticketNumber: unknown;
      if (sql.includes("conversation_id = ?")) conversationId = p[idx++];
      if (sql.includes("remote_jid = ?")) remoteJid = p[idx++];
      if (sql.includes("ticket_number = ?")) ticketNumber = p[idx++];
      const rows = escalations.filter((r) =>
        r.workspace_id === workspaceId &&
        (!conversationId || r.conversation_id === conversationId) &&
        (!remoteJid || r.remote_jid === remoteJid) &&
        (!ticketNumber || r.ticket_number === ticketNumber) &&
        (!/status IN \('issue', 'progress'\)/.test(sql) || ["issue", "progress"].includes(String(r.status))),
      );
      return rows.sort((a, b) => Number(b.created_at) - Number(a.created_at) || String(b.id).localeCompare(String(a.id)))
        .slice(0, 1);
    }
    if (sql.includes("FROM contacts")) {
      return contacts.filter((r) => r.workspace_id === p[0] && (r.jid === p[1] || r.phone_number === p[2])).slice(0, 1);
    }
    if (sql.includes("FROM conversations")) {
      return conversations.filter((r) => r.id === p[0] && r.workspace_id === p[1]).slice(0, 1)
        .map((r) => ({ contact_id: r.contact_id, remote_jid: r.remote_jid }));
    }
    return [];
  }

  function mutate(sql: string, p: unknown[]): void {
    if (sql.startsWith("INSERT INTO agent_memories")) {
      const cols = (sql.match(/INSERT INTO agent_memories \(([^)]+)\)/)?.[1] ?? "")
        .split(",").map((c) => c.trim().replace(/`/g, ""));
      const row: Record<string, unknown> = {};
      cols.forEach((c, i) => { row[c] = p[i] ?? null; });
      const existing = memories.find((r) => r.workspace_id === row.workspace_id && r.conversation_id === row.conversation_id);
      if (existing) {
        for (const [key, value] of Object.entries(row)) {
          if ((key === "contact_id" || key === "remote_jid") && value === null) continue;
          existing[key] = value;
        }
      } else memories.push(row);
      return;
    }
    if (sql.startsWith("INSERT INTO agent_escalations")) {
      const cols = (sql.match(/INSERT INTO agent_escalations \(([^)]+)\)/)?.[1] ?? "")
        .split(",").map((c) => c.trim().replace(/`/g, ""));
      const row: Record<string, unknown> = {};
      cols.forEach((c, i) => { row[c] = p[i] ?? null; });
      escalations.push(row);
      return;
    }
    if (sql.startsWith("UPDATE agent_escalations")) {
      // Full ticket refresh binds [reason..updatedAt, id, workspaceId];
      // the touch binds [updatedAt, workspaceId, conversationId].
      const workspaceId = sql.includes("SET updated_at = ?") ? p[1] : p[7];
      const target = escalations.filter((r) => r.workspace_id === workspaceId);
      if (sql.includes("SET updated_at = ?")) {
        for (const r of target) {
          if (r.conversation_id === p[2] && ["issue", "progress"].includes(String(r.status))) r.updated_at = p[0];
        }
      } else {
        const r = target.find((row) => row.id === p[6]);
        if (r) {
          const cols = ["reason", "summary", "customer_name", "customer_phone", "contact_id", "updated_at"];
          cols.forEach((c, i) => { if (p[i] !== null && p[i] !== undefined) r[c] = p[i]; });
        }
      }
    }
  }

  function prepare(sqlText: string): FakeStatement {
    const sql = norm(sqlText);
    let params: unknown[] = [];
    const statement: FakeStatement = {
      bind(...values: unknown[]) { params = values; return statement; },
      async all<T>() { return { results: selectRows(sql, params) as T[], success: true }; },
      async first<T>(column?: string) {
        const row = selectRows(sql, params)[0] as T | undefined;
        if (!row) return null;
        return column ? (row as Record<string, unknown>)[column] as T : row;
      },
      async run() { mutate(sql, params); return { success: true, results: [] }; },
    };
    return statement;
  }

  return { db: { prepare }, memories, messages, escalations, contacts, conversations };
}
