import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routeFromHash } from "../appNavigation.ts";
import { useLibraryLists } from "../useLibraryLists.ts";
import { orderedListItems, type PersonalList } from "../personalListsModel.ts";
import {
  deletePersonalList,
  loadPersonalLists,
  savePersonalList,
} from "../services/personalLists.ts";
import { mediaItems } from "../test/fixtures.ts";
import {
  LibraryListFeedback,
  LibraryListHeading,
  PersonalListHeading,
} from "./LibraryListContext.tsx";
import { LibrarySectionNav } from "./LibrarySectionNav.tsx";
import { PersonalListDialogs } from "./PersonalListDialogs.tsx";
import { PersonalListsPage } from "./PersonalListsPage.tsx";

vi.mock("../services/personalLists.ts");
const saved: PersonalList = {
  id: 1,
  name: "Movie night",
  description: "A selection",
  mediaIds: [3, 1],
};

function Harness(
  {
    items = mediaItems,
    libraryError = "",
    libraryLoading = false,
    visibleCount,
  }: {
    items?: typeof mediaItems;
    libraryError?: string;
    libraryLoading?: boolean;
    visibleCount?: number;
  },
) {
  const [view, setView] = useState(routeFromHash);
  const active = view === "library" || view === "lists";
  const controller = useLibraryLists({ active, librarySize: items.length });
  useEffect(() => {
    const handleRoute = () => setView(routeFromHash());
    globalThis.addEventListener("hashchange", handleRoute);
    return () => globalThis.removeEventListener("hashchange", handleRoute);
  }, []);
  const members = controller.listID === null
    ? items
    : controller.selected
    ? orderedListItems(controller.selected, items)
    : [];
  return (
    <>
      {view === "lists"
        ? (
          <PersonalListsPage
            controller={controller}
            items={items}
            libraryLoading={libraryLoading}
            libraryError={libraryError}
          />
        )
        : active
        ? (
          <main tabIndex={-1}>
            <LibrarySectionNav
              active={controller.listID === null ? "library" : "lists"}
            />
            {controller.listID !== null && (
              <PersonalListHeading
                controller={controller}
                libraryUnavailable={libraryLoading || !!libraryError}
              />
            )}
            <LibraryListHeading
              controller={controller}
              count={visibleCount ?? members.length}
            />
            <LibraryListFeedback
              controller={controller}
              libraryError={libraryError}
            />
            <ul aria-label="Visible titles">
              {members.map((item) => <li key={item.id}>{item.title}</li>)}
            </ul>
          </main>
        )
        : (
          <main tabIndex={-1}>
            <h1>Other page</h1>
          </main>
        )}
      {active && (
        <PersonalListDialogs
          controller={controller}
          items={items}
          libraryUnavailable={libraryLoading || !!libraryError}
        />
      )}
    </>
  );
}

function route(hash: string) {
  globalThis.history.replaceState(null, "", `/${hash}`);
  globalThis.dispatchEvent(new HashChangeEvent("hashchange"));
}

async function openLists(user: ReturnType<typeof userEvent.setup>) {
  if (globalThis.location.hash !== "#lists") {
    await user.click(
      within(screen.getByRole("navigation", { name: "List breadcrumb" }))
        .getByRole("link", { name: "All lists" }),
    );
  }
  return screen.findByRole("region", { name: "Your lists" });
}

async function openNewList(user: ReturnType<typeof userEvent.setup>) {
  const page = await openLists(user);
  const button = within(page).getAllByRole("button", { name: "New list" })[0];
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  await user.click(button);
  return button;
}

beforeEach(() => {
  vi.resetAllMocks();
  globalThis.history.replaceState(null, "", "/#lists");
  vi.mocked(loadPersonalLists).mockResolvedValue([]);
  vi.mocked(deletePersonalList).mockResolvedValue(undefined);
});

afterEach(() => vi.unstubAllGlobals());

describe("Personal list index and details", () => {
  it("shows the simplified index without the tagline or a refresh action", async () => {
    vi.mocked(loadPersonalLists).mockResolvedValue([saved]);
    render(<Harness />);
    await screen.findByRole("link", { name: /Open list Movie night/ });
    expect(screen.queryByText("A few good titles, brought together."))
      .toBeNull();
    expect(screen.queryByRole("button", { name: "Refresh lists" })).toBeNull();
    expect(
      screen.getByRole("link", { name: "All titles" }).getAttribute("href"),
    ).toBe("#library/list");
    expect(screen.getByRole("searchbox", { name: "Find a list" })).not
      .toBeNull();
  });
  it("opens a list by keyboard, shows its dedicated heading, and returns to the index", async () => {
    vi.mocked(loadPersonalLists).mockResolvedValue([saved]);
    const user = userEvent.setup();
    render(<Harness />);
    const link = await screen.findByRole("link", {
      name: "Open list Movie night, 2 titles",
    });
    link.focus();
    await user.keyboard("{Enter}");
    expect(
      await screen.findByRole("heading", { level: 1, name: "Movie night" }),
    ).not.toBeNull();
    expect(screen.getByRole("heading", { name: "Titles" })).not.toBeNull();
    expect(screen.getByText("A selection")).not.toBeNull();
    expect(globalThis.location.hash).toBe("#library/list?list=1");
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("main"))
    );
    const back = within(
      screen.getByRole("navigation", { name: "List breadcrumb" }),
    ).getByRole("link", { name: "All lists" });
    back.focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("heading", { level: 1, name: "Your lists" }))
      .not.toBeNull();
    expect(globalThis.location.hash).toBe("#lists");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("searches names and descriptions and restores search focus when clearing no matches", async () => {
    const name = "A long personal selection of favorite films and series";
    vi.mocked(loadPersonalLists).mockResolvedValue([{ ...saved, name }, {
      ...saved,
      id: 2,
      name: "Weekend",
      description: "Quiet evenings",
      mediaIds: [],
    }]);
    const user = userEvent.setup();
    render(<Harness />);
    await screen.findByRole("link", { name: `Open list ${name}, 2 titles` });
    const search = screen.getByRole("searchbox", { name: "Find a list" });
    await user.type(search, "QUIET");
    expect(screen.getByRole("link", { name: "Open list Weekend, 0 titles" }))
      .not.toBeNull();
    expect(screen.queryByRole("link", { name: `Open list ${name}, 2 titles` }))
      .toBeNull();
    expect(screen.getByText("No titles yet")).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(document.activeElement).toBe(search);
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
    await user.type(search, "missing");
    expect(screen.getByRole("heading", { name: "No matching lists." })).not
      .toBeNull();
    expect(
      screen.queryByRole("heading", {
        name: "Your next collection starts here.",
      }),
    ).toBeNull();
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(document.activeElement).toBe(search);
    expect((search as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("link", { name: `Open list ${name}, 2 titles` }))
      .not.toBeNull();
  });

  it.each([
    { mediaIds: [3, 1], count: 2, label: "2 titles" },
    { mediaIds: [3, 1], count: 1, label: "1 of 2 titles" },
    { mediaIds: [3, 1], count: 0, label: "0 of 2 titles" },
    { mediaIds: [1], count: 1, label: "1 title" },
    { mediaIds: [1], count: 0, label: "0 of 1 title" },
    { mediaIds: [], count: 0, label: "0 titles" },
  ])(
    "distinguishes membership from $label in the title results",
    async ({ mediaIds, count, label }) => {
      route("#library/list?list=1");
      vi.mocked(loadPersonalLists).mockResolvedValue([{ ...saved, mediaIds }]);
      render(<Harness visibleCount={count} />);
      await screen.findByRole("heading", { name: "Movie night" });
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
      expect(screen.getByText("A selection")).not.toBeNull();
      expect(screen.getAllByRole("button", { name: "Edit list" })).toHaveLength(
        1,
      );
    },
  );

  it("does not show the collection for a missing or unavailable selected list", async () => {
    route("#library/list?list=99");
    vi.mocked(loadPersonalLists).mockRejectedValue(new Error("Offline"));
    render(<Harness />);
    await screen.findByRole("alert");
    expect(screen.queryByRole("heading", { name: "Your collection" }))
      .toBeNull();
    expect(
      within(screen.getByRole("list", { name: "Visible titles" }))
        .queryAllByRole("listitem"),
    ).toHaveLength(0);
    expect(
      within(screen.getByRole("navigation", { name: "List breadcrumb" }))
        .getByRole("link", { name: "All lists" }).getAttribute("href"),
    ).toBe("#lists");
  });

  it("distinguishes initial loading from empty while leaving All titles usable", async () => {
    let finish: (lists: PersonalList[]) => void = () => {};
    vi.mocked(loadPersonalLists).mockImplementationOnce(() =>
      new Promise((resolve) => finish = resolve)
    );
    const user = userEvent.setup();
    render(<Harness />);
    expect(screen.getByText("Loading lists…")).not.toBeNull();
    expect(
      screen.queryByRole("heading", {
        name: "Your next collection starts here.",
      }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "New list" }).hasAttribute("disabled"),
    ).toBe(true);
    await user.click(screen.getByRole("link", { name: "All titles" }));
    expect(await screen.findByRole("heading", { name: "Your collection" })).not
      .toBeNull();
    expect(
      within(screen.getByRole("list", { name: "Visible titles" })).getAllByRole(
        "listitem",
      ),
    ).toHaveLength(3);
    await act(() => Promise.resolve(finish([])));
    await user.click(
      within(screen.getByRole("navigation", { name: "Library sections" }))
        .getByRole("link", { name: "Lists" }),
    );
    expect(
      await screen.findByRole("heading", {
        name: "Your next collection starts here.",
      }),
    ).not.toBeNull();
  });

  it("retries errors and retains valid navigation after a failed refresh", async () => {
    vi.mocked(loadPersonalLists).mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValueOnce([saved]).mockRejectedValueOnce(
        new Error("Refresh failed"),
      );
    const user = userEvent.setup();
    const view = render(<Harness />);
    expect((await screen.findByRole("alert")).textContent).toContain("Offline");
    expect(
      screen.queryByRole("heading", {
        name: "Your next collection starts here.",
      }),
    ).toBeNull();
    await user.click(screen.getByRole("button", { name: "Retry lists" }));
    await screen.findByRole("link", { name: /Open list Movie night/ });
    view.rerender(
      <Harness items={[...mediaItems, { ...mediaItems[0], id: 44 }]} />,
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Refresh failed",
    );
    expect(
      screen.getByRole("link", { name: /Open list Movie night/ }).getAttribute(
        "href",
      ),
    ).toBe("#library/list?list=1");
  });

  it("creates mixed-media selections, orders them, preserves failed drafts and waits for acknowledgement", async () => {
    let finish: (list: PersonalList) => void = () => {};
    vi.mocked(savePersonalList).mockRejectedValueOnce(
      new Error("Please retry saving"),
    ).mockImplementationOnce(() => new Promise((resolve) => finish = resolve));
    const user = userEvent.setup();
    render(<Harness />);
    await openNewList(user);
    const dialog = screen.getByRole("dialog", { name: "New list" });
    const name = within(dialog).getByRole("textbox", { name: "Name" });
    expect(document.activeElement).toBe(name);
    await user.type(name, "Our list");
    await user.type(
      within(dialog).getByRole("textbox", { name: /Description/ }),
      "My picks",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Select Cowboy Bebop" }),
    );
    await user.selectOptions(
      within(dialog).getByRole("combobox", { name: "Media type" }),
      "book",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Select Dune" }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Move Dune up" }),
    );
    await user.click(within(dialog).getByRole("button", { name: "Save list" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "Please retry saving",
    );
    expect((name as HTMLInputElement).value).toBe("Our list");
    const order = within(
      within(dialog).getByRole("list", { name: "List order" }),
    ).getAllByRole("listitem");
    expect(within(order[0]).getByText("Dune")).not.toBeNull();
    expect(within(order[1]).getByText("Cowboy Bebop")).not.toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Save list" }));
    const saving = within(dialog).getByRole("button", { name: "Saving…" });
    expect(saving.hasAttribute("disabled")).toBe(true);
    fireEvent.click(saving);
    expect(savePersonalList).toHaveBeenCalledTimes(2);
    expect(savePersonalList).toHaveBeenLastCalledWith(null, {
      name: "Our list",
      description: "My picks",
      mediaIds: [2, 1],
    }, expect.any(AbortSignal));
    expect(globalThis.location.hash).toBe("#lists");
    await act(() =>
      Promise.resolve(
        finish({
          id: 2,
          name: "Our list",
          description: "My picks",
          mediaIds: [2, 1],
        }),
      )
    );
    await screen.findByRole("heading", { name: "Our list" });
    expect(globalThis.location.hash).toBe("#library/list?list=2");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("edits only the current list and focuses title search for Add titles", async () => {
    route("#library/list?list=1");
    vi.mocked(loadPersonalLists).mockResolvedValue([saved, {
      ...saved,
      id: 2,
      name: "Other",
    }]);
    vi.mocked(savePersonalList).mockResolvedValue({
      ...saved,
      name: "Changed",
      mediaIds: [1],
    });
    const user = userEvent.setup();
    render(<Harness />);
    await screen.findByRole("heading", { name: "Movie night" });
    await user.click(screen.getByRole("button", { name: "Add titles" }));
    expect(document.activeElement).toBe(
      screen.getByRole("searchbox", { name: "Search Library titles" }),
    );
    await user.keyboard("{Escape}");
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add titles" }),
    );
    await user.click(screen.getByRole("button", { name: "Edit list" }));
    const dialog = screen.getByRole("dialog", { name: "Edit list" });
    await user.clear(within(dialog).getByRole("textbox", { name: "Name" }));
    await user.type(
      within(dialog).getByRole("textbox", { name: "Name" }),
      "Changed",
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: "Remove Spirited Away from list",
      }),
    );
    await user.click(within(dialog).getByRole("button", { name: "Save list" }));
    await screen.findByRole("heading", { name: "Changed" });
    expect(savePersonalList).toHaveBeenCalledWith(1, {
      name: "Changed",
      description: "A selection",
      mediaIds: [1],
    }, expect.any(AbortSignal));
    await openLists(user);
    expect(screen.getByRole("link", { name: /Open list Other/ })).not
      .toBeNull();
    expect(screen.getByRole("link", { name: /Open list Changed/ })).not
      .toBeNull();
  });

  it("confirms deletion, preserves a failed deletion and returns to the index only after acknowledgement", async () => {
    route("#library/list?list=1");
    vi.mocked(loadPersonalLists).mockResolvedValue([saved]);
    vi.mocked(deletePersonalList).mockRejectedValueOnce(new Error("Not saved"));
    const user = userEvent.setup();
    render(<Harness />);
    await screen.findByRole("heading", { name: "Movie night" });
    await user.click(screen.getByRole("button", { name: "Delete this list" }));
    const dialog = screen.getByRole("dialog", { name: "Delete list?" });
    expect(dialog.textContent).toContain(
      "Your Library titles will not be deleted",
    );
    expect(dialog.textContent).toContain(
      "may remain readable until the hub confirms removal",
    );
    expect(document.activeElement).toBe(
      within(dialog).getByRole("button", { name: "Cancel" }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Delete list" }),
    );
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "Not saved",
    );
    expect(globalThis.location.hash).toBe("#library/list?list=1");
    await user.click(
      within(dialog).getByRole("button", { name: "Delete list" }),
    );
    await screen.findByRole("heading", { name: "Your lists" });
    expect(globalThis.location.hash).toBe("#lists");
    expect(screen.queryByRole("link", { name: /Open list Movie night/ }))
      .toBeNull();
    expect(screen.getByText("List deleted. Your Library titles are unchanged."))
      .not.toBeNull();
    await user.click(screen.getByRole("link", { name: "All titles" }));
    await screen.findByRole("heading", { name: "Your collection" });
    expect(
      within(screen.getByRole("list", { name: "Visible titles" })).getAllByRole(
        "listitem",
      ),
    ).toHaveLength(3);
  });

  it("contains keyboard focus in the editor and restores the New list trigger", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const trigger = await openNewList(user);
    const close = screen.getByRole("button", { name: "Close list dialog" });
    close.focus();
    await user.keyboard("{Shift>}{Tab}{/Shift}");
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Save list" }),
    );
    await user.tab();
    expect(document.activeElement).toBe(close);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("cancels obsolete loads and ignores late responses after unmount", async () => {
    let finish: (lists: PersonalList[]) => void = () => {};
    let signal: AbortSignal | undefined;
    vi.mocked(loadPersonalLists).mockImplementationOnce((received) => {
      signal = received;
      return new Promise((resolve) => finish = resolve);
    });
    const old = render(<Harness />);
    old.unmount();
    expect(signal?.aborted).toBe(true);
    render(<Harness />);
    await screen.findByRole("heading", {
      name: "Your next collection starts here.",
    });
    await act(() => Promise.resolve(finish([saved])));
    expect(screen.queryByRole("link", { name: /Open list Movie night/ }))
      .toBeNull();
  });

  it("cancels a superseded Library-sized load and retains only the current response", async () => {
    let finish: (lists: PersonalList[]) => void = () => {};
    let signal: AbortSignal | undefined;
    vi.mocked(loadPersonalLists).mockImplementationOnce((received) => {
      signal = received;
      return new Promise((resolve) => finish = resolve);
    }).mockResolvedValueOnce([saved]);
    const current = render(<Harness />);
    current.rerender(<Harness items={[mediaItems[0], mediaItems[2]]} />);
    expect(signal?.aborted).toBe(true);
    await screen.findByRole("link", { name: /Open list Movie night/ });
    await act(() =>
      Promise.resolve(finish([{ ...saved, id: 99, name: "Obsolete" }]))
    );
    expect(screen.queryByRole("link", { name: /Obsolete/ })).toBeNull();
  });

  it("cancels a pending save on route change and ignores late acknowledgement", async () => {
    let finish: (list: PersonalList) => void = () => {};
    let signal: AbortSignal | undefined;
    vi.mocked(savePersonalList).mockImplementationOnce(
      (_id, _input, received) => {
        signal = received;
        return new Promise((resolve) => finish = resolve);
      },
    );
    const user = userEvent.setup();
    render(<Harness />);
    await openNewList(user);
    await user.type(
      screen.getByRole("textbox", { name: "Name" }),
      "Unconfirmed",
    );
    await user.click(screen.getByRole("button", { name: "Save list" }));
    act(() => route("#library/list?list=99"));
    expect(signal?.aborted).toBe(true);
    await act(() => Promise.resolve(finish(saved)));
    expect(globalThis.location.hash).toBe("#library/list?list=99");
    expect(screen.getByText(/This list was not found/)).not.toBeNull();
    expect(screen.queryByRole("heading", { name: "Movie night" })).toBeNull();
  });

  it("disables editing without dropping lists or reporting nonempty lists as empty when Library is unavailable", async () => {
    vi.mocked(loadPersonalLists).mockResolvedValue([saved]);
    render(<Harness items={[]} libraryError="Offline" />);
    await screen.findByRole("link", {
      name: "Open list Movie night, 2 titles",
    });
    expect(screen.getByText("Library previews unavailable")).not.toBeNull();
    expect(screen.queryByText("No titles yet")).toBeNull();
    expect(
      screen.getByRole("button", { name: "New list" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.getByRole("alert").textContent).toContain(
      "Library could not be refreshed",
    );
  });

  it("does not report zero Library titles while Library previews are still loading", async () => {
    vi.mocked(loadPersonalLists).mockResolvedValue([saved]);
    render(<Harness items={[]} libraryLoading />);
    await screen.findByRole("link", {
      name: "Open list Movie night, 2 titles",
    });
    expect(screen.getByText(/Loading Library…/)).not.toBeNull();
    expect(screen.getByText("Loading Library previews…")).not.toBeNull();
    expect(screen.queryByText(/0 Library titles/)).toBeNull();
    expect(screen.queryByText("No titles yet")).toBeNull();
    expect(
      screen.getByRole("button", { name: "New list" }).hasAttribute("disabled"),
    ).toBe(true);
  });

  it("renders untrusted list names as text in the index and opened-list heading", async () => {
    const name = '<img src=x onerror="alert(1)"> & picks';
    vi.mocked(loadPersonalLists).mockResolvedValue([{ ...saved, name }]);
    const user = userEvent.setup();
    render(<Harness />);
    const link = await screen.findByRole("link", {
      name: `Open list ${name}, 2 titles`,
    });
    expect(within(link).getByText(name)).not.toBeNull();
    await user.click(link);
    expect(await screen.findByRole("heading", { level: 1, name })).not
      .toBeNull();
  });

  it("cancels a pending deletion when returning to the index and ignores its late acknowledgement", async () => {
    route("#library/list?list=1");
    vi.mocked(loadPersonalLists).mockResolvedValue([saved]);
    let finish: () => void = () => {};
    let signal: AbortSignal | undefined;
    vi.mocked(deletePersonalList).mockImplementationOnce((_id, received) => {
      signal = received;
      return new Promise((resolve) => finish = resolve);
    });
    const user = userEvent.setup();
    render(<Harness />);
    await screen.findByRole("heading", { name: "Movie night" });
    await user.click(screen.getByRole("button", { name: "Delete this list" }));
    const confirm = within(screen.getByRole("dialog", { name: "Delete list?" }))
      .getByRole("button", { name: "Delete list" });
    await user.click(confirm);
    fireEvent.click(confirm);
    expect(deletePersonalList).toHaveBeenCalledTimes(1);
    act(() => route("#lists"));
    expect(signal?.aborted).toBe(true);
    await act(() => Promise.resolve(finish()));
    expect(globalThis.location.hash).toBe("#lists");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("link", { name: /Open list Movie night/ })).not
      .toBeNull();
    expect(
      screen.queryByText("List deleted. Your Library titles are unchanged."),
    ).toBeNull();
  });
});
