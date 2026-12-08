import { beforeEach, describe, expect, it, vi } from "vitest";
import { WORKBENCH_IPC } from "@/shared/workbench";
import { observeBackendCommands, readBackendCommands } from "./commands";
import { attachmentPreview } from "./io";
import { registerWorkbenchIpc } from "./ipc";
import { projectDiffPatch } from "./project-diff";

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
  observeBackendCommands: vi.fn(),
  readBackendCommands: vi.fn(async () => ({
    commands: [{ name: "fresh", invocation: "/fresh", description: "Fresh", kind: "command" }],
  })),
}));

function setup(snapshot: unknown = {}, overrides: Record<string, unknown> = {}) {
  const frame = {};
  const contents = { mainFrame: frame };
  const host = {
    dataDir: "D:\\oint-data",
    snapshot: () => snapshot,
    updateCommandCatalog: vi.fn(),
    ...overrides,
  };
  registerWorkbenchIpc(
    host as never,
    () => ({ webContents: contents }) as never,
    async () => {},
    {} as never,
  );
  const handler = handles.get(WORKBENCH_IPC.invoke);
  if (!handler) throw new Error("Missing IPC invoke handler");
  return (method: string, ...args: unknown[]) =>
    handler({ sender: contents, senderFrame: frame }, method, ...args);
}

beforeEach(() => vi.clearAllMocks());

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
  function snapshot() {
    return {
      projects: [{ id: "project", path: "D:/project" }],
      sessions: [
        {
          id: "session",
          projectId: "project",
          backend: "codex",
          cwd: "D:/worktree",
          nativeCommands: {
            backend: "codex",
            identity: "codex.exe",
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
      backends: [
        { id: "codex", path: "codex.exe", version: "test", available: true },
        { id: "pi", path: "pi.exe", available: true },
      ],
      settings: { backends: { codex: { enabled: true }, pi: { enabled: true } } },
    };
  }
  it("uses the session's live list and forces a fresh native read on refresh", async () => {
    const current = snapshot();
    const updateCommandCatalog = vi.fn();
    const invoke = setup(current, { updateCommandCatalog });
    expect(await invoke("backendCommands", "codex", "session")).toEqual({
      commands: current.sessions[0]!.nativeCommands.commands,
    });
    expect(readBackendCommands).not.toHaveBeenCalled();
    expect(observeBackendCommands).toHaveBeenCalledExactlyOnceWith(
      "codex",
      current.backends[0],
      "D:/worktree",
      { commands: current.sessions[0]!.nativeCommands.commands },
    );
    await invoke("backendCommands", "codex", "session", true);
    expect(readBackendCommands).toHaveBeenCalledExactlyOnceWith(
      "codex",
      current.backends[0],
      "D:/worktree",
      true,
    );
    expect(updateCommandCatalog).toHaveBeenCalledWith({
      backend: "codex",
      identity: JSON.stringify(["codex.exe", "test", "D:/worktree"]),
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
    const current = snapshot();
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
    const current = snapshot();
    Object.assign(current.sessions[0]!, { pendingConfiguration: { backend: "pi" } });
    const invoke = setup(current);
    await invoke("backendCommands", "pi", "session");
    expect(readBackendCommands).toHaveBeenCalledExactlyOnceWith(
      "pi",
      current.backends[1],
      "D:/worktree",
      false,
    );
    current.settings.backends.pi.enabled = false;
    await expect(invoke("backendCommands", "pi", "session")).rejects.toThrow("不可用");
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
