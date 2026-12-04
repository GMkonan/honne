import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import * as publicApi from "./api.ts";
import { ProfilePage } from "./ProfilePage.tsx";

vi.mock("./api", async (importOriginal) => ({
  ...await importOriginal<typeof publicApi>(),
  getProfile: vi.fn(),
  listEntries: vi.fn(),
}));

const filters = {
  q: "",
  type: "" as const,
  status: "completed" as const,
  favorites: true,
  page: 1,
};

describe("public profile privacy", () => {
  it("does not expose controls or values for unshared optional fields", async () => {
    vi.mocked(publicApi.getProfile).mockResolvedValue({
      handle: "reader",
      displayName: "A reader",
      bio: "",
      avatarUrl: "",
      entryCount: 1,
      favoriteCount: 0,
      publishedAt: "2026-11-13T10:00:00Z",
      shareStatus: false,
      shareRating: false,
      shareFavorites: false,
    });
    vi.mocked(publicApi.listEntries).mockResolvedValue({
      items: [{
        key: "opaque",
        title: "A shared book",
        type: "book",
        coverUrl: "",
        status: "completed",
        rating: 9,
        favorite: true,
      }],
      total: 1,
      page: 1,
      pageSize: 24,
    });
    render(<ProfilePage handle="reader" filters={filters} />);
    await screen.findByRole("heading", { name: "A shared book" });
    expect(screen.queryByRole("combobox", { name: "Status" })).toBeNull();
    expect(screen.queryByRole("link", { name: /Favorites/ })).toBeNull();
    expect(screen.queryByText("Completed")).toBeNull();
    expect(screen.queryByLabelText("Rated 9 out of 10")).toBeNull();
    expect(screen.queryByText("Favorite")).toBeNull();
    expect(vi.mocked(publicApi.listEntries).mock.calls[0][1]).toMatchObject({
      status: "",
      favorites: false,
    });
  });

  it("shows an unavailable profile without requesting its entries", async () => {
    vi.mocked(publicApi.getProfile).mockRejectedValue(
      new publicApi.PublicApiError("Not available", 404),
    );
    render(<ProfilePage handle="missing" filters={filters} />);
    await screen.findByRole("heading", { name: "Profile not available" });
    await waitFor(() => expect(publicApi.listEntries).not.toHaveBeenCalled());
    expect(
      screen.getByRole("link", { name: "Explore other collections" })
        .getAttribute("href"),
    ).toBe("/");
  });
});
