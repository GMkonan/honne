import {
  type CollectionFilters,
  type MediaStatus,
  mediaStatuses,
  type MediaType,
  mediaTypes,
  type Page,
  type ProfileSummary,
  type PublicEntry,
  type PublicProfile,
  type SharedList,
} from "./models.ts";

export class PublicApiError extends Error {
  constructor(message: string, readonly status = 0) {
    super(message);
    this.name = "PublicApiError";
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof PublicApiError
    ? error.message
    : "Something went wrong. Try again.";
}

function invalidResponse(): never {
  throw new PublicApiError(
    "The community returned an unreadable response. Try again.",
  );
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return invalidResponse();
  }
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  if (typeof value !== "string") return invalidResponse();
  return value;
}

function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    return invalidResponse();
  }
  return value;
}

function boolean(value: unknown): boolean {
  if (typeof value !== "boolean") return invalidResponse();
  return value;
}

export function publicAssetUrl(value: string, handle: string): string {
  if (!value) return "";
  try {
    const url = new URL(value, globalThis.location.origin);
    const prefix = `/api/public/profiles/${encodeURIComponent(handle)}/assets/`;
    if (
      url.origin !== globalThis.location.origin || url.search || url.hash ||
      !url.pathname.startsWith(prefix) ||
      !/^[a-f0-9]{64}$/.test(url.pathname.slice(prefix.length))
    ) return "";
    return url.pathname;
  } catch {
    return "";
  }
}

function summary(value: unknown): ProfileSummary {
  const row = object(value);
  const handle = text(row.handle);
  if (!/^[a-z0-9][a-z0-9_-]{1,30}[a-z0-9]$/.test(handle)) {
    return invalidResponse();
  }
  const publishedAt = text(row.publishedAt);
  if (!Number.isFinite(Date.parse(publishedAt))) return invalidResponse();
  return {
    handle,
    displayName: text(row.displayName),
    bio: text(row.bio),
    avatarUrl: publicAssetUrl(text(row.avatarUrl), handle),
    entryCount: count(row.entryCount),
    favoriteCount: count(row.favoriteCount),
    publishedAt,
  };
}

function entry(
  value: unknown,
  assetUrl: (value: string) => string,
): PublicEntry {
  const row = object(value);
  const type = text(row.type);
  if (!mediaTypes.includes(type as MediaType)) return invalidResponse();
  const result: PublicEntry = {
    key: text(row.key),
    title: text(row.title),
    type: type as MediaType,
    coverUrl: assetUrl(text(row.coverUrl)),
    favorite: boolean(row.favorite),
  };
  if (row.status !== undefined) {
    const status = text(row.status);
    if (!mediaStatuses.includes(status as MediaStatus)) {
      return invalidResponse();
    }
    result.status = status as MediaStatus;
  }
  if (row.rating !== undefined) {
    const rating = count(row.rating);
    if (rating < 1 || rating > 10) return invalidResponse();
    result.rating = rating;
  }
  return result;
}

function page<T>(
  value: unknown,
  field: "profiles" | "entries",
  parse: (value: unknown) => T,
): Page<T> {
  const row = object(value);
  const items = row[field];
  const pageNumber = count(row.page);
  const pageSize = count(row.pageSize);
  if (
    !Array.isArray(items) || pageNumber < 1 || pageSize < 1 || pageSize > 48 ||
    items.length > pageSize
  ) return invalidResponse();
  return {
    items: items.map(parse),
    total: count(row.total),
    page: pageNumber,
    pageSize,
  };
}

async function get(
  path: string,
  signal: AbortSignal,
  options: { readKey?: string; asset?: boolean } = {},
): Promise<unknown> {
  const controller = new AbortController();
  let timedOut = false;
  const handleAbort = () => controller.abort();
  signal.addEventListener("abort", handleAbort, { once: true });
  if (signal.aborted) controller.abort();
  const timer = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 15_000);
  try {
    const response = await fetch(path, {
      signal: controller.signal,
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      headers: {
        Accept: options.asset ? "image/png, image/jpeg" : "application/json",
        ...(options.readKey
          ? { Authorization: `Bearer ${options.readKey}` }
          : {}),
      },
    });
    if (!response.ok) {
      const message = response.status === 404
        ? options.readKey
          ? "This shared list is not available. Ask its owner for a current link."
          : "This profile is not available."
        : response.status === 429
        ? "The community is busy. Wait a moment, then try again."
        : "The community could not load this page. Try again.";
      throw new PublicApiError(message, response.status);
    }
    if (options.asset) {
      if (
        !/^image\/(png|jpeg)$/.test(
          response.headers.get("Content-Type") || "",
        ) || Number(response.headers.get("Content-Length")) > 5 * 1024 * 1024
      ) invalidResponse();
      const blob = await response.blob();
      if (!blob.size || blob.size > 5 * 1024 * 1024) invalidResponse();
      return blob;
    }
    return await response.json();
  } catch (error: unknown) {
    if (signal.aborted) throw error;
    if (error instanceof PublicApiError) throw error;
    if (timedOut) {
      throw new PublicApiError(
        "The community took too long to respond. Try again.",
      );
    }
    if (error instanceof SyntaxError) return invalidResponse();
    throw new PublicApiError(
      "Could not reach the community. Check your connection and try again.",
    );
  } finally {
    globalThis.clearTimeout(timer);
    signal.removeEventListener("abort", handleAbort);
  }
}

export async function listProfiles(
  q: string,
  pageNumber: number,
  signal: AbortSignal,
): Promise<Page<ProfileSummary>> {
  const params = new URLSearchParams({
    q,
    page: String(pageNumber),
    pageSize: "12",
  });
  return page(
    await get(`/api/public/profiles?${params}`, signal),
    "profiles",
    summary,
  );
}

export async function getProfile(
  handle: string,
  signal: AbortSignal,
): Promise<PublicProfile> {
  const value = await get(
    `/api/public/profiles/${encodeURIComponent(handle)}`,
    signal,
  );
  const row = object(value);
  return {
    ...summary(value),
    shareStatus: boolean(row.shareStatus),
    shareRating: boolean(row.shareRating),
    shareFavorites: boolean(row.shareFavorites),
  };
}

export async function listEntries(
  handle: string,
  filters: CollectionFilters,
  signal: AbortSignal,
): Promise<Page<PublicEntry>> {
  const params = new URLSearchParams({
    q: filters.q,
    page: String(filters.page),
    pageSize: "24",
  });
  if (filters.type) params.set("type", filters.type);
  if (filters.status) params.set("status", filters.status);
  if (filters.favorites) params.set("favorites", "true");
  const value = await get(
    `/api/public/profiles/${encodeURIComponent(handle)}/entries?${params}`,
    signal,
  );
  return page(
    value,
    "entries",
    (row) => entry(row, (src) => publicAssetUrl(src, handle)),
  );
}

export function sharedListAssetUrl(value: string, slug: string): string {
  if (!value) return "";
  try {
    const url = new URL(value, globalThis.location.origin);
    const prefix = `/api/public/lists/${slug}/assets/`;
    if (
      url.origin !== globalThis.location.origin || url.username ||
      url.password || url.search || url.hash ||
      !url.pathname.startsWith(prefix) ||
      !/^[a-f0-9]{64}$/.test(url.pathname.slice(prefix.length))
    ) return "";
    return url.pathname;
  } catch {
    return "";
  }
}

export async function getSharedList(
  slug: string,
  readKey: string,
  q: string,
  pageNumber: number,
  signal: AbortSignal,
): Promise<SharedList> {
  if (!/^[a-f0-9]{64}$/.test(slug) || !/^[a-f0-9]{64}$/.test(readKey)) {
    invalidResponse();
  }
  const params = new URLSearchParams({
    q,
    page: String(pageNumber),
    pageSize: "24",
  });
  const value = await get(`/api/public/lists/${slug}?${params}`, signal, {
    readKey,
  });
  const row = object(value);
  const shareStatus = boolean(row.shareStatus);
  const shareRating = boolean(row.shareRating);
  const entries = page(value, "entries", (value) => {
    const parsed = entry(value, (src) => sharedListAssetUrl(src, slug));
    return {
      key: parsed.key,
      title: parsed.title,
      type: parsed.type,
      coverUrl: parsed.coverUrl,
      favorite: false,
      ...(shareStatus && parsed.status ? { status: parsed.status } : {}),
      ...(shareRating && parsed.rating ? { rating: parsed.rating } : {}),
    };
  });
  const publishedAt = text(row.publishedAt);
  if (
    !Number.isFinite(Date.parse(publishedAt)) ||
    new Set(entries.items.map((entry) => entry.key)).size !==
      entries.items.length
  ) invalidResponse();
  return {
    ...entries,
    name: text(row.name),
    description: text(row.description),
    shareStatus,
    shareRating,
    publishedAt,
    entryCount: count(row.entryCount),
  };
}

export async function getSharedListAsset(
  src: string,
  slug: string,
  readKey: string,
  signal: AbortSignal,
): Promise<Blob> {
  const path = sharedListAssetUrl(src, slug);
  if (!path || !/^[a-f0-9]{64}$/.test(readKey)) invalidResponse();
  const value = await get(path, signal, { readKey, asset: true });
  if (!(value instanceof Blob)) invalidResponse();
  return value;
}
