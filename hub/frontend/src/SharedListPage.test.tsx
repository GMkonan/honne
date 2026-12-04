import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import * as api from "./api.ts";
import type { SharedList } from "./models.ts";
import { App } from "./App.tsx";
import { SharedListCover, SharedListPage } from "./SharedListPage.tsx";

vi.mock(
  "./api.ts",
  async (original) => ({
    ...await original<typeof api>(),
    getSharedList: vi.fn(),
    getSharedListAsset: vi.fn(),
  }),
);
const slug = "a".repeat(64);
const readKey = "b".repeat(64);
const list: SharedList = {
  name: "A small selection",
  description: "A list, not a profile.",
  entryCount: 2,
  total: 2,
  page: 1,
  pageSize: 24,
  shareStatus: false,
  shareRating: false,
  publishedAt: "2026-12-04T12:00:00Z",
  items: [{
    key: "z",
    title: "Zebra",
    type: "book",
    coverUrl: "",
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
};

describe("unlisted read-only list", () => {
  it("preserves order without revealing unshared optional fields or editing controls", async () => {
    vi.mocked(api.getSharedList).mockResolvedValue(list);
    render(<SharedListPage slug={slug} readKey={readKey} q="" page={1} />);
    await screen.findByRole("heading", { name: list.name });
    expect(screen.getAllByRole("listitem").map((row) => row.textContent))
      .toEqual([
        expect.stringContaining("Zebra"),
        expect.stringContaining("Arrival"),
      ]);
    expect(screen.queryByText("Completed")).toBeNull();
    expect(screen.queryByLabelText("Rated 9 out of 10")).toBeNull();
    expect(screen.queryByRole("button", { name: /Edit|Add|Delete/ }))
      .toBeNull();
    expect(screen.getByRole("search", { name: "Search this list" }).isConnected)
      .toBe(true);
  });

  it("opens a full deep link without a profile and preserves the fragment during search/history", async () => {
    const user = userEvent.setup();
    vi.mocked(api.getSharedList).mockResolvedValue({
      ...list,
      shareStatus: true,
      shareRating: true,
    });
    globalThis.history.replaceState(null, "", `/l/${slug}#${readKey}`);
    render(<App />);
    await screen.findByRole("heading", { name: list.name });
    expect(screen.getByText("Completed").isConnected).toBe(true);
    expect(screen.getByLabelText("Rated 9 out of 10").isConnected).toBe(true);
    await user.type(
      screen.getByRole("searchbox", { name: "Search this list" }),
      "Arrival",
    );
    await user.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() =>
      expect(api.getSharedList).toHaveBeenLastCalledWith(
        slug,
        readKey,
        "Arrival",
        1,
        expect.any(AbortSignal),
      )
    );
    expect(globalThis.location.hash).toBe(`#${readKey}`);
    globalThis.history.replaceState(null, "", `/l/${slug}?page=2#${readKey}`);
    act(() => {
      globalThis.dispatchEvent(new PopStateEvent("popstate"));
    });
    await waitFor(() =>
      expect(api.getSharedList).toHaveBeenLastCalledWith(
        slug,
        readKey,
        "",
        2,
        expect.any(AbortSignal),
      )
    );
  });

  it("never requests an incomplete link and explains unavailable links", async () => {
    const view = render(
      <SharedListPage slug={slug} readKey="" q="" page={1} />,
    );
    expect(
      screen.getByRole("heading", { name: "This link is incomplete" })
        .isConnected,
    ).toBe(true);
    expect(api.getSharedList).not.toHaveBeenCalled();
    vi.mocked(api.getSharedList).mockRejectedValue(
      new api.PublicApiError("Unavailable", 404),
    );
    view.rerender(
      <SharedListPage slug={slug} readKey={readKey} q="" page={1} />,
    );
    await screen.findByRole("heading", { name: "List not available" });
  });

  it("retries failures, shows an empty list, and aborts a replaced query", async () => {
    const user = userEvent.setup();
    vi.mocked(api.getSharedList).mockRejectedValueOnce(
      new api.PublicApiError("Offline"),
    ).mockResolvedValueOnce({ ...list, total: 0, entryCount: 0, items: [] });
    const view = render(
      <SharedListPage slug={slug} readKey={readKey} q="" page={1} />,
    );
    await screen.findByText("Offline");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("heading", { name: "A little room for more" });
    let oldSignal: AbortSignal | undefined;
    let resolveOld: ((value: SharedList) => void) | undefined;
    vi.mocked(api.getSharedList).mockImplementationOnce(
      (_slug, _key, _q, _page, signal) => {
        oldSignal = signal;
        return new Promise((resolve) => {
          resolveOld = resolve;
        });
      },
    ).mockResolvedValueOnce({ ...list, name: "Newest query" });
    view.rerender(
      <SharedListPage slug={slug} readKey={readKey} q="old" page={1} />,
    );
    await waitFor(() => expect(oldSignal).toBeDefined());
    view.rerender(
      <SharedListPage slug={slug} readKey={readKey} q="new" page={1} />,
    );
    await screen.findByRole("heading", { name: "Newest query" });
    expect(oldSignal?.aborted).toBe(true);
    await act(() => resolveOld?.({ ...list, name: "Stale result" }));
    expect(screen.queryByRole("heading", { name: "Stale result" })).toBeNull();
  });

  it("uses private asset requests and revokes blob URLs when the cover unmounts", async () => {
    const create = vi.fn().mockReturnValue("blob:local-cover");
    const revoke = vi.fn();
    vi.stubGlobal(
      "URL",
      class extends URL {
        static createObjectURL = create;
        static revokeObjectURL = revoke;
      },
    );
    vi.mocked(api.getSharedListAsset).mockResolvedValue(
      new Blob(["cover"], { type: "image/png" }),
    );
    const src = `/api/public/lists/${slug}/assets/${"c".repeat(64)}`;
    const view = render(
      <SharedListCover
        src={src}
        name="A title"
        slug={slug}
        readKey={readKey}
      />,
    );
    await waitFor(() =>
      expect(screen.getByAltText("").getAttribute("src"))
        .toBe("blob:local-cover")
    );
    expect(api.getSharedListAsset).toHaveBeenCalledWith(
      src,
      slug,
      readKey,
      expect.any(AbortSignal),
    );
    const signal = vi.mocked(api.getSharedListAsset).mock.calls[0][3];
    view.unmount();
    expect(signal.aborted).toBe(true);
    expect(revoke).toHaveBeenCalledWith("blob:local-cover");
  });
});
