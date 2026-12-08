import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type FormEvent, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  ActionButton,
  ActionLink,
  LibraryPage,
  PageHeading,
  SearchField,
  SelectField,
} from "./PageUI.tsx";

describe("Shared page UI", () => {
  it.each(
    [
      ["overview", "Overview"],
      ["library", "Library"],
      ["lists", "Lists"],
      ["monthly_log", "Monthly Log"],
    ] as const,
  )("gives %s the shared container and section navigation", (active, label) => {
    render(
      <LibraryPage
        active={active}
        className="test-page"
        aria-labelledby="title"
      >
        <PageHeading title="Test page" id="title" />
      </LibraryPage>,
    );
    const main = screen.getByRole("main", { name: "Test page" });
    expect(main.classList.contains("page-container")).toBe(true);
    expect(main.classList.contains("library-page")).toBe(true);
    expect(main.classList.contains("test-page")).toBe(true);
    expect(main.tabIndex).toBe(-1);
    const nav = within(main).getByRole("navigation", {
      name: "Library sections",
    });
    expect(
      within(nav).getByRole("link", { name: label }).getAttribute(
        "aria-current",
      ),
    )
      .toBe("page");
    expect(nav.querySelectorAll("[aria-current=page]")).toHaveLength(1);
  });

  it.each([1, 2] as const)(
    "keeps level %s headings, descriptions and action semantics",
    (level) => {
      render(
        <PageHeading
          title="Your lists"
          level={level}
          eyebrow="Private collections"
          description="2 lists"
          actions={<ActionLink href="#library/list">All titles</ActionLink>}
        />,
      );
      expect(screen.getByRole("heading", { name: "Your lists", level })).not
        .toBeNull();
      expect(screen.getByText("Private collections")).not.toBeNull();
      expect(screen.getByText("2 lists")).not.toBeNull();
      expect(
        screen.getByRole("link", { name: "All titles" }).getAttribute("href"),
      )
        .toBe("#library/list");
    },
  );

  it("uses native non-submitting and disabled action buttons", async () => {
    const submit = vi.fn((event: FormEvent) => event.preventDefault());
    const click = vi.fn();
    render(
      <form onSubmit={submit}>
        <ActionButton variant="primary" onClick={click}>Create</ActionButton>
        <ActionButton variant="danger" disabled onClick={click}>
          Delete
        </ActionButton>
      </form>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Create" }));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(click).toHaveBeenCalledTimes(1);
    expect(submit).not.toHaveBeenCalled();
  });

  it("keeps search labelled, controlled and focused after clearing without submitting", async () => {
    const submit = vi.fn((event: FormEvent) => event.preventDefault());
    function SearchExample() {
      const [value, setValue] = useState("");
      return (
        <form onSubmit={submit}>
          <SearchField
            label="Find a list"
            placeholder="Search lists…"
            value={value}
            onChange={setValue}
            onClear={() => setValue("")}
          />
        </form>
      );
    }
    render(<SearchExample />);
    const user = userEvent.setup();
    const input = screen.getByRole("searchbox", { name: "Find a list" });
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
    await user.type(input, "Weekend");
    expect(input).toHaveProperty("value", "Weekend");
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(input).toHaveProperty("value", "");
    expect(document.activeElement).toBe(input);
    expect(submit).not.toHaveBeenCalled();
  });

  it("preserves text-input search semantics where existing pages use a textbox", () => {
    render(
      <SearchField
        type="text"
        label="Search this list"
        placeholder="Search…"
        value=""
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("textbox", { name: "Search this list" })).not
      .toBeNull();
  });

  it("keeps an accessible select label when its visual label is hidden", async () => {
    const change = vi.fn();
    render(
      <SelectField label="Sort" hideLabel defaultValue="list" onChange={change}>
        <option value="list">List order</option>
        <option value="title">Title A–Z</option>
      </SelectField>,
    );
    const select = screen.getByRole("combobox", { name: "Sort" });
    await userEvent.setup().selectOptions(select, "title");
    expect(change).toHaveBeenCalledWith("title");
  });
});
