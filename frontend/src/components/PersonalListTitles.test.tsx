import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  type PersonalListTitle,
  PersonalListTitles,
} from "./PersonalListTitles.tsx";

const anime: PersonalListTitle = {
  id: 1,
  title: "Cowboy Bebop",
  type: "anime",
  status: "in_progress",
  coverUrl: "",
  releaseYear: 1998,
  progress: 8,
  total: 26,
  rating: 9,
};

function setup(items: PersonalListTitle[] = [anime]) {
  const onOpen = vi.fn();
  const onEdit = vi.fn();
  render(<PersonalListTitles items={items} onOpen={onOpen} onEdit={onEdit} />);
  return { onOpen, onEdit };
}

describe("Horizontal personal-list titles", () => {
  it("retains supplied ordering without changing item data", () => {
    const second = { ...anime, id: 2, title: "Another title" };
    setup([second, anime]);
    const list = screen.getByRole("list", { name: "Titles in this list" });
    expect(
      within(list).getAllByRole("article").map((row) =>
        row.getAttribute("aria-label")
      ),
    )
      .toEqual(["Another title", "Cowboy Bebop"]);
    expect(anime.progress).toBe(8);
    expect(anime.rating).toBe(9);
  });

  it("opens details and edits with independently named keyboard controls", async () => {
    const user = userEvent.setup();
    const { onOpen, onEdit } = setup();
    const open = screen.getByRole("button", {
      name: "View details for Cowboy Bebop. Status: Watching",
    });
    open.focus();
    await user.keyboard("{Enter}");
    expect(onOpen).toHaveBeenCalledWith(anime);
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Edit Cowboy Bebop Library entry" }),
    );
    await user.keyboard(" ");
    expect(onEdit).toHaveBeenCalledWith(anime);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it.each(
    [
      { type: "anime", unit: "episodes", status: "Watching" },
      { type: "series", unit: "episodes", status: "Watching" },
      { type: "book", unit: "pages", status: "Reading" },
      { type: "manga", unit: "chapters", status: "Reading" },
      { type: "light_novel", unit: "chapters", status: "Reading" },
    ] as const,
  )("uses correct progress and status for $type", ({ type, unit, status }) => {
    setup([{ ...anime, type }]);
    expect(screen.getByText(`8 / 26 ${unit}`)).not.toBeNull();
    expect(screen.getByText(status)).not.toBeNull();
    const progress = screen.getByRole("progressbar");
    expect(progress.getAttribute("aria-valuetext")).toBe(`8 of 26 ${unit}`);
    expect(progress.getAttribute("aria-valuenow")).toBe("31");
  });

  it("does not invent totals or completion for unknown progress", () => {
    setup([{ ...anime, total: 0, status: "completed" }]);
    expect(screen.getByText("8 episodes · total not set")).not.toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("bounds the progress indicator but keeps actual recorded values", () => {
    setup([{ ...anime, progress: 30 }]);
    expect(screen.getByText("30 / 26 episodes")).not.toBeNull();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
      "100",
    );
  });

  it("shows movie status, runtime and rewatches rather than episode counts", () => {
    setup([{
      ...anime,
      type: "movie",
      status: "completed",
      durationMinutes: 121,
      repeatCount: 2,
    }]);
    expect(screen.getByText("Watched")).not.toBeNull();
    expect(screen.getByText("Runtime: 2h 1m")).not.toBeNull();
    expect(screen.getByText("Rewatches: 2")).not.toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("shows actual game playtime, replays and type-aware revisit labels", () => {
    setup([{
      ...anime,
      type: "game",
      playtimeMinutes: 125,
      repeatCount: 1,
      plannedRepeat: true,
    }]);
    expect(screen.getByText("2h 5m")).not.toBeNull();
    expect(screen.getByText("Replays: 1")).not.toBeNull();
    expect(screen.getByText("Plan to replay")).not.toBeNull();
    expect(
      screen.getByRole("button", { name: /Status: Playing\. Plan to replay/ }),
    ).not.toBeNull();
  });

  it("keeps unknown years, absent ratings and missing covers explicit", () => {
    setup([{
      ...anime,
      releaseYear: 0,
      rating: 0,
      coverUrl: "javascript:invalid",
    }]);
    expect(screen.getByText("Year unknown")).not.toBeNull();
    expect(screen.getByText("Not rated")).not.toBeNull();
    expect(screen.queryByRole("img", { hidden: true })).toBeNull();
    expect(screen.getByRole("button", { name: /^View details/ })).not
      .toBeNull();
  });

  it("retains planned rereads and synchronization feedback", () => {
    setup([{
      ...anime,
      type: "book",
      plannedRepeat: true,
      syncStatus: "error",
      syncError: "Connection unavailable",
    }]);
    expect(screen.getByText("Plan to reread")).not.toBeNull();
    expect(screen.getByTitle("Connection unavailable").textContent).toBe(
      "error",
    );
  });
});
