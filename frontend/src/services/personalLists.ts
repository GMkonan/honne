import type { PersonalList, PersonalListInput } from "../personalListsModel.ts";

function validID(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function validList(value: unknown): value is PersonalList {
  return !!value && typeof value === "object" && "id" in value &&
    validID(value.id) && "name" in value && typeof value.name === "string" &&
    value.name.trim().length > 0 && "description" in value &&
    typeof value.description === "string" && "mediaIds" in value &&
    Array.isArray(value.mediaIds) && value.mediaIds.every(validID) &&
    new Set(value.mediaIds).size === value.mediaIds.length;
}

async function listRequest(
  path: string,
  method: string,
  signal: AbortSignal,
  input?: PersonalListInput,
): Promise<unknown> {
  const response = await fetch(`/api/lists${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: input ? JSON.stringify(input) : undefined,
    signal,
  });
  const body: unknown = response.status === 204
    ? null
    : await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      body && typeof body === "object" && "error" in body &&
        typeof body.error === "string"
        ? body.error
        : "Could not load or save your lists. Please try again.",
    );
  }
  return body;
}

export async function loadPersonalLists(
  signal: AbortSignal,
): Promise<PersonalList[]> {
  const body = await listRequest("", "GET", signal);
  if (
    !Array.isArray(body) || !body.every(validList) ||
    new Set(body.map((list) => list.id)).size !== body.length
  ) throw new Error("The lists response was invalid. Please try again.");
  return body;
}

export async function savePersonalList(
  id: number | null,
  input: PersonalListInput,
  signal: AbortSignal,
): Promise<PersonalList> {
  const body = await listRequest(
    id === null ? "" : `/${id}`,
    id === null ? "POST" : "PUT",
    signal,
    {
      name: input.name,
      description: input.description,
      mediaIds: input.mediaIds,
    },
  );
  if (!validList(body) || (id !== null && body.id !== id)) {
    throw new Error("The saved list response was invalid. Please try again.");
  }
  return body;
}

export async function deletePersonalList(
  id: number,
  signal: AbortSignal,
): Promise<void> {
  await listRequest(`/${id}`, "DELETE", signal);
}
