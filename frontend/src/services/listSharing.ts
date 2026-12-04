import type {
  TrackingMediaStatus,
  TrackingMediaType,
} from "../mediaTracking.ts";

export interface ListSharePolicy {
  shareStatus: boolean;
  shareRating: boolean;
}

export interface ListShareStatus {
  listId: number;
  policy: ListSharePolicy;
  active: boolean;
  state: string;
  pendingAction: string;
  publicUrl: string;
  lastPublishedAt: string;
  lastError: string;
}

export interface ListSharingStatus {
  available: boolean;
  hubUrl: string;
  state: string;
  pendingAction: string;
  publisherId: number;
  lastError: string;
  recoveryAvailable: boolean;
  shares: ListShareStatus[];
}

export interface ListSharingPreview {
  previewToken: string;
  name: string;
  description: string;
  policy: ListSharePolicy;
  entries: {
    key: string;
    title: string;
    type: TrackingMediaType;
    coverUrl: string;
    status?: TrackingMediaStatus;
    rating?: number;
  }[];
}

function invalid(): never {
  throw new Error("The list-sharing response was invalid. Please try again.");
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  if (typeof value !== "string") invalid();
  return value;
}

function boolean(value: unknown): boolean {
  if (typeof value !== "boolean") invalid();
  return value;
}

function integer(value: unknown, minimum = 0): number {
  if (
    typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum
  ) invalid();
  return value;
}

function choice(value: unknown, choices: readonly string[]): string {
  const result = text(value);
  if (!choices.includes(result)) invalid();
  return result;
}

function policy(value: unknown): ListSharePolicy {
  const row = object(value);
  return {
    shareStatus: boolean(row.shareStatus),
    shareRating: boolean(row.shareRating),
  };
}

export function confirmedListLink(raw: string, hub: string): string {
  try {
    const url = new URL(raw);
    const origin = new URL(hub);
    if (
      (url.protocol !== "https:" && url.protocol !== "http:") || url.username ||
      url.password || url.origin !== origin.origin || url.search ||
      !/^\/l\/[a-f0-9]{64}$/.test(url.pathname) ||
      !/^#[a-f0-9]{64}$/.test(url.hash)
    ) return "";
    return url.href;
  } catch {
    return "";
  }
}

function status(value: unknown): ListSharingStatus {
  const row = object(value);
  const hubUrl = text(row.hubUrl);
  if (!Array.isArray(row.shares)) invalid();
  const shares = row.shares.map((value): ListShareStatus => {
    const item = object(value);
    const publicUrl = text(item.publicUrl);
    if (publicUrl && !confirmedListLink(publicUrl, hubUrl)) invalid();
    return {
      listId: integer(item.listId, 1),
      policy: policy(item.policy),
      active: boolean(item.active),
      state: choice(item.state, [
        "disabled",
        "pending",
        "published",
        "failed",
        "paused",
        "removing",
        "removed",
        "blocked",
      ]),
      pendingAction: choice(item.pendingAction, [
        "",
        "publish",
        "rotate",
        "remove",
      ]),
      publicUrl,
      lastPublishedAt: text(item.lastPublishedAt),
      lastError: text(item.lastError),
    };
  });
  if (new Set(shares.map((share) => share.listId)).size !== shares.length) {
    invalid();
  }
  return {
    available: boolean(row.available),
    hubUrl,
    state: choice(row.state, [
      "disabled",
      "pending",
      "ready",
      "failed",
      "paused",
      "blocked",
    ]),
    pendingAction: choice(row.pendingAction, ["", "register", "recover"]),
    publisherId: integer(row.publisherId),
    lastError: text(row.lastError),
    recoveryAvailable: boolean(row.recoveryAvailable),
    shares,
  };
}

async function request(
  path: string,
  method: string,
  signal: AbortSignal,
  input?: unknown,
): Promise<unknown> {
  const response = await fetch(`/api${path}`, {
    method,
    signal,
    cache: "no-store",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      "X-Honne-List-Sharing": "1",
    },
    body: input === undefined ? undefined : JSON.stringify(input),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      body && typeof body === "object" && "error" in body &&
        typeof body.error === "string"
        ? body.error
        : "Could not complete list sharing. Please try again.",
    );
  }
  return body;
}

export async function loadListSharing(
  signal: AbortSignal,
): Promise<ListSharingStatus> {
  return status(await request("/list-sharing", "GET", signal));
}

export async function previewListSharing(
  id: number,
  input: ListSharePolicy,
  signal: AbortSignal,
): Promise<ListSharingPreview> {
  const row = object(
    await request(`/lists/${id}/sharing/preview`, "POST", signal, {
      shareStatus: input.shareStatus,
      shareRating: input.shareRating,
    }),
  );
  if (!Array.isArray(row.entries)) invalid();
  const resultPolicy = policy(row.policy);
  if (
    resultPolicy.shareStatus !== input.shareStatus ||
    resultPolicy.shareRating !== input.shareRating
  ) invalid();
  const entries = row.entries.map(
    (value): ListSharingPreview["entries"][number] => {
      const entry = object(value);
      const type = entry.type;
      if (
        type !== "anime" && type !== "series" && type !== "movie" &&
        type !== "book" && type !== "manga" && type !== "light_novel" &&
        type !== "game"
      ) invalid();
      const result: ListSharingPreview["entries"][number] = {
        key: text(entry.key),
        title: text(entry.title),
        type,
        coverUrl: text(entry.coverUrl),
      };
      if (entry.status !== undefined) {
        const state = entry.status;
        if (
          !input.shareStatus ||
          (state !== "planned" && state !== "in_progress" &&
            state !== "completed" && state !== "paused" && state !== "dropped")
        ) invalid();
        result.status = state;
      }
      if (entry.rating !== undefined) {
        const rating = integer(entry.rating, 1);
        if (!input.shareRating || rating > 10) invalid();
        result.rating = rating;
      }
      return result;
    },
  );
  return {
    previewToken: text(row.previewToken),
    name: text(row.name),
    description: text(row.description),
    policy: resultPolicy,
    entries,
  };
}

export async function activateListSharing(
  id: number,
  previewToken: string,
  inviteCode: string,
  renewLink: boolean,
  signal: AbortSignal,
): Promise<ListSharingStatus> {
  return status(
    await request(`/lists/${id}/sharing`, "POST", signal, {
      previewToken,
      inviteCode,
      renewLink,
    }),
  );
}

export async function retryListSharing(
  id: number,
  signal: AbortSignal,
): Promise<ListSharingStatus> {
  return status(await request(`/lists/${id}/sharing/retry`, "POST", signal));
}

export async function removeListSharing(
  id: number,
  signal: AbortSignal,
): Promise<ListSharingStatus> {
  return status(await request(`/lists/${id}/sharing`, "DELETE", signal));
}

export async function recoverListSharing(
  publisherId: number,
  recoveryKey: string,
  signal: AbortSignal,
): Promise<ListSharingStatus> {
  return status(
    await request("/list-sharing/recover", "POST", signal, {
      publisherId,
      recoveryKey,
    }),
  );
}

export async function downloadListSharingRecovery(
  signal: AbortSignal,
): Promise<void> {
  const row = object(
    await request("/list-sharing/recovery-key", "POST", signal),
  );
  if (
    row.format !== "honne-list-sharing-recovery-v1" ||
    !/^[a-f0-9]{64}$/.test(text(row.recoveryKey))
  ) invalid();
  const blob = new Blob([
    JSON.stringify(
      {
        format: row.format,
        origin: text(row.origin),
        publisherId: integer(row.publisherId, 1),
        recoveryKey: row.recoveryKey,
      },
      null,
      2,
    ),
  ], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "honne-list-sharing-recovery.json";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  globalThis.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
