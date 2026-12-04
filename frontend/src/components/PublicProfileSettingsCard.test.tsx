import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  PublicProfileConfiguration,
  PublicProfileLibraryItem,
  PublicProfileStatus,
} from "../publicProfileModel.ts";
import { createFetchRouter } from "../test/fetch-router.ts";
import { PublicProfileSettingsCard } from "./PublicProfileSettingsCard.tsx";

const emptyConfiguration: PublicProfileConfiguration = {
  handle: "",
  displayName: "",
  bio: "",
  scope: "selected",
  selectedMediaIds: [],
  shareStatus: false,
  shareRating: false,
  shareFavorites: false,
};
const configured: PublicProfileConfiguration = {
  ...emptyConfiguration,
  handle: "reader",
  displayName: "Public Reader",
  selectedMediaIds: [1],
};
const initialStatus: PublicProfileStatus = {
  available: true,
  hubUrl: "http://internal-hub:8080",
  state: "disabled",
  handleLocked: false,
  pendingAction: "",
  configuration: emptyConfiguration,
  publicUrl: "",
  lastPublishedAt: "",
  lastError: "",
  recoveryAvailable: false,
  avatarUrl: "",
};
const media: PublicProfileLibraryItem[] = [
  { id: 1, title: "Visible Book", type: "book", coverUrl: "" },
  { id: 2, title: "Private Game", type: "game", coverUrl: "" },
];
const preview = {
  previewToken: "backend-review-receipt",
  configuration: configured,
  entries: [{
    key: "opaque-key",
    title: "Visible Book",
    type: "book",
    coverUrl: "",
    favorite: false,
  }],
  entryCount: 1,
  favoriteCount: 0,
  avatarUrl: "",
};

afterEach(() => vi.restoreAllMocks());

async function fillIdentity() {
  const user = userEvent.setup();
  await user.type(
    await screen.findByRole("textbox", { name: /Public handle/ }),
    "reader",
  );
  await user.type(
    screen.getByRole("textbox", { name: "Public display name" }),
    "Public Reader",
  );
  await user.click(screen.getByRole("checkbox", { name: /Visible Book/ }));
}

describe("Owner public profile settings", () => {
  it("starts private, searches explicit selections, reviews real data, and waits for confirmed publication", async () => {
    const router = createFetchRouter();
    let current = initialStatus;
    let finish: ((response: Response) => void) | undefined;
    router.json("GET", "/api/public-profile", () => Response.json(current));
    router.json(
      "POST",
      "/api/public-profile/preview",
      async (request: Request) => {
        expect(await request.json()).toEqual(configured);
        return Response.json(preview);
      },
    );
    router.json(
      "POST",
      "/api/public-profile/activate",
      async (request: Request) => {
        expect(await request.json()).toEqual({
          previewToken: preview.previewToken,
          inviteCode: "operator-invite",
        });
        return new Promise<Response>((resolve) => finish = resolve);
      },
    );
    vi.stubGlobal("fetch", router.fetch);
    const user = userEvent.setup();
    render(<PublicProfileSettingsCard media={media} />);
    const name = await screen.findByRole("textbox", {
      name: "Public display name",
    });
    expect(name).toHaveProperty("value", "");
    for (const label of ["Share status", "Share ratings", "Share favorites"]) {
      expect(screen.getByRole("checkbox", { name: label })).toHaveProperty(
        "checked",
        false,
      );
    }
    expect(screen.getByRole("radio", { name: /Selected titles only/ }))
      .toHaveProperty("checked", true);
    const search = screen.getByRole("searchbox", {
      name: "Search Library titles to share",
    });
    await user.type(search, "visible");
    expect(screen.queryByRole("checkbox", { name: /Private Game/ })).toBeNull();
    await fillIdentity();
    await user.click(
      screen.getByRole("button", { name: "Review public preview" }),
    );
    const heading = await screen.findByRole("heading", {
      name: "Review before activation",
    });
    expect(document.activeElement).toBe(heading);
    expect(screen.getByRole("list", { name: "Public titles" }).textContent).not
      .toContain("Private Game");
    expect(screen.queryByRole("link", { name: /Open public profile/ }))
      .toBeNull();
    await user.type(screen.getByLabelText("Invite code"), "operator-invite");
    await user.click(
      screen.getByRole("checkbox", { name: /^I approve this public identity/ }),
    );
    await user.click(
      screen.getByRole("button", { name: "Activate public profile" }),
    );
    await waitFor(() => expect(finish).toBeDefined());
    expect(screen.queryByText("Published", { exact: true })).toBeNull();
    current = {
      ...initialStatus,
      configuration: configured,
      state: "pending",
      pendingAction: "create",
      handleLocked: true,
      recoveryAvailable: true,
    };
    await act(() =>
      Promise.resolve(finish?.(Response.json(current, { status: 202 })))
    );
    expect(await screen.findByText("Publication queued", { exact: true }))
      .toBeTruthy();
    expect(screen.queryByText("Published", { exact: true })).toBeNull();
    expect(screen.getByRole("button", { name: "Download recovery key" }))
      .toHaveProperty("disabled", true);
    expect(screen.getByRole("textbox", { name: /Public handle/ }))
      .toHaveProperty("readOnly", true);
  });

  it("allows a new reviewed handle only after the backend confirms a rejected creation is unbound", async () => {
    const router = createFetchRouter();
    let current: PublicProfileStatus = {
      ...initialStatus,
      configuration: configured,
      state: "failed",
      handleLocked: false,
      recoveryAvailable: true,
      lastError: "Handle unavailable. Choose another handle.",
    };
    const replacement = { ...configured, handle: "another-reader" };
    router.json("GET", "/api/public-profile", () => Response.json(current));
    router.json(
      "POST",
      "/api/public-profile/preview",
      async (request: Request) => {
        expect(await request.json()).toEqual(replacement);
        return Response.json({ ...preview, configuration: replacement });
      },
    );
    router.json(
      "POST",
      "/api/public-profile/activate",
      async (request: Request) => {
        expect(await request.json()).toEqual({
          previewToken: preview.previewToken,
          inviteCode: "valid-invite",
        });
        current = {
          ...current,
          configuration: replacement,
          state: "pending",
          handleLocked: true,
        };
        return Response.json(current, { status: 202 });
      },
    );
    vi.stubGlobal("fetch", router.fetch);
    const user = userEvent.setup();
    render(<PublicProfileSettingsCard media={media} />);
    const handle = await screen.findByRole("textbox", {
      name: /Public handle/,
    });
    expect(handle).toHaveProperty("readOnly", false);
    await user.clear(handle);
    await user.type(handle, replacement.handle);
    await user.click(
      screen.getByRole("button", { name: "Review public preview" }),
    );
    await screen.findByRole("heading", { name: "Review before activation" });
    await user.type(screen.getByLabelText("Invite code"), "valid-invite");
    await user.click(
      screen.getByRole("checkbox", { name: /^I approve this public identity/ }),
    );
    await user.click(
      screen.getByRole("button", { name: "Activate public profile" }),
    );
    await screen.findByText("Publication queued", { exact: true });
    expect(handle).toHaveProperty("readOnly", true);
    expect(handle).toHaveProperty("value", replacement.handle);
  });

  it("invalidates consent when settings change and requires a fresh backend preview", async () => {
    const router = createFetchRouter();
    router.json("GET", "/api/public-profile", {
      ...initialStatus,
      configuration: configured,
    });
    router.json("POST", "/api/public-profile/preview", preview);
    vi.stubGlobal("fetch", router.fetch);
    const user = userEvent.setup();
    render(<PublicProfileSettingsCard media={media} />);
    await screen.findByRole("textbox", { name: "Public display name" });
    await user.click(
      screen.getByRole("button", { name: "Review public preview" }),
    );
    await screen.findByRole("heading", { name: "Review before activation" });
    await user.click(
      screen.getByRole("checkbox", { name: /^I approve this public identity/ }),
    );
    await user.click(screen.getByRole("checkbox", { name: "Share ratings" }));
    expect(screen.queryByRole("button", { name: "Activate public profile" }))
      .toBeNull();
    expect(screen.queryByRole("heading", { name: "Review before activation" }))
      .toBeNull();
    expect(screen.getByRole("checkbox", { name: "Share ratings" }))
      .toHaveProperty("checked", true);
    expect(
      router.fetch.mock.calls.filter(([url]) =>
        url === "/api/public-profile/activate"
      ),
    ).toHaveLength(0);
  });

  it("keeps disabled integrations optional and retries a status outage", async () => {
    const router = createFetchRouter();
    router.json("GET", "/api/public-profile", {
      ...initialStatus,
      available: false,
    });
    vi.stubGlobal("fetch", router.fetch);
    const mounted = render(<PublicProfileSettingsCard media={media} />);
    expect(
      await screen.findByText(
        /Community sharing is optional and is not configured/,
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Public display name" }))
      .toBeNull();
    mounted.unmount();
    router.json("GET", "/api/public-profile", {
      error: "Public settings unavailable",
    }, 503);
    render(<PublicProfileSettingsCard media={media} />);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Public settings unavailable",
    );
    router.json("GET", "/api/public-profile", {
      ...initialStatus,
      configuration: configured,
    });
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: "Refresh public profile status" }),
    );
    expect(await screen.findByRole("textbox", { name: "Public display name" }))
      .toHaveProperty("value", "Public Reader");
  });

  it.each(["paused", "blocked"] as const)(
    "keeps a recovery key uncontrolled after rejected recovery and requires reviewed consent (%s)",
    async (state) => {
      const router = createFetchRouter();
      let current: PublicProfileStatus = {
        ...initialStatus,
        state,
        configuration: configured,
      };
      router.json("GET", "/api/public-profile", () => Response.json(current));
      router.json("POST", "/api/public-profile/preview", preview);
      router.json("POST", "/api/public-profile/recover", {
        error: "Recovery key rejected",
      }, 403);
      vi.stubGlobal("fetch", router.fetch);
      const user = userEvent.setup();
      render(<PublicProfileSettingsCard media={media} />);
      const secret = await screen.findByLabelText("Recovery key");
      await user.type(secret, "private-recovery-key");
      await user.click(
        screen.getByRole("button", { name: "Review public preview" }),
      );
      await screen.findByRole("heading", { name: "Review before recovery" });
      await user.click(
        screen.getByRole("checkbox", {
          name: /^I approve this public identity/,
        }),
      );
      await user.click(
        screen.getByRole("button", { name: "Confirm recovery and publish" }),
      );
      expect((await screen.findByRole("alert")).textContent).toBe(
        "Recovery key rejected",
      );
      expect(secret).toHaveProperty("value", "private-recovery-key");
      expect(document.body.textContent).not.toContain("private-recovery-key");
      expect(globalThis.localStorage.length).toBe(0);
      router.json(
        "POST",
        "/api/public-profile/recover",
        async (request: Request) => {
          expect(await request.json()).toEqual({
            previewToken: preview.previewToken,
            recoveryKey: "private-recovery-key",
          });
          current = {
            ...current,
            state: "pending",
            handleLocked: true,
            recoveryAvailable: true,
          };
          return Response.json(current, { status: 202 });
        },
      );
      await user.click(
        screen.getByRole("button", { name: "Review public preview" }),
      );
      await screen.findByRole("heading", { name: "Review before recovery" });
      await user.click(
        screen.getByRole("checkbox", {
          name: /^I approve this public identity/,
        }),
      );
      await user.click(
        screen.getByRole("button", { name: "Confirm recovery and publish" }),
      );
      await screen.findByText("Publication queued", { exact: true });
      expect(secret).toHaveProperty("value", "");
    },
  );

  it("requires removal consent and reports pending until a matching backend confirmation", async () => {
    const router = createFetchRouter();
    let current: PublicProfileStatus = {
      ...initialStatus,
      configuration: configured,
      state: "published",
      handleLocked: true,
      recoveryAvailable: true,
      publicUrl: "https://community.example/u/reader",
      lastPublishedAt: "2026-11-13T10:00:00Z",
    };
    router.json("GET", "/api/public-profile", () => Response.json(current));
    router.json("DELETE", "/api/public-profile", () => {
      current = { ...current, state: "removing" };
      return Response.json(current, { status: 202 });
    });
    vi.stubGlobal("fetch", router.fetch);
    const user = userEvent.setup();
    render(<PublicProfileSettingsCard media={media} />);
    const remove = await screen.findByRole("button", {
      name: "Confirm profile removal",
    });
    expect(remove).toHaveProperty("disabled", true);
    await user.click(
      screen.getByRole("checkbox", {
        name: /I want to remove this public profile/,
      }),
    );
    await user.click(remove);
    await screen.findByText("Removal pending", { exact: true });
    expect(screen.queryByText("Removed", { exact: true })).toBeNull();
    expect(screen.getByRole("link", { name: /Open public profile/ }))
      .toHaveProperty("href", current.publicUrl);
    expect(
      screen.getByRole("button", { name: "Waiting for removal confirmation" }),
    ).toHaveProperty("disabled", true);
  });

  it("retries the durable failed request with a corrected invite without publishing unsaved settings", async () => {
    const router = createFetchRouter();
    let current: PublicProfileStatus = {
      ...initialStatus,
      configuration: configured,
      state: "failed",
      handleLocked: true,
      recoveryAvailable: true,
      lastError: "Invite expired",
    };
    router.json("GET", "/api/public-profile", () => Response.json(current));
    router.json(
      "POST",
      "/api/public-profile/retry",
      async (request: Request) => {
        expect(await request.json()).toEqual({
          inviteCode: "replacement-invite",
        });
        current = { ...current, state: "pending", lastError: "" };
        return Response.json(current);
      },
    );
    vi.stubGlobal("fetch", router.fetch);
    const user = userEvent.setup();
    render(<PublicProfileSettingsCard media={media} />);
    const name = await screen.findByRole("textbox", {
      name: "Public display name",
    });
    await user.clear(name);
    await user.type(name, "Unsaved name");
    await user.type(
      screen.getByLabelText("Corrected invite code (if needed)"),
      "replacement-invite",
    );
    await user.click(
      screen.getByRole("button", { name: "Retry saved request" }),
    );
    await screen.findByText("Publication queued", { exact: true });
    expect(name).toHaveProperty("value", "Unsaved name");
    expect(
      router.fetch.mock.calls.filter(([url]) =>
        url === "/api/public-profile/preview"
      ),
    ).toHaveLength(0);
  });

  it("retries uncertain ownership recovery without offering an unaccepted key or replaying the entered secret", async () => {
    const router = createFetchRouter();
    let current: PublicProfileStatus = {
      ...initialStatus,
      configuration: configured,
      state: "pending",
      handleLocked: true,
      recoveryAvailable: false,
    };
    router.json("GET", "/api/public-profile", () => Response.json(current));
    router.json(
      "POST",
      "/api/public-profile/retry",
      async (request: Request) => {
        expect(await request.json()).toEqual({});
        current = { ...current, state: "publishing" };
        return Response.json(current);
      },
    );
    vi.stubGlobal("fetch", router.fetch);
    const user = userEvent.setup();
    render(<PublicProfileSettingsCard media={media} />);
    const retry = await screen.findByRole("button", {
      name: "Retry saved request",
    });
    expect(screen.queryByLabelText("Recovery key")).toBeNull();
    expect(screen.queryByRole("button", { name: "Download recovery key" }))
      .toBeNull();
    await user.click(retry);
    await screen.findByText("Publishing", { exact: true });
    expect(
      router.fetch.mock.calls.filter(([url]) =>
        url === "/api/public-profile/recover"
      ),
    ).toHaveLength(0);
  });

  it("uploads an avatar only after the explicit public action and invalidates an existing preview", async () => {
    const router = createFetchRouter();
    let current: PublicProfileStatus = {
      ...initialStatus,
      configuration: configured,
    };
    router.json("GET", "/api/public-profile", () => Response.json(current));
    router.json("POST", "/api/public-profile/preview", preview);
    router.json(
      "PUT",
      "/api/public-profile/avatar",
      async (request: Request) => {
        expect(request.headers.get("Content-Type")).toBe("image/png");
        expect((await request.arrayBuffer()).byteLength).toBeGreaterThan(0);
        current = {
          ...current,
          avatarUrl: "/api/public-profile/avatar?v=public",
        };
        return new Response(null, { status: 204 });
      },
    );
    vi.stubGlobal("fetch", router.fetch);
    const user = userEvent.setup();
    render(<PublicProfileSettingsCard media={media} />);
    await screen.findByRole("textbox", { name: "Public display name" });
    await user.click(
      screen.getByRole("button", { name: "Review public preview" }),
    );
    await screen.findByRole("heading", { name: "Review before activation" });
    await user.upload(
      screen.getByLabelText("Choose public avatar"),
      new File(["synthetic-image"], "public.png", { type: "image/png" }),
    );
    expect(screen.queryByRole("heading", { name: "Review before activation" }))
      .toBeNull();
    expect(router.fetch.mock.calls.filter(([, init]) => init?.method === "PUT"))
      .toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Use public avatar" }));
    await screen.findByText(/Public avatar saved/);
    expect(
      router.fetch.mock.calls.filter(([url, init]) =>
        url === "/api/public-profile/avatar" && init?.method === "PUT"
      ),
    ).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Remove public avatar" }))
      .toHaveProperty("disabled", false);
    expect(screen.queryByText("Published", { exact: true })).toBeNull();
  });

  it("backs up a confirmed recovery key during a publication outage only on explicit action and revokes its object URL", async () => {
    const NativeURL = URL;
    const createObjectURL = vi.fn(() => "blob:private-recovery-download");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal(
      "URL",
      class extends NativeURL {
        static createObjectURL = createObjectURL;
        static revokeObjectURL = revokeObjectURL;
      },
    );
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    const router = createFetchRouter();
    router.json("GET", "/api/public-profile", {
      ...initialStatus,
      configuration: configured,
      state: "failed",
      pendingAction: "snapshot",
      lastError: "The hub is temporarily unavailable.",
      lastPublishedAt: "2026-11-13T10:00:00Z",
      handleLocked: true,
      recoveryAvailable: true,
    });
    router.json(
      "POST",
      "/api/public-profile/recovery-key",
      () =>
        new Response("private-recovery-sentinel", {
          headers: {
            "Content-Type": "text/plain",
            "Content-Disposition": "attachment",
          },
        }),
    );
    vi.stubGlobal("fetch", router.fetch);
    const user = userEvent.setup();
    render(<PublicProfileSettingsCard media={media} />);
    const download = await screen.findByRole("button", {
      name: "Download recovery key",
    });
    expect(
      router.fetch.mock.calls.filter(([url]) =>
        url === "/api/public-profile/recovery-key"
      ),
    ).toHaveLength(0);
    download.focus();
    await user.keyboard("{Enter}");
    await screen.findByText(/Recovery key download requested/);
    expect(click).toHaveBeenCalledTimes(1);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(revokeObjectURL).toHaveBeenCalledWith(
        "blob:private-recovery-download",
      )
    );
    expect(document.body.textContent).not.toContain(
      "private-recovery-sentinel",
    );
    expect(globalThis.localStorage.length).toBe(0);
    expect(
      screen.getByText(
        /After recovery is confirmed, download the NEW recovery key/,
      ),
    ).toBeTruthy();
  });

  it("does not overlap polling and aborts hidden and unmounted requests without accepting late data", async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, "visibilityState", "get")
      .mockReturnValue("visible");
    const router = createFetchRouter();
    let signal: AbortSignal | undefined;
    let finish: ((response: Response) => void) | undefined;
    router.json("GET", "/api/public-profile", (request: Request) => {
      signal = request.signal;
      return new Promise<Response>((resolve) => finish = resolve);
    });
    vi.stubGlobal("fetch", router.fetch);
    const mounted = render(<PublicProfileSettingsCard media={media} />);
    await act(() => vi.advanceTimersByTimeAsync(60000));
    expect(router.fetch).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue("hidden");
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(signal?.aborted).toBe(true);
    await act(() =>
      Promise.resolve(
        finish?.(Response.json({ ...initialStatus, state: "published" })),
      )
    );
    expect(screen.queryByText("Published", { exact: true })).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(60000));
    expect(router.fetch).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue("visible");
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(router.fetch).toHaveBeenCalledTimes(2);
    mounted.unmount();
    expect(signal?.aborted).toBe(true);
    await act(() => Promise.resolve(finish?.(Response.json(initialStatus))));
  });
  it("resumes a paused activation after fresh consent without asking for a consumed invite or a recovery key", async () => {
    const router = createFetchRouter();
    let current: PublicProfileStatus = {
      ...initialStatus,
      configuration: configured,
      state: "paused",
      handleLocked: true,
      pendingAction: "create",
    };
    router.json("GET", "/api/public-profile", () => Response.json(current));
    router.json("POST", "/api/public-profile/preview", preview);
    router.json("POST", "/api/public-profile/activate", () => {
      current = { ...current, state: "pending" };
      return Response.json(current, { status: 202 });
    });
    vi.stubGlobal("fetch", router.fetch);
    const user = userEvent.setup();
    render(<PublicProfileSettingsCard media={media} />);
    const handle = await screen.findByRole("textbox", {
      name: /Public handle/,
    });
    expect(handle).toHaveProperty("readOnly", true);
    expect(screen.queryByLabelText("Recovery key")).toBeNull();
    expect(screen.queryByLabelText("Invite code")).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Review public preview" }),
    );
    await screen.findByRole("heading", { name: "Review before activation" });
    await user.click(
      screen.getByRole("checkbox", { name: /^I approve this public identity/ }),
    );
    await user.click(
      screen.getByRole("button", { name: "Activate public profile" }),
    );
    await screen.findByText("Publication queued", { exact: true });
  });

  it("finishes a paused removal without enabling publication or recovery", async () => {
    const router = createFetchRouter();
    let current: PublicProfileStatus = {
      ...initialStatus,
      configuration: configured,
      state: "paused",
      handleLocked: true,
      pendingAction: "delete",
    };
    router.json("GET", "/api/public-profile", () => Response.json(current));
    router.json("DELETE", "/api/public-profile", () => {
      current = { ...current, state: "removing" };
      return Response.json(current, { status: 202 });
    });
    vi.stubGlobal("fetch", router.fetch);
    const user = userEvent.setup();
    render(<PublicProfileSettingsCard media={media} />);
    await screen.findByRole("textbox", { name: "Public display name" });
    expect(screen.getByRole("button", { name: "Review public preview" }))
      .toHaveProperty("disabled", true);
    expect(screen.queryByLabelText("Recovery key")).toBeNull();
    await user.click(
      screen.getByRole("checkbox", {
        name: /I want to remove this public profile/,
      }),
    );
    await user.click(
      screen.getByRole("button", { name: "Confirm profile removal" }),
    );
    await screen.findByText("Removal pending", { exact: true });
    expect(screen.queryByText("Removed", { exact: true })).toBeNull();
  });
  it("keeps reviewed consent across unchanged Library polls and private additions but invalidates renamed public titles", async () => {
    const router = createFetchRouter();
    router.json("GET", "/api/public-profile", {
      ...initialStatus,
      configuration: configured,
    });
    router.json("POST", "/api/public-profile/preview", preview);
    vi.stubGlobal("fetch", router.fetch);
    const user = userEvent.setup();
    const mounted = render(<PublicProfileSettingsCard media={media} />);
    await screen.findByRole("textbox", { name: "Public display name" });
    await user.click(
      screen.getByRole("button", { name: "Review public preview" }),
    );
    await screen.findByRole("heading", { name: "Review before activation" });
    await user.click(
      screen.getByRole("checkbox", { name: /^I approve this public identity/ }),
    );
    const refreshed = media.map((item) => ({ ...item }));
    mounted.rerender(<PublicProfileSettingsCard media={refreshed} />);
    expect(
      screen.getByRole("checkbox", { name: /^I approve this public identity/ }),
    ).toHaveProperty("checked", true);
    mounted.rerender(
      <PublicProfileSettingsCard
        media={[...refreshed, {
          ...media[1],
          id: 3,
          title: "Unselected future title",
        }]}
      />,
    );
    expect(screen.getByRole("heading", { name: "Review before activation" }))
      .toBeTruthy();
    mounted.rerender(
      <PublicProfileSettingsCard
        media={refreshed.map((item) =>
          item.id === 1 ? { ...item, title: "Renamed public title" } : item
        )}
      />,
    );
    expect(screen.queryByRole("heading", { name: "Review before activation" }))
      .toBeNull();
    expect(screen.queryByRole("button", { name: "Activate public profile" }))
      .toBeNull();
  });
});
