import { sqliteTable, text, integer, index, primaryKey } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import { workspaces } from "./tenancy";

// The media "gallery" -- assets uploaded once (via POST /media/upload)
// and reusable across templates/broadcasts without re-uploading. A
// template's own mediaKey/mediaMime/mediaType (see ./templates.ts) is
// still what a message send actually reads; this table exists purely so
// the workspace has a browsable, named catalog of what's already stored
// instead of every upload being an opaque, template-only key.
export const mediaAssets = sqliteTable(
  "media_assets",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    mediaKey: text("media_key").notNull(),
    mediaMime: text("media_mime").notNull(),
    mediaType: text("media_type", { enum: ["image", "video", "audio", "document"] }).notNull(),
    fileName: text("file_name"),
    fileSizeBytes: integer("file_size_bytes"),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
  },
  (t) => [index("media_assets_workspace_created_idx").on(t.workspaceId, sql`created_at DESC`, sql`id DESC`)],
);

// Chunked binary storage in D1 so Media Gallery assets, dynamic QR PNGs,
// and the PLS catalogue PDF work out of the box without Backblaze B2.
export const mediaBlobs = sqliteTable(
  "media_blobs",
  {
    mediaKey: text("media_key").notNull(),
    chunkIndex: integer("chunk_index").notNull(),
    mimeType: text("mime_type").notNull(),
    dataBase64: text("data_base64").notNull(),
    byteLength: integer("byte_length").notNull(),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
  },
  (t) => [primaryKey({ columns: [t.mediaKey, t.chunkIndex] })],
);
