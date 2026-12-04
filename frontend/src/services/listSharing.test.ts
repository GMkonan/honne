import { describe, expect, it, vi } from "vitest";
import {
  activateListSharing,
  confirmedListLink,
  loadListSharing,
  previewListSharing,
  removeListSharing,
} from "./listSharing.ts";

const hub = "https://hub.example";
const link = `${hub}/l/${"a".repeat(64)}#${"b".repeat(64)}`;
const status = {
  available: true,
  hubUrl: hub,
  state: "ready",
  pendingAction: "",
  publisherId: 7,
  lastError: "",
  recoveryAvailable: true,
  shares: [],
};

describe("list sharing boundary", () => {
  it("accepts only complete capability links on the confirmed hub", () => {
    expect(confirmedListLink(link, hub)).toBe(link);
    for (
      const value of [
        link.replace(hub, "https://other.example"),
        link + "bad",
        link.replace("#", "?key="),
        "javascript:alert(1)",
        link.replace("https://", "https://user:pass@"),
      ]
    ) expect(confirmedListLink(value, hub)).toBe("");
  });

  it("projects status fields and rejects malformed or foreign confirmed links", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(
      Response.json({
        ...status,
        publisherToken: "never return",
        recoveryKey: "never return",
      }),
    ).mockResolvedValueOnce(Response.json({
      ...status,
      shares: [{
        listId: 1,
        policy: { shareStatus: false, shareRating: false },
        active: true,
        state: "published",
        pendingAction: "",
        publicUrl: link.replace(hub, "https://other.example"),
        lastPublishedAt: "",
        lastError: "",
      }],
    }));
    vi.stubGlobal("fetch", fetcher);
    const value = await loadListSharing(new AbortController().signal);
    expect(value).not.toHaveProperty("publisherToken");
    expect(value).not.toHaveProperty("recoveryKey");
    await expect(loadListSharing(new AbortController().signal)).rejects.toThrow(
      "invalid",
    );
  });

  it("sends explicit confirmation DTOs, same-origin headers and cancellation", async () => {
    const fetcher = vi.fn().mockImplementation(() =>
      Promise.resolve(Response.json(status))
    );
    vi.stubGlobal("fetch", fetcher);
    const signal = new AbortController().signal;
    await activateListSharing(4, "preview receipt", "invite", true, signal);
    expect(fetcher).toHaveBeenCalledWith(
      "/api/lists/4/sharing",
      expect.objectContaining({
        method: "POST",
        signal,
        cache: "no-store",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          "X-Honne-List-Sharing": "1",
        },
        body: JSON.stringify({
          previewToken: "preview receipt",
          inviteCode: "invite",
          renewLink: true,
        }),
      }),
    );
    await removeListSharing(4, signal);
    expect(fetcher.mock.calls[1][1]).toMatchObject({
      method: "DELETE",
      body: undefined,
    });
  });

  it("preserves preview order and rejects unconsented optional fields", async () => {
    const preview = {
      previewToken: "receipt",
      name: "Selection",
      description: "",
      policy: { shareStatus: false, shareRating: false },
      entries: [{
        key: "z",
        title: "Last alphabetically",
        type: "book",
        coverUrl: "",
      }, {
        key: "a",
        title: "First alphabetically",
        type: "movie",
        coverUrl: "",
      }],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(Response.json(preview))
        .mockResolvedValueOnce(
          Response.json({
            ...preview,
            entries: [{ ...preview.entries[0], status: "completed" }],
          }),
        ),
    );
    expect(
      (await previewListSharing(
        4,
        preview.policy,
        new AbortController().signal,
      )).entries.map((entry) => entry.key),
    ).toEqual(["z", "a"]);
    await expect(
      previewListSharing(4, preview.policy, new AbortController().signal),
    ).rejects.toThrow("invalid");
  });

  it("normalizes HTTP and unreadable response failures", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        Response.json({ error: "Review a fresh preview." }, { status: 409 }),
      ).mockResolvedValueOnce(new Response("bad response")),
    );
    await expect(loadListSharing(new AbortController().signal)).rejects.toThrow(
      "Review a fresh preview.",
    );
    await expect(loadListSharing(new AbortController().signal)).rejects.toThrow(
      "invalid",
    );
  });
});
