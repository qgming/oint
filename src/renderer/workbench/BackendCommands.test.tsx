import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type AgentCommandCatalog,
  backendCommandCatalogIdentity,
  type WorkbenchApi,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import {
  preloadBackendCommands,
  refreshBackendCommands,
  syncBackendCommands,
  updateBackendCommands,
  useBackendCommands,
} from "./BackendCommands";

afterEach(cleanup);
const commands = (name: string): AgentCommandCatalog => ({
  commands: [{ name, invocation: `/${name}`, description: name, kind: "command" }],
});
const snapshot = {
  backends: [{ id: "codex", path: "cli", version: "test", available: true }],
  projects: [{ id: "project", path: "D:/project" }],
  sessions: [{ id: "session", projectId: "project" }],
} as WorkbenchSnapshot;
const identity = backendCommandCatalogIdentity(snapshot.backends[0], snapshot.projects[0]!.path);

describe("shared native command catalogs", () => {
  it("shares a preload with consumers and reuses it after the composer remounts", async () => {
    let resolve!: (catalog: AgentCommandCatalog) => void;
    const backendCommands = vi.fn(
      () =>
        new Promise<AgentCommandCatalog>((yes) => {
          resolve = yes;
        }),
    );
    const api = { backendCommands } as unknown as WorkbenchApi;
    const preload = preloadBackendCommands(api, "codex", "session", "cli");
    const view = renderHook(() => useBackendCommands(api, "codex", "session", "cli", true, ""));
    expect(backendCommands).toHaveBeenCalledExactlyOnceWith("codex", "session", false);
    await act(async () => {
      resolve(commands("ready"));
      await preload;
    });
    expect(view.result.current.catalog).toEqual(commands("ready"));
    view.unmount();
    const reopened = renderHook(() => useBackendCommands(api, "codex", "session", "cli", true, ""));
    expect(reopened.result.current.catalog).toEqual(commands("ready"));
    expect(reopened.result.current.loading).toBe(false);
    expect(backendCommands).toHaveBeenCalledOnce();
  });

  it("isolates CLI versions and worktree changes and ignores results from the previous identity", async () => {
    let resolve!: (catalog: AgentCommandCatalog) => void;
    const backendCommands = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<AgentCommandCatalog>((yes) => {
            resolve = yes;
          }),
      )
      .mockResolvedValueOnce(commands("new-version"))
      .mockResolvedValueOnce(commands("worktree"));
    const api = { backendCommands } as unknown as WorkbenchApi;
    const view = renderHook(
      ({ identity }) => useBackendCommands(api, "codex", "session", identity, true, ""),
      {
        initialProps: { identity: "version-1:project" },
      },
    );
    view.rerender({ identity: "version-2:project" });
    await waitFor(() => expect(view.result.current.catalog).toEqual(commands("new-version")));
    await act(async () => resolve(commands("old-version")));
    expect(view.result.current.catalog).toEqual(commands("new-version"));
    view.rerender({ identity: "version-2:worktree" });
    expect(view.result.current.catalog).toBeUndefined();
    await waitFor(() => expect(view.result.current.catalog).toEqual(commands("worktree")));
  });

  it("keeps a live native replacement when an earlier background discovery or failure arrives", async () => {
    let reject!: (error: Error) => void;
    const backendCommands = vi.fn(
      () =>
        new Promise<AgentCommandCatalog>((_yes, no) => {
          reject = no;
        }),
    );
    const api = { backendCommands } as unknown as WorkbenchApi;
    const view = renderHook(
      ({ live }) => useBackendCommands(api, "codex", "session", "cli", true, live),
      {
        initialProps: { live: "" },
      },
    );
    view.rerender({ live: JSON.stringify(commands("native-update")) });
    expect(view.result.current.catalog).toEqual(commands("native-update"));
    await act(async () => reject(new Error("stale failure")));
    expect(view.result.current.catalog).toEqual(commands("native-update"));
    expect(view.result.current.error).toBe("");
    expect(view.result.current.loading).toBe(false);
  });

  it("lets explicit refresh supersede a preload and retains cached commands after failure", async () => {
    let resolve!: (catalog: AgentCommandCatalog) => void;
    const backendCommands = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<AgentCommandCatalog>((yes) => {
            resolve = yes;
          }),
      )
      .mockResolvedValueOnce(commands("refreshed"))
      .mockRejectedValueOnce(new Error("refresh failed"));
    const api = { backendCommands } as unknown as WorkbenchApi;
    const preload = preloadBackendCommands(api, "codex", "session", identity);
    const view = renderHook(() => useBackendCommands(api, "codex", "session", identity, true, ""));
    await act(async () => {
      await refreshBackendCommands(api, "codex", snapshot);
    });
    expect(view.result.current.catalog).toEqual(commands("refreshed"));
    await act(async () => {
      resolve(commands("old"));
      await preload;
    });
    expect(view.result.current.catalog).toEqual(commands("refreshed"));
    await act(async () => {
      view.result.current.refresh();
    });
    expect(view.result.current.catalog).toEqual(commands("refreshed"));
    expect(view.result.current.error).toBe("refresh failed");
  });

  it("does not restore the old session list over a refreshed catalog on remount", async () => {
    const backendCommands = vi.fn().mockResolvedValue(commands("refreshed"));
    const api = { backendCommands } as unknown as WorkbenchApi;
    const live = JSON.stringify(commands("old-live"));
    const view = renderHook(() =>
      useBackendCommands(api, "codex", "session", identity, true, live),
    );
    expect(view.result.current.catalog).toEqual(commands("old-live"));
    expect(backendCommands).not.toHaveBeenCalled();
    await act(async () => view.result.current.refresh());
    expect(view.result.current.catalog).toEqual(commands("refreshed"));
    view.unmount();
    const reopened = renderHook(() =>
      useBackendCommands(api, "codex", "session", identity, true, live),
    );
    expect(reopened.result.current.catalog).toEqual(commands("refreshed"));
    expect(backendCommands).toHaveBeenCalledOnce();
  });

  it("updates cached sessions for the changed directory and supersedes their pending reads", async () => {
    let resolve!: (catalog: AgentCommandCatalog) => void;
    const backendCommands = vi.fn(
      () =>
        new Promise<AgentCommandCatalog>((yes) => {
          resolve = yes;
        }),
    );
    const api = { backendCommands } as unknown as WorkbenchApi;
    const preload = preloadBackendCommands(api, "codex", "other-session", "current-directory");
    const view = renderHook(() =>
      useBackendCommands(
        api,
        "codex",
        "session",
        "current-directory",
        true,
        JSON.stringify(commands("live")),
      ),
    );
    const other = renderHook(() =>
      useBackendCommands(
        api,
        "codex",
        "worktree-session",
        "other-directory",
        true,
        JSON.stringify(commands("worktree")),
      ),
    );
    act(() =>
      updateBackendCommands(api, {
        backend: "codex",
        identity: "current-directory",
        catalog: commands("changed"),
      }),
    );
    expect(view.result.current.catalog).toEqual(commands("changed"));
    expect(other.result.current.catalog).toEqual(commands("worktree"));
    await act(async () => {
      resolve(commands("stale"));
      await preload;
    });
    const cached = renderHook(() =>
      useBackendCommands(api, "codex", "other-session", "current-directory", true, ""),
    );
    expect(cached.result.current.catalog).toEqual(commands("changed"));
    expect(backendCommands).toHaveBeenCalledOnce();
  });

  it("re-detects only existing contexts with the current CLI version and launch identity", async () => {
    const backendCommands = vi.fn().mockResolvedValue(commands("cached"));
    const api = { backendCommands } as unknown as WorkbenchApi;
    await preloadBackendCommands(api, "codex", "session", identity);
    await preloadBackendCommands(api, "codex", "session", "obsolete-cli-version");
    await preloadBackendCommands(api, "codex", "removed-session", identity);
    backendCommands.mockClear();
    await refreshBackendCommands(api, "codex", snapshot);
    expect(backendCommands).toHaveBeenCalledExactlyOnceWith("codex", "session", true);
  });

  it("preloads again after a CLI is disabled and re-enabled", async () => {
    const backendCommands = vi.fn().mockResolvedValue(commands("cached"));
    const api = { backendCommands } as unknown as WorkbenchApi;
    await preloadBackendCommands(api, "codex", "session", identity);
    syncBackendCommands(api, {
      ...snapshot,
      settings: { backends: { codex: { enabled: false } } },
    } as WorkbenchSnapshot);
    backendCommands.mockResolvedValue(commands("re-enabled"));
    await preloadBackendCommands(api, "codex", "session", identity);
    const view = renderHook(() => useBackendCommands(api, "codex", "session", identity, true, ""));
    expect(view.result.current.catalog).toEqual(commands("re-enabled"));
    expect(backendCommands).toHaveBeenCalledTimes(2);
  });

  it("seeds a live list immediately and still attaches background source observation during preload", async () => {
    const backendCommands = vi.fn().mockResolvedValue(commands("live"));
    const api = { backendCommands } as unknown as WorkbenchApi;
    const view = renderHook(() =>
      useBackendCommands(api, "codex", "session", identity, true, JSON.stringify(commands("live"))),
    );
    expect(view.result.current.catalog).toEqual(commands("live"));
    await act(async () => preloadBackendCommands(api, "codex", "session", identity));
    expect(backendCommands).toHaveBeenCalledExactlyOnceWith("codex", "session", false);
    view.unmount();
    await preloadBackendCommands(api, "codex", "session", identity);
    expect(backendCommands).toHaveBeenCalledOnce();
  });
});
