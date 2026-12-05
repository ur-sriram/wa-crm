import { describe, expect, it, vi, beforeEach } from "vitest"
import {
  extractUserAvatarKey,
  isSafeMediaKey,
  isWorkspaceMediaKey,
  parseUserAvatarKey,
} from "@workspace/db"
import type * as B2StorageModule from "./b2-storage"
import type * as DbModule from "@workspace/db"
import { proxyWorkspaceMedia } from "./wa-server"

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  b2Get: vi.fn(),
  callEngine: vi.fn(),
  dbGet: vi.fn(),
}))

vi.mock("cloudflare:workers", () => ({
  env: {
    DB: {},
    B2_ENDPOINT: "https://s3.us-west-004.backblazeb2.com",
    B2_BUCKET: "whatsapp-crm000",
    B2_KEY_ID: "test-key",
    B2_APPLICATION_KEY: "test-secret",
  },
}))

vi.mock("./auth", () => ({
  getCurrentUser: mocks.getCurrentUser,
  requireCurrentPermission: vi.fn(),
}))

vi.mock("./wa-engine", () => ({
  callEngine: mocks.callEngine,
  readEngineJson: vi.fn(),
}))

vi.mock("@/lib/b2-storage", async (importOriginal) => {
  const actual = await importOriginal<typeof B2StorageModule>()
  return {
    ...actual,
    createB2Storage: () => ({
      get: mocks.b2Get,
      put: vi.fn(),
      delete: vi.fn(),
    }),
  }
})

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<typeof DbModule>()
  return {
    ...actual,
    createDb: () => ({
      select: () => ({
        from: () => ({
          where: () => ({
            get: mocks.dbGet,
          }),
        }),
      }),
    }),
  }
})

describe("media key helpers", () => {
  it("extracts and validates user avatar keys across URL formats", () => {
    expect(
      extractUserAvatarKey(
        "/api/media?key=user-avatars%2Fu1%2Fabc.jpeg",
        "u1"
      )
    ).toBe("user-avatars/u1/abc.jpeg")
    expect(
      extractUserAvatarKey(
        "https://app.example.com/api/media?key=user-avatars%2Fu1%2Fabc.jpeg",
        "u1"
      )
    ).toBe("user-avatars/u1/abc.jpeg")
    expect(
      extractUserAvatarKey("https://app.example.com/media/user-avatars%2Fu1%2Fabc.jpeg", "u1")
    ).toBe("user-avatars/u1/abc.jpeg")
    expect(
      extractUserAvatarKey("/api/media?key=user-avatars%2Fu2%2Fabc.jpeg", "u1")
    ).toBeNull()
    expect(extractUserAvatarKey("https://lh3.googleusercontent.com/a/123", "u1")).toBeNull()
    expect(parseUserAvatarKey("user-avatars/u1/a/b.png")).toBeNull()
    expect(isSafeMediaKey("../secret")).toBe(false)
    expect(isWorkspaceMediaKey("commerce/ws1/qr/ord1/cf1.png", "ws1")).toBe(true)
  })
})

describe("proxyWorkspaceMedia", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("returns 401 when unauthenticated", async () => {
    mocks.getCurrentUser.mockResolvedValue(null)
    const res = await proxyWorkspaceMedia(
      new Request("https://app.example.com/api/media?key=user-avatars/u1/a.jpg")
    )
    expect(res.status).toBe(401)
  })

  it("serves user's own avatar with 200 and handles 304 conditional requests", async () => {
    mocks.getCurrentUser.mockResolvedValue({
      user: { id: "u1" },
      workspaceId: "ws1",
    })
    mocks.b2Get.mockResolvedValueOnce({
      body: new ReadableStream({
        start(c) {
          c.enqueue(new Uint8Array([1, 2, 3]))
          c.close()
        },
      }),
      httpEtag: '"etag-1"',
      httpMetadata: { contentType: "image/jpeg" },
      writeHttpMetadata(h: Headers) {
        h.set("Content-Type", "image/jpeg")
      },
      arrayBuffer: async () => new ArrayBuffer(3),
    })

    const res200 = await proxyWorkspaceMedia(
      new Request("https://app.example.com/api/media?key=user-avatars%2Fu1%2Fpic.jpeg")
    )
    expect(res200.status).toBe(200)
    expect(res200.headers.get("Content-Type")).toBe("image/jpeg")

    mocks.b2Get.mockResolvedValueOnce({
      body: null,
      notModified: true,
      httpEtag: '"etag-1"',
      httpMetadata: {},
      writeHttpMetadata: vi.fn(),
      arrayBuffer: async () => new ArrayBuffer(0),
    })

    const res304 = await proxyWorkspaceMedia(
      new Request("https://app.example.com/api/media?key=user-avatars%2Fu1%2Fpic.jpeg", {
        headers: { "If-None-Match": '"etag-1"' },
      })
    )
    expect(res304.status).toBe(304)
    expect(res304.headers.get("Content-Disposition")).toBeNull()
  })

  it("allows teammate avatar in the same workspace and blocks outside users", async () => {
    mocks.getCurrentUser.mockResolvedValue({
      user: { id: "u1" },
      workspaceId: "ws1",
    })
    mocks.dbGet.mockResolvedValueOnce({ id: "m2" })
    mocks.b2Get.mockResolvedValueOnce({
      body: new ReadableStream({ start(c) { c.close() } }),
      httpEtag: '"etag-2"',
      httpMetadata: { contentType: "image/png" },
      writeHttpMetadata(h: Headers) {
        h.set("Content-Type", "image/png")
      },
      arrayBuffer: async () => new ArrayBuffer(0),
    })

    const okRes = await proxyWorkspaceMedia(
      new Request("https://app.example.com/api/media?key=user-avatars%2Fu2%2Fpic.png")
    )
    expect(okRes.status).toBe(200)

    mocks.dbGet.mockResolvedValueOnce(null)
    const deniedRes = await proxyWorkspaceMedia(
      new Request("https://app.example.com/api/media?key=user-avatars%2Fu3%2Fpic.png")
    )
    expect(deniedRes.status).toBe(403)
  })

  it("allows commerce QR keys for the active workspace and blocks other workspaces", async () => {
    mocks.getCurrentUser.mockResolvedValue({
      user: { id: "u1" },
      workspaceId: "ws1",
    })
    mocks.b2Get.mockResolvedValueOnce({
      body: new ReadableStream({ start(c) { c.close() } }),
      httpEtag: '"qr-etag"',
      httpMetadata: { contentType: "image/png" },
      writeHttpMetadata(h: Headers) {
        h.set("Content-Type", "image/png")
      },
      arrayBuffer: async () => new ArrayBuffer(0),
    })

    const qrOk = await proxyWorkspaceMedia(
      new Request("https://app.example.com/api/media?key=commerce%2Fws1%2Fqr%2Ford1%2FCF1.png")
    )
    expect(qrOk.status).toBe(200)

    const qrForbidden = await proxyWorkspaceMedia(
      new Request("https://app.example.com/api/media?key=commerce%2Fws2%2Fqr%2Ford1%2FCF1.png")
    )
    expect(qrForbidden.status).toBe(403)
  })
})
