import { describe, expect, it, vi } from "vitest";
import type {
  PublicProfileConfiguration,
  PublicProfileStatus,
} from "../publicProfileModel.ts";
import { createFetchRouter } from "../test/fetch-router.ts";
import {
  activatePublicProfile,
  loadPublicProfile,
  previewPublicProfile,
} from "./publicProfile.ts";

const configuration: PublicProfileConfiguration = {
  handle: "reader",
  displayName: "Public Reader",
  bio: "",
  scope: "selected",
  selectedMediaIds: [12],
  shareStatus: false,
  shareRating: false,
  shareFavorites: false,
};
const status: PublicProfileStatus = {
  available: true,
  hubUrl: "https://community.example",
  state: "pending",
  handleLocked: true,
  pendingAction: "",
  configuration,
  publicUrl: "",
  lastPublishedAt: "",
  lastError: "",
  recoveryAvailable: true,
  avatarUrl: "",
};

const preview = {
  previewToken: "owner-preview-receipt",
  configuration,
  entries: [],
  entryCount: 0,
  favoriteCount: 0,
  avatarUrl: "",
};

describe("Public profile API", () => {
  it("keeps actionable JSON errors and rejects malformed successful responses", async () => {
    const router = createFetchRouter();
    vi.stubGlobal("fetch", router.fetch);
    router.json("POST", "/api/public-profile/activate", {
      error: "Invite expired. Ask the operator for another invite.",
      code: "invite_expired",
    }, 403);
    await expect(
      activatePublicProfile("receipt", "expired", new AbortController().signal),
    ).rejects.toMatchObject({
      message: "Invite expired. Ask the operator for another invite.",
      code: "invite_expired",
      status: 403,
    });
    for (
      const body of [null, {}, { ...status, state: "invented" }, {
        ...status,
        configuration: { ...configuration, selectedMediaIds: ["12"] },
      }]
    ) {
      router.json("GET", "/api/public-profile", body);
      await expect(loadPublicProfile(new AbortController().signal)).rejects
        .toThrow("response was invalid");
    }
  });

  it("does not retain unknown private fields in normal responses or send them in preview payloads", async () => {
    const router = createFetchRouter();
    router.json("GET", "/api/public-profile", {
      ...status,
      privateNotes: "private sentinel",
      configuration: { ...configuration, privateName: "private sentinel" },
    });
    router.json(
      "POST",
      "/api/public-profile/preview",
      async (request: Request) => {
        expect(await request.json()).not.toHaveProperty("privateName");
        return Response.json(preview);
      },
    );
    vi.stubGlobal("fetch", router.fetch);
    const loaded = await loadPublicProfile(new AbortController().signal);
    expect(loaded).not.toHaveProperty("privateNotes");
    expect(loaded.configuration).not.toHaveProperty("privateName");
    await previewPublicProfile(
      loaded.configuration,
      new AbortController().signal,
    );
  });
});
