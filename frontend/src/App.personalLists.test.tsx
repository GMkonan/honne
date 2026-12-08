import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import App from "./App.tsx";
import { createFetchRouter } from "./test/fetch-router.ts";
import {
  disconnectedAniList,
  mediaItems,
  unavailablePublicProfile,
} from "./test/fixtures.ts";
import type { PersonalList } from "./personalListsModel.ts";

const sampleList: PersonalList = {
  id: 7,
  name: "Our list",
  description: "Private",
  mediaIds: [2, 1],
};

function bootstrap(lists: PersonalList[] = [sampleList], status = 200) {
  const router = createFetchRouter();
  router.json("GET", "/api/profile", {
    name: "My Library",
    avatarUrl: "",
    bannerUrl: "",
    catEnabled: false,
  })
    .json("GET", "/api/preferences", { startPage: "overview" })
    .json("GET", "/api/public-profile", unavailablePublicProfile)
    .json("GET", "/api/media", mediaItems)
    .json("GET", "/api/favorites", { mediaIds: [] })
    .json("GET", "/api/activity?limit=100", [])
    .json("GET", "/api/activity?limit=500", [])
    .json("GET", "/api/integrations/anilist", disconnectedAniList)
    .json("GET", "/api/lists", lists, status);
  vi.stubGlobal("fetch", router.fetch);
  return router;
}

function visibleTitles() {
  return screen.queryAllByRole("button", { name: /^View details for / }).map((
    button,
  ) =>
    button.getAttribute("aria-label")?.replace("View details for ", "").replace(
      /\. Status:.*$/u,
      "",
    )
  );
}

describe("Personal lists navigation", () => {
  it("uses horizontal rows only inside a list and opens the existing tracking editor", async () => {
    globalThis.history.replaceState(null, "", "/#library/list?list=7");
    bootstrap();
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("heading", { name: "Our list" });
    const list = screen.getByRole("list", { name: "Titles in this list" });
    expect(
      within(list).getAllByRole("article").map((row) =>
        row.getAttribute("aria-label")
      ),
    )
      .toEqual(["Dune", "Cowboy Bebop"]);
    expect(
      within(within(list).getByRole("article", { name: "Cowboy Bebop" }))
        .getByRole("progressbar").getAttribute("aria-valuetext"),
    )
      .toBe("8 of 26 episodes");
    await user.click(
      screen.getByRole("button", { name: "Edit Dune Library entry" }),
    );
    expect(await screen.findByRole("dialog", { name: "Manage Dune" })).not
      .toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Close management dialog" }),
    );
    await user.click(
      within(screen.getByRole("navigation", { name: "List breadcrumb" }))
        .getByRole("link", { name: "All lists" }),
    );
    await screen.findByRole("heading", { name: "Your lists" });
    await user.click(screen.getByRole("link", { name: "All titles" }));
    await screen.findByRole("heading", { name: "Your collection" });
    expect(screen.queryByRole("list", { name: "Titles in this list" }))
      .toBeNull();
    expect(visibleTitles()).toHaveLength(3);
  });

  it.each([
    { hash: "#library", heading: "Overview", canonical: "#library" },
    {
      hash: "#library/list",
      heading: "Your collection",
      canonical: "#library/list",
    },
    {
      hash: "#library/list?list=7",
      heading: "Our list",
      canonical: "#library/list?list=7",
    },
    { hash: "#lists", heading: "Your lists", canonical: "#lists" },
    {
      hash: "#lists/7",
      heading: "Our list",
      canonical: "#library/list?list=7",
    },
    { hash: "#favorites", heading: "Overview", canonical: "#favorites" },
    {
      hash: "#monthly-log",
      heading: "Monthly Log",
      canonical: "#monthly-log",
    },
  ])(
    "keeps the shared profile layout and $hash route on load and reload",
    async ({ hash, heading, canonical }) => {
      globalThis.history.replaceState(null, "", `/${hash}`);
      const profile = {
        name: "My Library",
        avatarUrl: "/api/profile/avatar",
        bannerUrl: "/api/profile/banner",
        catEnabled: false,
      };
      bootstrap().json("GET", "/api/profile", profile);
      for (let attempt = 0; attempt < 2; attempt++) {
        const page = render(<App />);
        expect(await screen.findByRole("heading", { name: heading })).not
          .toBeNull();
        expect(globalThis.location.hash).toBe(canonical);
        const hero = await screen.findByRole("region", { name: profile.name });
        expect(screen.getAllByRole("region", { name: profile.name }))
          .toHaveLength(1);
        expect(hero.style.backgroundImage).toContain(profile.bannerUrl);
        expect(
          within(hero).getByRole("img", { name: `${profile.name} profile` })
            .getAttribute("src"),
        ).toBe(profile.avatarUrl);
        await waitFor(() =>
          expect(hero.getAttribute("aria-busy")).toBe("false")
        );
        expect(
          within(hero).getAllByRole("definition").map((stat) =>
            stat.textContent
          ),
        ).toEqual(["3", "1"]);
        const main = screen.getByRole("main");
        expect(main.classList.contains("page-container")).toBe(true);
        expect(main.classList.contains("library-page")).toBe(true);
        expect(
          within(main).getAllByRole("navigation", { name: "Library sections" }),
        )
          .toHaveLength(1);
        expect(
          hero.querySelector(".hero-content")?.classList.contains(
            "page-container",
          ),
        )
          .toBe(true);
        expect(
          hero.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING,
        )
          .toBeTruthy();
        page.unmount();
      }
    },
  );

  it.each(["#lists", "#library/list?list=7"])(
    "keeps the profile loading state above %s without hiding its content",
    async (hash) => {
      globalThis.history.replaceState(null, "", `/${hash}`);
      let finish: ((response: Response) => void) | undefined;
      bootstrap().json(
        "GET",
        "/api/profile",
        () =>
          new Promise<Response>((resolve) => {
            finish = resolve;
          }),
      );
      render(<App />);
      expect(
        await screen.findByRole("heading", {
          name: hash === "#lists" ? "Your lists" : "Our list",
        }),
      ).not.toBeNull();
      const hero = screen.getByRole("region", { name: "Your library" });
      expect(hero.getAttribute("aria-busy")).toBe("true");
      expect(within(hero).getByRole("img", { name: "Loading Library profile" }))
        .not.toBeNull();
      await act(() =>
        Promise.resolve(
          finish?.(Response.json({
            name: "My Library",
            avatarUrl: "",
            bannerUrl: "",
            catEnabled: false,
          })),
        )
      );
      expect(await screen.findByRole("region", { name: "My Library" })).toBe(
        hero,
      );
      expect(hero.getAttribute("aria-busy")).toBe("false");
      expect(
        within(hero).getByRole("img", {
          name: "My Library default profile mark",
        }),
      )
        .not.toBeNull();
    },
  );

  it("opens a list from Library navigation and returns to that list from media details", async () => {
    globalThis.history.replaceState(null, "", "/#library/list");
    bootstrap();
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("search", {
      name: "Library collection",
    });
    const hero = await screen.findByRole("region", { name: "My Library" });
    await user.click(
      within(screen.getByRole("navigation", { name: "Library sections" }))
        .getByRole("link", { name: "Lists" }),
    );
    await screen.findByRole("heading", { name: "Your lists" });
    expect(globalThis.location.hash).toBe("#lists");
    expect(screen.getByRole("region", { name: "My Library" })).toBe(hero);
    vi.mocked(globalThis.scrollTo).mockClear();
    await user.click(
      await screen.findByRole("link", { name: /Open list Our list/ }),
    );
    await screen.findByRole("heading", { level: 1, name: "Our list" });
    expect(screen.getByRole("region", { name: "My Library" })).toBe(hero);
    expect(globalThis.scrollTo).toHaveBeenCalledWith({
      top: 0,
      behavior: "instant",
    });
    expect(screen.queryByRole("dialog", { name: "Your lists" })).toBeNull();
    expect(visibleTitles()).toEqual(["Dune", "Cowboy Bebop"]);
    await user.click(
      await screen.findByRole("button", { name: /^View details for Dune/ }),
    );
    expect(await screen.findByRole("heading", { name: "Dune" })).not.toBeNull();
    act(() => globalThis.history.back());
    expect(await screen.findByRole("heading", { name: "Our list" })).not
      .toBeNull();
    expect(globalThis.location.hash).toBe("#library/list?list=7");
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("main"))
    );
    expect(
      within(screen.getByRole("navigation", { name: "Library sections" }))
        .getByRole("link", { name: "Lists" }).getAttribute("aria-current"),
    ).toBe("page");
    expect(
      within(screen.getByRole("navigation", { name: "Library sections" }))
        .getByRole("link", { name: "Library" }).getAttribute("aria-current"),
    ).toBeNull();
    expect(
      within(screen.getByRole("navigation", { name: "Primary navigation" }))
        .queryByRole("button", { name: "Lists" }),
    ).toBeNull();
  });

  it("keeps search and ordering without media or status filter controls inside lists", async () => {
    globalThis.history.replaceState(null, "", "/#library/list?list=7");
    bootstrap();
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("heading", { name: "Our list" });
    expect(visibleTitles()).toEqual(["Dune", "Cowboy Bebop"]);
    expect(screen.queryByRole("region", { name: "Media type filters" }))
      .toBeNull();
    expect(screen.queryByRole("complementary", { name: "Status filters" }))
      .toBeNull();
    expect(screen.queryByRole("button", { name: /^Filters/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
    expect(screen.getByRole("combobox", { name: "Sort" })).not.toBeNull();
    const search = screen.getByRole("textbox", { name: "Search this list" });
    await user.type(search, "Dune");
    expect(visibleTitles()).toEqual(["Dune"]);
    expect(screen.getByText("1 of 2 titles")).not.toBeNull();
    await user.clear(search);
    await user.type(search, "missing");
    expect(screen.getByText("Nothing matches this view.")).not.toBeNull();
    expect(screen.getByText("Try searching for another title.")).not.toBeNull();
    await user.clear(search);
    expect(visibleTitles()).toEqual(["Dune", "Cowboy Bebop"]);
    expect(globalThis.location.hash).toBe("#library/list?list=7");
  });

  it("ignores Library media and status filters inside lists and restores them on return", async () => {
    globalThis.history.replaceState(null, "", "/#library/list");
    bootstrap();
    const user = userEvent.setup();
    render(<App />);
    const media = await screen.findByRole("region", {
      name: "Media type filters",
    });
    await user.click(within(media).getByRole("button", { name: /^Anime/ }));
    const statuses = screen.getByRole("complementary", {
      name: "Status filters",
    });
    await user.click(
      within(statuses).getByRole("button", { name: /^Watching/ }),
    );
    expect(visibleTitles()).toEqual(["Cowboy Bebop"]);
    await user.click(
      within(screen.getByRole("navigation", { name: "Library sections" }))
        .getByRole("link", { name: "Lists" }),
    );
    await user.click(
      await screen.findByRole("link", { name: /Open list Our list/ }),
    );
    await screen.findByRole("heading", { name: "Our list" });
    expect(visibleTitles()).toEqual(["Dune", "Cowboy Bebop"]);
    expect(screen.queryByRole("button", { name: /^Filters/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
    await user.click(
      within(screen.getByRole("navigation", { name: "Library sections" }))
        .getByRole("link", { name: "Library" }),
    );
    await screen.findByRole("heading", { name: "Your collection" });
    expect(visibleTitles()).toEqual(["Cowboy Bebop"]);
    expect(screen.getByRole("region", { name: "Media type filters" })).not
      .toBeNull();
    expect(screen.getByRole("complementary", { name: "Status filters" })).not
      .toBeNull();
    expect(
      within(screen.getByRole("complementary", { name: "Status filters" }))
        .getByRole("button", { name: /^Watching/ }).getAttribute(
          "aria-pressed",
        ),
    )
      .toBe("true");
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(visibleTitles()).toHaveLength(3);
  });

  it("shows an empty list accurately even when a Library filter is active", async () => {
    globalThis.history.replaceState(null, "", "/#library/list");
    bootstrap([{ ...sampleList, mediaIds: [] }]);
    const user = userEvent.setup();
    render(<App />);
    const media = await screen.findByRole("region", {
      name: "Media type filters",
    });
    await user.click(within(media).getByRole("button", { name: /^Anime/ }));
    await user.click(
      within(screen.getByRole("navigation", { name: "Library sections" }))
        .getByRole("link", { name: "Lists" }),
    );
    await user.click(
      await screen.findByRole("link", { name: /Open list Our list/ }),
    );
    expect(await screen.findByText("This list is empty.")).not.toBeNull();
    expect(screen.queryByText("Nothing matches this view.")).toBeNull();
  });

  it("defaults to saved order but supports normal sorting and returns to manual order", async () => {
    globalThis.history.replaceState(null, "", "/#library/list?list=7");
    bootstrap();
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("heading", { name: "Our list" });
    const sort = screen.getByRole("combobox", { name: "Sort" });
    expect((sort as HTMLSelectElement).value).toBe("list");
    await user.selectOptions(sort, "rating");
    expect(visibleTitles()).toEqual(["Cowboy Bebop", "Dune"]);
    await user.selectOptions(sort, "list");
    expect(visibleTitles()).toEqual(["Dune", "Cowboy Bebop"]);
  });

  it("does not fall back to the full collection when a selected list is missing or unavailable", async () => {
    globalThis.history.replaceState(null, "", "/#library/list?list=99");
    const router = bootstrap([], 500);
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("alert");
    expect(visibleTitles()).toHaveLength(0);
    expect(screen.queryByText("Your library is empty.")).toBeNull();
    router.json("GET", "/api/lists", [sampleList]);
    await user.click(screen.getByRole("button", { name: "Retry list" }));
    expect(await screen.findByText(/This list was not found/)).not.toBeNull();
    await user.click(screen.getByRole("link", { name: "Show all titles" }));
    await screen.findByRole("heading", { name: "Your collection" });
    expect(visibleTitles()).toHaveLength(3);
  });

  it("creates a list from the index and shows the confirmed titles in horizontal rows", async () => {
    globalThis.history.replaceState(null, "", "/#lists");
    const router = bootstrap([]);
    router.json("POST", "/api/lists", async (request: Request) => {
      const input = await request.json();
      const saved = { ...input, id: 9 };
      router.json("GET", "/api/lists", [saved]);
      return Response.json(saved, { status: 201 });
    });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("heading", { name: "Your lists" });
    const create = screen.getAllByRole("button", { name: "New list" })[0];
    await waitFor(() => expect(create.hasAttribute("disabled")).toBe(false));
    await user.click(create);
    await user.type(
      screen.getByRole("textbox", { name: "Name" }),
      "Books to read",
    );
    await user.click(screen.getByRole("button", { name: "Select Dune" }));
    await user.click(screen.getByRole("button", { name: "Save list" }));
    await screen.findByRole("heading", { name: "Books to read" });
    expect(globalThis.location.hash).toBe("#library/list?list=9");
    expect(visibleTitles()).toEqual(["Dune"]);
    expect(
      within(screen.getByRole("list", { name: "Titles in this list" }))
        .getByRole("article", { name: "Dune" }),
    ).not.toBeNull();
    expect(screen.getByRole("button", { name: "Edit Dune Library entry" })).not
      .toBeNull();
  });

  it("navigates index, list, and return with browser back and forward", async () => {
    globalThis.history.replaceState(null, "", "/#lists");
    bootstrap();
    const user = userEvent.setup();
    render(<App />);
    const entry = await screen.findByRole("link", {
      name: /Open list Our list/,
    });
    entry.focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("heading", { level: 1, name: "Our list" });
    expect(screen.getAllByRole("button", { name: "Edit list" })).toHaveLength(
      1,
    );
    expect(screen.getByRole("heading", { name: "Titles" })).not.toBeNull();
    await user.click(
      within(screen.getByRole("navigation", { name: "List breadcrumb" }))
        .getByRole("link", { name: "All lists" }),
    );
    await screen.findByRole("heading", { name: "Your lists" });
    act(() => globalThis.history.back());
    await screen.findByRole("heading", { level: 1, name: "Our list" });
    expect(globalThis.location.hash).toBe("#library/list?list=7");
    act(() => globalThis.history.back());
    await screen.findByRole("heading", { name: "Your lists" });
    act(() => globalThis.history.forward());
    await screen.findByRole("heading", { level: 1, name: "Our list" });
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("main"))
    );
  });

  it("deletes through the API only after confirmation, returns to the index, and preserves Library titles", async () => {
    globalThis.history.replaceState(null, "", "/#library/list?list=7");
    const router = bootstrap();
    router.json(
      "DELETE",
      "/api/lists/7",
      { error: "Could not delete list" },
      500,
    );
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("heading", { name: "Our list" });
    await user.click(screen.getByRole("button", { name: "Delete this list" }));
    await user.click(
      within(screen.getByRole("dialog", { name: "Delete list?" })).getByRole(
        "button",
        { name: "Delete list" },
      ),
    );
    await screen.findByRole("alert");
    expect(globalThis.location.hash).toBe("#library/list?list=7");
    router.json(
      "DELETE",
      "/api/lists/7",
      () => new Response(null, { status: 204 }),
    );
    router.json("GET", "/api/lists", []);
    await user.click(
      within(screen.getByRole("dialog", { name: "Delete list?" })).getByRole(
        "button",
        { name: "Delete list" },
      ),
    );
    await screen.findByRole("heading", { name: "Your lists" });
    expect(globalThis.location.hash).toBe("#lists");
    expect(screen.queryByRole("link", { name: /Open list Our list/ }))
      .toBeNull();
    await user.click(screen.getByRole("link", { name: "All titles" }));
    await screen.findByRole("heading", { name: "Your collection" });
    expect(visibleTitles()).toHaveLength(3);
  });
});
