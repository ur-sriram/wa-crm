import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import * as schema from "@workspace/db/schema";
import type { Db } from "@workspace/db";
import type * as NodeSqlite from "node:sqlite";

const require = createRequire(import.meta.url);
export let nodeSqlite: typeof NodeSqlite | null = null;
try {
  nodeSqlite = require("node:sqlite");
} catch {
  nodeSqlite = null;
}

const MIGRATIONS = join(__dirname, "../../../../packages/db/migrations");
const { drizzle } = (await import(
  pathToFileURL(join(__dirname, "../../../../packages/db/node_modules/drizzle-orm/sqlite-proxy/index.js")).href
)) as { drizzle: (...args: any[]) => Db };

export function makeCommerceTestDb() {
  const raw = new nodeSqlite!.DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON");
  for (const f of readdirSync(MIGRATIONS).filter((file) => file.endsWith(".sql")).sort()) {
    for (const stmt of readFileSync(join(MIGRATIONS, f), "utf8").split("--> statement-breakpoint")) {
      if (!stmt.trim()) continue;
      try {
        raw.exec(stmt);
      } catch (e: any) {
        if (/^\s*INSERT INTO `__new_/.test(stmt) && /no such column/.test(String(e?.message))) continue;
        throw e;
      }
    }
  }

  const exec = (sql: string, params: any[], method: string) => {
    const st = raw.prepare(sql);
    (st as { setReturnArrays?: (enable: boolean) => void }).setReturnArrays?.(true);
    if (method === "run") {
      if (/\breturning\b/i.test(sql)) return { rows: st.all(...params) as any[] };
      st.run(...params);
      return { rows: [] };
    }
    if (method === "get") return { rows: (st.get(...params) as any) ?? undefined };
    return { rows: st.all(...params) as any[] };
  };

  const db = drizzle(
    async (sql: string, params: any[], method: string) => exec(sql, params, method) as any,
    async (queries: { sql: string; params: any[]; method: string }[]) => {
      raw.exec("BEGIN");
      try {
        const out = queries.map((q) => exec(q.sql, q.params, q.method) as any);
        raw.exec("COMMIT");
        return out;
      } catch (e) {
        raw.exec("ROLLBACK");
        throw e;
      }
    },
    { schema },
  );

  raw.exec(`INSERT INTO organization (id, name, slug, created_at) VALUES ('ws1', 'PLS Super Bazar', 'pls', 0)`);
  raw.exec(`INSERT INTO wa_sessions (id, workspace_id, label, status) VALUES ('s1', 'ws1', 'Main Store', 'connected')`);
  return { db, raw };
}
