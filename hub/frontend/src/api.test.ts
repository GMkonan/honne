import { describe, expect, it, vi } from "vitest";
import {
  getProfile,
  listProfiles,
  PublicApiError,
  publicAssetUrl,
} from "./api.ts";

const digest = "a".repeat(64);
const summary = {
  handle: "reader",
  displayName: "A reader",
  bio: "Stories across shelves.",
  avatarUrl: `/api/public/profiles/reader/assets/${digest}`,
  entryCount: 2,
  favoriteCount: 1,
  publishedAt: "2026-11-13T10:00:00Z",
};

describe("public image boundary", () => {
  it("accepts only the current profile's hub assets", () => {
    const path = summary.avatarUrl;
    expect(publicAssetUrl(path, "reader")).toBe(path);
    expect(publicAssetUrl(`${globalThis.location.origin}${path}`, "reader"))
      .toBe(path);
    for (
      const unsafe of [
        `https://provider.example${path}`,
        "/api/public/profiles/someone/assets/" + digest,
        path + "?source=remote",
        path + "#fragment",
        "/api/private/avatar",
        "data:image/png;base64,AAAA",
        "javascript:alert(1)",
      ]
    ) {
      expect(publicAssetUrl(unsafe, "reader")).toBe("");
    }
  });
});

describe("public API", () => {
  it("returns a deliberate profile projection, never unknown fields", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({
        ...summary,
        shareStatus: false,
        shareRating: false,
        shareFavorites: false,
        privateNotes: "must not reach UI",
        token: "must not reach UI",
      })),
    );
    const profile = await getProfile("reader", new AbortController().signal);
    expect(profile).not.toHaveProperty("privateNotes");
    expect(profile).not.toHaveProperty("token");
  });

  it("distinguishes missing profiles and rejects malformed public data", async () => {
    const request = vi.fn().mockResolvedValueOnce(
      new Response("", { status: 404 }),
    )
      .mockResolvedValueOnce(
        Response.json({ profiles: null, total: 0, page: 1, pageSize: 12 }),
      );
    vi.stubGlobal("fetch", request);
    await expect(getProfile("missing", new AbortController().signal)).rejects
      .toMatchObject({ status: 404 });
    await expect(listProfiles("", 1, new AbortController().signal)).rejects
      .toBeInstanceOf(PublicApiError);
  });
});
