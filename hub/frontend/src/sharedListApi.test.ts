import { describe, expect, it, vi } from "vitest";
import {
  getSharedList,
  getSharedListAsset,
  sharedListAssetUrl,
} from "./api.ts";

const slug = "a".repeat(64);
const readKey = "b".repeat(64);
const asset = `/api/public/lists/${slug}/assets/${"c".repeat(64)}`;
const page = {
  name: "A shared list",
  description: "",
  shareStatus: false,
  shareRating: false,
  entryCount: 2,
  total: 2,
  page: 1,
  pageSize: 24,
  publishedAt: "2026-12-04T12:00:00Z",
  entries: [{
    key: "z",
    title: "Zebra",
    type: "book",
    coverUrl: asset,
    favorite: false,
    status: "completed",
    rating: 9,
  }, {
    key: "a",
    title: "Arrival",
    type: "movie",
    coverUrl: "",
    favorite: false,
  }],
  notes: "never project",
};

describe("shared list capability boundary", () => {
  it("sends keys only in authorization headers and projects only consented fields in saved order", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json(page));
    vi.stubGlobal("fetch", fetcher);
    const result = await getSharedList(
      slug,
      readKey,
      "",
      1,
      new AbortController().signal,
    );
    expect(result.items.map((entry) => entry.key)).toEqual(["z", "a"]);
    expect(result).not.toHaveProperty("notes");
    expect(result.items[0]).not.toHaveProperty("status");
    expect(result.items[0]).not.toHaveProperty("rating");
    const [path, init] = fetcher.mock.calls[0];
    expect(path).not.toContain(readKey);
    expect(init).toMatchObject({
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      headers: { Authorization: `Bearer ${readKey}` },
    });
  });

  it("rejects external, cross-list, queried and fragmented asset URLs before any fetch", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    expect(sharedListAssetUrl(asset, slug)).toBe(asset);
    for (
      const value of [
        `https://other.example${asset}`,
        asset.replace(slug, "d".repeat(64)),
        asset + `?key=${readKey}`,
        asset + `#${readKey}`,
        "data:image/png;base64,AAAA",
      ]
    ) {
      expect(sharedListAssetUrl(value, slug)).toBe("");
      await expect(
        getSharedListAsset(value, slug, readKey, new AbortController().signal),
      ).rejects.toThrow();
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("requires the read key for assets and rejects nonimage responses", async () => {
    const blob = new Blob(["cover"], { type: "image/png" });
    const fetcher = vi.fn().mockResolvedValueOnce({
      ok: true,
      headers: new Headers({ "Content-Type": "image/png" }),
      blob: () => Promise.resolve(blob),
    }).mockResolvedValueOnce(
      new Response("<html>", { headers: { "Content-Type": "text/html" } }),
    );
    vi.stubGlobal("fetch", fetcher);
    expect(
      await getSharedListAsset(
        asset,
        slug,
        readKey,
        new AbortController().signal,
      ),
    ).toBe(blob);
    expect(fetcher.mock.calls[0][1].headers.Authorization).toBe(
      `Bearer ${readKey}`,
    );
    await expect(
      getSharedListAsset(asset, slug, readKey, new AbortController().signal),
    ).rejects.toThrow();
  });

  it("distinguishes unavailable links and rejects incomplete or duplicate projections", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(
      new Response("", { status: 404 }),
    ).mockResolvedValueOnce(
      Response.json({ ...page, entries: [page.entries[0], page.entries[0]] }),
    );
    vi.stubGlobal("fetch", fetcher);
    await expect(
      getSharedList(slug, readKey, "", 1, new AbortController().signal),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      getSharedList(slug, readKey, "", 1, new AbortController().signal),
    ).rejects.toThrow("unreadable");
    await expect(getSharedList(slug, "", "", 1, new AbortController().signal))
      .rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
