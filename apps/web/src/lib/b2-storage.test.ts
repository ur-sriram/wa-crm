import { describe, expect, it, vi } from "vitest"
import { createB2Storage } from "./b2-storage"

describe("createB2Storage", () => {
  it("throws a clear error when B2 config is missing", () => {
    expect(() =>
      createB2Storage({ B2_ENDPOINT: "https://s3.us-west-004.backblazeb2.com" })
    ).toThrow("Backblaze B2 storage is not configured.")
  })

  it("handles 304 Not Modified and 404 from B2 S3 API", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch")
    fetchSpy.mockResolvedValueOnce(
      new Response(null, { status: 304, headers: { etag: '"abc"' } })
    )
    const storage = createB2Storage({
      B2_ENDPOINT: "https://s3.eu-central-003.backblazeb2.com",
      B2_BUCKET: "bucket",
      B2_KEY_ID: "kid",
      B2_APPLICATION_KEY: "appkey",
    })
    const res304 = await storage.get("user-avatars/u1/a.jpg", {
      onlyIf: { etagDoesNotMatch: "abc" },
    })
    expect(res304?.notModified).toBe(true)
    expect(res304?.body).toBeNull()

    fetchSpy.mockResolvedValueOnce(new Response(null, { status: 404 }))
    const res404 = await storage.get("user-avatars/u1/missing.jpg")
    expect(res404).toBeNull()
    fetchSpy.mockRestore()
  })
})
