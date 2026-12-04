import type { StartPage } from "./appPreferences.ts";

export type AppView =
  | StartPage
  | "favorites"
  | "lists"
  | "settings"
  | "search"
  | "detail"
  | "start";

export function routeFromHash(): AppView {
  const hash = globalThis.location.hash;
  if (!hash) return "start";
  if (hash === "#library/list" || hash.startsWith("#library/list?")) {
    return "library";
  }
  if (hash === "#activity") return "activity";
  if (hash === "#favorites") return "favorites";
  if (hash === "#lists") return "lists";
  if (hash.startsWith("#lists/")) return "library";
  if (["#monthly-log", "#highlights", "#recap"].includes(hash)) {
    return "monthly_log";
  }
  if (hash === "#settings") return "settings";
  if (hash.startsWith("#search")) return "search";
  if (hash.startsWith("#media/") || hash.startsWith("#catalog/")) {
    return "detail";
  }
  return "overview";
}

export function pageHash(page: Exclude<AppView, "detail" | "start">): string {
  if (page === "overview") return "#library";
  if (page === "library") return "#library/list";
  if (page === "monthly_log") return "#monthly-log";
  return `#${page}`;
}

export function replaceInitialRoute(page: StartPage): boolean {
  if (globalThis.location.hash) return false;
  globalThis.history.replaceState(globalThis.history.state, "", pageHash(page));
  return true;
}

export function personalListHash(id?: number): string {
  return id === undefined ? "#library/list" : `#library/list?list=${id}`;
}

export function personalListsHash(): string {
  return pageHash("lists");
}

export function personalListIDFromHash(): number | null {
  const hash = globalThis.location.hash;
  let value: string | null;
  if (hash.startsWith("#lists/")) value = hash.slice("#lists/".length);
  else if (hash.startsWith("#library/list?")) {
    const params = new URLSearchParams(hash.slice(hash.indexOf("?") + 1));
    if (params.getAll("list").length > 1) return -1;
    value = params.get("list");
    if (value === null) return null;
  } else return null;
  const id = /^[1-9]\d*$/.test(value) ? Number(value) : -1;
  return Number.isSafeInteger(id) ? id : -1;
}

export function canonicalizePersonalListRoute(): void {
  if (
    globalThis.location.hash.startsWith("#lists/")
  ) {
    globalThis.history.replaceState(
      globalThis.history.state,
      "",
      personalListHash(personalListIDFromHash() ?? undefined),
    );
  }
}

export function navigatePersonalList(id?: number): void {
  const hash = personalListHash(id);
  if (globalThis.location.hash !== hash) globalThis.location.hash = hash;
}

export function navigatePersonalLists(): void {
  const hash = personalListsHash();
  if (globalThis.location.hash !== hash) globalThis.location.hash = hash;
}
