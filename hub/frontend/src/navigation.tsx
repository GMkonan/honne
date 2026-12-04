import { type AnchorHTMLAttributes, useEffect, useState } from "react";
import {
  type CollectionFilters,
  type MediaStatus,
  mediaStatuses,
  type MediaType,
  mediaTypes,
} from "./models.ts";

interface DirectoryRoute {
  kind: "directory";
  q: string;
  page: number;
}

interface ProfileRoute {
  kind: "profile";
  handle: string;
  filters: CollectionFilters;
}

interface SharedListRoute {
  kind: "shared-list";
  slug: string;
  readKey: string;
  q: string;
  page: number;
}

export type Route = DirectoryRoute | ProfileRoute | SharedListRoute | {
  kind: "not-found";
};

function pageNumber(params: URLSearchParams): number {
  const value = params.get("page") || "1";
  return /^[1-9][0-9]{0,5}$/.test(value) ? Number(value) : 1;
}

export function parseRoute(url: URL): Route {
  const params = url.searchParams;
  const q = (params.get("q") || "").trim().slice(0, 200);
  if (url.pathname === "/") {
    return { kind: "directory", q, page: pageNumber(params) };
  }
  const list = /^\/l\/([a-f0-9]{64})\/?$/.exec(url.pathname);
  if (list) {
    return {
      kind: "shared-list",
      slug: list[1],
      readKey: /^#[a-f0-9]{64}$/.test(url.hash) ? url.hash.slice(1) : "",
      q,
      page: pageNumber(params),
    };
  }
  const match = /^\/u\/([a-z0-9][a-z0-9_-]{1,30}[a-z0-9])\/?$/.exec(
    url.pathname,
  );
  if (!match) return { kind: "not-found" };
  const type = params.get("type") || "";
  const status = params.get("status") || "";
  return {
    kind: "profile",
    handle: match[1],
    filters: {
      q,
      type: mediaTypes.includes(type as MediaType) ? type as MediaType : "",
      status: mediaStatuses.includes(status as MediaStatus)
        ? status as MediaStatus
        : "",
      favorites: params.get("favorites") === "true",
      page: pageNumber(params),
    },
  };
}

function withQuery(path: string, params: URLSearchParams): string {
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

export function directoryUrl(q = "", page = 1): string {
  const params = new URLSearchParams();
  if (q.trim()) params.set("q", q.trim());
  if (page > 1) params.set("page", String(page));
  return withQuery("/", params);
}

export function sharedListUrl(
  slug: string,
  readKey: string,
  q = "",
  page = 1,
): string {
  const params = new URLSearchParams();
  if (q.trim()) params.set("q", q.trim());
  if (page > 1) params.set("page", String(page));
  return `${withQuery(`/l/${encodeURIComponent(slug)}`, params)}#${readKey}`;
}

export function profileUrl(
  handle: string,
  filters?: CollectionFilters,
): string {
  const params = new URLSearchParams();
  if (filters) {
    if (filters.q.trim()) params.set("q", filters.q.trim());
    if (filters.type) params.set("type", filters.type);
    if (filters.status) params.set("status", filters.status);
    if (filters.favorites) params.set("favorites", "true");
    if (filters.page > 1) params.set("page", String(filters.page));
  }
  return withQuery(`/u/${encodeURIComponent(handle)}`, params);
}

const navigationEvent = "honne:navigate";

export function navigate(href: string): void {
  if (
    href ===
      `${globalThis.location.pathname}${globalThis.location.search}${globalThis.location.hash}`
  ) {
    return;
  }
  globalThis.history.pushState(null, "", href);
  globalThis.dispatchEvent(new Event(navigationEvent));
}

export function useLocation(): URL {
  const [href, setHref] = useState(() => globalThis.location.href);
  useEffect(() => {
    const handleLocation = () => setHref(globalThis.location.href);
    globalThis.addEventListener("popstate", handleLocation);
    globalThis.addEventListener("hashchange", handleLocation);
    globalThis.addEventListener(navigationEvent, handleLocation);
    return () => {
      globalThis.removeEventListener("popstate", handleLocation);
      globalThis.removeEventListener("hashchange", handleLocation);
      globalThis.removeEventListener(navigationEvent, handleLocation);
    };
  }, []);
  return new URL(href);
}

export function Link({
  href = "/",
  onClick,
  children,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a
      {...props}
      href={href}
      onClick={(event) => {
        onClick?.(event);
        if (
          event.defaultPrevented || event.button !== 0 || event.metaKey ||
          event.ctrlKey || event.shiftKey || event.altKey || props.target ||
          props.download
        ) return;
        const url = new URL(href, globalThis.location.href);
        if (url.origin !== globalThis.location.origin) return;
        event.preventDefault();
        navigate(`${url.pathname}${url.search}${url.hash}`);
      }}
    >
      {children}
    </a>
  );
}
