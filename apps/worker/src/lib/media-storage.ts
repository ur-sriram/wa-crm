import { createDb, eq, asc, mediaBlobs } from "@workspace/db";
import { createB2Storage } from "./b2-storage";
import type { B2Env, B2Object, B2Storage } from "./b2-storage";

const MEDIA_CHUNK_BYTES = 384 * 1024;
const D1_INSERT_BATCH_SIZE = 15;

export interface MediaStorageEnv extends Partial<B2Env> {
  DB?: D1Database;
}

export function hasB2Configured(env: Partial<B2Env>): boolean {
  return Boolean(
    env.B2_ENDPOINT &&
      env.B2_BUCKET &&
      !env.B2_BUCKET.startsWith("REPLACE_WITH") &&
      env.B2_KEY_ID &&
      env.B2_APPLICATION_KEY,
  );
}

function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, i + CHUNK);
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(""));
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function toUint8Array(
  value: ArrayBuffer | ArrayBufferView | ReadableStream | string,
): Promise<Uint8Array> {
  if (typeof value === "string") {
    return new TextEncoder().encode(value);
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  const buf = await new Response(value).arrayBuffer();
  return new Uint8Array(buf);
}

function bytesToStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

/**
 * Unified media storage: uses Backblaze B2 when fully configured, and falls back
 * transparently to chunked D1 (`media_blobs`) so Media Gallery, dynamic QR PNGs,
 * and the PLS Catalogue PDF work out of the box with zero external storage keys.
 * Reads check D1 first so DB-seeded assets (e.g. `import-pls-catalog.mjs`) resolve
 * regardless of B2 configuration.
 */
export function createMediaStorage(env: MediaStorageEnv): B2Storage {
  const b2 = hasB2Configured(env) ? createB2Storage(env) : null;

  return {
    async get(key, options): Promise<B2Object | null> {
      if (env.DB) {
        const db = createDb(env.DB);
        const chunks = await db
          .select({
            chunkIndex: mediaBlobs.chunkIndex,
            mimeType: mediaBlobs.mimeType,
            dataBase64: mediaBlobs.dataBase64,
            byteLength: mediaBlobs.byteLength,
          })
          .from(mediaBlobs)
          .where(eq(mediaBlobs.mediaKey, key))
          .orderBy(asc(mediaBlobs.chunkIndex))
          .all();

        if (chunks.length > 0) {
          const totalBytes = chunks.reduce((sum, c) => sum + c.byteLength, 0);
          const etag = `"d1-${totalBytes}-${chunks.length}"`;
          const reqEtag = options?.onlyIf?.etagDoesNotMatch;
          if (reqEtag && reqEtag.replace(/"/g, "") === etag.replace(/"/g, "")) {
            return {
              body: null,
              notModified: true,
              httpEtag: etag,
              httpMetadata: { contentType: chunks[0].mimeType },
              arrayBuffer: async () => new ArrayBuffer(0),
            };
          }

          const combined = new Uint8Array(totalBytes);
          let offset = 0;
          for (const chunk of chunks) {
            const decoded = base64ToBytes(chunk.dataBase64);
            combined.set(decoded, offset);
            offset += decoded.byteLength;
          }
          const finalBytes = offset === totalBytes ? combined : combined.subarray(0, offset);
          return {
            body: bytesToStream(finalBytes),
            httpEtag: etag,
            httpMetadata: { contentType: chunks[0].mimeType },
            arrayBuffer: async () => {
              const copy = new Uint8Array(finalBytes.byteLength);
              copy.set(finalBytes);
              return copy.buffer;
            },
          };
        }
      }

      if (b2) {
        return b2.get(key, options);
      }
      return null;
    },

    async put(key, value, options): Promise<void> {
      const bytes = await toUint8Array(value);
      if (b2) {
        try {
          await b2.put(key, bytes, options);
          return;
        } catch (err) {
          if (!env.DB) throw err;
          console.warn(
            `[media-storage] B2 PUT failed for ${key}, falling back to D1 media_blobs: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      if (!env.DB) {
        throw new Error("Neither Backblaze B2 nor D1 database storage is configured.");
      }

      const db = createDb(env.DB);
      const mimeType = options?.httpMetadata?.contentType || "application/octet-stream";
      await db.delete(mediaBlobs).where(eq(mediaBlobs.mediaKey, key));

      const rows: Array<typeof mediaBlobs.$inferInsert> = [];
      if (bytes.byteLength === 0) {
        rows.push({
          mediaKey: key,
          chunkIndex: 0,
          mimeType,
          dataBase64: "",
          byteLength: 0,
        });
      } else {
        let chunkIndex = 0;
        for (let offset = 0; offset < bytes.byteLength; offset += MEDIA_CHUNK_BYTES) {
          const slice = bytes.subarray(offset, offset + MEDIA_CHUNK_BYTES);
          rows.push({
            mediaKey: key,
            chunkIndex: chunkIndex++,
            mimeType,
            dataBase64: bytesToBase64(slice),
            byteLength: slice.byteLength,
          });
        }
      }

      for (let i = 0; i < rows.length; i += D1_INSERT_BATCH_SIZE) {
        const batchRows = rows.slice(i, i + D1_INSERT_BATCH_SIZE);
        const stmts = batchRows.map((row) => db.insert(mediaBlobs).values(row));
        await db.batch(stmts as unknown as [(typeof stmts)[number], ...(typeof stmts)[number][]]);
      }
    },

    async delete(key): Promise<void> {
      if (env.DB) {
        const db = createDb(env.DB);
        await db.delete(mediaBlobs).where(eq(mediaBlobs.mediaKey, key));
      }
      if (b2) {
        await b2.delete(key).catch(() => {});
      }
    },
  };
}
