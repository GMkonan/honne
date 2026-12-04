import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App.tsx";
import * as monthlyLogImage from "./services/monthlyLogImage.ts";
import {
  disconnectedAniList,
  mediaItems,
  unavailablePublicProfile,
} from "./test/fixtures.ts";
import { createFetchRouter, type FetchRouter } from "./test/fetch-router.ts";

const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;

beforeEach(() => {
  globalThis.history.replaceState(null, "", "/#library/list");
});

afterEach(() => {
  vi.restoreAllMocks();
  if (originalCreateObjectURL) {
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: originalCreateObjectURL,
    });
  } else delete (URL as { createObjectURL?: unknown }).createObjectURL;
  if (originalRevokeObjectURL) {
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: originalRevokeObjectURL,
    });
  } else delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
});

function bootstrap(
  router: FetchRouter,
  items: unknown[] = mediaItems,
  profile = {
    name: "My Library",
    avatarUrl: "",
    catEnabled: false,
    bannerUrl: "",
  },
) {
  router
    .json("GET", "/api/profile", profile)
    .json("GET", "/api/preferences", { startPage: "overview" })
    .json("GET", "/api/lists", [])
    .json("GET", "/api/public-profile", unavailablePublicProfile)
    .json("GET", "/api/favorites", { mediaIds: [] })
    .json("GET", "/api/media", items)
    .json("GET", "/api/integrations/anilist", disconnectedAniList)
    .json("GET", "/api/activity?limit=100", []);
  vi.stubGlobal("fetch", router.fetch);
}

function visibleMediaTitles(): string[] {
  return screen.getAllByRole("button", { name: /^View details for/ }).map(
    (button) =>
      button.getAttribute("aria-label")?.replace(
        "View details for ",
        "",
      ).replace(/\. Status:.*$/u, "") || "",
  );
}

describe("Library characterization", () => {
  beforeEach(() => {
    globalThis.history.replaceState(null, "", "/#library/list");
    globalThis.sessionStorage.clear();
  });

  it("places media filters before status and collection controls and preserves their combined behavior", async () => {
    const router = createFetchRouter();
    bootstrap(router);
    const user = userEvent.setup();
    render(<App />);
    const media = await screen.findByRole("region", {
      name: "Media type filters",
    });
    await within(media).findByRole("button", { name: "All media 3" });
    const statuses = screen.getByRole("complementary", {
      name: "Status filters",
    });
    expect(
      media.compareDocumentPosition(statuses) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const search = screen.getByPlaceholderText("Search your library...");
    expect(
      statuses.compareDocumentPosition(search) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const anime = within(media).getByRole("button", { name: /^Anime/ });
    anime.focus();
    await user.keyboard("{Enter}");
    expect(anime.getAttribute("aria-pressed")).toBe("true");
    await user.click(
      within(statuses).getByRole("button", { name: /^Watching\s*1$/u }),
    );
    expect(visibleMediaTitles()).toEqual(["Cowboy Bebop"]);
    await user.click(within(media).getByRole("button", { name: /^Movies/ }));
    expect(
      within(statuses).getByRole("button", { name: /^Watching\s*0$/u })
        .getAttribute(
          "aria-pressed",
        ),
    ).toBe("true");
    await user.click(
      within(statuses).getByRole("button", { name: /^Completed\s*1$/u }),
    );
    await user.type(search, "Spirited");
    expect(visibleMediaTitles()).toEqual(["Spirited Away"]);
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(visibleMediaTitles()).toEqual([
      "Dune",
      "Spirited Away",
      "Cowboy Bebop",
    ]);
    expect(
      within(media).getByRole("button", { name: "All media 3" }).getAttribute(
        "aria-pressed",
      ),
    ).toBe("true");
    expect(
      within(statuses).getByRole("button", { name: /^All titles\s*3$/u })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(search).toHaveProperty("value", "");
  });

  it("renders the current Library after successful bootstrap responses", async () => {
    const router = createFetchRouter();
    bootstrap(router);

    render(<App />);

    expect(await screen.findByRole("heading", { name: "My Library" }))
      .not.toBeNull();
    expect(screen.queryByText("PERSONAL LIBRARY")).toBeNull();
    const hero = screen.getByRole("region", { name: "My Library" });
    expect(within(hero).getByText("Total titles")).not.toBeNull();
    expect(within(hero).getByText("3")).not.toBeNull();
    expect(within(hero).getByText("In progress")).not.toBeNull();
    expect(visibleMediaTitles()).toEqual([
      "Dune",
      "Spirited Away",
      "Cowboy Bebop",
    ]);
    expect(document.querySelector('img[src="/profile-cat.png"]')).toBeNull();
    const duneCard = screen.getByRole("button", {
      name: /^View details for Dune/,
    });
    expect(within(duneCard).getByText("Plan to read")).not.toBeNull();
    expect(duneCard.getAttribute("aria-label")).toContain(
      "Status: Plan to read",
    );
    expect(
      screen.getByRole("button", {
        name: "Edit Cowboy Bebop Library entry",
      }),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: /Delete Cowboy Bebop/u }))
      .toBeNull();
    expect(within(hero).queryByRole("link", { name: /Monthly Log/u }))
      .toBeNull();
    const librarySections = screen.getByRole("navigation", {
      name: "Library sections",
    });
    expect(
      within(librarySections).getByRole("link", { name: "Library" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(within(librarySections).getByRole("link", { name: "Monthly Log" }))
      .toHaveProperty("hash", "#monthly-log");
    expect(
      within(
        screen.getByRole("navigation", { name: "Primary navigation" }),
      ).queryByRole("link", { name: "Recap" }),
    ).toBeNull();
  });

  it("builds the previous Monthly Log from the full retained Activity window", async () => {
    globalThis.history.replaceState(null, "", "/#monthly-log");
    const router = createFetchRouter();
    const occurredAtDate = new Date();
    occurredAtDate.setDate(15);
    occurredAtDate.setMonth(occurredAtDate.getMonth() - 1);
    const occurredAt = occurredAtDate.toISOString();
    bootstrap(router, [{
      ...mediaItems[0],
      status: "completed",
      rating: 9,
      createdAt: occurredAt,
    }], {
      name: "Konan Library",
      avatarUrl: "",
      catEnabled: false,
      bannerUrl: "",
    });
    router.json("GET", "/api/activity?limit=500", [{
      id: 20,
      mediaId: 1,
      title: "Cowboy Bebop",
      mediaType: "anime",
      action: "updated",
      changes: {
        fromStatus: "in_progress",
        toStatus: "completed",
        fromRepeatCount: 0,
        toRepeatCount: 1,
      },
      occurredAt,
    }]);
    const createImage = vi.spyOn(monthlyLogImage, "createMonthlyLogImage")
      .mockResolvedValue(
        new Blob(["png"], { type: "image/png" }),
      );
    const download = vi.spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: vi.fn(() => "blob:monthly-log"),
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: vi.fn(),
    });
    const user = userEvent.setup();
    render(<App />);

    expect(
      await screen.findByRole("heading", { name: "Konan Library", level: 1 }),
    ).not.toBeNull();
    expect(screen.getByRole("heading", { name: "Monthly Log", level: 2 }))
      .not.toBeNull();
    const librarySections = screen.getByRole("navigation", {
      name: "Library sections",
    });
    expect(
      within(librarySections).getByRole("link", { name: "Monthly Log" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(within(librarySections).getByRole("link", { name: "Library" }))
      .toHaveProperty("hash", "#library/list");
    expect(
      within(
        screen.getByRole("navigation", { name: "Primary navigation" }),
      ).getByRole("link", { name: "Library" }).getAttribute("aria-current"),
    ).toBe("page");
    const preview = screen.getByRole("region", { name: "Monthly Log preview" });
    expect(await within(preview).findByText("Cowboy Bebop")).not.toBeNull();
    expect(within(preview).getByText("Konan Library")).not.toBeNull();
    expect(within(preview).getByText(/finished/u)).not.toBeNull();
    expect(within(preview).getByText("All media")).not.toBeNull();
    expect(within(preview).getByText(/9\/10 · 1 revisit/u)).not.toBeNull();
    expect(within(preview).queryByText(/recorded from Activity/u)).toBeNull();
    expect(within(preview).queryByText("PRIVATE BY DESIGN")).toBeNull();

    await user.selectOptions(screen.getByLabelText("Media type"), "movie");
    expect(within(preview).getByText("No completed or revisited titles")).not
      .toBeNull();
    await user.selectOptions(screen.getByLabelText("Media type"), "anime");
    expect(await within(preview).findByText("Cowboy Bebop")).not.toBeNull();

    await user.click(screen.getByRole("button", { name: "Download PNG" }));
    expect(await screen.findByText("Monthly Log downloaded.")).not.toBeNull();
    expect(createImage).toHaveBeenCalledWith(expect.objectContaining({
      summary: expect.objectContaining({ mediaType: "anime" }),
    }));
    expect(download).toHaveBeenCalledOnce();
  });

  it("retries an unavailable retained Activity window", async () => {
    globalThis.history.replaceState(null, "", "/#recap");
    const router = createFetchRouter();
    bootstrap(router);
    let attempts = 0;
    router.json("GET", "/api/activity?limit=500", () => {
      attempts++;
      return attempts === 1
        ? Response.json({ error: "Activity unavailable" }, { status: 503 })
        : Response.json([]);
    });
    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByText("Activity unavailable")).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No completed or revisited titles")).not
      .toBeNull();
    expect(attempts).toBe(2);
  });

  it("renders the configured profile and falls back to the default kanji mark", async () => {
    const router = createFetchRouter();
    bootstrap(router, mediaItems, {
      name: "Konan Library",
      avatarUrl: "https://images.example.com/avatar.png",
      catEnabled: true,
      bannerUrl: "",
    });
    const { container } = render(<App />);

    const avatar = await screen.findByRole("img", {
      name: "Konan Library profile",
    });
    fireEvent.error(avatar);

    const defaultMark = await screen.findByRole("img", {
      name: "Konan Library default profile mark",
    });
    expect(defaultMark.textContent).toBe("本音");
    const cats = container.querySelectorAll(
      'img[src="/profile-cat.png"][aria-hidden="true"]',
    );
    expect(cats).toHaveLength(4);
    expect([...cats].every((cat) => cat.getAttribute("alt") === "")).toBe(
      true,
    );
  });

  it("renders a textual badge for every media status", async () => {
    const router = createFetchRouter();
    const statuses = [
      ["planned", "Plan to watch"],
      ["in_progress", "Watching"],
      ["completed", "Completed"],
      ["paused", "Paused"],
      ["dropped", "Dropped"],
    ] as const;
    bootstrap(
      router,
      statuses.map(([status], index) => ({
        ...mediaItems[0],
        id: index + 1,
        title: `Title ${index + 1}`,
        status,
      })),
    );
    render(<App />);

    await screen.findByRole("button", { name: /^View details for Title 1/ });
    for (const [_, label] of statuses) {
      expect(
        screen.getByRole("button", {
          name: new RegExp(`^View details for .+\\. Status: ${label}$`, "u"),
        }),
      ).not.toBeNull();
    }
  });

  it("filters the Library by media type and status", async () => {
    const router = createFetchRouter();
    bootstrap(router);
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("button", { name: /^View details for Dune/ });

    const books = screen.getByRole("button", { name: /^Books/ });
    books.focus();
    await user.keyboard("{Enter}");
    expect(books.getAttribute("aria-pressed")).toBe("true");
    expect(visibleMediaTitles()).toEqual(["Dune"]);

    const statusFilters = screen.getByRole("complementary", {
      name: "Status filters",
    });
    expect(
      within(statusFilters).getByRole("button", { name: /^Reading/u }),
    ).not.toBeNull();
    const planned = within(statusFilters).getByRole("button", {
      name: /^Plan to read/,
    });
    await user.click(planned);
    expect(planned.getAttribute("aria-pressed")).toBe("true");
    expect(visibleMediaTitles()).toEqual(["Dune"]);
  });

  it("separates completed titles planned for another time", async () => {
    const router = createFetchRouter();
    bootstrap(router, [
      { ...mediaItems[2], plannedRepeat: true },
      { ...mediaItems[0], id: 4, title: "Samurai Champloo" },
    ]);
    const user = userEvent.setup();
    render(<App />);
    const cover = await screen.findByRole("button", {
      name: /^View details for Spirited Away/,
    });
    const card = cover.closest("article");
    expect(card).not.toBeNull();
    expect(within(card as HTMLElement).queryByText("Plan to rewatch"))
      .toBeNull();
    expect(within(cover).getByTitle("Plan to rewatch")).not.toBeNull();
    expect(cover.getAttribute("aria-label")).toContain("Plan to rewatch");

    const statusFilters = screen.getByRole("complementary", {
      name: "Status filters",
    });
    await user.click(
      within(statusFilters).getByRole("button", { name: /^Plan to revisit/u }),
    );
    expect(visibleMediaTitles()).toEqual(["Spirited Away"]);
  });

  it("sorts and resets the current collection", async () => {
    const router = createFetchRouter();
    bootstrap(router);
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("button", { name: /^View details for Dune/ });

    await user.selectOptions(screen.getByLabelText("Sort"), "title");
    expect(visibleMediaTitles()).toEqual([
      "Cowboy Bebop",
      "Dune",
      "Spirited Away",
    ]);

    await user.click(screen.getByRole("button", { name: /^Books/ }));
    expect(visibleMediaTitles()).toEqual(["Dune"]);
    await user.click(screen.getByRole("button", { name: "Clear filters" }));

    expect(visibleMediaTitles()).toEqual([
      "Cowboy Bebop",
      "Dune",
      "Spirited Away",
    ]);
    expect(
      screen.getByRole("button", { name: /^All media/ }).getAttribute(
        "aria-pressed",
      ),
    ).toBe("true");
  });

  it("links existing AniList titles and applies their repeat counts", async () => {
    globalThis.history.replaceState(null, "", "/#settings");
    const router = createFetchRouter();
    const linkedItem = {
      ...mediaItems[0],
      provider: "anilist",
      providerId: "20",
      providerUrl: "https://anilist.co/anime/20",
      format: "TV",
    };
    const connected = {
      configured: true,
      connected: true,
      username: "konan",
      deleteOnLocalDelete: true,
      pending: 0,
      errors: 0,
    };
    let submitted: Record<string, unknown> | undefined;
    bootstrap(router, [linkedItem]);
    router
      .json("GET", "/api/integrations/anilist", connected)
      .json("GET", "/api/import/anilist?username=konan", {
        username: "konan",
        entries: [{
          ...linkedItem,
          providerListEntryId: 700,
          alreadyExists: true,
        }],
      })
      .json("POST", "/api/import/anilist", async (request: Request) => {
        submitted = await request.json() as Record<string, unknown>;
        return Response.json({
          imported: 0,
          reconciled: 1,
          skipped: 0,
          items: [],
          reconciledItems: [{
            ...linkedItem,
            repeatCount: 4,
            providerListEntryId: 700,
            syncStatus: "synced",
          }],
        });
      });
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "Import AniList library" }),
    );
    await user.click(screen.getByRole("button", { name: "Preview list" }));
    const linkButton = await screen.findByRole("button", {
      name: "Link 1 existing titles",
    });
    expect((linkButton as HTMLButtonElement).disabled).toBe(false);
    await user.click(linkButton);

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: /Bring your library/u }))
        .toBeNull()
    );
    expect(submitted).toMatchObject({
      username: "konan",
      types: ["anime"],
      statuses: ["in_progress"],
    });
    await user.click(screen.getByRole("link", { name: "Library" }));
    await user.click(
      within(screen.getByRole("navigation", { name: "Library sections" }))
        .getByRole("link", { name: "Library" }),
    );
    await user.click(
      await screen.findByRole("button", {
        name: /^View details for Cowboy Bebop/,
      }),
    );
    const personal = screen.getByRole("region", { name: "Your Library" });
    await user.click(
      within(personal).getByRole("button", {
        name: /^Manage title, current status:/u,
      }),
    );
    const manager = screen.getByRole("dialog", { name: "Manage Cowboy Bebop" });
    expect(
      (within(manager).getByRole("spinbutton", {
        name: /Rewatches Additional completed viewings/u,
      }) as HTMLInputElement).value,
    ).toBe("4");
  });

  it("uploads and applies a custom Library banner from Settings", async () => {
    globalThis.history.replaceState(null, "", "/#settings");
    const router = createFetchRouter();
    let profileRequests = 0;
    bootstrap(router);
    router
      .json("GET", "/api/profile", () => {
        profileRequests++;
        return Response.json({
          name: "My Library",
          avatarUrl: "",
          catEnabled: false,
          bannerUrl: profileRequests > 1 ? "/api/profile/banner?v=custom" : "",
        });
      })
      .json("PUT", "/api/profile/banner", async (request: Request) => {
        expect(request.headers.get("Content-Type")).toBe("image/png");
        expect((await request.arrayBuffer()).byteLength).toBeGreaterThan(8);
        return Response.json({ revision: "custom" });
      });
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: vi.fn(() => "blob:banner-preview"),
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: vi.fn(),
    });
    const user = userEvent.setup();
    render(<App />);

    const file = new File(
      [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0])],
      "library.png",
      { type: "image/png" },
    );
    const bannerCard = (await screen.findByRole("heading", {
      name: "Library banner",
    })).closest("section");
    if (!bannerCard) throw new Error("Library banner settings card not found");
    expect(within(bannerCard).queryByRole("img")).toBeNull();
    expect(within(bannerCard).getByText(/1920 × 520 px/u)).not.toBeNull();
    await user.upload(within(bannerCard).getByLabelText(/Choose image/u), file);
    await user.click(
      within(bannerCard).getByRole("button", { name: "Use banner" }),
    );

    expect(await screen.findByText("Custom Library banner saved.")).not
      .toBeNull();
    expect(screen.getByText("Custom")).not.toBeNull();
  });

  it("uploads and applies a custom profile picture from Settings", async () => {
    globalThis.history.replaceState(null, "", "/#settings");
    const router = createFetchRouter();
    let profileRequests = 0;
    bootstrap(router);
    router
      .json("GET", "/api/profile", () => {
        profileRequests++;
        return Response.json({
          name: "My Library",
          avatarUrl: profileRequests > 1 ? "/api/profile/avatar?v=custom" : "",
          catEnabled: false,
          bannerUrl: "",
        });
      })
      .json("PUT", "/api/profile/avatar", async (request: Request) => {
        expect(request.headers.get("Content-Type")).toBe("image/png");
        expect((await request.arrayBuffer()).byteLength).toBeGreaterThan(8);
        return Response.json({ revision: "custom" });
      });
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: vi.fn(() => "blob:avatar-preview"),
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: vi.fn(),
    });
    const user = userEvent.setup();
    render(<App />);

    const file = new File(
      [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0])],
      "profile.png",
      { type: "image/png" },
    );
    const profileCard = (await screen.findByRole("heading", {
      name: "Profile picture",
    })).closest("section");
    if (!profileCard) {
      throw new Error("Profile picture settings card not found");
    }
    await user.upload(
      within(profileCard).getByLabelText(/Choose image/u),
      file,
    );
    await user.click(
      within(profileCard).getByRole("button", { name: "Use picture" }),
    );

    expect(await screen.findByText("Profile picture saved.")).not.toBeNull();
    expect(
      within(profileCard).getByText("Custom", { selector: "span" }),
    ).not.toBeNull();
  });

  it("curates favorites in the Overview, with independent category order", async () => {
    globalThis.history.replaceState(null, "", "/#library");
    const router = createFetchRouter();
    bootstrap(router, [...mediaItems, {
      ...mediaItems[0],
      id: 4,
      title: "Akira",
    }]);
    router
      .json("GET", "/api/favorites", { mediaIds: [2, 4, 1] })
      .json("PUT", "/api/favorites", async (request: Request) => {
        const body = await request.json() as { mediaIds: number[] };
        expect(body.mediaIds).toEqual([2, 1, 4]);
        return Response.json(body);
      });
    const user = userEvent.setup();
    render(<App />);

    const favorites = await screen.findByRole("complementary", {
      name: "Favorites",
    });
    expect(screen.getByRole("heading", { name: "Overview" })).not
      .toBeNull();
    expect(await within(favorites).findByRole("tab", { name: "Anime" })).not
      .toBeNull();
    expect(screen.getByRole("link", { name: "Monthly Log" })).not.toBeNull();
    expect(screen.queryByRole("link", { name: "Favorites" })).toBeNull();
    await user.click(
      within(favorites).getByRole("button", { name: "Edit favorites" }),
    );
    expect(document.activeElement).toBe(
      screen.getByRole("searchbox", { name: "Search Library titles" }),
    );
    const moveEarlier = await screen.findByRole("button", {
      name: "Move Cowboy Bebop earlier",
    });
    await user.click(moveEarlier);
    await user.click(screen.getByRole("button", { name: "Save favorites" }));
    expect(await screen.findByText("Favorites saved in this order.")).not
      .toBeNull();
    const anime = within(favorites).getByRole("region", {
      name: "Anime favorites",
    });
    expect(
      within(anime).getAllByRole("button", { name: /^Open favorite/u }).map((
        button,
      ) => button.getAttribute("aria-label")),
    ).toEqual(["Open favorite 1: Cowboy Bebop", "Open favorite 2: Akira"]);
    globalThis.history.replaceState(null, "", "/#settings");
    globalThis.dispatchEvent(new HashChangeEvent("hashchange"));
    await screen.findByRole("heading", { name: "Settings" });
    expect(screen.queryByRole("button", { name: "Save favorites" })).toBeNull();
    expect(screen.queryByRole("searchbox", { name: "Search Library titles" }))
      .toBeNull();
  });

  it("keeps old favorites deep links usable as the integrated Library", async () => {
    globalThis.history.replaceState(null, "", "/#favorites");
    const router = createFetchRouter();
    bootstrap(router);
    router.json("GET", "/api/favorites", { mediaIds: [1] });
    render(<App />);
    expect(
      await screen.findByRole("button", {
        name: "Open favorite 1: Cowboy Bebop",
      }),
    ).not.toBeNull();
    expect(screen.getByRole("heading", { name: "Overview" })).not
      .toBeNull();
  });

  it("keeps the Library and profile usable when favorites fail and retries safely", async () => {
    globalThis.history.replaceState(null, "", "/#library");
    const router = createFetchRouter();
    bootstrap(router);
    router.json(
      "GET",
      "/api/favorites",
      { error: "Favorites unavailable" },
      503,
    );
    const user = userEvent.setup();
    render(<App />);
    expect(await screen.findByRole("heading", { name: "My Library" })).not
      .toBeNull();
    const favorites = screen.getByRole("complementary", { name: "Favorites" });
    expect((await within(favorites).findByRole("alert")).textContent).toBe(
      "Favorites unavailable",
    );
    expect(screen.getByRole("region", { name: "At a glance" }).textContent)
      .toContain("3");
    expect(
      within(favorites).queryByRole("button", { name: "Choose favorites" }),
    ).toBeNull();
    router.json("GET", "/api/favorites", { mediaIds: [2] });
    await user.click(
      within(favorites).getByRole("button", { name: "Retry favorites" }),
    );
    expect(
      await within(favorites).findByRole("button", {
        name: "Open favorite 1: Dune",
      }),
    ).not.toBeNull();
    expect(within(favorites).queryByRole("alert")).toBeNull();
  });

  it("cancels obsolete favorites loads and ignores late responses", async () => {
    globalThis.history.replaceState(null, "", "/#library");
    const router = createFetchRouter();
    bootstrap(router);
    let finish: (response: Response) => void = () => {};
    let obsoleteSignal: AbortSignal | undefined;
    router.json("GET", "/api/favorites", (request: Request) => {
      obsoleteSignal = request.signal;
      return new Promise<Response>((resolve) => finish = resolve);
    });
    render(<App />);
    await screen.findByRole("heading", { name: "My Library" });
    expect(screen.getByText("Loading favorites…")).not.toBeNull();
    router.json("GET", "/api/favorites", { mediaIds: [2] });
    globalThis.history.replaceState(null, "", "/#favorites");
    globalThis.dispatchEvent(new HashChangeEvent("hashchange"));
    await screen.findByRole("button", { name: "Open favorite 1: Dune" });
    expect(obsoleteSignal?.aborted).toBe(true);
    finish(Response.json({ mediaIds: [1] }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Open favorite 1: Dune" })).not
        .toBeNull();
      expect(
        screen.queryByRole("button", { name: "Open favorite 1: Cowboy Bebop" }),
      ).toBeNull();
    });
  });

  it("downloads a restorable backup from Settings", async () => {
    globalThis.history.replaceState(null, "", "/#settings");
    const router = createFetchRouter();
    bootstrap(router);
    router.json(
      "GET",
      "/api/backup",
      () =>
        new Response('{"version":3,"items":[]}', {
          headers: {
            "Content-Type": "application/json",
            "Content-Disposition":
              'attachment; filename="honne-backup-20260906T230000Z.json"',
          },
        }),
    );
    const createdURLs: string[] = [];
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: vi.fn(() => {
        createdURLs.push("blob:honne-backup");
        return "blob:honne-backup";
      }),
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: vi.fn(),
    });
    let downloadedAs = "";
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        downloadedAs = this.download;
      });
    const user = userEvent.setup();

    render(<App />);
    await user.click(
      await screen.findByRole("button", { name: "Download backup" }),
    );

    expect(
      (await within(screen.getByRole("region", { name: "Local-first data" }))
        .findByRole("status")).textContent,
    ).toContain(
      "Backup download started.",
    );
    expect(downloadedAs).toBe("honne-backup-20260906T230000Z.json");
    expect(createdURLs).toEqual(["blob:honne-backup"]);
    await waitFor(() =>
      expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:honne-backup")
    );
    expect(router.fetch).toHaveBeenCalledWith(
      "/api/backup",
      expect.objectContaining({
        headers: { Accept: "application/json" },
        signal: expect.any(AbortSignal),
      }),
    );

    click.mockRestore();
  });

  it("shows an accessible backup error and allows retry", async () => {
    globalThis.history.replaceState(null, "", "/#settings");
    const router = createFetchRouter();
    bootstrap(router);
    router.json(
      "GET",
      "/api/backup",
      { error: "could not prepare backup" },
      500,
    );
    const user = userEvent.setup();
    render(<App />);

    const button = await screen.findByRole("button", {
      name: "Download backup",
    });
    await user.click(button);

    expect((await screen.findByRole("alert")).textContent).toContain(
      "could not prepare backup",
    );
    expect(button.hasAttribute("disabled")).toBe(false);
    await user.click(button);
  });

  it("previews and restores a JSON backup with explicit replacement confirmation", async () => {
    globalThis.history.replaceState(null, "", "/#settings");
    const router = createFetchRouter();
    let restored = false;
    const restoredItem = { ...mediaItems[0], id: 42, title: "Restored title" };
    bootstrap(router);
    router
      .json(
        "GET",
        "/api/media",
        () => Response.json(restored ? [restoredItem] : mediaItems),
      )
      .json("POST", "/api/backup/preview", (request: Request) => {
        expect(request.headers.get("Content-Type")).toBe("application/json");
        return Response.json({
          version: 6,
          items: 1,
          activities: 3,
          pendingAniListChanges: 0,
        });
      })
      .json("POST", "/api/backup/restore", (request: Request) => {
        expect(request.headers.get("X-Honne-Restore-Confirmation")).toBe(
          "replace",
        );
        restored = true;
        return Response.json({
          version: 6,
          items: 1,
          activities: 3,
          pendingAniListChanges: 0,
        });
      });
    const user = userEvent.setup();
    render(<App />);

    const input = await screen.findByLabelText("Choose backup JSON");
    const file = new File(
      [
        '{"version":6,"items":[{"id":42,"title":"Restored title"}]}',
      ],
      "honne-backup.json",
      { type: "application/json" },
    );
    await user.upload(input, file);

    expect(await screen.findByText("Ready to restore")).not.toBeNull();
    expect(screen.getByText("honne-backup.json")).not.toBeNull();
    const preview = screen.getByText("Ready to restore").closest(
      ".backup-restore-preview",
    );
    if (!(preview instanceof HTMLElement)) {
      throw new Error("missing restore preview");
    }
    expect(within(preview).getByText("3")).not.toBeNull();
    const replace = within(preview).getByRole("button", {
      name: "Replace with this backup",
    }) as HTMLButtonElement;
    expect(replace.disabled).toBe(true);

    await user.click(within(preview).getByRole("checkbox"));
    expect(replace.disabled).toBe(false);
    await user.click(replace);

    expect(
      (await within(screen.getByRole("region", { name: "Local-first data" }))
        .findByRole("status")).textContent,
    ).toContain(
      "Backup restored: 1 title and 3 activity events.",
    );
    expect(router.fetch).toHaveBeenCalledWith(
      "/api/backup/restore",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          "X-Honne-Restore-Confirmation": "replace",
        }),
      }),
    );
  });

  it("waits for submit before searching every catalog and keeps Library items local", async () => {
    const router = createFetchRouter();
    bootstrap(router);
    router.json("GET", "/api/discovery/global?q=Dun", {
      results: [
        {
          provider: "openlibrary",
          providerId: "messiah",
          providerUrl: "https://example.com/messiah",
          type: "book",
          title: "Dune Messiah",
        },
        {
          provider: "openlibrary",
          providerId: "dune",
          providerUrl: "https://example.com/dune",
          type: "book",
          title: "Dune",
        },
      ],
      unavailableTypes: [],
    });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("button", { name: /^View details for Dune/ });

    await user.type(
      screen.getByRole("combobox", { name: "Search Honne" }),
      "Dun",
    );
    expect(screen.getByRole("status").textContent).toContain(
      "Press Enter to search all catalogs",
    );
    expect(
      router.fetch.mock.calls.some(([path]) =>
        path === "/api/discovery/global?q=Dun"
      ),
    ).toBe(false);

    await user.click(
      screen.getByRole("button", { name: "View all results for “Dun”" }),
    );
    expect(
      await screen.findByRole("heading", { name: "Results for “Dun”" }),
    ).not.toBeNull();
    expect(screen.getByText("From the catalogs")).not.toBeNull();
    expect(
      screen.getAllByRole("button", { name: /^Review Dune/u }).map((button) =>
        button.getAttribute("aria-label")
      ),
    ).toEqual([
      "Review Dune Messiah from Books",
      "Review Dune from Books",
    ]);
  });

  it("debounces scoped catalog suggestions and limits the dropdown to five", async () => {
    const router = createFetchRouter();
    bootstrap(router);
    router.json("GET", "/api/discovery/search?type=anime&q=Nar&page=1", {
      results: Array.from({ length: 6 }, (_, index) => ({
        provider: "anilist",
        providerId: String(index),
        providerUrl: `https://example.com/${index}`,
        type: "anime",
        title: `Naruto ${index}`,
      })),
      page: 1,
      hasMore: false,
    });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("button", { name: /^View details for Dune/ });

    await user.click(
      screen.getByRole("button", { name: "Search media type: All media" }),
    );
    await user.click(
      within(screen.getByRole("listbox", { name: "Search media type" }))
        .getByRole("option", { name: "Anime" }),
    );
    await user.type(
      screen.getByRole("combobox", { name: "Search Honne" }),
      "Nar",
    );
    expect(screen.getByRole("status").textContent).toContain(
      "Searching Anime",
    );

    const suggestions = await screen.findByRole("listbox", {
      name: "Catalog suggestions",
    });
    await waitFor(
      () => expect(within(suggestions).getAllByRole("option")).toHaveLength(5),
      { timeout: 1500 },
    );
    expect(router.fetch).toHaveBeenCalledWith(
      "/api/discovery/search?type=anime&q=Nar&page=1",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("scopes suggestions by media type and shares the choice with the menu", async () => {
    const router = createFetchRouter();
    bootstrap(router);
    router.json("GET", "/api/discovery/search?type=anime&q=Nar&page=1", {
      results: [{
        provider: "anilist",
        providerId: "20",
        providerUrl: "https://anilist.co/anime/20",
        type: "anime",
        title: "Naruto",
      }],
      page: 1,
      hasMore: false,
    });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("button", { name: /^View details for Dune/ });

    const scope = screen.getByRole("button", {
      name: "Search media type: All media",
    });
    scope.focus();
    await user.keyboard("{ArrowDown}");
    const scopeOptions = screen.getByRole("listbox", {
      name: "Search media type",
    });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(scopeOptions).getByRole("option", { name: "All media" }),
      )
    );
    await user.keyboard("{ArrowDown}{Enter}");
    expect(
      screen.getByRole("button", {
        name: "Search media type from menu: Anime",
      }),
    ).not.toBeNull();
    await user.type(
      screen.getByRole("combobox", { name: "Search Honne" }),
      "Nar",
    );

    expect(
      await screen.findByRole("option", { name: /Naruto.*Catalog/u }),
    ).not.toBeNull();
    expect(router.fetch).toHaveBeenCalledWith(
      "/api/discovery/search?type=anime&q=Nar&page=1",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(
      router.fetch.mock.calls.some(([path]) =>
        path === "/api/discovery/global?q=Nar"
      ),
    ).toBe(false);

    await user.keyboard("{Enter}");
    expect(
      await screen.findByRole("heading", { name: "Results for “Nar”" }),
    ).not.toBeNull();
    expect(globalThis.location.hash).toBe("#search/anime/Nar");
  });

  it("autocompletes media operators and scopes typed searches", async () => {
    const router = createFetchRouter();
    bootstrap(router);
    router.json(
      "GET",
      "/api/discovery/search?type=anime&q=sangatsu&page=1",
      {
        results: [{
          provider: "anilist",
          providerId: "21366",
          providerUrl: "https://anilist.co/anime/21366",
          type: "anime",
          title: "March comes in like a lion",
        }],
        page: 1,
        hasMore: false,
      },
    ).json(
      "GET",
      "/api/discovery/search?type=series&q=sherlock&page=1",
      {
        results: [{
          provider: "tmdb",
          providerId: "19885",
          providerUrl: "https://www.themoviedb.org/tv/19885",
          type: "series",
          title: "Sherlock",
        }],
        page: 1,
        hasMore: false,
      },
    );
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("button", { name: /^View details for Dune/ });

    const input = screen.getByRole("combobox", { name: "Search Honne" });
    await user.type(input, "a");
    const operators = screen.getByRole("listbox", {
      name: "Search operators",
    });
    expect(
      within(operators).getByRole("option", {
        name: "Use anime: search operator for Anime",
      }),
    ).not.toBeNull();
    await user.keyboard("{Tab}");
    expect((input as HTMLInputElement).value).toBe("anime:");
    expect(
      screen.getByRole("button", { name: "Search media type: Anime" }),
    ).not.toBeNull();

    await user.type(input, "sangatsu");
    expect(
      await screen.findByRole("option", {
        name: /March comes in like a lion.*Catalog/u,
      }),
    ).not.toBeNull();
    expect(router.fetch).toHaveBeenCalledWith(
      "/api/discovery/search?type=anime&q=sangatsu&page=1",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    await user.keyboard("{Enter}");
    expect(
      await screen.findByRole("heading", { name: "Results for “sangatsu”" }),
    ).not.toBeNull();
    expect(globalThis.location.hash).toBe("#search/anime/sangatsu");
    expect((input as HTMLInputElement).value).toBe("sangatsu");

    const refineInput = screen.getByRole("combobox", {
      name: "Refine catalog search",
    });
    fireEvent.compositionStart(refineInput);
    fireEvent.submit(refineInput.closest("form")!);
    expect(globalThis.location.hash).toBe("#search/anime/sangatsu");
    fireEvent.compositionEnd(refineInput);

    await user.clear(refineInput);
    await user.type(refineInput, "s");
    expect(
      within(screen.getByRole("listbox", {
        name: "Refine search operators",
      })).getByRole("option", {
        name: "Use series: search operator for Series",
      }),
    ).not.toBeNull();
    await user.keyboard("{ArrowDown}");
    fireEvent.compositionStart(refineInput);
    fireEvent.keyDown(refineInput, { key: "Enter", isComposing: true });
    expect((refineInput as HTMLInputElement).value).toBe("s");
    fireEvent.compositionEnd(refineInput);
    await user.keyboard("{Tab}");
    await user.type(refineInput, "sherlock");
    await user.keyboard("{Enter}");

    expect(
      await screen.findByRole("heading", { name: "Results for “sherlock”" }),
    ).not.toBeNull();
    expect(globalThis.location.hash).toBe("#search/series/sherlock");
    expect(router.fetch).toHaveBeenCalledWith(
      "/api/discovery/search?type=series&q=sherlock&page=1",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("cancels scoped suggestions and hides stale results when the scope changes", async () => {
    const router = createFetchRouter();
    bootstrap(router);
    let animeSignal: AbortSignal | undefined;
    router.json(
      "GET",
      "/api/discovery/search?type=anime&q=Nar&page=1",
      (request: Request) => {
        animeSignal = request.signal;
        return new Promise<Response>(() => {});
      },
    );
    router.json("GET", "/api/discovery/search?type=book&q=Nar&page=1", {
      results: [{
        provider: "openlibrary",
        providerId: "nar-book",
        providerUrl: "https://openlibrary.org/works/nar-book",
        type: "book",
        title: "Narrative",
      }],
      page: 1,
      hasMore: false,
    });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("button", { name: /^View details for Dune/ });

    await user.click(
      screen.getByRole("button", { name: "Search media type: All media" }),
    );
    await user.click(
      within(screen.getByRole("listbox", { name: "Search media type" }))
        .getByRole("option", { name: "Anime" }),
    );
    await user.type(
      screen.getByRole("combobox", { name: "Search Honne" }),
      "Nar",
    );
    await waitFor(() => expect(animeSignal).toBeDefined(), { timeout: 1500 });
    await user.click(
      screen.getByRole("button", { name: "Search media type: Anime" }),
    );
    await user.click(
      within(screen.getByRole("listbox", { name: "Search media type" }))
        .getByRole("option", { name: "Books" }),
    );

    await waitFor(() => expect(animeSignal?.aborted).toBe(true));
    expect(
      await screen.findByRole("option", { name: /Narrative.*Catalog/u }),
    ).not.toBeNull();
  });

  it("preserves scoped search routes and preselects manual entry", async () => {
    globalThis.history.replaceState(null, "", "/#search/book/Dune");
    const router = createFetchRouter();
    bootstrap(router);
    router.json("GET", "/api/discovery/search?type=book&q=Dune&page=1", {
      results: [],
      page: 1,
      hasMore: false,
    });
    const user = userEvent.setup();
    render(<App />);

    expect(
      await screen.findByRole("heading", { name: "Results for “Dune”" }),
    ).not.toBeNull();
    const resultScope = screen.getByRole("button", {
      name: "Refine search media type: Books",
    });
    await user.click(resultScope);
    expect(
      within(screen.getByRole("listbox", {
        name: "Refine search media type",
      })).getByRole("option", { name: "Books", selected: true }),
    ).not.toBeNull();
    await user.keyboard("{Escape}");
    expect(document.activeElement).toBe(resultScope);
    expect(globalThis.location.hash).toBe("#search/book/Dune");
    expect(router.fetch).toHaveBeenCalledWith(
      "/api/discovery/search?type=book&q=Dune&page=1",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    await user.click(screen.getByRole("button", { name: "Add manually" }));
    expect(
      (screen.getByRole("combobox", { name: /Type/u }) as HTMLSelectElement)
        .value,
    ).toBe("book");
  });

  it("groups full search results, filters types, and retries partial catalogs", async () => {
    const router = createFetchRouter();
    bootstrap(router);
    let catalogRequests = 0;
    router.json("GET", "/api/discovery/global?q=Mix", () => {
      catalogRequests++;
      return Response.json({
        results: [
          {
            provider: "anilist",
            providerId: "anime-1",
            providerUrl: "https://example.com/anime-1",
            type: "anime",
            title: "Mixed Anime",
          },
          {
            provider: "openlibrary",
            providerId: "book-1",
            providerUrl: "https://example.com/book-1",
            type: "book",
            title: "Mixed Book",
          },
        ],
        unavailableTypes: ["series"],
      });
    });
    router.json(
      "GET",
      "/api/discovery/global?q=Mix&types=series",
      () => {
        catalogRequests++;
        return Response.json({
          results: [{
            provider: "tmdb",
            providerId: "series-1",
            providerUrl: "https://example.com/series-1",
            type: "series",
            title: "Mixed Series",
          }],
          unavailableTypes: [],
        });
      },
    );
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("button", { name: /^View details for Dune/ });

    await user.type(
      screen.getByRole("combobox", {
        name: "Search Honne",
      }),
      "Mix",
    );
    await user.keyboard("{Enter}");

    expect(
      await screen.findByRole("heading", { name: "Results for “Mix”" }),
    ).not.toBeNull();
    expect(
      await screen.findByRole("button", {
        name: "Review Mixed Anime from Anime",
      }),
    ).not.toBeNull();
    expect(screen.getByText(/Some catalogs could not respond/u)).not.toBeNull();

    await user.click(screen.getByRole("button", { name: "Books1" }));
    expect(
      screen.queryByRole("button", { name: "Review Mixed Anime from Anime" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Review Mixed Book from Books" }),
    ).not.toBeNull();

    await user.click(
      screen.getByRole("button", { name: "Retry unavailable" }),
    );
    await waitFor(() => expect(catalogRequests).toBe(2));
    await user.click(screen.getByRole("button", { name: "All 3" }));
    expect(
      await screen.findByRole("button", {
        name: "Review Mixed Anime from Anime",
      }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Review Mixed Book from Books" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", {
        name: "Review Mixed Series from Series",
      }),
    ).not.toBeNull();
    expect(
      router.fetch.mock.calls.some(([path]) =>
        path === "/api/discovery/global?q=Mix&types=series"
      ),
    ).toBe(true);
  });

  it("moves persistent manual entry from the Library to full search", async () => {
    const router = createFetchRouter();
    bootstrap(router);
    router.json(
      "GET",
      "/api/discovery/global?q=Missing",
      () => new Promise<Response>(() => {}),
    );
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("button", { name: /^View details for Dune/ });

    expect(screen.queryByRole("button", { name: "Add title" })).toBeNull();
    await user.type(
      screen.getByLabelText("Search Honne"),
      "Missing{Enter}",
    );

    await user.click(
      await screen.findByRole("button", {
        name: "Add manually",
      }),
    );
    expect(screen.getByRole("dialog", { name: "Add media" })).not.toBeNull();
  });

  it("preserves empty-state and manual-add entry behavior", async () => {
    const router = createFetchRouter();
    bootstrap(router, []);
    const user = userEvent.setup();
    render(<App />);

    expect(
      await screen.findByRole("heading", {
        name: "Your library is empty.",
      }),
    ).not.toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Add your first title" }),
    );
    expect(screen.getByRole("dialog", { name: "Find something to add" })).not
      .toBeNull();
    await user.click(screen.getByRole("button", { name: "Add manually" }));
    expect(screen.getByRole("dialog", { name: "Add media" })).not.toBeNull();
  });

  it("fills a completed new entry with all known tracking units", async () => {
    const router = createFetchRouter();
    let submitted: Record<string, unknown> | undefined;
    bootstrap(router, []);
    router.json("POST", "/api/media", async (request: Request) => {
      submitted = await request.json() as Record<string, unknown>;
      return Response.json(
        {
          ...mediaItems[0],
          ...submitted,
          id: 1,
          createdAt: "2026-01-05T00:00:00Z",
          updatedAt: "2026-01-05T00:00:00Z",
        },
        { status: 201 },
      );
    });
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "Add your first title" }),
    );
    await user.click(screen.getByRole("button", { name: "Add manually" }));
    const dialog = screen.getByRole("dialog", { name: "Add media" });
    await user.type(
      within(dialog).getByRole("textbox", { name: "Title" }),
      "Completed anime",
    );
    const progress = within(dialog).getByRole("spinbutton", {
      name: /Episodes watched/u,
    }) as HTMLInputElement;
    const total = within(dialog).getByRole("spinbutton", {
      name: /Total episodes/u,
    }) as HTMLInputElement;
    await user.type(total, "12");
    await user.selectOptions(
      within(dialog).getByRole("combobox", { name: "Status" }),
      "completed",
    );
    expect(progress.value).toBe("12");

    await user.clear(total);
    await user.type(total, "24");
    expect(progress.value).toBe("24");
    await user.click(
      within(dialog).getByRole("button", { name: "Add to collection" }),
    );

    await waitFor(() => expect(submitted).toBeDefined());
    expect(submitted).toMatchObject({
      status: "completed",
      progress: 24,
      total: 24,
    });
  });

  it("creates movies without numeric progress fields", async () => {
    const router = createFetchRouter();
    let submitted: Record<string, unknown> | undefined;
    bootstrap(router, []);
    router.json("POST", "/api/media", async (request: Request) => {
      submitted = await request.json() as Record<string, unknown>;
      return Response.json(
        {
          ...mediaItems[2],
          ...submitted,
          id: 1,
          createdAt: "2026-01-05T00:00:00Z",
          updatedAt: "2026-01-05T00:00:00Z",
        },
        { status: 201 },
      );
    });
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "Add your first title" }),
    );
    await user.click(screen.getByRole("button", { name: "Add manually" }));
    const dialog = screen.getByRole("dialog", { name: "Add media" });
    await user.type(
      within(dialog).getByRole("textbox", { name: "Title" }),
      "Arrival",
    );
    const typeSelect = within(dialog).getByRole("combobox", { name: "Type" });
    for (
      const [type, progressLabel] of [
        ["anime", "Episodes watched"],
        ["series", "Episodes watched"],
        ["book", "Pages read"],
        ["manga", "Chapters read"],
        ["light_novel", "Chapters read"],
      ] as const
    ) {
      await user.selectOptions(typeSelect, type);
      expect(
        within(dialog).getByRole("spinbutton", { name: progressLabel }),
      ).not.toBeNull();
    }
    await user.selectOptions(typeSelect, "book");
    expect(within(dialog).getByRole("option", { name: "Reading" })).not
      .toBeNull();
    expect(
      within(dialog).getByRole("spinbutton", {
        name: /Rereads Additional completed readings/u,
      }),
    ).not.toBeNull();
    await user.selectOptions(typeSelect, "movie");

    const repeatCount = within(dialog).getByRole("spinbutton", {
      name: /Rewatches Additional completed viewings/u,
    });
    const rating = within(dialog).getByRole("spinbutton", {
      name: "Rating Leave blank to keep this title unrated.",
    });
    expect((repeatCount as HTMLInputElement).value).toBe("");
    expect((rating as HTMLInputElement).value).toBe("");
    await user.type(rating, "10");
    expect((rating as HTMLInputElement).value).toBe("10");
    expect(
      within(dialog).queryByRole("spinbutton", {
        name: /Progress|episodes|pages|chapters/u,
      }),
    ).toBeNull();
    await user.click(
      within(dialog).getByRole("button", { name: "Add to collection" }),
    );

    await waitFor(() => expect(submitted).toBeDefined());
    expect(submitted).toMatchObject({
      title: "Arrival",
      type: "movie",
      progress: 0,
      total: 0,
      rating: 10,
      repeatCount: 0,
    });
  });

  it("keeps the discovery dialog keyboard-contained and restores focus", async () => {
    const router = createFetchRouter();
    bootstrap(router, []);
    const user = userEvent.setup();
    render(<App />);

    const trigger = await screen.findByRole("button", {
      name: "Add your first title",
    });
    await user.click(trigger);
    const dialog = screen.getByRole("dialog", {
      name: "Find something to add",
    });
    const anime = within(dialog).getByRole("button", { name: "Anime" });
    const games = within(dialog).getByRole("button", { name: "Games" });
    expect(document.activeElement).toBe(anime);
    expect(games.getAttribute("aria-pressed")).toBe("false");
    await user.click(games);
    expect(games.getAttribute("aria-pressed")).toBe("true");

    within(dialog).getByRole("button", { name: "Close discovery" }).focus();
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(
      within(dialog).getByRole("button", { name: "Add manually" }),
    );
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Find something to add" }))
      .toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("keeps manual game creation available when RAWG is not configured", async () => {
    const router = createFetchRouter();
    bootstrap(router, []);
    router.json(
      "GET",
      "/api/discovery/search?type=game&q=Hades&page=1",
      { error: "game search requires RAWG_API_KEY" },
      503,
    );
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "Add your first title" }),
    );
    await user.click(screen.getByRole("button", { name: "Games" }));
    await user.type(
      screen.getByRole("textbox", { name: "Search for games" }),
      "Hades",
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "RAWG_API_KEY",
    );
    await user.click(screen.getByRole("button", { name: "Add manually" }));
    expect(
      within(screen.getByRole("dialog", { name: "Add media" })).getByRole(
        "option",
        { name: "Games", selected: true },
      ),
    ).not.toBeNull();
  });

  it("does not persist an Open Library author subtitle as format", async () => {
    const router = createFetchRouter();
    let submitted: Record<string, unknown> | undefined;
    bootstrap(router, []);
    router.json(
      "GET",
      "/api/discovery/search?type=book&q=Moonwalking&page=1",
      {
        results: [{
          provider: "open_library",
          providerId: "OL45883W",
          providerUrl: "https://openlibrary.org/works/OL45883W",
          type: "book",
          title: "Moonwalking with Einstein",
          subtitle:
            "Joshua Foer, additional contributors from collected editions",
          releaseYear: 2011,
          total: 307,
          catalogTotal: 307,
        }],
        page: 1,
        hasMore: false,
      },
    );
    router.json("POST", "/api/media", async (request: Request) => {
      submitted = await request.json() as Record<string, unknown>;
      return Response.json({
        ...mediaItems[0],
        ...submitted,
        id: 1,
        createdAt: "2026-01-05T00:00:00Z",
        updatedAt: "2026-01-05T00:00:00Z",
      }, { status: 201 });
    });
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "Add your first title" }),
    );
    await user.click(screen.getByRole("button", { name: "Books" }));
    await user.type(
      screen.getByRole("textbox", { name: "Search for books" }),
      "Moonwalking",
    );
    await user.click(
      await screen.findByRole("button", { name: /Moonwalking with Einstein/u }),
    );
    const dialog = screen.getByRole("dialog", { name: "Add media" });
    await user.click(
      within(dialog).getByRole("button", { name: "Add to collection" }),
    );

    await waitFor(() => expect(submitted).toBeDefined());
    expect(submitted?.format).toBe("");
    expect(submitted?.total).toBe(307);
  });

  it("ignores a stale game result after the discovery type changes", async () => {
    const router = createFetchRouter();
    let resolveSearch: ((response: Response) => void) | undefined;
    bootstrap(router, []);
    router.json(
      "GET",
      "/api/discovery/search?type=game&q=Hades&page=1",
      () => new Promise<Response>((resolve) => resolveSearch = resolve),
    );
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "Add your first title" }),
    );
    await user.click(screen.getByRole("button", { name: "Games" }));
    await user.type(
      screen.getByRole("textbox", { name: "Search for games" }),
      "Hades",
    );
    await waitFor(() => expect(resolveSearch).toBeDefined());
    await user.click(screen.getByRole("button", { name: "Anime" }));
    resolveSearch?.(Response.json({
      results: [{
        provider: "rawg",
        providerId: "420",
        providerUrl: "https://rawg.io/games/hades",
        type: "game",
        title: "Stale Hades",
      }],
      page: 1,
      hasMore: false,
    }));

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText("Stale Hades")).toBeNull();
  });

  it("clears incompatible fields when a new entry changes type", async () => {
    const router = createFetchRouter();
    const submissions: Record<string, unknown>[] = [];
    bootstrap(router, []);
    router.json("POST", "/api/media", async (request: Request) => {
      const payload = await request.json() as Record<string, unknown>;
      submissions.push(payload);
      return Response.json(
        {
          ...mediaItems[0],
          ...payload,
          id: submissions.length,
          createdAt: "2026-01-05T00:00:00Z",
          updatedAt: "2026-01-05T00:00:00Z",
        },
        { status: 201 },
      );
    });
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "Add your first title" }),
    );
    await user.click(screen.getByRole("button", { name: "Add manually" }));
    let dialog = screen.getByRole("dialog", { name: "Add media" });
    await user.type(
      within(dialog).getByRole("textbox", { name: "Title" }),
      "Progress to game",
    );
    await user.type(
      within(dialog).getByRole("spinbutton", { name: /Episodes watched/u }),
      "4",
    );
    await user.type(
      within(dialog).getByRole("spinbutton", { name: /Total episodes/u }),
      "10",
    );
    await user.selectOptions(
      within(dialog).getByRole("combobox", { name: "Type" }),
      "game",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Add to collection" }),
    );
    await waitFor(() => expect(submissions).toHaveLength(1));
    expect(submissions[0]).toMatchObject({
      type: "game",
      progress: 0,
      total: 0,
    });

    await user.click(screen.getByRole("button", { name: /Books.*本.*0/u }));
    await user.click(screen.getByRole("button", { name: "Add another title" }));
    await user.click(screen.getByRole("button", { name: "Games" }));
    await user.click(screen.getByRole("button", { name: "Add manually" }));
    dialog = screen.getByRole("dialog", { name: "Add media" });
    await user.type(
      within(dialog).getByRole("textbox", { name: "Title" }),
      "Game to book",
    );
    await user.type(
      within(dialog).getByRole("spinbutton", { name: /Playtime \(hours\)/u }),
      "0.5",
    );
    await user.type(
      within(dialog).getByRole("textbox", { name: /Played on/u }),
      "PC",
    );
    await user.selectOptions(
      within(dialog).getByRole("combobox", { name: "Type" }),
      "book",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Add to collection" }),
    );
    await waitFor(() => expect(submissions).toHaveLength(2));
    expect(submissions[1]).toMatchObject({
      type: "book",
      playtimeMinutes: 0,
      playedOnPlatforms: [],
    });
  });

  it("searches RAWG, enriches game details, and preserves catalog metadata", async () => {
    const router = createFetchRouter();
    let submitted: Record<string, unknown> | undefined;
    bootstrap(router, []);
    router.json(
      "GET",
      "/api/discovery/search?type=game&q=Hades&page=1",
      {
        results: [{
          provider: "rawg",
          providerId: "420",
          providerUrl: "https://rawg.io/games/hades",
          type: "game",
          title: "Hades",
          coverUrl: "https://images.example/hades.jpg",
          releaseYear: 2020,
          genres: ["Action"],
          catalogPlatforms: ["PC"],
          communityRating: 9,
        }],
        page: 1,
        hasMore: false,
      },
    );
    router.json(
      "GET",
      "/api/discovery/detail?provider=rawg&type=game&id=420",
      {
        provider: "rawg",
        providerId: "420",
        providerUrl: "https://rawg.io/games/hades",
        type: "game",
        title: "Hades",
        description: "Escape the Underworld.",
        coverUrl: "https://images.example/hades.jpg",
        releaseYear: 2020,
        startDate: "2020-09-17",
        releaseStatus: "finished",
        genres: ["Action", "Indie"],
        credits: [
          { name: "Supergiant Games", role: "Developer" },
          { name: "Supergiant Games", role: "Publisher" },
        ],
        contributors: [
          {
            name: "Supergiant Games",
            role: "Developer",
            provider: "rawg",
            providerId: "19",
            kind: "organization",
            relation: "developer",
          },
          {
            name: "Supergiant Games",
            role: "Publisher",
            provider: "rawg",
            providerId: "25",
            kind: "organization",
            relation: "publisher",
          },
        ],
        catalogPlatforms: ["PC", "PlayStation 5"],
        communityRating: 9,
      },
    );
    let developerWorksCalls = 0;
    router.json(
      "GET",
      "/api/discovery/works?provider=rawg&type=game&id=19&relation=developer&page=1&exclude=420",
      () => {
        developerWorksCalls += 1;
        return developerWorksCalls === 1
          ? Response.json({
            results: [{
              provider: "rawg",
              providerId: "900",
              providerUrl: "https://rawg.io/games/hades-ii",
              type: "game",
              title: "Hades II",
              releaseYear: 2025,
            }],
            page: 1,
            hasMore: false,
          })
          : Response.json({ error: "temporarily unavailable" }, {
            status: 502,
          });
      },
    );
    let publisherWorksCalls = 0;
    router.json(
      "GET",
      "/api/discovery/works?provider=rawg&type=game&id=25&relation=publisher&page=1&exclude=420",
      () => {
        publisherWorksCalls += 1;
        return publisherWorksCalls === 1
          ? Response.json({ error: "temporarily unavailable" }, {
            status: 502,
          })
          : Response.json({
            results: [{
              provider: "rawg",
              providerId: "901",
              providerUrl: "https://rawg.io/games/pyre",
              type: "game",
              title: "Pyre",
              releaseYear: 2017,
            }],
            page: 1,
            hasMore: false,
          });
      },
    );
    router.json("POST", "/api/media", async (request: Request) => {
      submitted = await request.json() as Record<string, unknown>;
      return Response.json({
        ...mediaItems[0],
        ...submitted,
        id: 1,
        createdAt: "2026-01-05T00:00:00Z",
        updatedAt: "2026-01-05T00:00:00Z",
      }, { status: 201 });
    });
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "Add your first title" }),
    );
    await user.click(screen.getByRole("button", { name: "Games" }));
    const search = screen.getByRole("textbox", { name: "Search for games" });
    await user.type(search, "Hades");
    const result = await screen.findByRole("button", { name: /Hades/u });
    expect(
      within(screen.getByRole("dialog", { name: "Find something to add" }))
        .getByRole("status").textContent,
    ).toContain("1 catalog results available");
    expect(screen.getAllByRole("link", { name: "RAWG" }).length)
      .toBeGreaterThan(
        0,
      );
    await user.click(result);

    expect(await screen.findByText("Escape the Underworld.")).not.toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Hades", level: 1 }),
    );
    expect(screen.getByRole("heading", { name: "Available on" })).not
      .toBeNull();
    expect(screen.getByText("PlayStation 5")).not.toBeNull();
    expect(screen.getByText("Supergiant Games")).not.toBeNull();
    expect(screen.getByText("Developer · Publisher")).not.toBeNull();
    await user.click(
      screen.getByRole("button", {
        name: "View works by Supergiant Games",
      }),
    );
    expect(
      await screen.findByRole("heading", {
        name: "More from Supergiant Games",
      }),
    ).not.toBeNull();
    expect(screen.getAllByText("Hades II")).toHaveLength(1);
    expect(screen.queryByText("Pyre")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Pyre")).not.toBeNull();
    expect(screen.getAllByText("Hades II")).toHaveLength(1);
    expect(
      screen.getByRole("group", { name: "Filter works by company role" }),
    ).not.toBeNull();
    const providerLink = screen.getByRole("link", { name: /View on RAWG/u });
    expect(
      screen.getByRole("region", { name: "Synopsis" }).contains(providerLink),
    )
      .toBe(true);
    await user.click(screen.getByRole("button", { name: "Add to Library" }));
    const addDialog = screen.getByRole("dialog", { name: "Add media" });
    expect(within(addDialog).getByRole("link", { name: "RAWG" })).not
      .toBeNull();
    await user.click(
      within(addDialog).getByRole(
        "button",
        { name: "Add to collection" },
      ),
    );

    await waitFor(() => expect(submitted).toBeDefined());
    expect(submitted).toMatchObject({
      provider: "rawg",
      providerId: "420",
      type: "game",
      title: "Hades",
      catalogPlatforms: ["PC", "PlayStation 5"],
      genres: ["Action", "Indie"],
      credits: [
        { name: "Supergiant Games", role: "Developer" },
        { name: "Supergiant Games", role: "Publisher" },
      ],
    });
  });

  it("keeps partial RAWG details usable when enrichment fails", async () => {
    const result = {
      provider: "rawg",
      providerId: "420",
      providerUrl: "https://rawg.io/games/hades",
      type: "game",
      title: "Hades",
      catalogPlatforms: ["PC"],
    };
    globalThis.sessionStorage.setItem(
      "honne:catalog:rawg:game:420",
      JSON.stringify(result),
    );
    globalThis.history.replaceState(null, "", "/#catalog/rawg/game/420");
    const router = createFetchRouter();
    bootstrap(router, []);
    router.json(
      "GET",
      "/api/discovery/detail?provider=rawg&type=game&id=420",
      { error: "the metadata provider is temporarily unavailable" },
      502,
    );
    render(<App />);

    expect(await screen.findByRole("heading", { name: "Hades" })).not
      .toBeNull();
    expect((await screen.findByRole("status")).textContent).toContain(
      "Additional catalog details could not be loaded",
    );
    expect(screen.getByRole("button", { name: "Add to Library" })).not
      .toBeNull();
    expect(screen.getByText("PC")).not.toBeNull();
  });

  it("creates and manages games with playtime and personal platforms", async () => {
    const router = createFetchRouter();
    let created: Record<string, unknown> | undefined;
    let updated: Record<string, unknown> | undefined;
    bootstrap(router, []);
    router.json("POST", "/api/media", async (request: Request) => {
      created = await request.json() as Record<string, unknown>;
      return Response.json(
        {
          ...mediaItems[0],
          ...created,
          id: 1,
          createdAt: "2026-01-05T00:00:00Z",
          updatedAt: "2026-01-05T00:00:00Z",
        },
        { status: 201 },
      );
    });
    router.json("PATCH", "/api/media/1", async (request: Request) => {
      const payload = await request.json() as Record<string, unknown>;
      if ((payload.playedOnPlatforms as string[]).length > 12) {
        return Response.json(
          { error: "played-on platforms cannot contain more than 12 entries" },
          { status: 422 },
        );
      }
      updated = payload;
      return Response.json({
        ...mediaItems[0],
        ...updated,
        id: 1,
        createdAt: "2026-01-05T00:00:00Z",
        updatedAt: "2026-01-06T00:00:00Z",
      });
    });
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "Add your first title" }),
    );
    await user.click(screen.getByRole("button", { name: "Games" }));
    expect(screen.getByRole("textbox", { name: /Search for games/u })).not
      .toBeNull();
    await user.click(screen.getByRole("button", { name: "Add manually" }));

    const dialog = screen.getByRole("dialog", { name: "Add media" });
    expect(
      within(dialog).getByRole("option", { name: "Games", selected: true }),
    ).not.toBeNull();
    expect(within(dialog).getByRole("option", { name: "Plan to play" })).not
      .toBeNull();
    expect(within(dialog).getByRole("option", { name: "Playing" })).not
      .toBeNull();
    expect(
      within(dialog).queryByRole("spinbutton", {
        name: /Progress|episodes|pages|chapters/u,
      }),
    ).toBeNull();
    await user.type(
      within(dialog).getByRole("textbox", { name: "Title" }),
      "Celeste",
    );
    await user.type(
      within(dialog).getByRole("spinbutton", { name: /Playtime \(hours\)/u }),
      "1.5",
    );
    await user.type(
      within(dialog).getByRole("textbox", { name: /Played on/u }),
      "PC, Switch, pc",
    );
    await user.type(
      within(dialog).getByRole("spinbutton", {
        name: /Replays Additional completed playthroughs/u,
      }),
      "2",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Add to collection" }),
    );

    await waitFor(() => expect(created).toBeDefined());
    expect(created).toMatchObject({
      title: "Celeste",
      type: "game",
      status: "planned",
      progress: 0,
      total: 0,
      repeatCount: 2,
      playtimeMinutes: 90,
      playedOnPlatforms: ["PC", "Switch"],
    });
    const celesteCard = screen.getByRole("button", {
      name: /^View details for Celeste/u,
    }).closest("article");
    if (!celesteCard) throw new Error("Celeste card not found");
    expect(within(celesteCard).getByText("Played on")).not.toBeNull();
    expect(within(celesteCard).getByText("PC · Switch")).not.toBeNull();
    expect(within(celesteCard).queryByText("Playtime")).toBeNull();
    expect(within(celesteCard).queryByText("1h 30m")).toBeNull();
    const gamesFilter = screen.getByRole("button", {
      name: /Games.*ゲーム.*1/u,
    });
    await user.click(gamesFilter);
    expect(gamesFilter.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Celeste")).not.toBeNull();

    await user.click(
      screen.getByRole("button", { name: /^View details for Celeste/u }),
    );
    const personal = screen.getByRole("region", { name: "Your Library" });
    expect(within(personal).getByText("Plan to play")).not.toBeNull();
    expect(within(personal).queryByText("1h 30m")).toBeNull();
    expect(within(personal).queryByText("PC · Switch")).toBeNull();
    expect(within(personal).queryByText("Replays")).toBeNull();

    await user.click(
      within(personal).getByRole("button", {
        name: /^Manage title, current status:/u,
      }),
    );
    const manager = screen.getByRole("dialog", { name: "Manage Celeste" });
    const playtime = within(manager).getByRole("spinbutton", {
      name: /Playtime \(hours\)/u,
    });
    const platforms = within(manager).getByRole("textbox", {
      name: /Played on/u,
    });
    expect((playtime as HTMLInputElement).value).toBe("1.5");
    await user.clear(playtime);
    await user.type(playtime, "0.5");
    expect((playtime as HTMLInputElement).value).toBe("0.5");
    const excessivePlatforms = Array.from(
      { length: 13 },
      (_, index) => `Platform ${index}`,
    ).join(", ");
    await user.clear(platforms);
    await user.type(platforms, excessivePlatforms);
    await user.click(
      within(manager).getByRole("button", { name: "Save changes" }),
    );

    expect((await within(manager).findByRole("alert")).textContent).toBe(
      "played-on platforms cannot contain more than 12 entries",
    );
    expect((platforms as HTMLInputElement).value).toBe(excessivePlatforms);
    expect(updated).toBeUndefined();

    await user.clear(platforms);
    await user.type(platforms, "PC, Switch");
    await user.click(
      within(manager).getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() => expect(updated).toBeDefined());
    expect(updated).toMatchObject({
      type: "game",
      playtimeMinutes: 30,
      playedOnPlatforms: ["PC", "Switch"],
    });

    await user.click(
      within(personal).getByRole("button", {
        name: /^Manage title, current status:/u,
      }),
    );
    const reopenedManager = screen.getByRole("dialog", {
      name: "Manage Celeste",
    });
    const reopenedPlaytime = within(reopenedManager).getByRole("spinbutton", {
      name: /Playtime \(hours\)/u,
    });
    expect((reopenedPlaytime as HTMLInputElement).value).toBe("0.5");
    await user.clear(reopenedPlaytime);
    await user.click(
      within(reopenedManager).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() => expect(updated?.playtimeMinutes).toBe(0));
  });

  it("uses personal platforms and replays as game card highlights", async () => {
    const router = createFetchRouter();
    const game = {
      ...mediaItems[0],
      type: "game",
      status: "completed",
      progress: 0,
      total: 0,
      playtimeMinutes: 90,
      catalogPlatforms: [],
    };
    bootstrap(router, [
      {
        ...game,
        id: 11,
        title: "Control",
        playedOnPlatforms: ["Steam Deck", "PC", "PlayStation 5"],
        repeatCount: 3,
      },
      {
        ...game,
        id: 12,
        title: "Hades",
        playedOnPlatforms: [],
        repeatCount: 2,
      },
      {
        ...game,
        id: 13,
        title: "Journey",
        playedOnPlatforms: [],
        repeatCount: 0,
      },
    ]);
    render(<App />);

    const controlCard = (await screen.findByRole("button", {
      name: /^View details for Control/u,
    })).closest("article");
    const hadesCard = screen.getByRole("button", {
      name: /^View details for Hades/u,
    }).closest("article");
    const journeyCard = screen.getByRole("button", {
      name: /^View details for Journey/u,
    }).closest("article");
    if (!controlCard || !hadesCard || !journeyCard) {
      throw new Error("game cards not found");
    }

    expect(within(controlCard).getByText("Played on")).not.toBeNull();
    expect(within(controlCard).getByText("Steam Deck · +2")).not.toBeNull();
    expect(within(hadesCard).getByText("Replays")).not.toBeNull();
    expect(within(hadesCard).getByText("2")).not.toBeNull();
    expect(within(journeyCard).queryByText("Played on")).toBeNull();
    expect(within(journeyCard).queryByText("Replays")).toBeNull();
    expect(screen.queryByText("Playtime")).toBeNull();
    expect(screen.queryByText("1h 30m")).toBeNull();
  });

  it("uses movie metadata instead of an empty progress area", async () => {
    const router = createFetchRouter();
    bootstrap(router, [{
      ...mediaItems[0],
      id: 11,
      title: "The Odyssey",
      type: "movie",
      status: "completed",
      progress: 0,
      total: 0,
      durationMinutes: 0,
      releaseYear: 2026,
    }]);
    render(<App />);

    const movieCard = (await screen.findByRole("button", {
      name: /^View details for The Odyssey/u,
    })).closest("article");
    if (!movieCard) throw new Error("movie card not found");
    expect(within(movieCard).getByText("Release")).not.toBeNull();
    expect(within(movieCard).getByText("2026")).not.toBeNull();
  });

  it("keeps a movie release visible alongside its rewatch count", async () => {
    const router = createFetchRouter();
    bootstrap(router, [{
      ...mediaItems[0],
      id: 11,
      title: "Arrival",
      type: "movie",
      status: "completed",
      progress: 0,
      total: 0,
      repeatCount: 2,
      durationMinutes: 116,
      releaseYear: 2016,
    }]);
    render(<App />);

    const movieCard = (await screen.findByRole("button", {
      name: /^View details for Arrival/u,
    })).closest("article");
    if (!movieCard) throw new Error("movie card not found");
    expect(within(movieCard).getByText("Release")).not.toBeNull();
    expect(within(movieCard).getByText("2016")).not.toBeNull();
    expect(within(movieCard).getByText("Rewatches")).not.toBeNull();
    expect(within(movieCard).getByText("2")).not.toBeNull();
  });

  it("keeps catalog movie metadata separate from personal progress", async () => {
    const result = {
      provider: "tmdb",
      providerId: "329865",
      providerUrl: "https://www.themoviedb.org/movie/329865",
      type: "movie",
      title: "Arrival",
      total: 1,
      catalogTotal: 1,
      durationMinutes: 116,
    };
    globalThis.sessionStorage.setItem(
      "honne:catalog:tmdb:movie:329865",
      JSON.stringify(result),
    );
    globalThis.history.replaceState(
      null,
      "",
      "/#catalog/tmdb/movie/329865",
    );
    const router = createFetchRouter();
    let submitted: Record<string, unknown> | undefined;
    bootstrap(router, []);
    router.json("POST", "/api/media", async (request: Request) => {
      submitted = await request.json() as Record<string, unknown>;
      return Response.json(
        {
          ...mediaItems[2],
          ...submitted,
          id: 1,
          createdAt: "2026-01-05T00:00:00Z",
          updatedAt: "2026-01-05T00:00:00Z",
        },
        { status: 201 },
      );
    });
    const user = userEvent.setup();
    render(<App />);

    const addPanel = await screen.findByRole("region", {
      name: "Add to Library",
    });
    expect(within(addPanel).queryByText(/progress/u)).toBeNull();
    expect(within(addPanel).queryByText(/start tracking/u)).toBeNull();
    expect(within(addPanel).queryByText(/add to your library/u)).toBeNull();
    expect(screen.queryByText("1 parts")).toBeNull();
    expect(screen.getByText("116 min")).not.toBeNull();
    await user.click(
      within(addPanel).getByRole("button", { name: "Add to Library" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Add media" });
    expect(
      within(dialog).queryByRole("spinbutton", {
        name: /Progress|episodes|pages|chapters/u,
      }),
    ).toBeNull();
    await user.click(
      within(dialog).getByRole("button", { name: "Add to collection" }),
    );

    await waitFor(() => expect(submitted).toBeDefined());
    expect(submitted).toMatchObject({
      type: "movie",
      progress: 0,
      total: 0,
      catalogTotal: 1,
    });
  });

  it("suggests the catalog total in both Library editors", async () => {
    const router = createFetchRouter();
    bootstrap(router, [{
      ...mediaItems[0],
      total: 0,
      catalogTotal: 26,
    }]);
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", {
        name: "Edit Cowboy Bebop Library entry",
      }),
    );
    const manager = screen.getByRole("dialog", {
      name: "Manage Cowboy Bebop",
    });
    expect(
      (within(manager).getByRole("spinbutton", {
        name: /Total episodes/u,
      }) as HTMLInputElement).value,
    ).toBe("26");

    await user.click(
      within(manager).getByRole("button", { name: "Edit title details" }),
    );
    const editor = screen.getByRole("dialog", { name: "Update media" });
    const total = within(editor).getByRole("spinbutton", {
      name: /Total episodes/u,
    }) as HTMLInputElement;
    expect(total.value).toBe("26");
    await user.clear(total);
    await user.type(total, "24");
    expect(total.value).toBe("24");
  });

  it("keeps media details reachable from a Library card", async () => {
    const router = createFetchRouter();
    bootstrap(router);
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", {
        name: /^View details for Cowboy Bebop/,
      }),
    );

    expect(await screen.findByRole("heading", { name: "Cowboy Bebop" })).not
      .toBeNull();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(screen.getByRole("region", { name: "Synopsis" })).not.toBeNull();
    expect(screen.queryByText("About this title")).toBeNull();
    expect(screen.queryByText("IN YOUR LIBRARY")).toBeNull();
    expect(screen.queryByText("CATALOG INFORMATION")).toBeNull();
    const basicFacts = screen.getByLabelText("Catalog facts");
    expect(within(basicFacts).getByText("Type").nextElementSibling?.textContent)
      .toBe("Anime");
    expect(
      within(basicFacts).getByText("Source").nextElementSibling?.textContent,
    ).toBe("Local entry");
    expect(within(basicFacts).queryByText("Format")).toBeNull();
    const personal = screen.getByRole("region", { name: "Your Library" });
    const cover = screen.getByRole("img", { name: /Cowboy Bebop/ });
    const coverColumn = cover.closest(".detail-cover-column");
    expect(coverColumn?.contains(personal)).toBe(true);
    expect(coverColumn?.contains(basicFacts)).toBe(true);
    expect(within(personal).getByText("Watching")).not.toBeNull();
    expect(within(personal).queryByText("Episodes watched")).toBeNull();
    expect(within(personal).queryByText("8 of 26")).toBeNull();
    expect(within(personal).queryByText("9/10")).toBeNull();
    expect(within(personal).queryByText("Rewatches")).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove from Library" }))
      .toBeNull();

    const manageTrigger = screen.getByRole("button", {
      name: "Manage title, current status: Watching",
    });
    await user.click(manageTrigger);
    const manager = screen.getByRole("dialog", { name: "Manage Cowboy Bebop" });
    expect(
      within(manager).getByRole("button", { name: "Remove from Library" }),
    ).not.toBeNull();
    await user.click(
      within(manager).getByRole("button", { name: "Edit title details" }),
    );
    const editor = screen.getByRole("dialog", { name: "Update media" });
    const titleInput = within(editor).getByRole("textbox", { name: "Title" });
    expect((titleInput as HTMLInputElement).value).toBe("Cowboy Bebop");
    expect(document.activeElement).toBe(titleInput);
    expect(
      (within(editor).getByRole("combobox", {
        name: /Type/,
      }) as HTMLSelectElement)
        .disabled,
    ).toBe(false);
    const closeEditor = within(editor).getByRole("button", { name: "Close" });
    closeEditor.focus();
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(
      within(editor).getByRole("button", { name: "Save changes" }),
    );
    await user.tab();
    expect(document.activeElement).toBe(closeEditor);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Update media" })).toBeNull();
    expect(document.activeElement).toBe(manageTrigger);
  });

  it("removes a Library title from its management dialog", async () => {
    const router = createFetchRouter();
    bootstrap(router);
    router.json("DELETE", "/api/media/1", null);
    const confirm = vi.spyOn(globalThis, "confirm").mockReturnValue(true);
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", {
        name: /^View details for Cowboy Bebop/,
      }),
    );
    await user.click(
      screen.getByRole("button", { name: /^Manage title, current status:/u }),
    );
    await user.click(
      screen.getByRole("button", { name: "Remove from Library" }),
    );

    expect(confirm).toHaveBeenCalledWith(
      "Remove “Cowboy Bebop” from your collection?",
    );
    expect(await screen.findByRole("heading", { name: "My Library" })).not
      .toBeNull();
    expect(
      screen.queryByRole("button", { name: /^View details for Cowboy Bebop/ }),
    ).toBeNull();
  });

  it("keeps the management dialog open and reports failed removal", async () => {
    const router = createFetchRouter();
    bootstrap(router);
    router.json(
      "DELETE",
      "/api/media/1",
      { error: "The title could not be removed." },
      500,
    );
    vi.spyOn(globalThis, "confirm").mockReturnValue(true);
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", {
        name: /^View details for Cowboy Bebop/u,
      }),
    );
    await user.click(
      screen.getByRole("button", { name: /^Manage title, current status:/u }),
    );
    await user.click(
      screen.getByRole("button", { name: "Remove from Library" }),
    );

    const dialog = screen.getByRole("dialog", { name: "Manage Cowboy Bebop" });
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "The title could not be removed.",
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: "Close management dialog",
      }),
    );
    await user.click(screen.getByRole("link", { name: "Library" }));
    await user.click(
      within(screen.getByRole("navigation", { name: "Library sections" }))
        .getByRole("link", { name: "Library" }),
    );
    expect(
      await screen.findByRole("button", {
        name: /^View details for Cowboy Bebop/u,
      }),
    ).not.toBeNull();
  });

  it("shows AniList alternative titles and opens related Library media", async () => {
    const router = createFetchRouter();
    const linkedItem = {
      ...mediaItems[0],
      provider: "anilist",
      providerId: "1",
      providerUrl: "https://anilist.co/anime/1",
      format: "TV",
    };
    const relatedItem = {
      ...mediaItems[2],
      id: 4,
      title: "Space Dandy",
      type: "anime",
      provider: "anilist",
      providerId: "2",
      providerUrl: "https://anilist.co/anime/2",
      format: "TV",
    };
    bootstrap(router, [linkedItem, relatedItem]);
    router.json(
      "GET",
      "/api/discovery/detail?provider=anilist&type=anime&id=1",
      {
        ...linkedItem,
        alternativeTitles: ["Kaubōi Bibappu", "カウボーイビバップ"],
        relations: [{
          relation: "sequel",
          result: {
            provider: "anilist",
            providerId: "2",
            providerUrl: "https://anilist.co/anime/2",
            type: "anime",
            title: "Space Dandy",
            releaseYear: 2014,
          },
        }],
      },
    );
    router.json(
      "GET",
      "/api/discovery/detail?provider=anilist&type=anime&id=2",
      {
        ...relatedItem,
        alternativeTitles: ["スペース☆ダンディ"],
        relations: [],
      },
    );
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", {
        name: /^View details for Cowboy Bebop/,
      }),
    );

    expect(
      await screen.findByRole("heading", { name: "Alternative titles" }),
    ).not.toBeNull();
    expect(screen.getByText(/Kaubōi Bibappu/u)).not.toBeNull();
    const related = await screen.findByRole("button", {
      name: "Open Space Dandy, sequel, in your Library",
    });
    await user.click(related);

    expect(
      await screen.findByRole("heading", { name: "Space Dandy" }),
    ).not.toBeNull();
    expect(await screen.findByText("スペース☆ダンディ")).not.toBeNull();
    expect(router.fetch).toHaveBeenCalledWith(
      "/api/discovery/detail?provider=anilist&type=anime&id=2",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(
      screen.getByRole("button", { name: /^Manage in Library/u }),
    ).not.toBeNull();
    expect(globalThis.location.hash).toBe("#catalog/anilist/anime/2");
  });

  it("shows TMDB series creators, seasons, and recommendations", async () => {
    const router = createFetchRouter();
    const series = {
      ...mediaItems[0],
      id: 10,
      title: "Breaking Bad",
      type: "series",
      provider: "tmdb",
      providerId: "1396",
      providerUrl: "https://www.themoviedb.org/tv/1396",
      startDate: "2008-01-20",
      credits: [],
    };
    const recommended = {
      ...mediaItems[2],
      id: 11,
      title: "Better Call Saul",
      type: "series",
      provider: "tmdb",
      providerId: "60059",
      providerUrl: "https://www.themoviedb.org/tv/60059",
    };
    bootstrap(router, [series, recommended]);
    let resolveDetail: (response: Response) => void = () => {};
    router.json(
      "GET",
      "/api/discovery/detail?provider=tmdb&type=series&id=1396",
      () => new Promise<Response>((resolve) => resolveDetail = resolve),
    );
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", {
        name: /^View details for Breaking Bad/u,
      }),
    );
    expect(await screen.findByText("Loading additional catalog details…"))
      .not.toBeNull();

    resolveDetail(Response.json({
      ...series,
      credits: [
        { name: "Vince Gilligan", role: "Creator" },
        { name: "Peter Gould", role: "Creator" },
      ],
      contributors: [
        {
          name: "Vince Gilligan",
          role: "Creator",
          imageUrl: "https://image.tmdb.org/t/p/w185/vince.jpg",
        },
        {
          name: "Peter Gould",
          role: "Creator",
          imageUrl: "javascript:alert(1)",
        },
      ],
      alternativeTitles: [],
      relations: [],
      seasons: [
        {
          providerId: "3572",
          seasonNumber: 0,
          title: "Specials",
          episodeCount: 11,
        },
        {
          providerId: "3573",
          seasonNumber: 1,
          title: "Season 1",
          startDate: "2008-01-20",
          episodeCount: 7,
        },
      ],
      collection: [],
      recommendations: [
        {
          provider: "tmdb",
          providerId: "60059",
          providerUrl: "https://www.themoviedb.org/tv/60059",
          type: "series",
          title: "Better Call Saul",
          releaseYear: 2015,
        },
        ...Array.from({ length: 9 }, (_, index) => ({
          provider: "tmdb",
          providerId: String(70_000 + index),
          providerUrl: `https://www.themoviedb.org/tv/${70_000 + index}`,
          type: "series",
          title: `Recommendation ${index + 1}`,
        })),
      ],
    }));

    expect(await screen.findByRole("heading", { name: "Seasons" })).not
      .toBeNull();
    expect(screen.getByText("Vince Gilligan")).not.toBeNull();
    expect(screen.getAllByText("Creator")).toHaveLength(2);
    const creatorCredit = screen.getByText("Vince Gilligan").closest("li");
    if (!creatorCredit) throw new Error("missing creator credit card");
    expect(creatorCredit.querySelector("img")?.getAttribute("src")).toBe(
      "https://image.tmdb.org/t/p/w185/vince.jpg",
    );
    const fallbackCredit = screen.getByText("Peter Gould").closest("li");
    if (!fallbackCredit) throw new Error("missing fallback credit card");
    expect(within(fallbackCredit).queryByRole("img")).toBeNull();
    expect(screen.getByText(/7 episodes/u)).not.toBeNull();
    expect(screen.getByRole("heading", { name: "More like this" })).not
      .toBeNull();
    expect(
      screen.getByRole("button", {
        name: "Open Better Call Saul, Recommended, in your Library",
      }),
    ).not.toBeNull();
    expect(
      screen.getAllByRole("button", { name: /, Recommended/u }),
    ).toHaveLength(8);
    expect(screen.queryByText("Recommendation 8")).toBeNull();
    const carousel = screen.getByRole("region", {
      name: "More like this carousel",
    });
    const scrollBy = vi.fn();
    Object.defineProperty(carousel, "scrollBy", { value: scrollBy });
    expect(
      screen.getByRole("button", { name: "Scroll More like this backward" }),
    ).not.toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Scroll More like this forward" }),
    );
    expect(scrollBy).toHaveBeenCalledWith({ left: 240, behavior: "smooth" });
  });

  it("shows TMDB movie directors and collection titles", async () => {
    const router = createFetchRouter();
    const movie = {
      ...mediaItems[0],
      id: 20,
      title: "Dune: Part Two",
      type: "movie",
      provider: "tmdb",
      providerId: "693134",
      providerUrl: "https://www.themoviedb.org/movie/693134",
      startDate: "2024-02-27",
      credits: [],
    };
    const firstPart = {
      ...mediaItems[1],
      id: 21,
      title: "Dune",
      type: "movie",
      provider: "tmdb",
      providerId: "438631",
      providerUrl: "https://www.themoviedb.org/movie/438631",
    };
    const collidingMovie = {
      ...mediaItems[2],
      id: 22,
      title: "A Different Movie",
      type: "movie",
      provider: "tmdb",
      providerId: "1000",
      providerUrl: "https://www.themoviedb.org/movie/1000",
    };
    bootstrap(router, [movie, firstPart, collidingMovie]);
    router.json(
      "GET",
      "/api/discovery/detail?provider=tmdb&type=movie&id=693134",
      {
        ...movie,
        credits: [{ name: "Denis Villeneuve", role: "Director" }],
        contributors: [{
          name: "Denis Villeneuve",
          role: "Director",
          imageUrl: "https://image.tmdb.org/t/p/w185/denis.jpg",
          provider: "tmdb",
          providerId: "525",
          kind: "person",
          relation: "director",
        }],
        alternativeTitles: [],
        relations: [{
          relation: "adaptation",
          result: {
            provider: "anilist",
            providerId: "1",
            providerUrl: "https://anilist.co/anime/1",
            type: "anime",
            title: "Unexpected relation",
          },
        }],
        seasons: [],
        collection: [{
          provider: "tmdb",
          providerId: "438631",
          providerUrl: "https://www.themoviedb.org/movie/438631",
          type: "movie",
          title: "Dune",
          releaseYear: 2021,
        }],
        recommendations: [],
      },
    );
    router.json(
      "GET",
      "/api/discovery/works?provider=tmdb&type=movie&id=525&relation=director&page=1&exclude=693134",
      {
        results: [
          {
            provider: "tmdb",
            providerId: "438631",
            providerUrl: "https://www.themoviedb.org/movie/438631",
            type: "movie",
            title: "Dune",
            releaseYear: 2021,
          },
          {
            provider: "tmdb",
            providerId: "329865",
            providerUrl: "https://www.themoviedb.org/movie/329865",
            type: "movie",
            title: "Arrival",
            releaseYear: 2016,
          },
        ],
        page: 1,
        hasMore: true,
      },
    );
    router.json(
      "GET",
      "/api/discovery/works?provider=tmdb&type=movie&id=525&relation=director&page=2&exclude=693134",
      {
        results: [{
          provider: "tmdb",
          providerId: "78",
          providerUrl: "https://www.themoviedb.org/movie/78",
          type: "movie",
          title: "Blade Runner 2049",
          releaseYear: 2017,
        }],
        page: 2,
        hasMore: false,
      },
    );
    router.json(
      "GET",
      "/api/discovery/works?provider=tmdb&type=series&id=525&relation=director&page=1",
      {
        results: [{
          provider: "tmdb",
          providerId: "1000",
          providerUrl: "https://www.themoviedb.org/tv/1000",
          type: "series",
          title: "A Directed Series",
          releaseYear: 2020,
        }],
        page: 1,
        hasMore: false,
      },
    );
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", {
        name: /^View details for Dune: Part Two/u,
      }),
    );

    expect(await screen.findByText("Denis Villeneuve")).not.toBeNull();
    expect(screen.getByText("Director")).not.toBeNull();
    const directorCredit = screen.getByText("Denis Villeneuve").closest("li");
    if (!directorCredit) throw new Error("missing director credit card");
    expect(directorCredit.querySelector("img")?.getAttribute("src")).toBe(
      "https://image.tmdb.org/t/p/w185/denis.jpg",
    );
    expect(screen.getByRole("heading", { name: "Collection" })).not.toBeNull();
    expect(
      screen.getByRole("button", {
        name: "Open Dune, Collection, in your Library",
      }),
    ).not.toBeNull();
    expect(screen.queryByRole("heading", { name: "Related media" })).toBeNull();

    await user.click(
      screen.getByRole("button", { name: "View works by Denis Villeneuve" }),
    );
    expect(
      await screen.findByRole("heading", {
        name: "Works directed by Denis Villeneuve",
      }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Open Dune, in your Library" }),
    ).not.toBeNull();
    expect(screen.getByRole("button", { name: "Open Arrival" })).not
      .toBeNull();
    await user.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findByText("Blade Runner 2049")).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Series" }));
    expect(await screen.findByText("A Directed Series")).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Open A Directed Series" }),
    ).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Series" }));
    expect(screen.getByText("A Directed Series")).not.toBeNull();
    expect(router.fetch).toHaveBeenCalledWith(
      "/api/discovery/works?provider=tmdb&type=series&id=525&relation=director&page=1",
      { signal: expect.any(AbortSignal) },
    );
  });

  it("waits for exact AniList details before adding related media", async () => {
    const router = createFetchRouter();
    const linkedItem = {
      ...mediaItems[0],
      provider: "anilist",
      providerId: "1",
      providerUrl: "https://anilist.co/anime/1",
      format: "TV",
    };
    bootstrap(router, [linkedItem]);
    router.json(
      "GET",
      "/api/discovery/detail?provider=anilist&type=anime&id=1",
      {
        ...linkedItem,
        alternativeTitles: [],
        relations: [{
          relation: "sequel",
          result: {
            provider: "anilist",
            providerId: "2",
            providerUrl: "https://anilist.co/anime/2",
            type: "anime",
            title: "Space Dandy",
          },
        }],
      },
    );
    let resolveDetail: (response: Response) => void = () => {};
    router.json(
      "GET",
      "/api/discovery/detail?provider=anilist&type=anime&id=2",
      () => new Promise<Response>((resolve) => resolveDetail = resolve),
    );
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", {
        name: /^View details for Cowboy Bebop/,
      }),
    );
    await user.click(
      await screen.findByRole("button", {
        name: "Open Space Dandy, sequel",
      }),
    );

    const pendingAdd = await screen.findByRole("button", {
      name: "Loading details…",
    });
    expect(pendingAdd.hasAttribute("disabled")).toBe(true);

    resolveDetail(Response.json({
      provider: "anilist",
      providerId: "2",
      providerUrl: "https://anilist.co/anime/2",
      type: "anime",
      title: "Space Dandy",
      description: "A space comedy.",
      format: "TV",
      alternativeTitles: [],
      relations: [],
    }));
    expect(
      await screen.findByRole("button", { name: "Add to Library" }),
    ).not.toBeNull();
  });

  it("keeps AniList detail usable when related context fails and retries", async () => {
    const router = createFetchRouter();
    const linkedItem = {
      ...mediaItems[0],
      provider: "anilist",
      providerId: "1",
      providerUrl: "https://anilist.co/anime/1",
      format: "TV",
    };
    bootstrap(router, [linkedItem]);
    let attempts = 0;
    router.json(
      "GET",
      "/api/discovery/detail?provider=anilist&type=anime&id=1",
      () => {
        attempts++;
        return attempts === 1
          ? Response.json({ error: "AniList is currently unavailable" }, {
            status: 503,
          })
          : Response.json({
            ...linkedItem,
            alternativeTitles: ["カウボーイビバップ"],
            relations: [],
          });
      },
    );
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", {
        name: /^View details for Cowboy Bebop/,
      }),
    );
    expect(
      await screen.findByText(
        "Additional catalog details could not be loaded.",
      ),
    ).not.toBeNull();
    expect(screen.getByRole("heading", { name: "Cowboy Bebop" })).not
      .toBeNull();

    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("カウボーイビバップ")).not.toBeNull();
    await waitFor(() => expect(attempts).toBe(2));
  });

  it("cancels obsolete catalog detail requests", async () => {
    const router = createFetchRouter();
    const linkedItem = {
      ...mediaItems[0],
      provider: "anilist",
      providerId: "1",
      providerUrl: "https://anilist.co/anime/1",
      format: "TV",
    };
    bootstrap(router, [linkedItem]);
    let detailSignal: AbortSignal | undefined;
    router.json(
      "GET",
      "/api/discovery/detail?provider=anilist&type=anime&id=1",
      (request: Request) => {
        detailSignal = request.signal;
        return new Promise<Response>(() => {});
      },
    );
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", {
        name: /^View details for Cowboy Bebop/,
      }),
    );
    await waitFor(() => expect(detailSignal).toBeDefined());
    await user.click(screen.getByRole("link", { name: "Library" }));
    await user.click(
      within(screen.getByRole("navigation", { name: "Library sections" }))
        .getByRole("link", { name: "Library" }),
    );
    await waitFor(() => expect(detailSignal?.aborted).toBe(true));
  });

  it("automatically enriches an existing provider title on first detail view", async () => {
    const router = createFetchRouter();
    const linkedItem = {
      ...mediaItems[0],
      provider: "anilist",
      providerId: "1",
      providerUrl: "https://anilist.co/anime/1",
    };
    bootstrap(router, [linkedItem]);
    router.json("POST", "/api/media/1/refresh-metadata", {
      ...linkedItem,
      format: "TV",
      genres: ["Action", "Sci-Fi"],
      credits: [{ name: "Sunrise", role: "Studio" }],
      releaseStatus: "finished",
      startDate: "1998-04-03",
      endDate: "1999-04-24",
      durationMinutes: 25,
      catalogTotal: 26,
      communityRating: 8.2,
    });
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", {
        name: /^View details for Cowboy Bebop/,
      }),
    );

    expect(await screen.findByText("Sci-Fi")).not.toBeNull();
    expect(screen.getByText("Sunrise")).not.toBeNull();
    expect(screen.getByText("25 min / episode")).not.toBeNull();
    expect(screen.getByText("8.2/10 community")).not.toBeNull();
    expect(screen.queryByText("8 of 26")).toBeNull();
    expect(screen.getByRole("region", { name: "Your Library" })).not.toBeNull();
    expect(screen.getByRole("heading", { name: "Catalog details" })).not
      .toBeNull();
    const facts = screen.getByLabelText("Catalog facts");
    expect(within(facts).getByText("Type").nextElementSibling?.textContent)
      .toBe("Anime");
    expect(within(facts).getByText("Format").nextElementSibling?.textContent)
      .toBe("TV");
    expect(
      within(facts).getByText("Release status").nextElementSibling?.textContent,
    ).toBe("Finished");
    expect(within(facts).getByText("Length").nextElementSibling?.textContent)
      .toBe("26 episodes");
    expect(within(facts).getByText("Duration").nextElementSibling?.textContent)
      .toBe("25 min / episode");
    expect(within(facts).getByText("Source").nextElementSibling?.textContent)
      .toBe("AniList");
    expect(router.fetch).toHaveBeenCalledWith(
      "/api/media/1/refresh-metadata",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("loads seasons from a Library card and persists their episode sum", async () => {
    const router = createFetchRouter();
    const series = {
      ...mediaItems[0],
      type: "series",
      status: "dropped",
      total: 60,
      provider: "tmdb",
      providerId: "1396",
    };
    bootstrap(router, [series]);
    router.json(
      "GET",
      "/api/discovery/detail?provider=tmdb&type=series&id=1396",
      {
        ...series,
        seasons: [12, 13, 16].map((episodeCount, index) => ({
          providerId: String(index + 1),
          seasonNumber: index + 1,
          title: `Season ${index + 1}`,
          episodeCount,
          completed: true,
        })),
      },
    );
    let submitted: Record<string, unknown> | undefined;
    router.json("PATCH", "/api/media/1", async (request: Request) => {
      submitted = await request.json() as Record<string, unknown>;
      return Response.json({ ...series, ...submitted });
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(
      await screen.findByRole("button", {
        name: "Edit Cowboy Bebop Library entry",
      }),
    );
    await user.selectOptions(
      await screen.findByRole("combobox", {
        name: /Completed seasons/u,
      }),
      "3",
    );
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(submitted).toMatchObject({
        progress: 41,
        status: "dropped",
        total: 60,
      })
    );
  });

  it("updates personal tracking without losing catalog metadata", async () => {
    const router = createFetchRouter();
    let submitted: Record<string, unknown> | undefined;
    const enrichedItem = {
      ...mediaItems[0],
      format: "TV",
      genres: ["Action", "Sci-Fi"],
      credits: [{ name: "Sunrise", role: "Studio" }],
      releaseStatus: "finished",
      startDate: "1998-04-03",
      endDate: "1999-04-24",
      durationMinutes: 25,
      catalogTotal: 26,
      communityRating: 8.2,
    };
    bootstrap(router, [enrichedItem, ...mediaItems.slice(1)]);
    router.json("PATCH", "/api/media/1", async (request: Request) => {
      submitted = await request.json() as Record<string, unknown>;
      return Response.json({
        ...enrichedItem,
        ...submitted,
        updatedAt: "2026-01-05T00:00:00Z",
      });
    });
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", {
        name: /^View details for Cowboy Bebop/,
      }),
    );
    const trigger = screen.getByRole("button", {
      name: /^Manage title, current status:/u,
    });
    await user.click(trigger);

    const dialog = screen.getByRole("dialog", {
      name: "Manage Cowboy Bebop",
    });
    expect(document.activeElement).toBe(
      screen.getByRole("combobox", { name: "Status" }),
    );
    expect(
      screen.queryByRole("checkbox", { name: "Plan to rewatch" }),
    ).toBeNull();
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Status" }),
      "completed",
    );
    const plannedRepeat = screen.getByRole("checkbox", {
      name: "Plan to rewatch",
    });
    expect(
      screen.getByText("Remember this completed title for another time."),
    ).not.toBeNull();
    await user.click(plannedRepeat);
    const progress = screen.getByRole("spinbutton", {
      name: "Episodes watched 26 episodes total",
    });
    await user.clear(progress);
    expect((progress as HTMLInputElement).value).toBe("");
    await user.type(progress, "26");
    const rating = screen.getByRole("spinbutton", {
      name: "Personal rating Leave blank to keep this title unrated.",
    });
    await user.clear(rating);
    expect((rating as HTMLInputElement).value).toBe("");
    await user.type(rating, "10");
    expect((rating as HTMLInputElement).value).toBe("10");
    const repeatCount = screen.getByRole("spinbutton", {
      name: /Rewatches Additional completed viewings/u,
    });
    expect((repeatCount as HTMLInputElement).value).toBe("");
    await user.type(repeatCount, "1");
    await user.type(
      screen.getByRole("textbox", { name: "Review / notes" }),
      "A timeless finale.",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() => expect(submitted).toBeDefined());
    expect(submitted).toMatchObject({
      title: "Cowboy Bebop",
      type: "anime",
      status: "completed",
      progress: 26,
      rating: 10,
      repeatCount: 1,
      plannedRepeat: true,
      notes: "A timeless finale.",
      description: "Synthetic fixture",
      format: "TV",
      genres: ["Action", "Sci-Fi"],
      credits: [{ name: "Sunrise", role: "Studio" }],
      releaseStatus: "finished",
      startDate: "1998-04-03",
      endDate: "1999-04-24",
      durationMinutes: 25,
      catalogTotal: 26,
      communityRating: 8.2,
    });
    const personal = screen.getByRole("region", { name: "Your Library" });
    expect(await within(personal).findByText("Completed")).not.toBeNull();
    expect(within(personal).queryByText("26 of 26")).toBeNull();
    expect(within(personal).queryByText("A timeless finale.")).toBeNull();
    expect(within(personal).queryByText("Rewatches")).toBeNull();
    expect(within(personal).getByText("Plan to rewatch")).not.toBeNull();
  });

  it("saves cleared optional numbers as zero and keeps them visually empty", async () => {
    const router = createFetchRouter();
    let submitted: Record<string, unknown> | undefined;
    const repeatedItem = { ...mediaItems[0], repeatCount: 2 };
    bootstrap(router, [repeatedItem]);
    router.json("PATCH", "/api/media/1", async (request: Request) => {
      submitted = await request.json() as Record<string, unknown>;
      return Response.json({
        ...repeatedItem,
        ...submitted,
        updatedAt: "2026-01-05T00:00:00Z",
      });
    });
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", {
        name: /^View details for Cowboy Bebop/,
      }),
    );
    await user.click(
      screen.getByRole("button", { name: /^Manage title, current status:/u }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Manage Cowboy Bebop",
    });
    const rating = within(dialog).getByRole("spinbutton", {
      name: "Personal rating Leave blank to keep this title unrated.",
    });
    const repeatCount = within(dialog).getByRole("spinbutton", {
      name: /Rewatches Additional completed viewings/u,
    });
    await user.clear(rating);
    await user.clear(repeatCount);
    expect((rating as HTMLInputElement).value).toBe("");
    expect((repeatCount as HTMLInputElement).value).toBe("");
    await user.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() => expect(submitted).toBeDefined());
    expect(submitted).toMatchObject({ rating: 0, repeatCount: 0 });
    await user.click(
      screen.getByRole("button", { name: /^Manage title, current status:/u }),
    );
    const reopened = screen.getByRole("dialog", {
      name: "Manage Cowboy Bebop",
    });
    expect(
      (within(reopened).getByRole("spinbutton", {
        name: "Personal rating Leave blank to keep this title unrated.",
      }) as HTMLInputElement).value,
    ).toBe("");
    expect(
      (within(reopened).getByRole("spinbutton", {
        name: /Rewatches Additional completed viewings/u,
      }) as HTMLInputElement).value,
    ).toBe("");
  });

  it("hides movie progress while preserving legacy values in updates", async () => {
    const router = createFetchRouter();
    let submitted: Record<string, unknown> | undefined;
    bootstrap(router);
    router.json("PATCH", "/api/media/3", async (request: Request) => {
      submitted = await request.json() as Record<string, unknown>;
      return Response.json({
        ...mediaItems[2],
        ...submitted,
        updatedAt: "2026-01-05T00:00:00Z",
      });
    });
    const user = userEvent.setup();
    render(<App />);

    expect(
      await screen.findByRole("progressbar", {
        name: "Episodes watched for Cowboy Bebop",
      }),
    ).not.toBeNull();
    expect(
      screen.getByRole("progressbar", { name: "Pages read for Dune" }),
    ).not.toBeNull();
    expect(
      screen.queryByRole("progressbar", {
        name: /Spirited Away/u,
      }),
    ).toBeNull();

    await user.click(
      screen.getByRole("button", {
        name: /^View details for Spirited Away/,
      }),
    );
    const personal = screen.getByRole("region", { name: "Your Library" });
    expect(within(personal).queryByText(/Progress|watched|read/u)).toBeNull();
    await user.click(
      screen.getByRole("button", { name: /^Manage title, current status:/u }),
    );

    const dialog = screen.getByRole("dialog", {
      name: "Manage Spirited Away",
    });
    expect(within(dialog).getByRole("option", { name: "Watching" })).not
      .toBeNull();
    expect(
      within(dialog).queryByRole("spinbutton", {
        name: /Progress|episodes|pages|chapters/u,
      }),
    ).toBeNull();
    const rating = within(dialog).getByRole("spinbutton", {
      name: "Personal rating Leave blank to keep this title unrated.",
    });
    await user.clear(rating);
    await user.type(rating, "9");
    const repeatCount = within(dialog).getByRole("spinbutton", {
      name: /Rewatches Additional completed viewings/u,
    });
    await user.type(repeatCount, "2");
    await user.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() => expect(submitted).toBeDefined());
    expect(submitted).toMatchObject({
      type: "movie",
      progress: 1,
      total: 1,
      rating: 9,
      repeatCount: 2,
    });

    await user.click(
      screen.getByRole("button", { name: /^Manage title, current status:/u }),
    );
    await user.click(
      screen.getByRole("button", { name: "Edit title details" }),
    );
    const editor = screen.getByRole("dialog", { name: "Update media" });
    expect(
      within(editor).queryByRole("spinbutton", { name: /Progress/u }),
    ).toBeNull();
    await user.selectOptions(
      within(editor).getByRole("combobox", { name: /Type/u }),
      "anime",
    );
    expect(
      (within(editor).getByRole("spinbutton", {
        name: "Episodes watched",
      }) as HTMLInputElement).value,
    ).toBe("1");
    expect(
      (within(editor).getByRole("spinbutton", {
        name: /Total episodes/u,
      }) as HTMLInputElement).value,
    ).toBe("1");
  });

  it.each([
    {
      scenario: "a current RAWG game",
      items: [{
        ...mediaItems[0],
        id: 11,
        title: "Hades",
        type: "game",
        provider: "rawg",
        providerId: "12020",
      }],
      action: "updated",
      mediaId: 11,
    },
    {
      scenario: "a deleted game whose provider is no longer available",
      items: [],
      action: "deleted",
      mediaId: undefined,
    },
  ])("shows RAWG attribution in Activity for $scenario", async (sample) => {
    globalThis.history.replaceState(null, "", "/#activity");
    const router = createFetchRouter();
    bootstrap(router, sample.items);
    router.json("GET", "/api/activity?limit=100", [{
      id: 1,
      mediaId: sample.mediaId,
      title: "Hades",
      mediaType: "game",
      action: sample.action,
      changes: {},
      occurredAt: "2026-01-05T00:00:00Z",
    }]);
    render(<App />);

    expect(await screen.findByRole("heading", { name: "Activity" })).not
      .toBeNull();
    expect(screen.queryByRole("contentinfo")).toBeNull();
    expect(
      within(
        screen.getByRole("complementary", { name: "Data attribution" }),
      ).getByRole("link", { name: "RAWG" }),
    ).not.toBeNull();
  });

  it("labels Activity progress with the media-specific unit", async () => {
    globalThis.history.replaceState(null, "", "/#activity");
    const router = createFetchRouter();
    bootstrap(router);
    router.json("GET", "/api/activity?limit=100", [
      {
        id: 1,
        mediaId: 1,
        title: "Cowboy Bebop",
        mediaType: "anime",
        action: "updated",
        changes: { fromProgress: 8, toProgress: 9 },
        occurredAt: "2026-01-05T00:00:00Z",
      },
      {
        id: 2,
        mediaId: 2,
        title: "Dune",
        mediaType: "book",
        action: "updated",
        changes: { fromProgress: 100, toProgress: 120 },
        occurredAt: "2026-01-05T00:00:00Z",
      },
      {
        id: 3,
        title: "A manga",
        mediaType: "manga",
        action: "updated",
        changes: { fromProgress: 4, toProgress: 5 },
        occurredAt: "2026-01-05T00:00:00Z",
      },
      {
        id: 4,
        mediaId: 3,
        title: "Spirited Away",
        mediaType: "movie",
        action: "updated",
        changes: { fromProgress: 0, toProgress: 1 },
        occurredAt: "2026-01-05T00:00:00Z",
      },
      {
        id: 5,
        mediaId: 1,
        title: "Cowboy Bebop",
        mediaType: "anime",
        action: "updated",
        changes: { fromRepeatCount: 0, toRepeatCount: 1 },
        occurredAt: "2026-01-05T00:00:00Z",
      },
      {
        id: 6,
        mediaId: 2,
        title: "Dune",
        mediaType: "book",
        action: "updated",
        changes: { fromRepeatCount: 1, toRepeatCount: 2 },
        occurredAt: "2026-01-05T00:00:00Z",
      },
      {
        id: 7,
        title: "Celeste",
        mediaType: "game",
        action: "updated",
        changes: { fromPlaytimeMinutes: 0, toPlaytimeMinutes: 90 },
        occurredAt: "2026-01-05T00:00:00Z",
      },
      {
        id: 8,
        mediaId: 1,
        title: "Cowboy Bebop",
        mediaType: "anime",
        action: "updated",
        changes: { fromPlannedRepeat: false, toPlannedRepeat: true },
        occurredAt: "2026-01-05T00:00:00Z",
      },
    ]);
    render(<App />);

    expect(await screen.findByText("Episodes 8 → 9")).not.toBeNull();
    expect(screen.getByText("Pages 100 → 120")).not.toBeNull();
    expect(screen.getByText("Chapters 4 → 5")).not.toBeNull();
    expect(screen.getByText("Progress 0 → 1")).not.toBeNull();
    expect(screen.getByText("Rewatches 0 → 1")).not.toBeNull();
    expect(screen.getByText("Rereads 1 → 2")).not.toBeNull();
    expect(screen.getByText("Playtime Not tracked → 1h 30m")).not.toBeNull();
    expect(screen.getByText("Plan to rewatch")).not.toBeNull();
  });

  it("preserves management values after a failed save and restores focus on Escape", async () => {
    const router = createFetchRouter();
    bootstrap(router);
    router.json(
      "PATCH",
      "/api/media/1",
      { error: "Could not save personal tracking" },
      500,
    );
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", {
        name: /^View details for Cowboy Bebop/,
      }),
    );
    const trigger = screen.getByRole("button", {
      name: /^Manage title, current status:/u,
    });
    await user.click(trigger);
    const notes = screen.getByRole("textbox", { name: "Review / notes" });
    await user.type(notes, "Keep this draft");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Could not save personal tracking",
    );
    expect((notes as HTMLTextAreaElement).value).toBe("Keep this draft");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Manage Cowboy Bebop" }))
      .toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("sanitizes malformed optional metadata restored from session storage", async () => {
    globalThis.sessionStorage.setItem(
      "honne:catalog:kitsu:anime:broken",
      JSON.stringify({
        provider: "kitsu",
        providerId: "broken",
        providerUrl: "https://kitsu.io/anime/broken",
        type: "anime",
        title: "Safe title",
        genres: ["Drama", 42],
        credits: [null, { name: "Safe Studio", role: "Studio" }],
        format: 42,
        startDate: { year: 2020 },
        durationMinutes: "25",
        communityRating: "8.2",
      }),
    );
    globalThis.history.replaceState(
      null,
      "",
      "/#catalog/kitsu/anime/broken",
    );
    const router = createFetchRouter();
    bootstrap(router, []);
    render(<App />);

    expect(
      await screen.findByRole("heading", { name: "Safe title" }),
    ).not.toBeNull();
    expect(screen.getByText("Drama")).not.toBeNull();
    expect(screen.getByText("Safe Studio")).not.toBeNull();
    expect(screen.queryByText(/community/u)).toBeNull();
  });

  it("opens quick management when a catalog title already exists by title", async () => {
    const longDescription = "Catalog synopsis ".repeat(30).trim();
    const result = {
      provider: "kitsu",
      providerId: "46474",
      providerUrl: "https://kitsu.io/anime/46474",
      type: "anime",
      title: "Cowboy Bebop",
      description: longDescription,
      subtitle: "TV",
      genres: ["Action", "Sci-Fi"],
      credits: [
        { name: "Sunrise", role: "Studio" },
        { name: "Sunrise", role: "Publisher" },
        { name: "Shinichirō Watanabe", role: "Director" },
      ],
      releaseStatus: "finished",
      startDate: "1998-04-03",
      endDate: "1999-04-24",
      durationMinutes: 25,
      catalogTotal: 26,
      communityRating: 8.2,
    };
    globalThis.sessionStorage.setItem(
      "honne:catalog:kitsu:anime:46474",
      JSON.stringify(result),
    );
    globalThis.history.replaceState(
      null,
      "",
      "/#catalog/kitsu/anime/46474",
    );
    const router = createFetchRouter();
    bootstrap(router);
    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByText("Finished")).not.toBeNull();
    expect(screen.getByText("Apr 3, 1998 – Apr 24, 1999")).not.toBeNull();
    expect(screen.getByText("26 episodes")).not.toBeNull();
    expect(screen.getByText("25 min / episode")).not.toBeNull();
    expect(screen.getByText("8.2/10 community")).not.toBeNull();
    const readMore = screen.getByRole("button", { name: "Read more" });
    expect(readMore.getAttribute("aria-expanded")).toBe("false");
    await user.click(readMore);
    const readLess = screen.getByRole("button", { name: "Read less" });
    expect(readLess.getAttribute("aria-expanded")).toBe("true");
    await user.click(readLess);
    expect(screen.getByRole("button", { name: "Read more" })).not.toBeNull();
    const genres = screen.getByRole("region", { name: "Genres" });
    expect(screen.getByRole("region", { name: "Synopsis" }).contains(genres))
      .toBe(true);
    expect(within(genres).getByText("Action")).not.toBeNull();
    expect(within(genres).getByText("Sci-Fi")).not.toBeNull();
    const credits = screen.getByRole("region", { name: "Credits" });
    expect(within(credits).getByRole("heading", { name: "People" })).not
      .toBeNull();
    expect(
      within(credits).getByRole("heading", { name: "Studios & companies" }),
    ).not.toBeNull();
    const companyCard = within(credits).getByText("Sunrise").closest("li");
    if (!companyCard) throw new Error("missing company credit card");
    expect(companyCard.querySelector(".detail-credit-avatar")).toBeNull();
    expect(within(companyCard).getByText("Studio · Publisher")).not.toBeNull();
    const personCard = within(credits).getByText("Shinichirō Watanabe")
      .closest("li");
    if (!personCard) throw new Error("missing person credit card");
    expect(personCard.querySelector(".detail-credit-avatar")).not.toBeNull();
    expect(within(personCard).getByText("Director")).not.toBeNull();

    await user.click(
      screen.getByRole("button", {
        name: /^Manage in Library, current status:/u,
      }),
    );
    expect(
      screen.getByRole("dialog", { name: "Manage Cowboy Bebop" }),
    ).not.toBeNull();
    expect(globalThis.location.hash).toBe("#catalog/kitsu/anime/46474");
  });

  it("offers an add flow and explicit fallbacks for incomplete catalog metadata", async () => {
    const result = {
      provider: "kitsu",
      providerId: "99",
      providerUrl: "https://kitsu.io/anime/99",
      type: "anime",
      title: "Unknown Journey",
      coverUrl: "https://images.example.com/missing.jpg",
      genres: ["Mystery"],
      credits: [{ name: "Example Studio", role: "Studio" }],
      releaseStatus: "upcoming",
      startDate: "2027",
      durationMinutes: 24,
      catalogTotal: 12,
      communityRating: 7.5,
    };
    globalThis.sessionStorage.setItem(
      "honne:catalog:kitsu:anime:99",
      JSON.stringify(result),
    );
    globalThis.history.replaceState(null, "", "/#catalog/kitsu/anime/99");
    const router = createFetchRouter();
    let submitted: Record<string, unknown> | undefined;
    bootstrap(router, []);
    router.json("POST", "/api/media", async (request: Request) => {
      submitted = await request.json() as Record<string, unknown>;
      return Response.json({
        ...submitted,
        id: 4,
        createdAt: "2026-01-05T00:00:00Z",
        updatedAt: "2026-01-05T00:00:00Z",
      }, { status: 201 });
    });
    const user = userEvent.setup();
    render(<App />);

    const cover = await screen.findByRole("img", {
      name: "Unknown Journey cover",
    });
    fireEvent.error(cover);
    expect(
      screen.getByRole("img", {
        name: "No cover available for Unknown Journey",
      }),
    ).not.toBeNull();
    expect(
      screen.getByText("No synopsis is available from this provider."),
    ).not.toBeNull();
    const addPanel = screen.getByRole("region", { name: "Add to Library" });
    expect(within(addPanel).queryByText(/start tracking/u)).toBeNull();
    expect(within(addPanel).queryByText(/add to your library/u)).toBeNull();
    await user.click(
      within(addPanel).getByRole("button", { name: "Add to Library" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Add media" });
    expect(
      (within(dialog).getByRole("textbox", {
        name: "Title",
      }) as HTMLInputElement)
        .value,
    ).toBe("Unknown Journey");
    expect(
      (within(dialog).getByRole("combobox", {
        name: /Type/,
      }) as HTMLSelectElement)
        .disabled,
    ).toBe(true);
    await user.click(
      within(dialog).getByRole("button", { name: "Add to collection" }),
    );
    await waitFor(() => expect(submitted).toBeDefined());
    expect(submitted).toMatchObject({
      title: "Unknown Journey",
      genres: ["Mystery"],
      credits: [{ name: "Example Studio", role: "Studio" }],
      releaseStatus: "upcoming",
      startDate: "2027",
      durationMinutes: 24,
      catalogTotal: 12,
      communityRating: 7.5,
    });
  });
});

describe("Overview navigation", () => {
  it("opens the default Library on Overview and keeps Library lists on their own deep link", async () => {
    globalThis.history.replaceState(null, "", "/");
    const router = createFetchRouter();
    bootstrap(router);
    const user = userEvent.setup();
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Overview" })).not
      .toBeNull();
    const sections = screen.getByRole("navigation", {
      name: "Library sections",
    });
    expect(
      within(sections).getByRole("link", { name: "Overview" }).getAttribute(
        "aria-current",
      ),
    ).toBe("page");
    expect(screen.queryByRole("heading", { name: "Your collection" }))
      .toBeNull();
    await user.click(within(sections).getByRole("link", { name: "Library" }));
    expect(await screen.findByRole("heading", { name: "Your collection" })).not
      .toBeNull();
    expect(globalThis.location.hash).toBe("#library/list");
    expect(visibleMediaTitles()).toHaveLength(3);
    expect(screen.queryByRole("complementary", { name: "Favorites" }))
      .toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("main"));
    globalThis.history.back();
    expect(await screen.findByRole("heading", { name: "Overview" })).not
      .toBeNull();
    expect(screen.getByRole("complementary", { name: "Favorites" })).not
      .toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("main", { name: "Overview" }),
    );
  });

  it("returns to Overview after opening one of its favorites", async () => {
    globalThis.history.replaceState(null, "", "/#library");
    const router = createFetchRouter();
    bootstrap(router);
    router.json("GET", "/api/favorites", { mediaIds: [1] });
    const user = userEvent.setup();
    render(<App />);
    await user.click(
      await screen.findByRole("button", {
        name: "Open favorite 1: Cowboy Bebop",
      }),
    );
    expect(await screen.findByRole("heading", { name: "Cowboy Bebop" })).not
      .toBeNull();
    globalThis.history.back();
    expect(await screen.findByRole("heading", { name: "Overview" })).not
      .toBeNull();
    expect(globalThis.location.hash).toBe("#library");
  });
});

describe("Overview partial failures", () => {
  it("preserves Library metrics and favorites when Activity is unavailable", async () => {
    globalThis.history.replaceState(null, "", "/#library");
    const router = createFetchRouter();
    bootstrap(router);
    router.json("GET", "/api/favorites", { mediaIds: [1] });
    router.json("GET", "/api/activity?limit=100", {
      error: "Activity unavailable",
    }, 503);
    render(<App />);
    expect(
      await screen.findByRole("button", {
        name: "Open favorite 1: Cowboy Bebop",
      }),
    ).not.toBeNull();
    const summary = screen.getByRole("region", { name: "At a glance" });
    expect(
      within(summary).getByText("Total titles").parentElement?.querySelector(
        "dd",
      )?.textContent,
    ).toBe("3");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Activity unavailable",
    );
    expect(screen.queryByText("No activity yet")).toBeNull();
  });
});
