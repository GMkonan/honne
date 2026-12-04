import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { BackupSettingsCard } from "./BackupSettingsCard.tsx";

describe("Personal lists in backup previews", () => {
  it.each([0, 3])(
    "shows %i lists before requiring replacement confirmation",
    async (count) => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(
          Response.json({
            version: 13,
            items: 12,
            activities: 5,
            personalLists: count,
            pendingAniListChanges: 0,
          }),
        ),
      );
      const user = userEvent.setup();
      render(<BackupSettingsCard />);
      await user.upload(
        screen.getByLabelText("Choose backup JSON"),
        new File(["{}"], "backup.json", { type: "application/json" }),
      );
      const preview = await screen.findByText("Ready to restore");
      expect(preview).not.toBeNull();
      const label = screen.getByText("Personal lists", { selector: "dt" });
      expect(label.nextElementSibling?.textContent).toBe(String(count));
      expect(
        screen.getByText(/This replaces the current Library, personal lists/),
      ).not.toBeNull();
      expect(screen.getByText(/Restoring pauses sharing/)).not.toBeNull();
      expect(screen.getByText(/restoring is not remote erasure/)).not
        .toBeNull();
      const region = screen.getByRole("region", { name: "Local-first data" });
      expect(
        within(region).getByRole("button", { name: "Replace with this backup" })
          .hasAttribute("disabled"),
      ).toBe(true);
    },
  );
});
