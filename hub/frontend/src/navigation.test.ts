import { describe, expect, it } from "vitest";
import {
  directoryUrl,
  parseRoute,
  profileUrl,
  sharedListUrl,
} from "./navigation.tsx";

const origin = "https://community.example";

describe("public URLs", () => {
  it("keeps list read capabilities exclusively in the fragment across pagination", () => {
    const slug = "a".repeat(64);
    const readKey = "b".repeat(64);
    const url = new URL(sharedListUrl(slug, readKey, "A & B", 3), origin);
    expect(url.pathname + url.search).not.toContain(readKey);
    expect(parseRoute(url)).toEqual({
      kind: "shared-list",
      slug,
      readKey,
      q: "A & B",
      page: 3,
    });
    expect(parseRoute(new URL(`/l/${slug}?key=${readKey}`, origin))).toEqual({
      kind: "shared-list",
      slug,
      readKey: "",
      q: "",
      page: 1,
    });
  });
  it("reconstructs all collection filters from a shareable deep link", () => {
    const filters = {
      q: "A & B",
      type: "anime" as const,
      status: "in_progress" as const,
      favorites: true,
      page: 3,
    };
    const href = profileUrl("reader", filters);
    expect(parseRoute(new URL(href, origin))).toEqual({
      kind: "profile",
      handle: "reader",
      filters,
    });
  });

  it("restores directory search and pagination without browser storage", () => {
    expect(parseRoute(new URL(directoryUrl("A reader", 2), origin))).toEqual({
      kind: "directory",
      q: "A reader",
      page: 2,
    });
  });

  it("bounds untrusted pages and ignores unsupported filter values", () => {
    expect(
      parseRoute(
        new URL(
          "/u/reader?page=999999999&type=private&status=secret&favorites=yes",
          origin,
        ),
      ),
    ).toEqual({
      kind: "profile",
      handle: "reader",
      filters: { q: "", type: "", status: "", favorites: false, page: 1 },
    });
    expect(parseRoute(new URL("/u/../../api/publisher", origin))).toEqual({
      kind: "not-found",
    });
    expect(parseRoute(new URL("/not-a-route", origin))).toEqual({
      kind: "not-found",
    });
  });
});
