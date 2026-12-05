#!/usr/bin/env node
// Local deploy config lives in gitignored files so nobody's Cloudflare ids or
// domains end up in the repo:
//   apps/web/wrangler.jsonc     <- apps/web/wrangler.example.jsonc
//   apps/worker/wrangler.jsonc  <- apps/worker/wrangler.example.jsonc
//   apps/web/.env.production    <- apps/web/.env.production.example
//
// `node scripts/config.mjs`            restore any missing file from your local
//                                      backup, then copy the rest from its
//                                      template (runs on `pnpm install`;
//                                      never overwrites)
// `node scripts/config.mjs --backup`   copy all local config files to a
//                                      gitignored backup dir (re-run after you
//                                      change one; set CONFIG_BACKUP_DIR to
//                                      point at a synced folder, e.g. Dropbox)
// `node scripts/config.mjs --restore`  copy backup files back, only where the
//                                      local file is missing
// `... --backup --cloud` / `--restore --cloud`
//                                      same, but encrypted client-side with
//                                      AES-256-GCM (PBKDF2-SHA256, 600,000
//                                      iterations via BACKUP_ENCRYPTION_KEY)
//                                      and synced to Backblaze B2:
//                                        b2://<B2_BUCKET>/config/config.json
// `node scripts/config.mjs --encrypt-file <in> <out>`
// `node scripts/config.mjs --decrypt-file <in> <out>`
//                                      encrypt/decrypt arbitrary backup files
//                                      (used by .github/workflows/d1-backup.yml)
// `node scripts/config.mjs --upload-b2 <file> <key>`
// `node scripts/config.mjs --prune-b2 <prefix> <days>`
//                                      upload/prune encrypted backups in B2
// `node scripts/config.mjs --from-env` (re)write all three from the templates
//                                      using env vars — for CI deploys:
//     D1_DATABASE_ID, KV_NAMESPACE_ID, APP_URL, ENGINE_URL   (required)
//     B2_BUCKET, B2_ENDPOINT, SENTRY_DSN                     (optional)
// `node scripts/config.mjs --check`    exit 1 if any placeholder is left
import { createCipheriv, createDecipheriv, pbkdf2Sync, randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PBKDF2_ITERATIONS = 600_000;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const KEY_BYTES = 32;

/**
 * Encrypts a Buffer or UTF-8 string using AES-256-GCM with a key derived from
 * `passphrase` via PBKDF2-SHA256 (600,000 iterations). Returns a serialized JSON
 * envelope string.
 */
export function encryptBackupPayload(plaintext, passphrase) {
  if (typeof passphrase !== "string" || passphrase.trim().length < 12) {
    throw new Error("BACKUP_ENCRYPTION_KEY must be at least 12 characters long.");
  }
  const plainBuf = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(String(plaintext), "utf8");
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const key = pbkdf2Sync(passphrase, salt, PBKDF2_ITERATIONS, KEY_BYTES, "sha256");
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    version: 2,
    encrypted: true,
    algorithm: "aes-256-gcm",
    kdf: "pbkdf2-sha256",
    iterations: PBKDF2_ITERATIONS,
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    ciphertext: ciphertext.toString("base64"),
    savedAt: new Date().toISOString(),
  });
}

/**
 * Decrypts a JSON envelope string produced by `encryptBackupPayload` and returns
 * the original plaintext Buffer.
 */
export function decryptBackupPayload(envelopeRaw, passphrase) {
  if (typeof passphrase !== "string" || passphrase.trim().length === 0) {
    throw new Error("BACKUP_ENCRYPTION_KEY is required to decrypt this backup.");
  }
  const env = typeof envelopeRaw === "string" ? JSON.parse(envelopeRaw) : envelopeRaw;
  if (!env || env.encrypted !== true || env.algorithm !== "aes-256-gcm") {
    throw new Error("Unsupported or unencrypted backup envelope.");
  }
  const iterations = Number(env.iterations) || PBKDF2_ITERATIONS;
  if (iterations < 100_000 || iterations > 5_000_000) {
    throw new Error("Invalid PBKDF2 iteration count in backup envelope.");
  }
  const salt = Buffer.from(env.salt, "base64");
  const iv = Buffer.from(env.iv, "base64");
  const tag = Buffer.from(env.tag, "base64");
  const ciphertext = Buffer.from(env.ciphertext, "base64");
  const key = pbkdf2Sync(passphrase, salt, iterations, KEY_BYTES, "sha256");
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const FILES = [
  ["apps/web/wrangler.example.jsonc", "apps/web/wrangler.jsonc"],
  ["apps/worker/wrangler.example.jsonc", "apps/worker/wrangler.jsonc"],
  ["apps/web/.env.production.example", "apps/web/.env.production"],
];
// Every local config file worth keeping: the three above + the two .dev.vars
// (which have no template — they're created by hand once).
const BACKUP_FILES = [...FILES.map(([, dst]) => dst), "apps/web/.dev.vars", "apps/worker/.dev.vars"];
const BACKUP_DIR = process.env.CONFIG_BACKUP_DIR ?? join(root, ".config-backup");
const B2_CONFIG_KEY = "config/config.json";
const LEGACY_ENC_B2_KEY = "config/config.json.enc";
const PLACEHOLDER = /REPLACE_WITH_[A-Z_]+|YOUR-ENGINE-WORKER/;

function resolveEnvOrDevVars(name) {
  const fromEnv = process.env[name];
  if (fromEnv && fromEnv.trim().length > 0) {
    return fromEnv.trim();
  }
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^${escaped}=(.+)$`, "m");
  for (const rel of ["apps/worker/.dev.vars", "apps/web/.dev.vars"]) {
    const p = join(root, rel);
    if (!existsSync(p)) continue;
    const match = readFileSync(p, "utf8").match(re);
    if (match?.[1]?.trim()) {
      return match[1].trim().replace(/^["']|["']$/g, "");
    }
  }
  return undefined;
}

function resolveWranglerVar(name) {
  const fromEnv = process.env[name];
  if (fromEnv && fromEnv.trim().length > 0) {
    return fromEnv.trim();
  }
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`"${escaped}":\\s*"([^"]+)"`);
  for (const rel of ["apps/worker/wrangler.jsonc", "apps/web/wrangler.jsonc"]) {
    const p = join(root, rel);
    if (!existsSync(p)) continue;
    const match = readFileSync(p, "utf8").match(re);
    if (match?.[1] && !PLACEHOLDER.test(match[1])) {
      return match[1].trim();
    }
  }
  return undefined;
}

function resolveBackupEncryptionKey() {
  return resolveEnvOrDevVars("BACKUP_ENCRYPTION_KEY");
}

function regionFromEndpoint(endpoint) {
  const match = endpoint.match(/^https?:\/\/s3\.([a-z0-9-]+)\.backblazeb2\.com/i);
  return match?.[1] ?? "us-west-004";
}

function encodeB2Key(key) {
  return key
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

async function createB2Client() {
  const endpoint = (
    process.env.BACKUP_B2_ENDPOINT ??
    resolveWranglerVar("B2_ENDPOINT") ??
    "https://s3.us-west-004.backblazeb2.com"
  ).replace(/\/+$/, "");
  const bucket =
    process.env.BACKUP_B2_BUCKET ??
    process.env.CONFIG_B2_BUCKET ??
    resolveWranglerVar("B2_BUCKET");
  const keyId = resolveEnvOrDevVars("B2_KEY_ID");
  const appKey = resolveEnvOrDevVars("B2_APPLICATION_KEY");

  const missing = [];
  if (!bucket) missing.push("B2_BUCKET (or BACKUP_B2_BUCKET)");
  if (!keyId) missing.push("B2_KEY_ID");
  if (!appKey) missing.push("B2_APPLICATION_KEY");
  if (missing.length > 0) {
    console.error(`Missing Backblaze B2 configuration: ${missing.join(", ")}`);
    process.exit(1);
  }

  let AwsClient;
  for (const rel of [
    "apps/worker/node_modules/aws4fetch/dist/aws4fetch.esm.mjs",
    "apps/web/node_modules/aws4fetch/dist/aws4fetch.esm.mjs",
  ]) {
    const p = join(root, rel);
    if (existsSync(p)) {
      ({ AwsClient } = await import(pathToFileURL(p).href));
      break;
    }
  }
  if (!AwsClient) {
    console.error("aws4fetch not found — run `pnpm install` first.");
    process.exit(1);
  }

  const client = new AwsClient({
    accessKeyId: keyId,
    secretAccessKey: appKey,
    service: "s3",
    region: regionFromEndpoint(endpoint),
  });

  const urlFor = (key) => `${endpoint}/${bucket}/${encodeB2Key(key)}`;

  return {
    bucket,
    async put(key, body, contentType = "application/octet-stream") {
      const res = await client.fetch(urlFor(key), {
        method: "PUT",
        headers: { "Content-Type": contentType },
        body,
      });
      if (!res.ok) {
        throw new Error(`B2 PUT ${key} failed: ${res.status} ${res.statusText}`);
      }
    },
    async getText(key) {
      const res = await client.fetch(urlFor(key), { method: "GET" });
      if (res.status === 404) return null;
      if (!res.ok) {
        throw new Error(`B2 GET ${key} failed: ${res.status} ${res.statusText}`);
      }
      return res.text();
    },
    async deleteOlderThan(prefix, retentionDays) {
      const cutoffMs = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
      const listUrl = `${endpoint}/${bucket}?list-type=2&prefix=${encodeURIComponent(prefix)}`;
      const res = await client.fetch(listUrl, { method: "GET" });
      if (!res.ok) {
        throw new Error(`B2 ListObjectsV2 failed: ${res.status} ${res.statusText}`);
      }
      const xml = await res.text();
      let deleted = 0;
      for (const match of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const block = match[1];
        const key = block.match(/<Key>([^<]+)<\/Key>/)?.[1];
        const lastMod = block.match(/<LastModified>([^<]+)<\/LastModified>/)?.[1];
        if (!key || !lastMod) continue;
        const ts = Date.parse(lastMod);
        if (Number.isFinite(ts) && ts < cutoffMs) {
          const delRes = await client.fetch(urlFor(key), { method: "DELETE" });
          if (delRes.ok || delRes.status === 404) deleted++;
        }
      }
      return deleted;
    },
  };
}

function restoreMissing() {
  if (!existsSync(BACKUP_DIR)) return 0;
  let n = 0;
  for (const rel of BACKUP_FILES) {
    const dst = join(root, rel);
    const src = join(BACKUP_DIR, rel);
    if (existsSync(dst) || !existsSync(src)) continue;
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(src, dst);
    console.log(`restored ${rel} from backup`);
    n++;
  }
  return n;
}

async function runCli() {
  const flags = process.argv.slice(2);
  const cloud = flags.includes("--cloud");
  const allowUnencrypted = flags.includes("--allow-unencrypted");
  const positional = flags.filter((f) => f !== "--cloud" && f !== "--allow-unencrypted");
  const mode = positional[0] ?? "";

  if (mode === "--encrypt-file") {
    const [, inputPath, outputPath] = positional;
    if (!inputPath || !outputPath) {
      console.error("Usage: node scripts/config.mjs --encrypt-file <input> <output>");
      process.exit(1);
    }
    const key = resolveBackupEncryptionKey();
    if (!key || key.length < 12) {
      console.error("Missing or weak BACKUP_ENCRYPTION_KEY (must be at least 12 chars).");
      process.exit(1);
    }
    const plain = readFileSync(inputPath);
    const encrypted = encryptBackupPayload(plain, key);
    writeFileSync(outputPath, encrypted, { mode: 0o600 });
    console.log(`Encrypted ${inputPath} -> ${outputPath} (AES-256-GCM)`);
    process.exit(0);
  }

  if (mode === "--decrypt-file") {
    const [, inputPath, outputPath] = positional;
    if (!inputPath || !outputPath) {
      console.error("Usage: node scripts/config.mjs --decrypt-file <input> <output>");
      process.exit(1);
    }
    const key = resolveBackupEncryptionKey();
    if (!key) {
      console.error("Missing BACKUP_ENCRYPTION_KEY environment variable.");
      process.exit(1);
    }
    const envelope = readFileSync(inputPath, "utf8");
    const decrypted = decryptBackupPayload(envelope, key);
    writeFileSync(outputPath, decrypted, { mode: 0o600 });
    console.log(`Decrypted ${inputPath} -> ${outputPath}`);
    process.exit(0);
  }

  if (mode === "--upload-b2") {
    const [, localPath, objectKey] = positional;
    if (!localPath || !objectKey) {
      console.error("Usage: node scripts/config.mjs --upload-b2 <localFile> <objectKey>");
      process.exit(1);
    }
    const b2 = await createB2Client();
    const bytes = readFileSync(localPath);
    await b2.put(objectKey, bytes, "application/json");
    console.log(`Uploaded ${localPath} to b2://${b2.bucket}/${objectKey}`);
    process.exit(0);
  }

  if (mode === "--prune-b2") {
    const [, prefix, daysRaw] = positional;
    const days = Number(daysRaw);
    if (!prefix || !Number.isFinite(days) || days <= 0) {
      console.error("Usage: node scripts/config.mjs --prune-b2 <prefix> <retentionDays>");
      process.exit(1);
    }
    const b2 = await createB2Client();
    const deleted = await b2.deleteOlderThan(prefix, days);
    console.log(`Pruned ${deleted} expired object(s) under b2://${b2.bucket}/${prefix} (>${days}d)`);
    process.exit(0);
  }

  if (mode === "--backup") {
    let n = 0;
    for (const rel of BACKUP_FILES) {
      const src = join(root, rel);
      if (!existsSync(src)) {
        console.warn(`skip (missing) ${rel}`);
        continue;
      }
      const dst = join(BACKUP_DIR, rel);
      mkdirSync(dirname(dst), { recursive: true });
      copyFileSync(src, dst);
      n++;
    }
    const where = process.env.CONFIG_BACKUP_DIR
      ? BACKUP_DIR
      : `${relative(root, BACKUP_DIR)} (gitignored — set CONFIG_BACKUP_DIR to sync it across machines)`;
    console.log(`Backed up ${n}/${BACKUP_FILES.length} files to ${where}`);

    if (cloud) {
      const key = resolveBackupEncryptionKey();
      const files = {};
      for (const rel of BACKUP_FILES) {
        const p = join(root, rel);
        if (existsSync(p)) files[rel] = readFileSync(p).toString("base64");
      }
      const plainBlob = JSON.stringify({ savedAt: new Date().toISOString(), files });
      if (!key || key.length < 12) {
        console.error(
          "BACKUP_ENCRYPTION_KEY (12+ chars) is not set. Refusing to upload your .dev.vars secrets unencrypted.\n" +
            "Set it in your shell (keep a copy outside this backup, e.g. a password manager), or pass --allow-unencrypted.",
        );
        if (!allowUnencrypted) process.exit(1);
      }
      const encrypt = key && key.length >= 12;
      const payload = encrypt ? encryptBackupPayload(plainBlob, key) : plainBlob;
      const encryptedLabel = encrypt ? "AES-256-GCM encrypted" : "UNENCRYPTED (--allow-unencrypted)";
      const b2 = await createB2Client();
      await b2.put(B2_CONFIG_KEY, payload, "application/json");
      console.log(`Uploaded ${encryptedLabel} backup (${Object.keys(files).length} files) to b2://${b2.bucket}/${B2_CONFIG_KEY}`);
    }
    process.exit(0);
  }

  if (mode === "--restore") {
    if (cloud) {
      const b2 = await createB2Client();
      let sourceKey = B2_CONFIG_KEY;
      let rawText = null;
      for (const candidate of [B2_CONFIG_KEY, LEGACY_ENC_B2_KEY]) {
        const text = await b2.getText(candidate);
        if (text !== null) {
          sourceKey = candidate;
          rawText = text;
          break;
        }
      }
      if (rawText === null) {
        console.error(`Could not find cloud config backup in b2://${b2.bucket}/${B2_CONFIG_KEY}.`);
        process.exit(1);
      }
      const raw = JSON.parse(rawText);
      let blob = raw;
      if (raw.encrypted === true) {
        const key = resolveBackupEncryptionKey();
        if (!key) {
          console.error("Backup in B2 is encrypted. Set BACKUP_ENCRYPTION_KEY before running `--restore --cloud`.");
          process.exit(1);
        }
        blob = JSON.parse(decryptBackupPayload(raw, key).toString("utf8"));
      }
      for (const [rel, b64] of Object.entries(blob.files ?? {})) {
        const dst = join(BACKUP_DIR, rel);
        mkdirSync(dirname(dst), { recursive: true });
        writeFileSync(dst, Buffer.from(b64, "base64"), { mode: 0o600 });
      }
      console.log(
        `Downloaded backup from b2://${b2.bucket}/${sourceKey} (saved ${blob.savedAt ?? raw.savedAt ?? "?"}) into ${relative(root, BACKUP_DIR) || BACKUP_DIR}`,
      );
    }
    const n = restoreMissing();
    console.log(n ? `Restored ${n} file(s).` : "Nothing to restore — local config is already complete.");
    process.exit(0);
  }

  if (mode === "--check") {
    const bad = FILES.map(([, dst]) => dst).filter((dst) => {
      const p = join(root, dst);
      return !existsSync(p) || PLACEHOLDER.test(readFileSync(p, "utf8"));
    });
    if (bad.length) {
      console.error(`Placeholders left in: ${bad.join(", ")}\nRun \`pnpm setup\` and set your URLs (see DEPLOY.md).`);
      process.exit(1);
    }
    process.exit(0);
  }

  if (mode === "--from-env") {
    const need = ["D1_DATABASE_ID", "KV_NAMESPACE_ID", "APP_URL", "ENGINE_URL"];
    const missing = need.filter((k) => !process.env[k]);
    if (missing.length) {
      console.error(`Missing env: ${missing.join(", ")}`);
      process.exit(1);
    }
    const strip = (u) => u.replace(/\/+$/, "");
    const app = strip(process.env.APP_URL);
    const engine = strip(process.env.ENGINE_URL);
    const set = (src, key, val) => src.replace(new RegExp(`("${key}": *)"[^"]*"`), `$1${JSON.stringify(val)}`);
    for (const [tpl, dst] of FILES) {
      let src = readFileSync(join(root, tpl), "utf8");
      if (dst.endsWith(".jsonc")) {
        src = set(src, "database_id", process.env.D1_DATABASE_ID);
        src = src.replace(/("binding": "REPLY_CACHE", "id": )"[^"]*"/, `$1${JSON.stringify(process.env.KV_NAMESPACE_ID)}`);
        src = set(src, "BETTER_AUTH_URL", app);
        src = set(src, "VITE_ENGINE_URL", engine);
        src = set(src, "CORS_ORIGIN", app);
        if (process.env.B2_BUCKET) src = set(src, "B2_BUCKET", process.env.B2_BUCKET);
        if (process.env.B2_ENDPOINT) src = set(src, "B2_ENDPOINT", process.env.B2_ENDPOINT);
      } else {
        src = src
          .replace(/^VITE_ENGINE_URL=.*$/m, `VITE_ENGINE_URL=${engine}`)
          .replace(/^VITE_WA_API_URL=.*$/m, `VITE_WA_API_URL=${engine}`)
          .replace(/^VITE_SENTRY_DSN=.*$/m, `VITE_SENTRY_DSN=${process.env.SENTRY_DSN ?? ""}`);
      }
      writeFileSync(join(root, dst), src);
      console.log(`wrote ${dst}`);
    }
    process.exit(0);
  }

  // Default (postinstall): fill gaps — your own backup first, templates after.
  restoreMissing();

  for (const [tpl, dst] of FILES) {
    if (!existsSync(join(root, dst))) {
      copyFileSync(join(root, tpl), join(root, dst));
      console.log(`created ${dst} from ${tpl} (placeholder values — run \`pnpm setup\`)`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runCli();
}
