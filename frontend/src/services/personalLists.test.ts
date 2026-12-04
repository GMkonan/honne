import { describe, expect, it, vi } from "vitest";
import {
  deletePersonalList,
  loadPersonalLists,
  savePersonalList,
} from "./personalLists.ts";

const list = {
  id: 4,
  name: "A list",
  description: "Private",
  mediaIds: [2, 1],
};

describe("Personal list API", () => {
  it("uses explicit input DTOs, cancellation, and confirmed responses", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json([list]))
      .mockResolvedValueOnce(Response.json(list, { status: 201 }))
      .mockResolvedValueOnce(Response.json(list))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetcher);
    const signal = new AbortController().signal;
    expect(await loadPersonalLists(signal)).toEqual([list]);
    expect(await savePersonalList(null, list, signal)).toEqual(list);
    expect(fetcher).toHaveBeenLastCalledWith(
      "/api/lists",
      expect.objectContaining({
        method: "POST",
        signal,
        body: JSON.stringify({
          name: list.name,
          description: list.description,
          mediaIds: [2, 1],
        }),
      }),
    );
    await savePersonalList(4, list, signal);
    expect(fetcher).toHaveBeenLastCalledWith(
      "/api/lists/4",
      expect.objectContaining({ method: "PUT", signal }),
    );
    await deletePersonalList(4, signal);
    expect(fetcher).toHaveBeenLastCalledWith(
      "/api/lists/4",
      expect.objectContaining({ method: "DELETE", signal }),
    );
  });

  it.each([
    null,
    {},
    [list, list],
    [{ ...list, id: -1 }],
    [{ ...list, mediaIds: [1, 1] }],
    [{ ...list, mediaIds: ["1"] }],
    [{ ...list, description: null }],
  ])("rejects invalid list responses %#", async (body) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(body)));
    await expect(loadPersonalLists(new AbortController().signal)).rejects
      .toThrow("invalid");
  });

  it("rejects mismatched save IDs and surfaces actionable API errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn()
        .mockResolvedValueOnce(Response.json({ ...list, id: 9 }))
        .mockResolvedValueOnce(
          Response.json({ error: "Choose current Library titles." }, {
            status: 422,
          }),
        )
        .mockResolvedValueOnce(new Response("invalid", { status: 500 })),
    );
    const signal = new AbortController().signal;
    await expect(savePersonalList(4, list, signal)).rejects.toThrow("invalid");
    await expect(savePersonalList(null, list, signal)).rejects.toThrow(
      "Choose current Library titles.",
    );
    await expect(deletePersonalList(4, signal)).rejects.toThrow(
      "Please try again",
    );
  });
});
