import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChoiceSelect } from "./BackendOptions";
import { strings } from "./strings";

const text = strings("en-US");
const choices = [
  { id: "default", label: "Ask for approval" },
  { id: "auto", label: "Auto approval" },
  { id: "acceptEdits", label: "Accept edits" },
];

function PermissionFixture({
  supportsAuto = true,
  onSave,
}: {
  supportsAuto?: boolean;
  onSave: (value: string) => void;
}) {
  const [value, setValue] = useState("");
  // A model change updates the available modes and resets auto in the same save.
  const current = !supportsAuto && value === "auto" ? "default" : value;
  return (
    <ChoiceSelect
      label="Permission"
      value={current}
      choices={supportsAuto ? choices : choices.filter((choice) => choice.id !== "auto")}
      onChange={(next) => {
        onSave(next);
        setValue(next);
      }}
      text={text}
      defaultLabel="Default (Ask for approval)"
      showUnavailableChoice={false}
    />
  );
}

async function openMenu() {
  const trigger = screen.getByRole("combobox", { name: "Permission" });
  fireEvent.click(trigger);
  const list = await screen.findByRole("listbox");
  await waitFor(() => expect(list.contains(document.activeElement)).toBe(true));
  return list;
}

async function selectOption(name: string) {
  const list = await openMenu();
  const option = within(list).getByRole("option", { name });
  fireEvent.pointerDown(option, { pointerType: "mouse", button: 0 });
  fireEvent.click(option);
  await waitFor(() =>
    expect(screen.getByRole("combobox", { name: "Permission" }).getAttribute("aria-expanded")).toBe(
      "false",
    ),
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ChoiceSelect", () => {
  it("keeps the model's explicit fallback when an open menu removes the selected auto mode", async () => {
    const onSave = vi.fn();
    const view = render(<PermissionFixture onSave={onSave} />);
    await selectOption("Auto approval");
    expect(onSave).toHaveBeenCalledExactlyOnceWith("auto");

    const list = await openMenu();
    expect(within(list).getByRole("option", { name: "Auto approval" })).toBeTruthy();
    onSave.mockClear();
    view.rerender(<PermissionFixture supportsAuto={false} onSave={onSave} />);

    await waitFor(() => expect(screen.queryByRole("option", { name: "Auto approval" })).toBeNull());
    expect(screen.getByRole("combobox", { name: "Permission" }).getAttribute("data-value")).toBe(
      "default",
    );
    expect(screen.getByRole("combobox", { name: "Permission" }).textContent).toContain(
      "Ask for approval",
    );
    expect(onSave).not.toHaveBeenCalled();
  });

  it("supports keyboard typeahead on the closed trigger", async () => {
    const onSave = vi.fn();
    render(<PermissionFixture onSave={onSave} />);
    const trigger = screen.getByRole("combobox", { name: "Permission" });
    trigger.focus();
    // Focusing force-mounts Base UI's hidden items for closed-menu typeahead.
    await waitFor(() =>
      expect(screen.getByRole("option", { name: "Auto approval", hidden: true })).toBeTruthy(),
    );
    fireEvent.keyDown(trigger, { key: "a" });
    fireEvent.keyDown(trigger, { key: "u" });

    await waitFor(() => expect(trigger.getAttribute("data-value")).toBe("auto"));
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(onSave).toHaveBeenLastCalledWith("auto");
  });

  it("allows explicitly selecting the CLI default after a concrete permission", async () => {
    const onSave = vi.fn();
    render(<PermissionFixture onSave={onSave} />);
    await selectOption("Auto approval");
    onSave.mockClear();

    await selectOption("Default (Ask for approval)");

    expect(onSave).toHaveBeenCalledExactlyOnceWith("");
    expect(screen.getByRole("combobox", { name: "Permission" }).getAttribute("data-value")).toBe(
      "",
    );
    expect(screen.getByRole("combobox", { name: "Permission" }).textContent).toContain(
      "Default (Ask for approval)",
    );
  });
});
