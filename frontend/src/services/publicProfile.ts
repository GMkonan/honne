import type {
  PublicProfileConfiguration,
  PublicProfileEntry,
  PublicProfilePreview,
  PublicProfileState,
  PublicProfileStatus,
} from "../publicProfileModel.ts";

const endpoint = "/api/public-profile";

export class PublicProfileError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code = "") {
    super(message);
    this.name = "PublicProfileError";
    this.status = status;
    this.code = code;
  }
}

function invalidResponse(): never {
  throw new Error(
    "The public profile response was invalid. Refresh and try again.",
  );
}

function configurationFrom(value: unknown): PublicProfileConfiguration {
  if (
    !value || typeof value !== "object" ||
    !("handle" in value) || typeof value.handle !== "string" ||
    !("displayName" in value) || typeof value.displayName !== "string" ||
    !("bio" in value) || typeof value.bio !== "string" ||
    !("scope" in value) ||
    (value.scope !== "all" && value.scope !== "selected") ||
    !("selectedMediaIds" in value) || !Array.isArray(value.selectedMediaIds) ||
    !value.selectedMediaIds.every((id: unknown) =>
      typeof id === "number" && Number.isSafeInteger(id) && id > 0
    ) ||
    !("shareStatus" in value) || typeof value.shareStatus !== "boolean" ||
    !("shareRating" in value) || typeof value.shareRating !== "boolean" ||
    !("shareFavorites" in value) || typeof value.shareFavorites !== "boolean"
  ) return invalidResponse();
  return {
    handle: value.handle,
    displayName: value.displayName,
    bio: value.bio,
    scope: value.scope,
    selectedMediaIds: value.selectedMediaIds,
    shareStatus: value.shareStatus,
    shareRating: value.shareRating,
    shareFavorites: value.shareFavorites,
  };
}

function isState(value: unknown): value is PublicProfileState {
  return value === "disabled" || value === "pending" ||
    value === "publishing" ||
    value === "published" || value === "failed" || value === "removing" ||
    value === "removed" || value === "paused" || value === "blocked";
}

function statusFrom(value: unknown): PublicProfileStatus {
  if (
    !value || typeof value !== "object" ||
    !("available" in value) || typeof value.available !== "boolean" ||
    !("hubUrl" in value) || typeof value.hubUrl !== "string" ||
    !("state" in value) || !isState(value.state) ||
    !("handleLocked" in value) || typeof value.handleLocked !== "boolean" ||
    !("pendingAction" in value) ||
    (value.pendingAction !== "" && value.pendingAction !== "create" &&
      value.pendingAction !== "recover" && value.pendingAction !== "delete" &&
      value.pendingAction !== "snapshot") ||
    !("configuration" in value) ||
    !("publicUrl" in value) || typeof value.publicUrl !== "string" ||
    !("lastPublishedAt" in value) ||
    typeof value.lastPublishedAt !== "string" ||
    !("lastError" in value) || typeof value.lastError !== "string" ||
    !("recoveryAvailable" in value) ||
    typeof value.recoveryAvailable !== "boolean" ||
    !("avatarUrl" in value) || typeof value.avatarUrl !== "string"
  ) return invalidResponse();
  return {
    available: value.available,
    hubUrl: value.hubUrl,
    state: value.state,
    handleLocked: value.handleLocked,
    pendingAction: value.pendingAction,
    configuration: configurationFrom(value.configuration),
    publicUrl: value.publicUrl,
    lastPublishedAt: value.lastPublishedAt,
    lastError: value.lastError,
    recoveryAvailable: value.recoveryAvailable,
    avatarUrl: value.avatarUrl,
  };
}

function entryFrom(value: unknown): PublicProfileEntry {
  if (
    !value || typeof value !== "object" ||
    !("key" in value) || typeof value.key !== "string" ||
    !("title" in value) || typeof value.title !== "string" ||
    !("coverUrl" in value) || typeof value.coverUrl !== "string" ||
    !("favorite" in value) || typeof value.favorite !== "boolean" ||
    !("type" in value) ||
    (value.type !== "anime" && value.type !== "series" &&
      value.type !== "movie" && value.type !== "book" &&
      value.type !== "manga" && value.type !== "light_novel" &&
      value.type !== "game")
  ) return invalidResponse();
  const status = "status" in value ? value.status : undefined;
  const rating = "rating" in value ? value.rating : undefined;
  if (
    (status !== undefined && status !== "planned" &&
      status !== "in_progress" && status !== "completed" &&
      status !== "paused" && status !== "dropped") ||
    (rating !== undefined &&
      (typeof rating !== "number" || !Number.isInteger(rating) ||
        rating < 1 || rating > 10))
  ) return invalidResponse();
  return {
    key: value.key,
    title: value.title,
    type: value.type,
    coverUrl: value.coverUrl,
    favorite: value.favorite,
    ...(status !== undefined ? { status } : {}),
    ...(rating !== undefined ? { rating } : {}),
  };
}

function previewFrom(value: unknown): PublicProfilePreview {
  if (
    !value || typeof value !== "object" ||
    !("previewToken" in value) || typeof value.previewToken !== "string" ||
    !value.previewToken || !("entries" in value) ||
    !Array.isArray(value.entries) ||
    !("configuration" in value) ||
    !("entryCount" in value) || typeof value.entryCount !== "number" ||
    !Number.isSafeInteger(value.entryCount) || value.entryCount < 0 ||
    !("favoriteCount" in value) || typeof value.favoriteCount !== "number" ||
    !Number.isSafeInteger(value.favoriteCount) || value.favoriteCount < 0 ||
    !("avatarUrl" in value) || typeof value.avatarUrl !== "string"
  ) return invalidResponse();
  return {
    previewToken: value.previewToken,
    configuration: configurationFrom(value.configuration),
    entries: value.entries.map(entryFrom),
    entryCount: value.entryCount,
    favoriteCount: value.favoriteCount,
    avatarUrl: value.avatarUrl,
  };
}

async function request(
  path: string,
  signal: AbortSignal,
  method = "GET",
  body?: BodyInit,
  contentType?: string,
): Promise<Response> {
  const headers = new Headers();
  if (method !== "GET") headers.set("X-Honne-Public-Profile", "1");
  if (contentType) headers.set("Content-Type", contentType);
  let response: Response;
  try {
    response = await fetch(`${endpoint}${path}`, {
      method,
      headers,
      body,
      signal,
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch (caught: unknown) {
    if (signal.aborted) throw caught;
    throw new Error(
      "Could not reach this Honne installation. Check the connection and try again; your Library is unchanged.",
    );
  }
  if (!response.ok) {
    const error: unknown = await response.json().catch(() => null);
    throw new PublicProfileError(
      error && typeof error === "object" && "error" in error &&
        typeof error.error === "string" && error.error
        ? error.error
        : "Could not complete the public profile request. Refresh its status and try again.",
      response.status,
      error && typeof error === "object" && "code" in error &&
        typeof error.code === "string"
        ? error.code
        : "",
    );
  }
  return response;
}

async function jsonRequest(
  path: string,
  signal: AbortSignal,
  method = "GET",
  body?: unknown,
): Promise<unknown> {
  const response = await request(
    path,
    signal,
    method,
    body === undefined ? undefined : JSON.stringify(body),
    method !== "GET" ? "application/json" : undefined,
  );
  return response.json().catch(invalidResponse);
}

function configurationBody(configuration: PublicProfileConfiguration) {
  return {
    handle: configuration.handle,
    displayName: configuration.displayName,
    bio: configuration.bio,
    scope: configuration.scope,
    selectedMediaIds: configuration.scope === "selected"
      ? configuration.selectedMediaIds
      : [],
    shareStatus: configuration.shareStatus,
    shareRating: configuration.shareRating,
    shareFavorites: configuration.shareFavorites,
  };
}

export async function loadPublicProfile(
  signal: AbortSignal,
): Promise<PublicProfileStatus> {
  return statusFrom(await jsonRequest("", signal));
}

export async function previewPublicProfile(
  configuration: PublicProfileConfiguration,
  signal: AbortSignal,
): Promise<PublicProfilePreview> {
  return previewFrom(
    await jsonRequest(
      "/preview",
      signal,
      "POST",
      configurationBody(configuration),
    ),
  );
}

export async function activatePublicProfile(
  previewToken: string,
  inviteCode: string,
  signal: AbortSignal,
): Promise<PublicProfileStatus> {
  return statusFrom(
    await jsonRequest("/activate", signal, "POST", {
      previewToken,
      inviteCode,
    }),
  );
}

export async function updatePublicProfile(
  previewToken: string,
  signal: AbortSignal,
): Promise<PublicProfileStatus> {
  return statusFrom(await jsonRequest("", signal, "PUT", { previewToken }));
}

export async function retryPublicProfile(
  inviteCode: string,
  signal: AbortSignal,
): Promise<PublicProfileStatus> {
  return statusFrom(
    await jsonRequest(
      "/retry",
      signal,
      "POST",
      inviteCode ? { inviteCode } : {},
    ),
  );
}

export async function recoverPublicProfile(
  previewToken: string,
  recoveryKey: string,
  signal: AbortSignal,
): Promise<PublicProfileStatus> {
  return statusFrom(
    await jsonRequest("/recover", signal, "POST", {
      previewToken,
      recoveryKey,
    }),
  );
}

export async function removePublicProfile(
  signal: AbortSignal,
): Promise<PublicProfileStatus> {
  return statusFrom(await jsonRequest("", signal, "DELETE"));
}

export async function uploadPublicAvatar(
  file: File,
  signal: AbortSignal,
): Promise<PublicProfileStatus> {
  await request("/avatar", signal, "PUT", file, file.type);
  return loadPublicProfile(signal);
}

export async function deletePublicAvatar(
  signal: AbortSignal,
): Promise<PublicProfileStatus> {
  await request("/avatar", signal, "DELETE");
  return loadPublicProfile(signal);
}

export async function downloadPublicRecoveryKey(
  signal: AbortSignal,
): Promise<Blob> {
  const response = await request(
    "/recovery-key",
    signal,
    "POST",
    "{}",
    "application/json",
  );
  return response.blob();
}
