import { AwsClient } from "aws4fetch";

export interface B2Env {
  B2_ENDPOINT: string;
  B2_BUCKET: string;
  B2_KEY_ID: string;
  B2_APPLICATION_KEY: string;
}

export interface B2Object {
  body: ReadableStream<Uint8Array> | null;
  notModified?: boolean;
  httpEtag: string;
  httpMetadata: {
    contentType?: string;
  };
  writeHttpMetadata: (headers: Headers) => void;
  arrayBuffer: () => Promise<ArrayBuffer>;
}

export interface B2Storage {
  get: (
    key: string,
    options?: { onlyIf?: { etagDoesNotMatch?: string } },
  ) => Promise<B2Object | null>;
  put: (
    key: string,
    value: ArrayBuffer | ArrayBufferView | ReadableStream | string,
    options?: { httpMetadata?: { contentType?: string } },
  ) => Promise<void>;
  delete: (key: string) => Promise<void>;
}

function regionFromEndpoint(endpoint: string): string {
  const match = endpoint.match(/^https?:\/\/s3\.([a-z0-9-]+)\.backblazeb2\.com/i);
  return match?.[1] ?? "us-west-004";
}

function encodeKey(key: string): string {
  return key
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

export function createB2Storage(env: Partial<B2Env>): B2Storage {
  if (!env.B2_ENDPOINT || !env.B2_BUCKET || !env.B2_KEY_ID || !env.B2_APPLICATION_KEY) {
    throw new Error("Backblaze B2 storage is not configured.");
  }
  const endpoint = env.B2_ENDPOINT.replace(/\/+$/, "");
  const bucket = env.B2_BUCKET;
  const client = new AwsClient({
    accessKeyId: env.B2_KEY_ID,
    secretAccessKey: env.B2_APPLICATION_KEY,
    service: "s3",
    region: regionFromEndpoint(endpoint),
  });

  const urlFor = (key: string) => `${endpoint}/${bucket}/${encodeKey(key)}`;

  return {
    async get(key, options) {
      const headers = new Headers();
      const etag = options?.onlyIf?.etagDoesNotMatch;
      if (etag) {
        headers.set("If-None-Match", `"${etag.replace(/"/g, "")}"`);
      }

      const res = await client.fetch(urlFor(key), { method: "GET", headers });
      if (res.status === 404) return null;
      if (res.status === 304) {
        return {
          body: null,
          notModified: true,
          httpEtag: res.headers.get("etag") ?? etag ?? "",
          httpMetadata: {
            contentType: res.headers.get("content-type") ?? undefined,
          },
          writeHttpMetadata(h: Headers) {
            const ct = res.headers.get("content-type");
            if (ct) h.set("Content-Type", ct);
          },
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      if (!res.ok) {
        throw new Error(`B2 GET ${key} failed: ${res.status} ${res.statusText}`);
      }

      return {
        body: res.body,
        httpEtag: res.headers.get("etag") ?? "",
        httpMetadata: {
          contentType: res.headers.get("content-type") ?? undefined,
        },
        writeHttpMetadata(h: Headers) {
          const ct = res.headers.get("content-type");
          if (ct) h.set("Content-Type", ct);
        },
        arrayBuffer: () => res.arrayBuffer(),
      };
    },

    async put(key, value, options) {
      const headers = new Headers();
      if (options?.httpMetadata?.contentType) {
        headers.set("Content-Type", options.httpMetadata.contentType);
      }

      const res = await client.fetch(urlFor(key), {
        method: "PUT",
        headers,
        body: value as BodyInit,
      });
      if (!res.ok) {
        throw new Error(`B2 PUT ${key} failed: ${res.status} ${res.statusText}`);
      }
    },

    async delete(key) {
      const res = await client.fetch(urlFor(key), { method: "DELETE" });
      if (!res.ok && res.status !== 404) {
        throw new Error(`B2 DELETE ${key} failed: ${res.status} ${res.statusText}`);
      }
    },
  };
}
