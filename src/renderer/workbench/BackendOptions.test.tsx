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
import {
  type BackendOptions,
  backendOptionsCatalogIdentity,
  type WorkbenchApi,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import {
  ChoiceSelect,
  ModelSelect,
  PermissionSelect,
  preloadBackendOptions,
  refreshBackendOptions,
  syncBackendOptions,
  updateBackendOptions,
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
  vi.useRealTimers();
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

  it("shows unified permissions instead of native profiles without implicitly saving", async () => {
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
    expect(trigger.textContent).toContain("Auto edit");
    const list = await openMenu();
    expect(within(list).getAllByRole("option")).toHaveLength(3);
    expect(onChange).not.toHaveBeenCalled();
    const option = within(list).getByRole("option", { name: "Ask for approval" });
    fireEvent.pointerDown(option, { pointerType: "mouse", button: 0 });
    fireEvent.click(option);
    expect(onChange).toHaveBeenCalledExactlyOnceWith("ask-for-approval");
  });

  it("preserves an explicitly selected model when a background catalog removes it", async () => {
    const onChange = vi.fn();
    const view = render(
      <ModelSelect
        label="Model"
        value="selected"
        options={{
          models: [{ id: "selected", label: "Selected model" }],
          defaultModel: "selected",
          permissionModes: [],
          defaultPermission: "",
        }}
        text={text}
        onChange={onChange}
      />,
    );
    view.rerender(
      <ModelSelect
        label="Model"
        value="selected"
        options={{
          models: [{ id: "replacement", label: "Replacement model" }],
          defaultModel: "replacement",
          permissionModes: [],
          defaultPermission: "",
        }}
        text={text}
        onChange={onChange}
      />,
    );
    const trigger = screen.getByRole("combobox", { name: "Model" });
    expect(trigger.getAttribute("data-value")).toBe("selected");
    expect(trigger.textContent).toContain("selected (Unavailable)");
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("shared backend catalogs", () => {
  const options = (id: string): BackendOptions => ({
    models: [{ id, label: id }],
    permissionModes: [],
    defaultModel: id,
    defaultPermission: "",
  });
  const snapshot = {
    backends: [{ id: "codex", path: "cli", version: "test", available: true }],
    projects: [{ id: "project", path: "D:/project" }],
    sessions: [{ id: "session", projectId: "project" }],
    settings: { backends: { codex: { enabled: true } } },
  } as WorkbenchSnapshot;
  const identity = backendOptionsCatalogIdentity(snapshot.backends[0], snapshot.projects[0]!.path);

  it("re-reads the ordinary cache when a disabled CLI is re-enabled with the same identity", async () => {
    const backendOptions = vi
      .fn()
      .mockResolvedValueOnce(options("cached"))
      .mockResolvedValueOnce(options("re-enabled"));
    const api = { backendOptions } as unknown as WorkbenchApi;
    const view = renderHook(
      ({ enabled }) => useBackendOptions(api, "codex", "session", identity, enabled),
      { initialProps: { enabled: true } },
    );
    await waitFor(() => expect(view.result.current.options?.defaultModel).toBe("cached"));
    const previousRefresh = view.result.current.refresh;
    act(() =>
      syncBackendOptions(api, {
        ...snapshot,
        settings: { backends: { codex: { enabled: false } } },
      } as WorkbenchSnapshot),
    );
    view.rerender({ enabled: false });
    expect(view.result.current.options).toBeUndefined();
    expect(view.result.current.loading).toBe(false);
    act(() => previousRefresh());
    expect(backendOptions).toHaveBeenCalledOnce();
    syncBackendOptions(api, snapshot);
    view.rerender({ enabled: true });
    await waitFor(() => expect(view.result.current.options?.defaultModel).toBe("re-enabled"));
    expect(backendOptions.mock.calls).toEqual([
      ["codex", "session"],
      ["codex", "session"],
    ]);
  });

  it("retires removed contexts and a session's previous directory while retaining project and home caches", async () => {
    const backendOptions = vi.fn().mockResolvedValue(options("cached"));
    const api = { backendOptions } as unknown as WorkbenchApi;
    const homeIdentity = backendOptionsCatalogIdentity(snapshot.backends[0]);
    await Promise.all([
      preloadBackendOptions(api, "codex", "project", identity),
      preloadBackendOptions(api, "codex", "session", identity),
      preloadBackendOptions(api, "codex", "removed-session", identity),
      preloadBackendOptions(api, "codex", undefined, homeIdentity),
    ]);
    const worktreeSnapshot = {
      ...snapshot,
      sessions: [{ ...snapshot.sessions[0], cwd: "D:/worktree" }],
    } as WorkbenchSnapshot;
    syncBackendOptions(api, worktreeSnapshot);
    backendOptions.mockClear();
    await Promise.all([
      preloadBackendOptions(api, "codex", "project", identity),
      preloadBackendOptions(api, "codex", undefined, homeIdentity),
    ]);
    expect(backendOptions).not.toHaveBeenCalled();
    await preloadBackendOptions(
      api,
      "codex",
      "session",
      backendOptionsCatalogIdentity(snapshot.backends[0], "D:/worktree"),
    );
    syncBackendOptions(api, snapshot);
    await preloadBackendOptions(api, "codex", "session", identity);
    await preloadBackendOptions(api, "codex", "removed-session", identity);
    expect(backendOptions.mock.calls).toEqual([
      ["codex", "session"],
      ["codex", "session"],
      ["codex", "removed-session"],
    ]);
  });

  it("retires catalogs when their installation identity changes", async () => {
    const backendOptions = vi.fn().mockResolvedValue(options("cached"));
    const api = { backendOptions } as unknown as WorkbenchApi;
    await preloadBackendOptions(api, "codex", "session", identity);
    syncBackendOptions(api, {
      ...snapshot,
      backends: [{ ...snapshot.backends[0], version: "upgraded" }],
    } as WorkbenchSnapshot);
    syncBackendOptions(api, snapshot);
    await preloadBackendOptions(api, "codex", "session", identity);
    expect(backendOptions.mock.calls).toEqual([
      ["codex", "session"],
      ["codex", "session"],
    ]);
  });

  it("keeps the last-good catalog for an enabled offline CLI with a matching known path", async () => {
    const backendOptions = vi.fn().mockResolvedValue(options("cached"));
    const api = { backendOptions } as unknown as WorkbenchApi;
    await preloadBackendOptions(api, "codex", "session", identity);
    syncBackendOptions(api, {
      ...snapshot,
      backends: [{ ...snapshot.backends[0], available: false, error: "CLI offline" }],
    } as WorkbenchSnapshot);
    await preloadBackendOptions(api, "codex", "session", identity);
    const view = renderHook(() => useBackendOptions(api, "codex", "session", identity));
    expect(view.result.current.options?.defaultModel).toBe("cached");
    expect(backendOptions).toHaveBeenCalledExactlyOnceWith("codex", "session");
  });

  it.each(["resolve", "reject"] as const)(
    "clears timers and cancels queued force after retirement when the old read %ss",
    async (outcome) => {
      vi.useFakeTimers();
      let resolvePrevious!: (value: BackendOptions) => void;
      let rejectPrevious!: (reason: Error) => void;
      const backendOptions = vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<BackendOptions>((resolve, reject) => {
              resolvePrevious = resolve;
              rejectPrevious = reject;
            }),
        )
        .mockResolvedValueOnce(options("re-enabled"));
      const api = { backendOptions } as unknown as WorkbenchApi;
      const preload = preloadBackendOptions(api, "codex", "session", identity);
      const view = renderHook(() => useBackendOptions(api, "codex", "session", identity));
      const previousState = view.result.current;
      let forced!: Promise<void>;
      act(() => {
        forced = refreshBackendOptions(api, "codex", "session", identity);
      });
      expect(backendOptions).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(1);
      act(() =>
        syncBackendOptions(api, {
          ...snapshot,
          settings: { backends: { codex: { enabled: false } } },
        } as WorkbenchSnapshot),
      );
      expect(vi.getTimerCount()).toBe(0);
      act(() => {
        previousState.refresh();
        updateBackendOptions(api, {
          backend: "codex",
          projectOrSessionId: "session",
          identity,
          options: options("retired-update"),
        });
      });
      await act(async () => {
        if (outcome === "resolve") resolvePrevious(options("retired-response"));
        else rejectPrevious(new Error("Retired failure"));
        await Promise.all([preload, forced]);
        await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
      });
      expect(backendOptions).toHaveBeenCalledExactlyOnceWith("codex", "session");
      expect(view.result.current.options).toBeUndefined();
      expect(view.result.current.error).toBe("");
      expect(vi.getTimerCount()).toBe(0);
      syncBackendOptions(api, snapshot);
      const restored = renderHook(() => useBackendOptions(api, "codex", "session", identity));
      await act(async () => {});
      expect(restored.result.current.options?.defaultModel).toBe("re-enabled");
      expect(backendOptions).toHaveBeenCalledTimes(2);
      expect(backendOptions).toHaveBeenLastCalledWith("codex", "session");
      expect(vi.getTimerCount()).toBe(1);
      view.unmount();
      expect(vi.getTimerCount()).toBe(1);
      restored.unmount();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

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

  it("shares an in-flight preload and merges force requests into one sequential follow-up", async () => {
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
    let firstForce!: Promise<void>;
    let repeated!: Promise<void>;
    act(() => {
      firstForce = refreshBackendOptions(api, "codex", "project", "cli");
      repeated = refreshBackendOptions(api, "codex", "project", "cli");
    });
    expect(repeated).toBe(firstForce);
    expect(backendOptions).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolvePrevious?.(options("stale"));
      await preload;
      await firstForce;
    });
    expect(view.result.current.options?.defaultModel).toBe("refreshed");
    expect(backendOptions).toHaveBeenCalledTimes(2);
    expect(backendOptions).toHaveBeenLastCalledWith("codex", "project", true);
    expect(view.result.current.loading).toBe(false);
  });

  const metadata = (
    id: string,
    updatedAt: number,
    status: Partial<NonNullable<BackendOptions["metadata"]>> = {},
  ): BackendOptions => ({
    ...options(id),
    metadata: {
      identity: "native-source-identity",
      updatedAt,
      stale: false,
      refreshing: false,
      ...status,
    },
  });

  it("retains usable choices while a manual refresh runs and fails", async () => {
    let rejectRefresh!: (error: Error) => void;
    const backendOptions = vi
      .fn()
      .mockResolvedValueOnce(metadata("cached", 100))
      .mockImplementationOnce(
        () =>
          new Promise<BackendOptions>((_, reject) => {
            rejectRefresh = reject;
          }),
      );
    const api = { backendOptions } as unknown as WorkbenchApi;
    const view = renderHook(() => useBackendOptions(api, "codex", "project", "cli"));
    await waitFor(() => expect(view.result.current.options?.defaultModel).toBe("cached"));
    act(() => view.result.current.refresh());
    expect(view.result.current.loading).toBe(true);
    expect(view.result.current.options?.defaultModel).toBe("cached");
    await act(async () => rejectRefresh(new Error("CLI offline")));
    expect(view.result.current.options?.defaultModel).toBe("cached");
    expect(view.result.current.loading).toBe(false);
    expect(view.result.current.error).toBe("CLI offline");
  });

  it("applies background events only to the exact backend, context and installation", async () => {
    const backendOptions = vi.fn().mockResolvedValue(metadata("cached", 100));
    const api = { backendOptions } as unknown as WorkbenchApi;
    const view = renderHook(() => ({
      project: useBackendOptions(api, "codex", "project", "cli"),
      session: useBackendOptions(api, "codex", "session", "cli"),
      installation: useBackendOptions(api, "codex", "project", "other-cli"),
    }));
    await waitFor(() => expect(view.result.current.project.options?.defaultModel).toBe("cached"));
    act(() => {
      updateBackendOptions(api, {
        backend: "pi",
        projectOrSessionId: "project",
        identity: "cli",
        options: metadata("wrong-backend", 200),
      });
      updateBackendOptions(api, {
        backend: "codex",
        projectOrSessionId: "project",
        identity: "cli",
        options: metadata("new", 200),
      });
    });
    expect(view.result.current.project.options?.defaultModel).toBe("new");
    expect(view.result.current.session.options?.defaultModel).toBe("cached");
    expect(view.result.current.installation.options?.defaultModel).toBe("cached");
  });

  it("keeps a newer background result when the initial cached IPC response arrives late", async () => {
    let resolvePrevious!: (options: BackendOptions) => void;
    const backendOptions = vi.fn(
      () =>
        new Promise<BackendOptions>((resolve) => {
          resolvePrevious = resolve;
        }),
    );
    const api = { backendOptions } as unknown as WorkbenchApi;
    const view = renderHook(() => useBackendOptions(api, "codex", "project", "cli"));
    act(() =>
      updateBackendOptions(api, {
        backend: "codex",
        projectOrSessionId: "project",
        identity: "cli",
        options: metadata("latest", 200),
      }),
    );
    await act(async () => resolvePrevious(metadata("old", 100)));
    expect(view.result.current.options?.defaultModel).toBe("latest");
    expect(view.result.current.loading).toBe(false);
    expect(view.result.current.error).toBe("");
  });

  it("keeps a newer background result when an old IPC request fails late", async () => {
    let rejectPrevious!: (error: Error) => void;
    const backendOptions = vi.fn(
      () =>
        new Promise<BackendOptions>((_, reject) => {
          rejectPrevious = reject;
        }),
    );
    const api = { backendOptions } as unknown as WorkbenchApi;
    const view = renderHook(() => useBackendOptions(api, "codex", "project", "cli"));
    act(() =>
      updateBackendOptions(api, {
        backend: "codex",
        projectOrSessionId: "project",
        identity: "cli",
        options: metadata("latest", 200),
      }),
    );
    await act(async () => rejectPrevious(new Error("Old failure")));
    expect(view.result.current.options?.defaultModel).toBe("latest");
    expect(view.result.current.loading).toBe(false);
    expect(view.result.current.error).toBe("");
  });

  it("clears force loading after a stale response while preserving the newer background catalog", async () => {
    let resolveRefresh!: (options: BackendOptions) => void;
    const backendOptions = vi
      .fn()
      .mockResolvedValueOnce(metadata("cached", 100))
      .mockImplementationOnce(
        () =>
          new Promise<BackendOptions>((resolve) => {
            resolveRefresh = resolve;
          }),
      );
    const api = { backendOptions } as unknown as WorkbenchApi;
    const view = renderHook(() => useBackendOptions(api, "codex", "project", "cli"));
    await waitFor(() => expect(view.result.current.options?.defaultModel).toBe("cached"));
    act(() => {
      view.result.current.refresh();
      updateBackendOptions(api, {
        backend: "codex",
        projectOrSessionId: "project",
        identity: "cli",
        options: metadata("newer", 300),
      });
    });
    expect(view.result.current.loading).toBe(true);
    await act(async () => resolveRefresh(metadata("older", 200)));
    expect(view.result.current.options?.defaultModel).toBe("newer");
    expect(view.result.current.loading).toBe(false);
  });

  it("shows a background failure beside last-good options without clearing them", async () => {
    const backendOptions = vi.fn().mockResolvedValue(metadata("cached", 100));
    const api = { backendOptions } as unknown as WorkbenchApi;
    const view = renderHook(() => useBackendOptions(api, "codex", "project", "cli"));
    await waitFor(() => expect(view.result.current.options?.defaultModel).toBe("cached"));
    act(() =>
      updateBackendOptions(api, {
        backend: "codex",
        projectOrSessionId: "project",
        identity: "cli",
        options: metadata("cached", 100, { stale: true, error: "Background CLI offline" }),
      }),
    );
    expect(view.result.current.options?.defaultModel).toBe("cached");
    expect(view.result.current.error).toBe("Background CLI offline");
    expect(view.result.current.loading).toBe(false);
  });

  it("revalidates only mounted catalogs at the daily interval", async () => {
    vi.useFakeTimers();
    const backendOptions = vi.fn().mockResolvedValue(metadata("cached", 100));
    const api = { backendOptions } as unknown as WorkbenchApi;
    const view = renderHook(() => useBackendOptions(api, "codex", "project", "cli"));
    await act(async () => {
      await Promise.resolve();
    });
    expect(backendOptions).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000));
    expect(backendOptions).toHaveBeenCalledTimes(2);
    expect(backendOptions).toHaveBeenLastCalledWith("codex", "project");
    view.unmount();
    await act(async () => vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000));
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
