/**
 * Media served from R2 is attacker-controlled bytes (any WhatsApp contact can
 * send a "document" with mime text/html, and uploads come from the browser).
 * It's proxied on the app origin, so it must never be rendered as active
 * content there. Shared by the engine's GET /media and the web proxy.
 */

/** Types the browser may render inline. Everything else is forced to download. */
const INLINE_SAFE = /^(image\/(jpeg|png|gif|webp|avif|heic|heif|bmp)|video\/[\w.+-]+|audio\/[\w.+-]+|application\/pdf)$/i;

/** Upload allowlist for the template/media library. */
const UPLOAD_ALLOWED =
  /^(image\/(jpeg|png|gif|webp)|video\/(mp4|3gpp|quicktime|webm)|audio\/(ogg|mpeg|mp4|aac|amr|wav|x-wav|webm|opus)|application\/(pdf|zip|msword|vnd\.ms-excel|vnd\.ms-powerpoint|vnd\.openxmlformats-officedocument\.[\w.-]+)|text\/(plain|csv))$/i;

export function normalizeMime(mime: string | null | undefined): string {
  return (mime ?? "").split(";")[0].trim().toLowerCase();
}

export function isAllowedUploadMime(mime: string | null | undefined): boolean {
  return UPLOAD_ALLOWED.test(normalizeMime(mime));
}

export function isInlineSafeMime(mime: string | null | undefined): boolean {
  return INLINE_SAFE.test(normalizeMime(mime));
}

/**
 * Rejects empty keys, leading slashes, path traversal segments, and internal
 * backup/config prefixes.
 */
export function isSafeMediaKey(key: string): boolean {
  if (!key || key.startsWith("/") || key.includes("..") || key.includes("\\")) {
    return false;
  }
  const segments = key.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) {
    return false;
  }
  if (key.startsWith("config/") || key.startsWith("backups/")) {
    return false;
  }
  return true;
}

/**
 * Checks whether a key belongs to `workspaceId`, including both standard
 * `<workspaceId>/...` media and `commerce/<workspaceId>/...` QR/order assets.
 */
export function isWorkspaceMediaKey(key: string, workspaceId: string): boolean {
  if (!workspaceId || !isSafeMediaKey(key)) return false;
  return key.startsWith(`${workspaceId}/`) || key.startsWith(`commerce/${workspaceId}/`);
}

/**
 * Parses `user-avatars/<userId>/<filename>` keys, returning null for any other
 * key shape.
 */
export function parseUserAvatarKey(key: string): { userId: string } | null {
  if (!isSafeMediaKey(key)) return null;
  const parts = key.split("/");
  if (parts.length !== 3 || parts[0] !== "user-avatars" || !parts[1] || !parts[2]) {
    return null;
  }
  return { userId: parts[1] };
}

/**
 * Extracts a `user-avatars/<userId>/<filename>` key from `/api/media?key=...`,
 * legacy `/media/...`, or a raw key, optionally asserting ownership.
 */
export function extractUserAvatarKey(
  imageUrl: string | null | undefined,
  expectedUserId?: string,
): string | null {
  if (!imageUrl) return null;
  const trimmed = imageUrl.trim();
  if (!trimmed) return null;

  let key: string | null = null;
  if (trimmed.startsWith("user-avatars/")) {
    key = trimmed;
  } else {
    try {
      const parsed = new URL(trimmed, "http://localhost");
      if (parsed.pathname === "/api/media") {
        key = parsed.searchParams.get("key");
      } else if (parsed.pathname.startsWith("/media/")) {
        key = decodeURIComponent(parsed.pathname.slice("/media/".length));
      }
    } catch {
      return null;
    }
  }

  if (!key) return null;
  const parsedKey = parseUserAvatarKey(key);
  if (!parsedKey) return null;
  if (expectedUserId && parsedKey.userId !== expectedUserId) return null;
  return key;
}

/** Hardens a media response in place. Call AFTER copying the stored metadata. */
export function applySafeMediaHeaders(headers: Headers): Headers {
  const mime = normalizeMime(headers.get("Content-Type"));
  headers.set("X-Content-Type-Options", "nosniff");
  // Even if something slips through, a sandboxed document has no origin,
  // can't run script and can't read the app's cookies/storage.
  headers.set("Content-Security-Policy", "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  if (!isInlineSafeMime(mime)) {
    headers.set("Content-Type", "application/octet-stream");
    headers.set("Content-Disposition", "attachment");
  }
  return headers;
}
