import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BackendOptions, WorkbenchApi } from "@/shared/workbench";
import {
  ChoiceSelect,
  ModelSelect,
  PermissionSelect,
  preloadBackendOptions,
  useBackendOptions,
} from "./BackendOptions";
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

describe("resolved model and permission selections", () => {
  it("shows a native model alias as its actual model without a default option or implicit save", async () => {
    const onChange = vi.fn();
    render(
      <ModelSelect
        label="Model"
        value=""
        options={{
          models: [{ id: "sonnet-id", label: "Sonnet", aliases: ["sonnet"] }],
          defaultModel: "sonnet",
          permissionModes: [],
          defaultPermission: "",
        }}
        text={text}
        onChange={onChange}
      />,
    );
    const trigger = screen.getByRole("combobox", { name: "Model" });
    expect(trigger.textContent).toContain("Sonnet");
    fireEvent.click(trigger);
    const list = await screen.findByRole("listbox");
    expect(within(list).getAllByRole("option")).toHaveLength(1);
    expect(within(list).queryByText(/Default/)).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("displays composite Codex policy without making it a selectable permission id", async () => {
    const onChange = vi.fn();
    render(
      <PermissionSelect
        backend="codex"
        label="Permission"
        value=""
        options={{
          models: [],
          defaultModel: "",
          defaultPermission: "workspace-write · on-request · user",
          permissionModes: [{ id: ":read-only", label: "Read only" }],
        }}
        text={text}
        onChange={onChange}
      />,
    );
    const trigger = screen.getByRole("combobox", { name: "Permission" });
    expect(trigger.textContent).not.toContain("Default");
    expect(trigger.textContent).toContain(" · ");
    const list = await openMenu();
    expect(within(list).getAllByRole("option")).toHaveLength(1);
    expect(within(list).getByRole("option").dataset.value).toBe(":read-only");
    expect(onChange).not.toHaveBeenCalled();
    const option = within(list).getByRole("option");
    fireEvent.pointerDown(option, { pointerType: "mouse", button: 0 });
    fireEvent.click(option);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(":read-only");
  });
});

describe("shared backend catalogs", () => {
  const options = (id: string): BackendOptions => ({
    models: [{ id, label: id }],
    permissionModes: [],
    defaultModel: id,
    defaultPermission: "",
  });

  it("isolates project and executable changes even when the previous query returns late", async () => {
    let resolvePrevious: ((value: BackendOptions) => void) | undefined;
    const backendOptions = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<BackendOptions>((resolve) => {
            resolvePrevious = resolve;
          }),
      )
      .mockResolvedValueOnce(options("other-project"))
      .mockResolvedValueOnce(options("other-cli"));
    const api = { backendOptions } as unknown as WorkbenchApi;
    const view = renderHook(
      ({ project, executable }) => useBackendOptions(api, "codex", project, executable),
      { initialProps: { project: "first", executable: "first-cli" } },
    );
    view.rerender({ project: "other", executable: "first-cli" });
    expect(view.result.current.options).toBeUndefined();
    await waitFor(() => expect(view.result.current.options?.defaultModel).toBe("other-project"));
    await act(async () => resolvePrevious?.(options("first-project")));
    expect(view.result.current.options?.defaultModel).toBe("other-project");
    view.rerender({ project: "other", executable: "other-cli" });
    expect(view.result.current.options).toBeUndefined();
    await waitFor(() => expect(view.result.current.options?.defaultModel).toBe("other-cli"));
    view.rerender({ project: "first", executable: "first-cli" });
    expect(view.result.current.options?.defaultModel).toBe("first-project");
    expect(view.result.current.loading).toBe(false);
    expect(backendOptions).toHaveBeenCalledTimes(3);
  });

  it("shares an in-flight preload and ignores its stale result after explicit refresh", async () => {
    let resolvePrevious: ((value: BackendOptions) => void) | undefined;
    const backendOptions = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<BackendOptions>((resolve) => {
            resolvePrevious = resolve;
          }),
      )
      .mockResolvedValueOnce(options("refreshed"));
    const api = { backendOptions } as unknown as WorkbenchApi;
    const preload = preloadBackendOptions(api, "codex", "project", "cli");
    const view = renderHook(() => useBackendOptions(api, "codex", "project", "cli"));
    expect(backendOptions).toHaveBeenCalledTimes(1);
    act(() => view.result.current.refresh());
    await waitFor(() => expect(view.result.current.options?.defaultModel).toBe("refreshed"));
    expect(backendOptions).toHaveBeenLastCalledWith("codex", "project", true);
    await act(async () => {
      resolvePrevious?.(options("stale"));
      await preload;
    });
    expect(view.result.current.options?.defaultModel).toBe("refreshed");
    expect(backendOptions).toHaveBeenCalledTimes(2);
  });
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
