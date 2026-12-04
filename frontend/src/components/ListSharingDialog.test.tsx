import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../services/listSharing.ts";
import { ListSharingDialog } from "./ListSharingDialog.tsx";

vi.mock("../services/listSharing.ts", async (original) => ({
  ...await original<typeof api>(),
  loadListSharing: vi.fn(),
  previewListSharing: vi.fn(),
  activateListSharing: vi.fn(),
  retryListSharing: vi.fn(),
  removeListSharing: vi.fn(),
  recoverListSharing: vi.fn(),
  downloadListSharingRecovery: vi.fn(),
}));
const list = { id: 4, name: "My selection", description: "", mediaIds: [2, 1] };
const base: api.ListSharingStatus = {
  available: true,
  hubUrl: "https://hub.example",
  state: "disabled",
  pendingAction: "",
  publisherId: 0,
  lastError: "",
  recoveryAvailable: false,
  shares: [],
};
const preview: api.ListSharingPreview = {
  previewToken: "receipt",
  name: "My selection",
  description: "Chosen titles",
  policy: { shareStatus: false, shareRating: false },
  entries: [{ key: "z", title: "Zebra", type: "book", coverUrl: "" }, {
    key: "a",
    title: "Arrival",
    type: "movie",
    coverUrl: "",
  }],
};
const published: api.ListSharingStatus = {
  ...base,
  state: "ready",
  publisherId: 3,
  recoveryAvailable: true,
  shares: [{
    listId: 4,
    policy: preview.policy,
    active: true,
    state: "published",
    pendingAction: "",
    publicUrl: `https://hub.example/l/${"a".repeat(64)}#${"b".repeat(64)}`,
    lastPublishedAt: "2026-12-04T12:00:00Z",
    lastError: "",
  }],
};

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Share list</button>
      {open && <ListSharingDialog list={list} onClose={() => setOpen(false)} />}
    </>
  );
}

beforeEach(() => {
  vi.mocked(api.loadListSharing).mockResolvedValue(base);
  vi.mocked(api.previewListSharing).mockResolvedValue(preview);
});

describe("list sharing consent and status", () => {
  it("allows reviewing a rejected invitation without replacing an unresolved ownership tuple", async () => {
    const user = userEvent.setup();
    vi.mocked(api.loadListSharing).mockResolvedValue({
      ...base,
      state: "failed",
      pendingAction: "register",
      lastError: "The hub rejected the invitation.",
    });
    render(<ListSharingDialog list={list} onClose={vi.fn()} />);
    await user.click(
      await screen.findByRole("button", { name: "Review shared preview" }),
    );
    await screen.findByLabelText("Hub invitation");
    expect(api.activateListSharing).not.toHaveBeenCalled();
  });
  it("requires an ordered preview and consent, and never copies a pending draft link", async () => {
    const user = userEvent.setup();
    let current = base;
    vi.mocked(api.loadListSharing).mockImplementation(() =>
      Promise.resolve(current)
    );
    const pending: api.ListSharingStatus = {
      ...published,
      state: "pending",
      pendingAction: "register",
      recoveryAvailable: false,
      shares: [{
        ...published.shares[0],
        state: "pending",
        pendingAction: "publish",
        publicUrl: "",
      }],
    };
    vi.mocked(api.activateListSharing).mockImplementation(() => {
      current = pending;
      return Promise.resolve(pending);
    });
    render(<ListSharingDialog list={list} onClose={vi.fn()} />);
    expect(
      (await screen.findByRole<HTMLInputElement>("checkbox", {
        name: "Include my status",
      })).checked,
    ).toBe(false);
    expect(
      screen.getByRole<HTMLInputElement>("checkbox", {
        name: "Include my ratings",
      }).checked,
    ).toBe(false);
    expect(screen.queryByRole("button", { name: "Enable sharing" })).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Review shared preview" }),
    );
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Shared preview" }))
        .toBe(document.activeElement)
    );
    expect(screen.getAllByRole("listitem").map((row) => row.textContent))
      .toEqual([
        expect.stringContaining("Zebra"),
        expect.stringContaining("Arrival"),
      ]);
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Enable sharing" })
        .disabled,
    ).toBe(true);
    await user.type(screen.getByLabelText("Hub invitation"), "invitation");
    await user.click(
      screen.getByRole("checkbox", { name: /I agree to share/ }),
    );
    await user.click(screen.getByRole("button", { name: "Enable sharing" }));
    await screen.findByText(/Sharing request saved/);
    expect(api.activateListSharing).toHaveBeenCalledWith(
      4,
      "receipt",
      "invitation",
      false,
      expect.any(AbortSignal),
    );
    expect(screen.queryByRole("button", { name: "Copy link" })).toBeNull();
    expect(screen.getByText(/not yet confirmed by the hub/).isConnected).toBe(
      true,
    );
    current = published;
    fireEvent(document, new Event("visibilitychange"));
    await screen.findByRole("button", { name: "Copy link" });
    expect(screen.getByRole("link", { name: "Open" }).getAttribute("href"))
      .toBe(published.shares[0].publicUrl);
  });

  it("invalidates a preview when optional consent changes", async () => {
    const user = userEvent.setup();
    render(<ListSharingDialog list={list} onClose={vi.fn()} />);
    await user.click(
      await screen.findByRole("button", { name: "Review shared preview" }),
    );
    await screen.findByRole("heading", { name: "Shared preview" });
    await user.click(
      screen.getByRole("checkbox", { name: "Include my ratings" }),
    );
    expect(screen.queryByRole("heading", { name: "Shared preview" }))
      .toBeNull();
    expect(api.activateListSharing).not.toHaveBeenCalled();
  });

  it("retains a confirmed link on refresh failure and explains pending removal", async () => {
    const user = userEvent.setup();
    vi.mocked(api.loadListSharing).mockResolvedValue(published);
    render(<ListSharingDialog list={list} onClose={vi.fn()} />);
    await screen.findByRole("button", { name: "Copy link" });
    vi.mocked(api.loadListSharing).mockRejectedValue(
      new Error("Hub status offline"),
    );
    fireEvent(document, new Event("visibilitychange"));
    await screen.findByText("Hub status offline");
    expect(screen.getByRole("link", { name: "Open" }).getAttribute("href"))
      .toBe(published.shares[0].publicUrl);
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Request removal" })
        .disabled,
    ).toBe(true);
    await user.click(
      screen.getByRole("checkbox", { name: /Stop future reads/ }),
    );
    vi.mocked(api.removeListSharing).mockResolvedValue({
      ...published,
      shares: [{
        ...published.shares[0],
        active: false,
        state: "removing",
        pendingAction: "remove",
      }],
    });
    await user.click(screen.getByRole("button", { name: "Request removal" }));
    await screen.findByText("Removal pending");
    expect(
      screen.getByText(/old link may work until the hub confirms removal/)
        .isConnected,
    ).toBe(true);
    expect(screen.getByRole("link", { name: "Open" }).isConnected).toBe(true);
  });

  it("contains keyboard focus, closes with Escape, restores focus and aborts requests", async () => {
    const user = userEvent.setup();
    let signal: AbortSignal | undefined;
    vi.mocked(api.loadListSharing).mockImplementation((input) => {
      signal = input;
      return new Promise(() => {});
    });
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "Share list" });
    await user.click(trigger);
    expect(screen.getByRole("dialog", { name: "Share My selection" }))
      .toBe(document.activeElement);
    await user.tab();
    expect(screen.getByRole("button", { name: "Close list dialog" }))
      .toBe(document.activeElement);
    await user.tab();
    expect(screen.getByRole("button", { name: "Close list dialog" }))
      .toBe(document.activeElement);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toBe(document.activeElement);
    expect(signal?.aborted).toBe(true);
  });

  it("pauses polling in a hidden tab and ignores stale responses after close", async () => {
    vi.useFakeTimers();
    const visible = vi.spyOn(document, "visibilityState", "get");
    visible.mockReturnValue("visible");
    const view = render(<ListSharingDialog list={list} onClose={vi.fn()} />);
    await act(async () => {});
    expect(api.loadListSharing).toHaveBeenCalledTimes(1);
    visible.mockReturnValue("hidden");
    await act(() => {
      vi.advanceTimersByTime(9000);
    });
    expect(api.loadListSharing).toHaveBeenCalledTimes(1);
    view.unmount();
    visible.mockReturnValue("visible");
    await act(() => {
      vi.advanceTimersByTime(9000);
    });
    expect(api.loadListSharing).toHaveBeenCalledTimes(1);
    visible.mockRestore();
    vi.useRealTimers();
  });

  it("keeps sharing off when the operator has not configured a hub", async () => {
    vi.mocked(api.loadListSharing).mockResolvedValue({
      ...base,
      available: false,
      hubUrl: "",
    });
    render(<ListSharingDialog list={list} onClose={vi.fn()} />);
    await screen.findByText(/operator has not configured a sharing hub/);
    expect(screen.queryByRole("button", { name: "Review shared preview" }))
      .toBeNull();
    expect(api.activateListSharing).not.toHaveBeenCalled();
  });
});
