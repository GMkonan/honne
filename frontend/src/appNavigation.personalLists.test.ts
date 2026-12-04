import { describe, expect, it } from "vitest";
import {
  canonicalizePersonalListRoute,
  personalListHash,
  personalListIDFromHash,
  personalListsHash,
  routeFromHash,
} from "./appNavigation.ts";

describe("Library list routes", () => {
  it.each(["#library/list", "#library/list?other=kept"])(
    "uses all titles for %s",
    (hash) => {
      globalThis.history.replaceState(null, "", `/${hash}`);
      expect(routeFromHash()).toBe("library");
      expect(personalListIDFromHash()).toBe(null);
    },
  );
  it("gives the list index its own stable route without canonicalizing it into the collection", () => {
    globalThis.history.replaceState(
      { preserved: true },
      "",
      "/?anilist=connected#lists",
    );
    const length = globalThis.history.length;
    expect(routeFromHash()).toBe("lists");
    expect(personalListIDFromHash()).toBeNull();
    expect(personalListsHash()).toBe("#lists");
    canonicalizePersonalListRoute();
    expect(globalThis.location.hash).toBe("#lists");
    expect(globalThis.location.search).toBe("?anilist=connected");
    expect(globalThis.history.state).toEqual({ preserved: true });
    expect(globalThis.history.length).toBe(length);
  });
  it.each(["#library/list?list=7", "#lists/7"])(
    "reads the selection from %s",
    (hash) => {
      globalThis.history.replaceState(null, "", `/${hash}`);
      expect(routeFromHash()).toBe("library");
      expect(personalListIDFromHash()).toBe(7);
    },
  );
  it.each([
    "#lists/no",
    "#lists/0",
    "#library/list?list=",
    "#library/list?list=-1",
    "#library/list?list=1&list=2",
    "#library/list?list=9007199254740992",
  ])("does not silently show the collection for invalid route %s", (hash) => {
    globalThis.history.replaceState(null, "", `/${hash}`);
    expect(personalListIDFromHash()).toBe(-1);
  });
  it("canonicalizes old links without losing OAuth query feedback or history state", () => {
    globalThis.history.replaceState(
      { preserved: true },
      "",
      "/?anilist=connected#lists/7",
    );
    const length = globalThis.history.length;
    canonicalizePersonalListRoute();
    expect(globalThis.location.hash).toBe(personalListHash(7));
    expect(globalThis.location.search).toBe("?anilist=connected");
    expect(globalThis.history.state).toEqual({ preserved: true });
    expect(globalThis.history.length).toBe(length);
  });
});
