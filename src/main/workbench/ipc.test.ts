import { homedir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PERMISSION_MODE, unifiedPermissionChoices } from "@/shared/permissions";
import {
  BACKEND_IDS,
  type BackendInfo,
  type BackendOptions,
  backendCatalogIdentity,
  backendCommandCatalogIdentity,
  WORKBENCH_IPC,
  type WorkbenchSettings,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import { BackendDiscovery } from "./backend-discovery";
import { readBackendCommands, seedBackendCommands } from "./commands";
import { backendInfo } from "./discovery";
import { WorkbenchHost } from "./host";
import { attachmentPreview } from "./io";
import { registerWorkbenchIpc } from "./ipc";
import { readBackendOptions } from "./options";
import * as performanceIpc from "./performance-ipc";
import { projectDiffPatch } from "./project-diff";
import { defaultWorkbenchSettings, emptyWorkbenchData } from "./store";

const { handles } = vi.hoisted(() => ({
  handles: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
}));
vi.mock("electron", () => ({
  ipcMain: {
    handle: (name: string, handler: (...args: unknown[]) => Promise<unknown>) =>
      handles.set(name, handler),
  },
}));
vi.mock("./project-diff", async (original) => ({
  ...(await original<typeof import("./project-diff")>()),
  projectDiffPatch: vi.fn(async () => "patch"),
}));
vi.mock("./io", () => ({
  attachmentPreview: vi.fn(async () => "data:image/png;base64,preview"),
  importAttachmentData: vi.fn(),
  importAttachments: vi.fn(),
}));
vi.mock("./commands", () => ({
  seedBackendCommands: vi.fn(),
  readBackendCommands: vi.fn(async () => ({
    commands: [{ name: "fresh", invocation: "/fresh", description: "Fresh", kind: "command" }],
  })),
}));
vi.mock("./options", () => ({
  cachedBackendOptions: vi.fn(),
  readBackendOptions: vi.fn(async () => ({
    models: [{ id: "native-model", label: "Native model" }],
    permissionModes: [{ id: "native-permission", label: "Native permission" }],
    defaultModel: "native-model",
    defaultPermission: "native-permission",
  })),
}));

const contextHosts: WorkbenchHost[] = [];

function catalogHost(snapshot: Partial<WorkbenchSnapshot>) {
  const data = { ...emptyWorkbenchData(), ...snapshot };
  const host = new WorkbenchHost(
    {
      dataDir: "D:\\oint-data",
      nativeUsage: false,
      factory: () => {
        throw new Error("Catalog IPC must never create a conversation adapter.");
      },
    },
    { save: vi.fn(async () => {}), flush: vi.fn(async () => {}) } as never,
    data,
  );
  contextHosts.push(host);
  host.setBackends(snapshot.backends ?? []);
  return host;
}

function setup(
  snapshot: Partial<WorkbenchSnapshot> = {},
  overrides: Record<string, unknown> = {},
  discovery: Pick<BackendDiscovery, "detect"> = { detect: vi.fn(async () => []) },
) {
  const frame = {};
  const contents = { mainFrame: frame };
  const context = catalogHost(snapshot);
  const host = {
    dataDir: "D:\\oint-data",
    snapshot: () => snapshot,
    settings: () => snapshot.settings ?? defaultWorkbenchSettings(),
    catalogContext: context.catalogContext.bind(context),
    updateCommandCatalog: vi.fn(),
    refreshSessionTitles: vi.fn(async () => {}),
    ...overrides,
  };
  registerWorkbenchIpc(
    host as never,
    () => ({ webContents: contents }) as never,
    async () => {},
    {} as never,
    discovery,
  );
  const handler = handles.get(WORKBENCH_IPC.invoke);
  if (!handler) throw new Error("Missing IPC invoke handler");
  return (method: string, ...args: unknown[]) =>
    handler({ sender: contents, senderFrame: frame }, method, ...args);
}

beforeEach(() => vi.clearAllMocks());

afterEach(async () => {
  vi.restoreAllMocks();
  for (const host of contextHosts.splice(0)) await host.dispose();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

function catalogSnapshot(): WorkbenchSnapshot {
  const codex = {
    ...backendInfo("codex"),
    path: "codex.exe",
    version: "test",
    available: true,
    catalogIdentity: "installed-codex",
  };
  return {
    revision: 0,
    projects: [{ id: "project", name: "Project", path: "D:/project", createdAt: 1 }],
    sessions: [
      {
        id: "session",
        projectId: "project",
        backend: "codex",
        title: "Session",
        titleSource: "prompt",
        createdAt: 1,
        updatedAt: 1,
        status: "idle",
        model: "",
        permissionMode: DEFAULT_PERMISSION_MODE,
        messages: [],
        cwd: "D:/worktree",
        nativeCommands: {
          backend: "codex",
          identity: backendCatalogIdentity(codex),
          commands: [
            {
              name: "review",
              invocation: "/review",
              kind: "builtin",
              description: "Native review",
            },
          ],
        },
      },
    ],
    backends: [codex, { ...backendInfo("pi"), path: "pi.exe", available: true }],
    settings: defaultWorkbenchSettings(),
    tasks: [],
    teams: [],
    approvals: [],
  };
}

describe("CLI discovery IPC", () => {
  it.each([undefined, "codex"] as const)(
    "dispatches a %s request to the shared service",
    async (backend) => {
      const detected = [{ ...backendInfo("codex"), path: "codex.exe", available: true }];
      const detect = vi.fn(async () => detected);
      expect(await setup({}, {}, { detect })("detectBackends", backend)).toEqual(detected);
      expect(detect).toHaveBeenCalledExactlyOnceWith(
        backend === undefined ? undefined : [backend],
        {
          force: true,
        },
      );
    },
  );

  it.each([null, 123, {}, "unknown", "Codex"])(
    "rejects an invalid single CLI before discovery: %s",
    async (backend) => {
      const detect = vi.fn(async () => []);
      await expect(setup({}, {}, { detect })("detectBackends", backend)).rejects.toThrow();
      expect(detect).not.toHaveBeenCalled();
    },
  );

  it("waits for the requested check but returns without waiting for native title synchronization", async () => {
    const detection = deferred<BackendInfo[]>();
    const titles = deferred<void>();
    const refreshSessionTitles = vi.fn(() => titles.promise);
    const invoke = setup({}, { refreshSessionTitles }, { detect: () => detection.promise });
    let returned = false;
    const response = invoke("detectBackends", "pi").then((result) => {
      returned = true;
      return result;
    });
    await Promise.resolve();
    expect(returned).toBe(false);
    detection.resolve([backendInfo("pi")]);
    expect(await response).toEqual([backendInfo("pi")]);
    expect(refreshSessionTitles).toHaveBeenCalledTimes(1);
    titles.resolve();
  });

  it("saves settings before background detection and checks only the changed launch configurations", async () => {
    const snapshot = { settings: defaultWorkbenchSettings() };
    const detection = deferred<BackendInfo[]>();
    const detect = vi.fn(() => detection.promise);
    const refreshSessionTitles = vi.fn(async () => {});
    const saveSettings = vi.fn(async (settings: WorkbenchSettings) => {
      snapshot.settings = structuredClone(settings);
    });
    const changed = structuredClone(snapshot.settings);
    changed.backends.codex.executable = "new-codex.exe";
    changed.backends.pi.enabled = false;
    const invoke = setup(snapshot, { saveSettings, refreshSessionTitles }, { detect });
    expect(await invoke("saveSettings", changed)).toBeUndefined();
    expect(saveSettings).toHaveBeenCalledExactlyOnceWith(changed);
    expect(detect).toHaveBeenCalledExactlyOnceWith(["codex", "pi"]);
    expect(refreshSessionTitles).not.toHaveBeenCalled();
    detection.resolve([]);
    await Promise.resolve();
    expect(refreshSessionTitles).toHaveBeenCalledTimes(1);
  });

  it("does not redetect installations after changing language, model, policy or default backend", async () => {
    const snapshot = { settings: defaultWorkbenchSettings() };
    const detect = vi.fn(async () => []);
    const changed = structuredClone(snapshot.settings);
    changed.language = "en-US";
    changed.defaultBackend = "pi";
    changed.backends.codex.model = "new-model";
    changed.backends.claude.permissionMode = "full-access";
    await setup(
      snapshot,
      {
        saveSettings: async (settings: WorkbenchSettings) => {
          snapshot.settings = settings;
        },
      },
      { detect },
    )("saveSettings", changed);
    expect(detect).not.toHaveBeenCalled();
  });

  it("shares the in-flight probe between a dirty settings save and the following manual single CLI check", async () => {
    const snapshot = {
      revision: 0,
      settings: defaultWorkbenchSettings(),
      backends: BACKEND_IDS.map((id) => backendInfo(id)),
      projects: [],
      sessions: [],
      tasks: [],
      teams: [],
      approvals: [],
    };
    const pending = deferred<BackendInfo>();
    const probe = vi.fn(() => pending.promise);
    const host = {
      snapshot: () => structuredClone(snapshot),
      discoveryState: () =>
        structuredClone({
          settings: snapshot.settings,
          backends: snapshot.backends,
          sessions: snapshot.sessions,
        }),
      setBackends: (backends: BackendInfo[]) => {
        snapshot.backends = backends;
      },
      saveSettings: async (settings: WorkbenchSettings) => {
        snapshot.settings = structuredClone(settings);
      },
      refreshSessionTitles: vi.fn(async () => {}),
    };
    const discovery = new BackendDiscovery(host, probe);
    try {
      const invoke = setup(snapshot, host, discovery);
      const changed = structuredClone(snapshot.settings);
      changed.backends.codex.executable = "configured-codex.exe";
      await invoke("saveSettings", changed);
      const response = invoke("detectBackends", "codex");
      expect(probe).toHaveBeenCalledTimes(1);
      pending.resolve({
        ...backendInfo("codex"),
        path: changed.backends.codex.executable,
        version: "stable",
        available: true,
      });
      expect(await response).toMatchObject([
        { id: "codex", path: "configured-codex.exe", available: true, detecting: false },
      ]);
      expect(probe).toHaveBeenCalledTimes(1);
    } finally {
      discovery.dispose();
    }
  });
});

describe("conversation archive IPC", () => {
  it.each(["archiveSession", "restoreSession"])("validates and dispatches %s", async (method) => {
    const action = vi.fn(async () => {});
    const invoke = setup({}, { [method]: action });
    await invoke(method, "session");
    expect(action).toHaveBeenCalledExactlyOnceWith("session");
    await expect(invoke(method, { id: "session" })).rejects.toThrow();
    expect(action).toHaveBeenCalledTimes(1);
  });
});

describe("native command IPC", () => {
  it("seeds the session's live list before reading the shared catalog and forces refresh", async () => {
    const current = catalogSnapshot();
    const updateCommandCatalog = vi.fn();
    const invoke = setup(current, { updateCommandCatalog });
    expect(await invoke("backendCommands", "codex", "session")).toEqual({
      commands: [{ name: "fresh", invocation: "/fresh", description: "Fresh", kind: "command" }],
    });
    expect(seedBackendCommands).toHaveBeenCalledExactlyOnceWith(
      "codex",
      current.backends[0],
      "D:/worktree",
      { commands: current.sessions[0]!.nativeCommands!.commands },
    );
    expect(readBackendCommands).toHaveBeenCalledExactlyOnceWith(
      "codex",
      current.backends[0],
      "D:/worktree",
      false,
    );
    expect(vi.mocked(seedBackendCommands).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(readBackendCommands).mock.invocationCallOrder[0]!,
    );
    await invoke("backendCommands", "codex", "session", true);
    expect(readBackendCommands).toHaveBeenLastCalledWith(
      "codex",
      current.backends[0],
      "D:/worktree",
      true,
    );
    expect(updateCommandCatalog).toHaveBeenCalledWith({
      backend: "codex",
      identity: backendCommandCatalogIdentity(current.backends[0], "D:/worktree"),
      catalog: expect.objectContaining({ commands: expect.any(Array) }),
    });
    await invoke("backendCommands", "pi", "session");
    expect(readBackendCommands).toHaveBeenLastCalledWith(
      "pi",
      current.backends[1],
      "D:/worktree",
      false,
    );
    await expect(invoke("backendCommands", "codex", "missing")).rejects.toThrow("不存在");
  });
  it("preloads every enabled backend for a project before any session exists", async () => {
    const current = catalogSnapshot();
    current.sessions = [];
    const invoke = setup(current);
    await invoke("backendCommands", "pi", "project");
    expect(readBackendCommands).toHaveBeenCalledExactlyOnceWith(
      "pi",
      current.backends[1],
      "D:/project",
      false,
    );
    await expect(invoke("backendCommands", "pi", "missing")).rejects.toThrow("不存在");
  });
  it("uses a pending agent and rejects a disabled CLI before launching a probe", async () => {
    const current = catalogSnapshot();
    Object.assign(current.sessions[0]!, { pendingConfiguration: { backend: "pi" } });
    const invoke = setup(current);
    await invoke("backendCommands", "pi", "session");
    expect(readBackendCommands).toHaveBeenCalledExactlyOnceWith(
      "pi",
      current.backends[1],
      "D:/worktree",
      false,
    );
    expect(seedBackendCommands).not.toHaveBeenCalled();
    current.settings.backends.pi.enabled = false;
    await expect(invoke("backendCommands", "pi", "session")).rejects.toThrow("已关闭");
    expect(readBackendCommands).toHaveBeenCalledTimes(1);
  });
  it("preserves selected native skill identity through the send boundary", async () => {
    const send = vi.fn(async () => {});
    const command = {
      backend: "codex",
      invocation: "$test",
      path: "D:/project/.agents/skills/test/SKILL.md",
    };
    await setup({}, { send })("send", { sessionId: "session", text: "$test verify", command });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "session", text: "$test verify", command }),
    );
  });
});

describe("native option IPC", () => {
  it.each([
    [undefined, homedir()],
    ["project", "D:/project"],
    ["session", "D:/worktree"],
  ] as const)("reads the %s context without copying conversation history", async (id, cwd) => {
    const current = catalogSnapshot();
    Object.defineProperty(current.sessions[0], "messages", {
      get: () => {
        throw new Error("Catalog lookup must not read conversation messages.");
      },
    });
    const context = catalogHost(current);
    const catalogContext = vi.fn(context.catalogContext.bind(context));
    const snapshot = vi.fn(() => {
      throw new Error("Catalog IPC must not clone the full snapshot.");
    });
    await setup(current, { snapshot, catalogContext })("backendOptions", "codex", id);
    expect(catalogContext).toHaveBeenCalledExactlyOnceWith("codex", id);
    expect(readBackendOptions).toHaveBeenCalledExactlyOnceWith(
      "codex",
      "codex.exe",
      cwd,
      false,
      current.backends[0],
    );
    expect(snapshot).not.toHaveBeenCalled();
  });

  it.each([undefined, false, true])("preserves an optional %s refresh flag", async (refresh) => {
    const current = catalogSnapshot();
    await setup(current)("backendOptions", "codex", "session", refresh);
    expect(readBackendOptions).toHaveBeenCalledExactlyOnceWith(
      "codex",
      "codex.exe",
      "D:/worktree",
      refresh === true,
      current.backends[0],
    );
  });

  it("returns unified product permissions while retaining native models and cache status", async () => {
    const native: BackendOptions = {
      models: [{ id: "cached-model", label: "Cached model", reasoningEfforts: ["low", "high"] }],
      agentModes: [{ id: "build", label: "Build" }],
      defaultAgent: "build",
      permissionModes: [{ id: "native-full", label: "Native full" }],
      defaultModel: "cached-model",
      defaultPermission: "native-full",
      defaultReasoningEffort: "high",
      metadata: {
        identity: "configuration-fingerprint",
        updatedAt: 100,
        stale: true,
        refreshing: true,
        error: "CLI temporarily offline",
      },
    };
    vi.mocked(readBackendOptions).mockResolvedValueOnce(native);
    expect(await setup(catalogSnapshot())("backendOptions", "codex", "session")).toEqual({
      ...native,
      permissionModes: unifiedPermissionChoices(),
      defaultPermission: DEFAULT_PERMISSION_MODE,
    });
    expect(native.defaultPermission).toBe("native-full");
    expect(native.metadata).toMatchObject({ stale: true, refreshing: true, updatedAt: 100 });
  });

  it("allows reading a known-path cache while the installation is offline", async () => {
    const current = catalogSnapshot();
    Object.assign(current.backends[0]!, { available: false, error: "CLI temporarily offline" });
    const detect = vi.fn(async () => []);
    expect(
      await setup(current, {}, { detect })("backendOptions", "codex", "session"),
    ).toMatchObject({
      defaultModel: "native-model",
    });
    expect(readBackendOptions).toHaveBeenCalledExactlyOnceWith(
      "codex",
      "codex.exe",
      "D:/worktree",
      false,
      current.backends[0],
    );
    expect(detect).not.toHaveBeenCalled();
  });
});

describe("catalog IPC validation", () => {
  it("reads a known-path command catalog while the CLI is offline", async () => {
    const current = catalogSnapshot();
    Object.assign(current.backends[0]!, { available: false, error: "CLI temporarily offline" });
    const detect = vi.fn(async () => []);
    await setup(current, {}, { detect })("backendCommands", "codex", "session");
    expect(readBackendCommands).toHaveBeenCalledExactlyOnceWith(
      "codex",
      current.backends[0],
      "D:/worktree",
      false,
    );
    expect(detect).not.toHaveBeenCalled();
  });

  it.each([null, 0, "false", {}])(
    "rejects a nonboolean refresh before any read: %s",
    async (value) => {
      const invoke = setup(catalogSnapshot());
      await expect(invoke("backendOptions", "codex", "session", value)).rejects.toThrow(
        "无效的布尔参数",
      );
      await expect(invoke("backendCommands", "codex", "session", value)).rejects.toThrow(
        "无效的布尔参数",
      );
      expect(readBackendOptions).not.toHaveBeenCalled();
      expect(readBackendCommands).not.toHaveBeenCalled();
      expect(seedBackendCommands).not.toHaveBeenCalled();
    },
  );

  it.each(["backendOptions", "backendCommands"])(
    "rejects unknown, disabled and pathless contexts for %s",
    async (method) => {
      const current = catalogSnapshot();
      const invoke = setup(current);
      await expect(invoke(method, "unknown", "session")).rejects.toThrow("不支持");
      await expect(invoke(method, "codex", "missing")).rejects.toThrow("不存在");
      await expect(invoke(method, "codex", {})).rejects.toThrow("无效的文本参数");
      current.settings.backends.codex.enabled = false;
      await expect(invoke(method, "codex", "session")).rejects.toThrow("已关闭");
      const missing = catalogSnapshot();
      missing.backends[0]!.path = null;
      await expect(setup(missing)(method, "codex", "session")).rejects.toThrow("CLI 不可用");
      expect(readBackendOptions).not.toHaveBeenCalled();
      expect(readBackendCommands).not.toHaveBeenCalled();
      expect(seedBackendCommands).not.toHaveBeenCalled();
    },
  );
});

describe("renderer performance IPC dispatch", () => {
  it("dispatches a batch through the numerical diagnostics boundary", async () => {
    const record = vi
      .spyOn(performanceIpc, "recordRendererPerformance")
      .mockImplementation(() => {});
    const samples = [
      { name: "renderer.workspace.first_paint", durationMs: 42, dimensions: { sessions: 2 } },
    ];
    expect(await setup()("recordPerformance", samples)).toBeUndefined();
    expect(record).toHaveBeenCalledExactlyOnceWith(samples);
  });

  it("rejects an unrelated sender before accepting renderer diagnostic samples", async () => {
    const record = vi
      .spyOn(performanceIpc, "recordRendererPerformance")
      .mockImplementation(() => {});
    setup();
    const handler = handles.get(WORKBENCH_IPC.invoke)!;
    await expect(handler({ sender: {}, senderFrame: {} }, "recordPerformance", [])).rejects.toThrow(
      "无效的应用窗口",
    );
    expect(record).not.toHaveBeenCalled();
  });
});

describe("optional IPC booleans", () => {
  it.each([undefined, true, false])("preserves the %s diff side", async (staged) => {
    await setup()("projectDiffPatch", "project", "a.txt", undefined, "modified", staged);
    expect(projectDiffPatch).toHaveBeenCalledExactlyOnceWith(
      {},
      "project",
      "a.txt",
      undefined,
      "modified",
      staged,
    );
  });

  it.each([undefined, true, false])("preserves the %s thumbnail option", async (thumbnail) => {
    await setup()("attachmentPreview", "D:\\oint-data\\attachments\\a.png", thumbnail);
    expect(attachmentPreview).toHaveBeenCalledExactlyOnceWith(
      "D:\\oint-data",
      "D:\\oint-data\\attachments\\a.png",
      thumbnail,
    );
  });

  it.each([null, 0, "false", {}])("rejects a nonboolean option: %s", async (invalid) => {
    const invoke = setup();
    await expect(
      invoke("projectDiffPatch", "project", "a.txt", undefined, "modified", invalid),
    ).rejects.toThrow("无效的布尔参数");
    await expect(invoke("attachmentPreview", "a.png", invalid)).rejects.toThrow("无效的布尔参数");
    expect(projectDiffPatch).not.toHaveBeenCalled();
    expect(attachmentPreview).not.toHaveBeenCalled();
  });
});
