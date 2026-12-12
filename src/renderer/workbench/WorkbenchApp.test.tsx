import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type AgentCommandCatalogUpdate,
  type Attachment,
  BACKEND_IDS,
  BACKEND_LABELS,
  type BackendOptions,
  type BackendOptionsUpdate,
  backendCatalogIdentity,
  backendCommandCatalogIdentity,
  backendOptionsCatalogIdentity,
  emptyUsageReport,
  type UsageStatsReport,
  type WorkbenchApi,
  type WorkbenchSession,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import { strings } from "./strings";
import { WorkbenchApp } from "./WorkbenchApp";

const text = strings("en-US");

const createdAt = 1_730_000_000_000;

const openCodeCatalog: BackendOptions = {
  models: [
    {
      id: "anthropic/claude-sonnet-4-5",
      label: "Claude Sonnet · Anthropic",
      reasoningEfforts: ["low", "high", "review-deep"],
    },
    { id: "openai/gpt-5", label: "GPT · OpenAI", reasoningEfforts: [] },
  ],
  permissionModes: [],
  agentModes: [
    { id: "build", label: "Build", description: "Make changes in the workspace." },
    { id: "plan", label: "Plan", description: "Inspect and plan the work." },
    { id: "team-review", label: "Team Review", description: "Custom project agent." },
  ],
  defaultModel: "anthropic/claude-sonnet-4-5",
  defaultPermission: "",
  defaultAgent: "build",
};

function session(overrides: Partial<WorkbenchSession> = {}): WorkbenchSession {
  return {
    id: "parent",
    projectId: "project",
    backend: "claude",
    title: "Review changes",
    titleSource: "prompt",
    createdAt,
    updatedAt: createdAt,
    status: "idle",
    model: "",
    permissionMode: "default",
    messages: [],
    ...overrides,
  };
}

function fixture(overrides: Partial<WorkbenchSnapshot> = {}): WorkbenchSnapshot {
  return {
    revision: 1,
    projects: [{ id: "project", name: "Example", path: "D:\\work\\example", createdAt }],
    sessions: [session()],
    tasks: [],
    teams: [],
    approvals: [],
    settings: {
      language: "en-US",
      theme: "light",
      backends: {
        claude: { executable: "", model: "", permissionMode: "" },
        codex: { executable: "", model: "", permissionMode: "" },
        pi: { executable: "", model: "", permissionMode: "" },
        antigravity: { executable: "", model: "", permissionMode: "" },
        opencode: { executable: "", model: "", permissionMode: "" },
      },
    },
    backends: BACKEND_IDS.map((id) => ({
      id,
      label: BACKEND_LABELS[id],
      available: true,
      path: `C:\\cli\\${id}.cmd`,
      version: "1.0",
      capabilities: { images: true, resume: true, delegation: true },
    })),
    ...overrides,
  };
}

function mockApi(initial: WorkbenchSnapshot) {
  let current = initial;
  const listeners = new Set<(snapshot: WorkbenchSnapshot) => void>();
  const publish = (next: WorkbenchSnapshot) => {
    current = next;
    for (const listener of listeners) listener(next);
  };
  const api: WorkbenchApi = {
    backgroundTasks: vi.fn(async () => []),
    updateState: vi.fn(async () => ({
      status: "idle" as const,
      currentVersion: "0.1.0",
    })),
    subscribeUpdates: vi.fn(() => () => {}),
    checkForUpdates: vi.fn(async () => ({
      status: "up-to-date" as const,
      currentVersion: "0.1.0",
    })),
    downloadUpdate: vi.fn(async () => ({
      status: "downloaded" as const,
      currentVersion: "0.1.0",
    })),
    installUpdate: vi.fn(async () => {}),
    createTerminal: vi.fn(async () => ({ id: "terminal", pid: 1, cwd: "" })),
    writeTerminal: vi.fn(),
    resizeTerminal: vi.fn(),
    closeTerminal: vi.fn(async () => {}),
    readyTerminal: vi.fn(),
    subscribeTerminal: vi.fn(() => () => {}),
    listProjectFiles: vi.fn(async () => ({ entries: [], truncated: false })),
    readProjectFile: vi.fn(async (projectId, path) => ({
      path,
      size: projectId.length,
      kind: "text" as const,
      content: "file content",
    })),
    projectDiff: vi.fn(async () => ({
      git: true,
      files: [],
      added: 0,
      removed: 0,
      truncated: false,
    })),
    projectDiffPatch: vi.fn(async () => ""),
    gitStage: vi.fn(async () => ({
      git: true,
      files: [],
      added: 0,
      removed: 0,
      truncated: false,
    })),
    gitUnstage: vi.fn(async () => ({
      git: true,
      files: [],
      added: 0,
      removed: 0,
      truncated: false,
    })),
    gitCommit: vi.fn(async () => ({
      git: true,
      files: [],
      added: 0,
      removed: 0,
      truncated: false,
    })),
    gitBranches: vi.fn(async () => ({ local: [], remote: [], tags: [] })),
    gitCheckout: vi.fn(async () => ({
      git: true,
      files: [],
      added: 0,
      removed: 0,
      truncated: false,
    })),
    gitCreateBranch: vi.fn(async () => ({
      git: true,
      files: [],
      added: 0,
      removed: 0,
      truncated: false,
    })),
    gitPull: vi.fn(async () => ({
      git: true,
      files: [],
      added: 0,
      removed: 0,
      truncated: false,
    })),
    gitPush: vi.fn(async () => ({
      git: true,
      files: [],
      added: 0,
      removed: 0,
      truncated: false,
    })),
    gitFetch: vi.fn(async () => ({
      git: true,
      files: [],
      added: 0,
      removed: 0,
      truncated: false,
    })),
    snapshot: vi.fn(async () => current),
    usageStats: vi.fn(async () => emptyUsageReport(createdAt)),
    subscribe: vi.fn((callback) => {
      listeners.add(callback);
      return () => listeners.delete(callback);
    }),
    detectBackends: vi.fn(async () => current.backends),
    backendCommands: vi.fn(async () => ({ commands: [] })),
    subscribeBackendCommands: vi.fn(() => () => {}),
    subscribeBackendOptions: vi.fn(() => () => {}),
    backendOptions: vi.fn(async (backend) => ({
      models: [{ id: `${backend}-test-model`, label: "Test model" }],
      permissionModes:
        backend === "pi" || backend === "opencode"
          ? []
          : [{ id: backend === "claude" ? "plan" : ":read-only", label: "Read only" }],
      ...(backend === "opencode"
        ? {
            agentModes: [
              { id: "build", label: "Build" },
              { id: "plan", label: "Plan" },
            ],
            defaultAgent: "build",
          }
        : {}),
      defaultModel: `${backend}-configured-model`,
      defaultPermission: backend === "pi" || backend === "opencode" ? "" : "configured-permissions",
    })),
    saveSettings: vi.fn(async (settings) =>
      publish({ ...current, settings, revision: current.revision + 1 }),
    ),
    pickProject: vi.fn(async () => null),
    pickProjectDirectory: vi.fn(async () => null),
    pickProjectIcon: vi.fn(async () => null),
    addProject: vi.fn(async (path, appearance) => {
      const created = {
        id: "added",
        name: appearance?.name ?? "Added",
        path,
        createdAt,
        ...(appearance?.icon ? { icon: appearance.icon } : {}),
      };
      publish({
        ...current,
        projects: [...current.projects, created],
        revision: current.revision + 1,
      });
      return created;
    }),
    updateProject: vi.fn(async (id, appearance) => {
      const updated = {
        ...current.projects.find((project) => project.id === id)!,
        ...appearance,
        icon: appearance.icon,
      };
      publish({
        ...current,
        revision: current.revision + 1,
        projects: current.projects.map((project) => (project.id === id ? updated : project)),
      });
      return updated;
    }),
    removeProject: vi.fn(async (id) => {
      const ids = new Set(
        current.sessions.filter((session) => session.projectId === id).map((session) => session.id),
      );
      publish({
        ...current,
        revision: current.revision + 1,
        projects: current.projects.filter((project) => project.id !== id),
        sessions: current.sessions.filter((session) => !ids.has(session.id)),
        tasks: current.tasks.filter(
          (task) => !ids.has(task.parentSessionId) && !ids.has(task.childSessionId),
        ),
        teams: current.teams.filter((team) => team.projectId !== id),
        approvals: current.approvals.filter((approval) => !ids.has(approval.sessionId)),
      });
    }),
    createSession: vi.fn(async (input) => {
      const created = session({ ...input, id: "created", title: "New task" });
      publish({
        ...current,
        sessions: [...current.sessions, created],
        revision: current.revision + 1,
      });
      return created;
    }),
    renameSession: vi.fn(async (id, title) => {
      publish({
        ...current,
        revision: current.revision + 1,
        sessions: current.sessions.map((session) =>
          session.id === id ? { ...session, title } : session,
        ),
      });
    }),
    configureSession: vi.fn(async (id, configuration) => {
      const existing = current.sessions.find((session) => session.id === id)!;
      const backend = configuration.backend ?? existing.backend;
      const updated = {
        ...existing,
        pendingConfiguration: {
          model: configuration.model,
          permissionMode: configuration.permissionMode,
          reasoningEffort: configuration.reasoningEffort,
          ...(backend === "opencode" ? { agent: configuration.agent ?? "" } : {}),
          ...(backend !== existing.backend ? { backend } : {}),
        },
      };
      publish({
        ...current,
        revision: current.revision + 1,
        sessions: current.sessions.map((session) => (session.id === id ? updated : session)),
      });
      return updated;
    }),
    archiveSession: vi.fn(async (id) => {
      publish({
        ...current,
        revision: current.revision + 1,
        sessions: current.sessions.map((item) =>
          item.id === id ? { ...item, archivedAt: Date.now() } : item,
        ),
      });
    }),
    restoreSession: vi.fn(async (id) => {
      publish({
        ...current,
        revision: current.revision + 1,
        sessions: current.sessions.map((item) =>
          item.id === id ? { ...item, archivedAt: undefined } : item,
        ),
      });
    }),
    deleteSession: vi.fn(async (id) => {
      publish({
        ...current,
        revision: current.revision + 1,
        sessions: current.sessions.filter((session) => session.id !== id),
      });
    }),
    teamDetail: vi.fn(async () => ({ tasks: [], messages: [] })),
    teamAction: vi.fn(async () => ({ teamId: "team", text: "" })),
    send: vi.fn(async () => {}),
    sendQueuedMessage: vi.fn(async () => {}),
    removeQueuedMessage: vi.fn(async (sessionId, messageId) => {
      const target = current.sessions.find((item) => item.id === sessionId);
      const message = target?.pendingMessages?.find((item) => item.id === messageId);
      publish({
        ...current,
        revision: current.revision + 1,
        sessions: current.sessions.map((item) =>
          item.id === sessionId
            ? {
                ...item,
                pendingMessages: item.pendingMessages?.filter((entry) => entry.id !== messageId),
              }
            : item,
        ),
      });
      return message;
    }),
    stop: vi.fn(async () => {}),
    respondApproval: vi.fn(async () => {}),
    pickAttachments: vi.fn(async () => []),
    importAttachments: vi.fn(async () => []),
    importAttachmentData: vi.fn(async () => ({
      id: "paste",
      name: "image.png",
      path: "D:\\state\\attachments\\image.png",
      mimeType: "image/png",
      size: 12,
    })),
    attachmentPreview: vi.fn(async () => "data:image/png;base64,iVBORw0KGgo="),
    toolImagePreview: vi.fn(async () => "data:image/png;base64,iVBORw0KGgo="),
    filePath: vi.fn(() => ""),
    openPath: vi.fn(async () => {}),
    workspaceOpeners: vi.fn(async () => [
      { id: "explorer" as const, label: "File Explorer" },
      { id: "vscode" as const, label: "VS Code" },
      { id: "winc" as const, label: "Winc" },
    ]),
    openWorkspace: vi.fn(async () => {}),
    window: vi.fn(async () => {}),
  };
  return { api, publish };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("oint.workbench.session", "parent");
});
afterEach(() => {
  act(() => {
    toast.dismiss();
  });
  cleanup();
  vi.restoreAllMocks();
  document.documentElement.classList.remove("dark");
  document.documentElement.removeAttribute("style");
  delete document.documentElement.dataset.themeStyle;
});

async function openChoice(control: HTMLElement) {
  await waitFor(() => expect(control.hasAttribute("disabled")).toBe(false));
  fireEvent.click(control);
  const list = await waitFor(() => {
    const id = control.getAttribute("aria-controls");
    const target = id ? document.getElementById(id) : undefined;
    const list =
      target?.getAttribute("role") === "listbox"
        ? target
        : (target?.querySelector<HTMLElement>('[role="listbox"]') ??
          screen.getAllByRole("listbox").at(-1));
    expect(list?.getAttribute("role")).toBe("listbox");
    return list!;
  });
  await waitFor(() =>
    expect(list.closest(".wb-choice-popup")?.contains(document.activeElement)).toBe(true),
  );
  return list;
}

async function choose(control: HTMLElement, value: string) {
  const list = await openChoice(control);
  const option = within(list)
    .getAllByRole("option")
    .find((item) => item.dataset.value === value);
  expect(option, `Missing option: ${value}`).toBeTruthy();
  fireEvent.pointerDown(option!, { pointerType: "mouse", button: 0 });
  fireEvent.click(option!);
  await waitFor(() => expect(control.getAttribute("aria-expanded")).toBe("false"));
}

async function closeChoice(control: HTMLElement) {
  fireEvent.keyDown(document.activeElement ?? control, { key: "Escape" });
  await waitFor(() => expect(control.getAttribute("aria-expanded")).toBe("false"));
}

async function openComposerPicker() {
  const control = await screen.findByRole("combobox", { name: text.model });
  if (control.getAttribute("aria-expanded") !== "true") await openChoice(control);
  return control;
}

async function chooseReasoning(name: string) {
  const control = await openComposerPicker();
  fireEvent.click(
    within(screen.getByRole("group", { name: text.reasoningEffort })).getByRole("radio", {
      name,
    }),
  );
  await waitFor(() => expect(control.getAttribute("aria-expanded")).toBe("false"));
}

function pickFile(file: File) {
  vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
  fireEvent.click(screen.getByRole("button", { name: text.attach }));
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("The official composer file input is missing");
  fireEvent.change(input, { target: { files: [file] } });
}

function attachmentItem(name: string) {
  const root = screen.getByText(name).closest<HTMLElement>('[data-slot="attachment"]');
  if (!root) throw new Error(`Missing native attachment: ${name}`);
  return root;
}

async function findAttachment(name: string) {
  await screen.findByText(name);
  return attachmentItem(name);
}

function liveStatuses(container: HTMLElement) {
  return within(container)
    .queryAllByRole("status")
    .filter((node) => Boolean(node.textContent?.trim()) && !node.closest("[data-final-process]"));
}

function nativeTool(container: HTMLElement, name: string) {
  for (const group of container.querySelectorAll<HTMLButtonElement>(
    '[data-tool-group] > [data-slot="trace-collapsible-trigger"]',
  ))
    if (group.getAttribute("aria-expanded") === "false") fireEvent.click(group);
  const root = [...container.querySelectorAll<HTMLElement>("[data-native-tool-name]")].find(
    (node) => node.getAttribute("data-native-tool-name") === name,
  );
  const result = root?.querySelector<HTMLButtonElement>('[data-slot="trace-collapsible-trigger"]');
  if (!result) throw new Error(`Missing native tool ${name}`);
  return result;
}

describe("CLI workbench", () => {
  it("preloads current CLI commands before typing, loads switched agents on demand and reuses native changes", async () => {
    const initial = fixture();
    initial.settings.backends.pi.enabled = false;
    const { api, publish } = mockApi(initial);
    vi.mocked(api.backendCommands).mockImplementation(async (backend) => ({
      commands: [
        {
          name: `${backend}-ready`,
          invocation: `/${backend}-ready`,
          description: backend,
          kind: "command",
        },
      ],
    }));
    render(<WorkbenchApp api={api} />);
    await waitFor(() => expect(api.backendCommands).toHaveBeenCalledTimes(1));
    expect(api.backendCommands).toHaveBeenCalledWith("claude", "parent", false);
    expect(api.backendOptions).toHaveBeenCalledTimes(1);
    expect(api.backendOptions).toHaveBeenCalledWith("claude", "project");
    expect(screen.queryByRole("listbox")).toBeNull();
    const input = await screen.findByRole("textbox", { name: text.placeholder });
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "/" } });
    expect(screen.getByRole("option", { name: /\/claude-ready/ })).toBeTruthy();
    expect(screen.queryByText(text.commandsLoading)).toBeNull();
    act(() =>
      publish({
        ...initial,
        revision: 2,
        sessions: [
          session({
            pendingConfiguration: {
              backend: "codex",
              model: "",
              permissionMode: "",
              reasoningEffort: "",
            },
          }),
        ],
      }),
    );
    expect(await screen.findByRole("option", { name: /\/codex-ready/ })).toBeTruthy();
    expect(api.backendCommands).toHaveBeenCalledTimes(2);
    expect(api.backendCommands).toHaveBeenLastCalledWith("codex", "parent", false);
    expect(api.backendOptions).toHaveBeenCalledTimes(2);
    act(() => publish({ ...initial, revision: 3 }));
    expect(await screen.findByRole("option", { name: /\/claude-ready/ })).toBeTruthy();
    expect(api.backendCommands).toHaveBeenCalledTimes(2);
    expect(api.backendOptions).toHaveBeenCalledTimes(2);
    const nativeCommands = {
      backend: "codex" as const,
      identity: backendCatalogIdentity(initial.backends.find((item) => item.id === "codex")),
      commands: [
        {
          name: "changed",
          invocation: "/changed",
          description: "native change",
          kind: "command" as const,
        },
      ],
    };
    act(() =>
      publish({
        ...initial,
        revision: 4,
        sessions: [session({ backend: "codex", nativeCommands })],
      }),
    );
    expect(await screen.findByRole("option", { name: /\/changed/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /\/codex-ready/ })).toBeNull();
    expect(api.backendCommands).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.backendCommands).mock.calls.map(([backend]) => backend)).toEqual([
      "claude",
      "codex",
    ]);
  });

  it("preloads the default CLI for an empty project and the active CLI for a new worktree", async () => {
    const initial = fixture({ sessions: [] });
    initial.settings.defaultBackend = "codex";
    const { api, publish } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    await waitFor(() => expect(api.backendCommands).toHaveBeenCalledTimes(1));
    expect(api.backendCommands).toHaveBeenCalledWith("codex", "project", false);
    expect(api.backendOptions).toHaveBeenCalledWith("codex", "project");
    act(() => publish({ ...initial, revision: 2, sessions: [session({ cwd: "D:/worktree" })] }));
    await waitFor(() => expect(api.backendCommands).toHaveBeenCalledTimes(2));
    expect(api.backendCommands).toHaveBeenLastCalledWith("claude", "parent", false);
    act(() => publish({ ...initial, revision: 3, sessions: [session({ cwd: "D:/worktree" })] }));
    expect(api.backendCommands).toHaveBeenCalledTimes(2);
  });

  it("receives background command changes without rereading when the menu opens and unsubscribes on close", async () => {
    const initial = fixture();
    const { api } = mockApi(initial);
    let receive!: (update: AgentCommandCatalogUpdate) => void;
    const unsubscribe = vi.fn();
    vi.mocked(api.subscribeBackendCommands).mockImplementation((callback) => {
      receive = callback;
      return unsubscribe;
    });
    const view = render(<WorkbenchApp api={api} />);
    const input = await screen.findByRole("textbox", { name: text.placeholder });
    await waitFor(() => expect(api.backendCommands).toHaveBeenCalledTimes(1));
    act(() =>
      receive({
        backend: "claude",
        identity: backendCommandCatalogIdentity(initial.backends[0], initial.projects[0]!.path),
        catalog: {
          commands: [
            {
              name: "updated",
              invocation: "/updated",
              description: "From native CLI",
              kind: "command",
            },
          ],
        },
      }),
    );
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "/" } });
    expect(screen.getByRole("option", { name: /\/updated/ })).toBeTruthy();
    expect(api.backendCommands).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("applies background model updates to the mounted picker while preserving the selected model and draft", async () => {
    const initial = fixture({ sessions: [session({ model: "saved", reasoningEffort: "high" })] });
    const { api } = mockApi(initial);
    const catalog: BackendOptions = {
      models: [{ id: "saved", label: "Saved model", reasoningEfforts: ["high"] }],
      permissionModes: [],
      defaultModel: "saved",
      defaultPermission: "",
      metadata: { identity: "source-1", updatedAt: 100, stale: false, refreshing: false },
    };
    vi.mocked(api.backendOptions).mockResolvedValue(catalog);
    let receive!: (update: BackendOptionsUpdate) => void;
    const unsubscribe = vi.fn();
    vi.mocked(api.subscribeBackendOptions!).mockImplementation((callback) => {
      receive = callback;
      return unsubscribe;
    });
    const view = render(<WorkbenchApp api={api} />);
    const input = await screen.findByRole("textbox", { name: text.placeholder });
    const picker = screen.getByRole("combobox", { name: text.model });
    await waitFor(() => expect(picker.textContent).toContain("Saved model"));
    fireEvent.change(input, { target: { value: "Keep this unfinished task" } });
    const update: BackendOptionsUpdate = {
      backend: "claude",
      projectOrSessionId: "project",
      identity: backendOptionsCatalogIdentity(initial.backends[0], initial.projects[0]!.path),
      options: {
        ...catalog,
        models: [
          { id: "saved", label: "Updated saved model", reasoningEfforts: ["high"] },
          { id: "new", label: "New default model" },
        ],
        defaultModel: "new",
        metadata: { identity: "source-2", updatedAt: 200, stale: false, refreshing: false },
      },
    };
    act(() => receive({ ...update, identity: "retired-installation" }));
    expect(picker.textContent).toContain("Saved model");
    act(() => receive(update));
    await waitFor(() => expect(picker.textContent).toContain("Updated saved model"));
    act(() => receive({ ...update, options: catalog }));
    expect(picker.textContent).toContain("Updated saved model");
    expect(picker.dataset.value).toBe("saved");
    expect((input as HTMLTextAreaElement).value).toBe("Keep this unfinished task");
    expect(api.backendOptions).toHaveBeenCalledTimes(1);
    expect(api.configureSession).not.toHaveBeenCalled();
    expect(api.saveSettings).not.toHaveBeenCalled();
    view.unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("shares models in the project root and isolates a moved session's worktree catalog", async () => {
    const initial = fixture({ sessions: [session({ cwd: "D:\\work\\example" })] });
    const { api, publish } = mockApi(initial);
    vi.mocked(api.backendOptions).mockImplementation(async (_backend, context) => ({
      models: [{ id: "native", label: context === "parent" ? "Worktree model" : "Root model" }],
      permissionModes: [],
      defaultModel: "native",
      defaultPermission: "",
    }));
    let receive!: (update: BackendOptionsUpdate) => void;
    vi.mocked(api.subscribeBackendOptions!).mockImplementation((callback) => {
      receive = callback;
      return () => {};
    });
    render(<WorkbenchApp api={api} />);
    const picker = await screen.findByRole("combobox", { name: text.model });
    await waitFor(() => expect(picker.textContent).toContain("Root model"));
    expect(api.backendOptions).toHaveBeenCalledOnce();
    expect(api.backendOptions).toHaveBeenCalledWith("claude", "project");
    const worktree = "D:\\worktrees\\review";
    act(() => publish({ ...initial, revision: 2, sessions: [session({ cwd: worktree })] }));
    await waitFor(() => expect(picker.textContent).toContain("Worktree model"));
    expect(api.backendOptions).toHaveBeenCalledTimes(2);
    expect(api.backendOptions).toHaveBeenLastCalledWith("claude", "parent");
    const updated: BackendOptions = {
      models: [{ id: "native", label: "Root update" }],
      permissionModes: [],
      defaultModel: "native",
      defaultPermission: "",
    };
    act(() =>
      receive({
        backend: "claude",
        projectOrSessionId: "parent",
        identity: backendOptionsCatalogIdentity(initial.backends[0], initial.projects[0]!.path),
        options: updated,
      }),
    );
    expect(picker.textContent).toContain("Worktree model");
    act(() =>
      receive({
        backend: "claude",
        projectOrSessionId: "parent",
        identity: backendOptionsCatalogIdentity(initial.backends[0], worktree),
        options: { ...updated, models: [{ id: "native", label: "Worktree update" }] },
      }),
    );
    await waitFor(() => expect(picker.textContent).toContain("Worktree update"));
    act(() => publish({ ...initial, revision: 3 }));
    await waitFor(() => expect(picker.textContent).toContain("Root model"));
    expect(api.backendOptions).toHaveBeenCalledTimes(2);
    expect(api.configureSession).not.toHaveBeenCalled();
  });

  it("retains known models and commands when the installed CLI becomes unavailable", async () => {
    const initial = fixture();
    const { api, publish } = mockApi(initial);
    vi.mocked(api.backendCommands).mockResolvedValue({
      commands: [{ name: "cached", invocation: "/cached", description: "Saved", kind: "command" }],
    });
    render(<WorkbenchApp api={api} />);
    const input = await screen.findByRole("textbox", { name: text.placeholder });
    const picker = screen.getByRole("combobox", { name: text.model });
    await waitFor(() => expect(api.backendCommands).toHaveBeenCalledOnce());
    await waitFor(() => expect(picker.textContent).toContain("claude-configured-model"));
    act(() =>
      publish({
        ...initial,
        revision: 2,
        backends: initial.backends.map((info) =>
          info.id === "claude" ? { ...info, available: false, error: "CLI offline" } : info,
        ),
      }),
    );
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "/" } });
    expect(await screen.findByRole("option", { name: /\/cached/ })).toBeTruthy();
    expect(picker.textContent).toContain("claude-configured-model");
    expect(api.backendOptions).toHaveBeenCalledOnce();
    expect(api.backendCommands).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: text.send }).hasAttribute("disabled")).toBe(true);
    expect(api.send).not.toHaveBeenCalled();
  });

  it("revalidates models after re-enabling the same CLI installation and preserves its draft", async () => {
    const initial = fixture({ sessions: [session({ model: "saved" })] });
    const { api, publish } = mockApi(initial);
    let reads = 0;
    vi.mocked(api.backendOptions).mockImplementation(async () => ({
      models: [{ id: "saved", label: ++reads === 1 ? "Saved model" : "Changed while disabled" }],
      permissionModes: [],
      defaultModel: "saved",
      defaultPermission: "",
    }));
    render(<WorkbenchApp api={api} />);
    const input = await screen.findByRole("textbox", { name: text.placeholder });
    const picker = screen.getByRole("combobox", { name: text.model });
    await waitFor(() => expect(picker.textContent).toContain("Saved model"));
    expect(api.backendOptions).toHaveBeenCalledOnce();
    fireEvent.change(input, { target: { value: "Continue when enabled" } });
    act(() =>
      publish({
        ...initial,
        revision: 2,
        settings: {
          ...initial.settings,
          backends: {
            ...initial.settings.backends,
            claude: { ...initial.settings.backends.claude, enabled: false },
          },
        },
        backends: initial.backends.map((info) =>
          info.id === "claude" ? { ...info, available: false } : info,
        ),
      }),
    );
    expect(screen.getByRole("button", { name: text.send }).hasAttribute("disabled")).toBe(true);
    act(() => publish({ ...initial, revision: 3 }));
    await waitFor(() => expect(picker.textContent).toContain("Changed while disabled"));
    expect(vi.mocked(api.backendOptions).mock.calls).toEqual([
      ["claude", "project"],
      ["claude", "project"],
    ]);
    expect((input as HTMLTextAreaElement).value).toBe("Continue when enabled");
    expect(api.configureSession).not.toHaveBeenCalled();
    expect(api.send).not.toHaveBeenCalled();
  });

  it("keeps the workspace shell, saved selection and window controls while the initial snapshot is pending", async () => {
    localStorage.setItem("oint.workbench.project", "project");
    const pending = deferred<WorkbenchSnapshot>();
    const { api } = mockApi(fixture());
    vi.mocked(api.snapshot).mockReturnValueOnce(pending.promise);
    const startupText = strings("zh-CN");
    const { container } = render(<WorkbenchApp api={api} />);

    const shell = container.querySelector<HTMLElement>("[data-workbench-startup]");
    expect(shell?.classList.contains("wb-app")).toBe(true);
    expect(shell?.querySelector(".wb-layout > .wb-sidebar")).toBeTruthy();
    expect(shell?.querySelector(".wb-layout > .wb-main")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe(startupText.loading);
    expect(screen.getByRole("status").closest("aside")).toBeTruthy();
    expect(container.querySelector(".wb-loading-screen")).toBeNull();
    expect(localStorage.getItem("oint.workbench.session")).toBe("parent");
    expect(localStorage.getItem("oint.workbench.project")).toBe("project");
    expect(api.backendOptions).not.toHaveBeenCalled();
    expect(api.backendCommands).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: startupText.minimize }));
    fireEvent.click(screen.getByRole("button", { name: startupText.maximize }));
    fireEvent.click(screen.getByRole("button", { name: startupText.closeWindow }));
    await waitFor(() => expect(api.window).toHaveBeenCalledTimes(3));
    expect(vi.mocked(api.window).mock.calls).toEqual([["minimize"], ["maximize"], ["close"]]);
    expect(container.querySelector("[data-workbench-startup]")).toBe(shell);
    expect(localStorage.getItem("oint.workbench.session")).toBe("parent");
    expect(localStorage.getItem("oint.workbench.project")).toBe("project");
  });

  it("uses the cached dark palette and language before any snapshot arrives", () => {
    localStorage.setItem(
      "oint.workbench.appearance",
      JSON.stringify({
        theme: "dark",
        language: "en-US",
        themeStyles: { light: "sand", dark: "blue" },
      }),
    );
    const { api } = mockApi(fixture());
    vi.mocked(api.snapshot).mockReturnValueOnce(deferred<WorkbenchSnapshot>().promise);
    render(<WorkbenchApp api={api} />);

    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.dataset.themeStyle).toBe("blue");
    expect(document.documentElement.style.getPropertyValue("--wb-bg")).toBe("#151c28");
    expect(document.documentElement.lang).toBe("en-US");
    expect(screen.getByRole("status").textContent).toBe(text.loading);
    expect(screen.getByRole("button", { name: text.closeWindow })).toBeTruthy();
    expect(api.saveSettings).not.toHaveBeenCalled();
  });

  it("follows the system theme during startup when no appearance is cached", () => {
    let dark = true;
    const changes = new EventTarget();
    const originalMatchMedia = window.matchMedia;
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query): MediaQueryList =>
        query === "(prefers-color-scheme: dark)"
          ? {
              ...originalMatchMedia(query),
              get matches() {
                return dark;
              },
              addEventListener: changes.addEventListener.bind(changes),
              removeEventListener: changes.removeEventListener.bind(changes),
            }
          : originalMatchMedia(query),
    );
    const { api } = mockApi(fixture());
    vi.mocked(api.snapshot).mockReturnValueOnce(deferred<WorkbenchSnapshot>().promise);
    render(<WorkbenchApp api={api} />);

    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.dataset.themeStyle).toBe("classic");
    expect(document.documentElement.lang).toBe("zh-CN");
    expect(screen.getByRole("status").textContent).toBe(strings("zh-CN").loading);
    act(() => {
      dark = false;
      changes.dispatchEvent(new Event("change"));
    });
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(localStorage.getItem("oint.workbench.appearance")).toBeNull();
    expect(api.saveSettings).not.toHaveBeenCalled();
  });

  it("retries a failed startup snapshot without accepting the previous subscription afterward", async () => {
    localStorage.setItem(
      "oint.workbench.appearance",
      JSON.stringify({ theme: "light", language: "en-US" }),
    );
    const initial = fixture();
    const { api } = mockApi(initial);
    vi.mocked(api.snapshot).mockRejectedValueOnce(new Error("Workspace temporarily offline"));
    const { container } = render(<WorkbenchApp api={api} />);

    expect((await screen.findByRole("alert")).textContent).toBe("Workspace temporarily offline");
    expect(container.querySelector("[data-workbench-startup]")).toBeTruthy();
    expect(container.querySelector(".wb-loading-screen")).toBeNull();
    const previousReceive = vi.mocked(api.subscribe).mock.calls[0]![0];
    fireEvent.click(screen.getByRole("button", { name: text.retry }));
    expect(await screen.findByRole("region", { name: "Review changes" })).toBeTruthy();
    expect(api.snapshot).toHaveBeenCalledTimes(2);
    expect(api.subscribe).toHaveBeenCalledTimes(2);
    expect(container.querySelector("[data-workbench-startup]")).toBeNull();
    act(() =>
      previousReceive({
        ...initial,
        revision: 100,
        sessions: [session({ title: "Obsolete subscription" })],
      }),
    );
    expect(screen.getByRole("region", { name: "Review changes" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Obsolete subscription" })).toBeNull();
    expect(screen.queryByText("Workspace temporarily offline")).toBeNull();
  });

  it.each(["resolve", "reject"] as const)(
    "keeps a newer live snapshot when the initial request later %ss",
    async (result) => {
      const initial = fixture();
      const pending = deferred<WorkbenchSnapshot>();
      const { api, publish } = mockApi(initial);
      vi.mocked(api.snapshot).mockReturnValueOnce(pending.promise);
      const { container } = render(<WorkbenchApp api={api} />);
      act(() =>
        publish({
          ...initial,
          revision: 5,
          sessions: [session({ title: "Current live workspace" })],
        }),
      );
      expect(await screen.findByRole("region", { name: "Current live workspace" })).toBeTruthy();

      await act(async () => {
        if (result === "resolve") pending.resolve(initial);
        else pending.reject(new Error("Obsolete startup failure"));
      });
      expect(screen.getByRole("region", { name: "Current live workspace" })).toBeTruthy();
      expect(screen.queryByRole("region", { name: "Review changes" })).toBeNull();
      expect(screen.queryByText("Obsolete startup failure")).toBeNull();
      expect(container.querySelector("[data-workbench-startup]")).toBeNull();
      expect(localStorage.getItem("oint.workbench.session")).toBe("parent");
    },
  );

  it("remembers only appearance fields after loading authoritative settings", async () => {
    const initial = fixture();
    initial.settings.themeStyles = { light: "sand", dark: "blue" };
    initial.settings.backends.claude.executable = "D:\\private\\configured-cli.cmd";
    initial.settings.defaultBackend = "codex";
    initial.settings.tools = { delegation: false, teams: false };
    const { api } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    await screen.findByRole("region", { name: "Review changes" });

    const cached = localStorage.getItem("oint.workbench.appearance");
    expect(JSON.parse(cached!)).toEqual({
      theme: "light",
      language: "en-US",
      themeStyles: { light: "sand", dark: "blue" },
    });
    expect(cached).not.toContain("configured-cli");
    expect(cached).not.toContain("backends");
    expect(cached).not.toContain("tools");
    expect(api.saveSettings).not.toHaveBeenCalled();
  });

  it("shows history and preserves an editable draft while its CLI is being discovered", async () => {
    const initial = fixture();
    initial.sessions[0]!.messages = [
      { id: "saved", role: "assistant", text: "Saved review details", createdAt },
    ];
    initial.backends = initial.backends.map((backend) => ({
      ...backend,
      available: false,
      detecting: true,
      path: null,
      version: null,
    }));
    const { api, publish } = mockApi(initial);
    render(<WorkbenchApp api={api} />);

    expect(await screen.findByText("Saved review details")).toBeTruthy();
    expect(screen.getByText(text.checkingAgents).getAttribute("role")).toBe("status");
    expect(screen.getByText(text.backendChecking)).toBeTruthy();
    expect(screen.queryByText(text.noAgents)).toBeNull();
    expect(screen.queryByText(text.backendUnavailable)).toBeNull();
    const input = screen.getByRole("textbox", { name: text.placeholder }) as HTMLTextAreaElement;
    expect(input.disabled).toBe(false);
    fireEvent.change(input, { target: { value: "Continue reviewing when the CLI is ready" } });
    expect(input.value).toBe("Continue reviewing when the CLI is ready");
    expect(screen.getByRole("button", { name: text.send }).hasAttribute("disabled")).toBe(true);
    expect(api.backendOptions).not.toHaveBeenCalled();
    expect(api.backendCommands).not.toHaveBeenCalled();
    expect(api.send).not.toHaveBeenCalled();

    act(() =>
      publish({
        ...initial,
        revision: 2,
        backends: initial.backends.map((backend) =>
          backend.id === "claude"
            ? {
                ...backend,
                available: true,
                detecting: false,
                path: "C:\\cli\\claude.cmd",
                version: "1.0",
              }
            : backend,
        ),
      }),
    );
    expect(screen.getByRole("textbox", { name: text.placeholder })).toBe(input);
    expect(input.value).toBe("Continue reviewing when the CLI is ready");
    expect(screen.queryByText(text.backendChecking)).toBeNull();
    expect(screen.getByText(text.checkingAgents)).toBeTruthy();
    expect(screen.getByRole("button", { name: text.send }).hasAttribute("disabled")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: text.send }));
    await waitFor(() =>
      expect(api.send).toHaveBeenCalledWith({
        sessionId: "parent",
        text: "Continue reviewing when the CLI is ready",
        attachments: [],
      }),
    );
  });

  it("waits for discovery before creating a conversation and uses a CLI as soon as it is ready", async () => {
    const initial = fixture({ sessions: [] });
    initial.backends = initial.backends.map((backend) => ({
      ...backend,
      available: false,
      detecting: true,
      path: null,
      version: null,
    }));
    const { api, publish } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    const newConversation = await screen.findByRole("button", {
      name: "New conversation: Example",
    });
    fireEvent.click(newConversation);

    expect(screen.getByText(text.agentsStillChecking)).toBeTruthy();
    expect(screen.queryByText(text.noAgents)).toBeNull();
    expect(screen.queryByRole("dialog", { name: text.settings })).toBeNull();
    expect(api.createSession).not.toHaveBeenCalled();
    act(() =>
      publish({
        ...initial,
        revision: 2,
        backends: initial.backends.map((backend) =>
          backend.id === "claude"
            ? {
                ...backend,
                available: true,
                detecting: false,
                path: "C:\\cli\\claude.cmd",
                version: "1.0",
              }
            : backend,
        ),
      }),
    );
    fireEvent.click(newConversation);
    expect(await screen.findByRole("region", { name: "New task" })).toBeTruthy();
    expect(api.createSession).toHaveBeenCalledWith({
      projectId: "project",
      backend: "claude",
      model: "",
      permissionMode: "auto-edit",
    });
    expect(screen.queryByRole("dialog", { name: text.settings })).toBeNull();
    expect(screen.queryByText(text.agentsStillChecking)).toBeNull();
  });

  it("reports no installed agents only after discovery finishes in an empty workspace", async () => {
    const initial = fixture({ projects: [], sessions: [] });
    initial.backends = initial.backends.map((backend) => ({
      ...backend,
      available: false,
      detecting: true,
      path: null,
      version: null,
    }));
    const { api, publish } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    await screen.findByRole("heading", { name: text.emptyTitle });
    expect(screen.getByText(text.checkingAgents)).toBeTruthy();
    expect(screen.queryByText(text.noAgents)).toBeNull();
    expect(screen.queryByRole("button", { name: text.backendSettings })).toBeNull();

    act(() =>
      publish({
        ...initial,
        revision: 2,
        backends: initial.backends.map((backend) => ({ ...backend, detecting: false })),
      }),
    );
    expect(screen.queryByText(text.checkingAgents)).toBeNull();
    expect(screen.getByText(text.noAgents)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: text.backendSettings }));
    expect(screen.getByRole("dialog", { name: text.settings })).toBeTruthy();
    expect(api.createSession).not.toHaveBeenCalled();
  });

  it("browses lazy project folders, previews a file, refreshes and restores focus when the right sidebar closes", async () => {
    localStorage.setItem("oint.workbench.inspectorOpen", "true");
    const { api } = mockApi(fixture());
    vi.mocked(api.listProjectFiles).mockImplementation(async (_projectId, directory) => ({
      entries: directory
        ? [{ name: "index.ts", path: "src/index.ts", kind: "file" }]
        : [{ name: "src", path: "src", kind: "directory" }],
      truncated: false,
    }));
    render(<WorkbenchApp api={api} />);
    const inspector = await screen.findByRole("complementary", { name: text.inspector });
    expect(within(inspector).getByRole("navigation", { name: text.openSurface })).toBeTruthy();
    expect(api.listProjectFiles).not.toHaveBeenCalled();
    fireEvent.click(within(inspector).getByRole("button", { name: text.projectFiles }));
    fireEvent.click(await within(inspector).findByRole("button", { name: "src" }));
    fireEvent.click(await within(inspector).findByRole("button", { name: "index.ts" }));
    expect(await within(inspector).findByText("file content")).toBeTruthy();
    expect(api.readProjectFile).toHaveBeenCalledWith("parent", "src/index.ts");
    fireEvent.click(within(inspector).getByRole("button", { name: text.refreshFiles }));
    await waitFor(() => expect(api.readProjectFile).toHaveBeenCalledTimes(2));
    fireEvent.click(within(inspector).getByRole("button", { name: text.addSurface }));
    expect(within(inspector).getByText("file content").closest("[hidden]")).toBeNull();
    fireEvent.click(await screen.findByRole("menuitem", { name: text.projectFiles }));
    expect(within(inspector).getAllByRole("tab", { name: text.projectFiles })).toHaveLength(1);
    expect(within(inspector).getByText("file content").closest("[hidden]")).toBeNull();
    const back = within(inspector).getByRole("button", { name: text.backToFiles });
    back.focus();
    fireEvent.keyDown(back, { key: "Escape" });
    expect(inspector.hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: text.showInspector }));
    expect(localStorage.getItem("oint.workbench.inspectorOpen")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: text.showInspector }));
    expect(within(inspector).getByText("file content")).toBeTruthy();
  });

  it("opens the current project diff in the inspector with per-file patches", async () => {
    localStorage.setItem("oint.workbench.inspectorOpen", "true");
    const { api } = mockApi(fixture());
    vi.mocked(api.projectDiff).mockResolvedValue({
      git: true,
      files: [{ path: "src/app.ts", status: "modified", added: 12, removed: 3, binary: false }],
      added: 12,
      removed: 3,
      truncated: false,
    });
    vi.mocked(api.projectDiffPatch).mockResolvedValue("@@ -1 +1 @@\n-old\n+new");
    render(<WorkbenchApp api={api} />);
    await screen.findByRole("region", { name: "Review changes" });
    const inspector = screen.getByRole("complementary", { name: text.inspector });
    fireEvent.click(within(inspector).getByRole("button", { name: text.addSurface }));
    fireEvent.click(await screen.findByRole("menuitem", { name: text.projectDiff }));
    expect(await screen.findByText("app.ts")).toBeTruthy();
    expect(screen.getByText("src/")).toBeTruthy();
    expect(api.projectDiff).toHaveBeenCalledWith("parent");
    expect(screen.getAllByText("+12").length).toBeGreaterThan(0);
    expect(screen.getAllByText("−3").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: /Modified: src\/app\.ts/ }));
    expect(await screen.findByText("+new")).toBeTruthy();
    expect(screen.getByText("@@ -1 +1 @@")).toBeTruthy();
    expect(api.projectDiffPatch).toHaveBeenCalledWith(
      "parent",
      "src/app.ts",
      undefined,
      "modified",
    );
  });

  it("opens the team page from the right sidebar menu, retains it across surfaces and closes only its tab", async () => {
    localStorage.setItem("oint.workbench.inspectorOpen", "true");
    const { api } = mockApi(fixture());
    render(<WorkbenchApp api={api} />);
    const inspector = await screen.findByRole("complementary", { name: text.inspector });
    expect(document.querySelector(".wb-content-header .wb-team-trigger")).toBeNull();
    fireEvent.click(within(inspector).getByRole("button", { name: text.teamPanelTitle }));
    expect(within(inspector).getByRole("tabpanel", { name: text.teamPanelTitle })).toBeTruthy();
    expect(within(inspector).getByText(text.teamAskLead)).toBeTruthy();
    expect(api.teamDetail).not.toHaveBeenCalled();
    fireEvent.click(within(inspector).getByRole("button", { name: text.addSurface }));
    fireEvent.click(await screen.findByRole("menuitem", { name: text.projectFiles }));
    expect(
      within(inspector).getByRole("tab", { name: text.projectFiles }).getAttribute("aria-selected"),
    ).toBe("true");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    fireEvent.click(within(inspector).getByRole("button", { name: text.addSurface }));
    fireEvent.click(await screen.findByRole("menuitem", { name: text.teamPanelTitle }));
    expect(within(inspector).getAllByRole("tab", { name: text.teamPanelTitle })).toHaveLength(1);
    await waitFor(() =>
      expect(
        within(inspector)
          .getByRole("tab", { name: text.teamPanelTitle })
          .getAttribute("aria-selected"),
      ).toBe("true"),
    );
    fireEvent.click(
      within(inspector).getByRole("button", { name: `${text.close}: ${text.teamPanelTitle}` }),
    );
    expect(within(inspector).queryByRole("tab", { name: text.teamPanelTitle })).toBeNull();
    expect(within(inspector).getByRole("tab", { name: text.projectFiles })).toBeTruthy();
    expect(within(inspector).getByRole("navigation", { name: text.openSurface })).toBeTruthy();
    expect(api.stop).not.toHaveBeenCalled();
  });

  it("stages, unstages and commits from the Git surface", async () => {
    localStorage.setItem("oint.workbench.inspectorOpen", "true");
    const { api } = mockApi(fixture());
    const changed = {
      path: "src/app.ts",
      status: "modified" as const,
      added: 1,
      removed: 0,
      binary: false,
      index: " ",
      worktree: "M",
      stagedAdded: 0,
      stagedRemoved: 0,
      worktreeAdded: 1,
      worktreeRemoved: 0,
    };
    vi.mocked(api.projectDiff).mockResolvedValue({
      git: true,
      files: [changed],
      added: 1,
      removed: 0,
      truncated: false,
      gitState: {
        branch: "main",
        head: null,
        upstream: "origin/main",
        ahead: 2,
        behind: 0,
        staged: 0,
        changed: 1,
      },
    });
    vi.mocked(api.gitStage).mockResolvedValue({
      git: true,
      files: [{ ...changed, index: "M", worktree: " ", stagedAdded: 1, worktreeAdded: 0 }],
      added: 1,
      removed: 0,
      truncated: false,
      gitState: {
        branch: "main",
        head: null,
        upstream: "origin/main",
        ahead: 2,
        behind: 0,
        staged: 1,
        changed: 0,
      },
    });
    vi.mocked(api.gitCommit).mockResolvedValue({
      git: true,
      files: [],
      added: 0,
      removed: 0,
      truncated: false,
      gitState: {
        branch: "main",
        head: null,
        upstream: "origin/main",
        ahead: 2,
        behind: 0,
        staged: 0,
        changed: 0,
      },
    });
    render(<WorkbenchApp api={api} />);
    await screen.findByRole("region", { name: "Review changes" });
    const inspector = screen.getByRole("complementary", { name: text.inspector });
    fireEvent.click(within(inspector).getByRole("button", { name: text.addSurface }));
    fireEvent.click(await screen.findByRole("menuitem", { name: text.git }));
    expect(await within(inspector).findByText("main")).toBeTruthy();
    expect(within(inspector).getByText("↑2")).toBeTruthy();
    fireEvent.click(within(inspector).getByRole("checkbox", { name: `${text.stage}: src/app.ts` }));
    await waitFor(() => expect(api.gitStage).toHaveBeenCalledWith("parent", ["src/app.ts"]));
    expect(
      await within(inspector).findByRole("checkbox", { name: `${text.unstage}: src/app.ts` }),
    ).toBeTruthy();
    fireEvent.change(within(inspector).getByRole("textbox", { name: text.commitMessage }), {
      target: { value: "tweak app" },
    });
    fireEvent.click(
      within(inspector).getByRole("button", {
        name: text.commitCount.replace("{count}", "1"),
      }),
    );
    await waitFor(() => expect(api.gitCommit).toHaveBeenCalledWith("parent", "tweak app", false));
  });

  it("lists and switches branches from the Git surface", async () => {
    localStorage.setItem("oint.workbench.inspectorOpen", "true");
    const { api } = mockApi(fixture());
    const clean = {
      git: true,
      files: [],
      added: 0,
      removed: 0,
      truncated: false,
      gitState: {
        branch: "main",
        head: null,
        upstream: "origin/main",
        ahead: 0,
        behind: 0,
        staged: 0,
        changed: 0,
      },
    };
    vi.mocked(api.projectDiff).mockResolvedValue(clean);
    vi.mocked(api.gitBranches).mockResolvedValue({
      local: [
        { name: "main", current: true, upstream: "origin/main", updatedAt: createdAt },
        { name: "feature", updatedAt: createdAt },
        { name: "release/1.2", updatedAt: createdAt },
      ],
      remote: [{ name: "origin/main", updatedAt: createdAt }],
      tags: [{ name: "v1.0.0", updatedAt: createdAt }],
    });
    vi.mocked(api.gitCheckout).mockResolvedValue({
      ...clean,
      gitState: { ...clean.gitState, branch: "feature" },
    });
    render(<WorkbenchApp api={api} />);
    await screen.findByRole("region", { name: "Review changes" });
    const inspector = screen.getByRole("complementary", { name: text.inspector });
    fireEvent.click(within(inspector).getByRole("button", { name: text.addSurface }));
    fireEvent.click(await screen.findByRole("menuitem", { name: text.git }));
    fireEvent.click(await within(inspector).findByRole("button", { name: `${text.branch}: main` }));
    const panel = await screen.findByRole("dialog", { name: text.branch });
    expect(await within(panel).findByText(text.localBranches)).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "feature" }));
    await waitFor(() => expect(api.gitCheckout).toHaveBeenCalledWith("parent", "feature", "local"));
    expect(
      await within(inspector).findByRole("button", { name: `${text.branch}: feature` }),
    ).toBeTruthy();
  });

  it("shows the current branch in the status card and opens the Git surface", async () => {
    const { api } = mockApi(fixture());
    vi.mocked(api.projectDiff).mockResolvedValue({
      git: true,
      files: [],
      added: 0,
      removed: 0,
      truncated: false,
      gitState: {
        branch: "main",
        head: null,
        upstream: "origin/main",
        ahead: 1,
        behind: 0,
        staged: 0,
        changed: 0,
      },
    });
    render(<WorkbenchApp api={api} />);
    await screen.findByRole("region", { name: "Review changes" });
    fireEvent.click(screen.getByRole("button", { name: text.sessionStatus }));
    const panel = await screen.findByRole("dialog", { name: text.sessionStatus });
    fireEvent.click(
      await within(panel).findByRole("button", { name: `${text.branch}: main · ↑1` }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: text.sessionStatus })).toBeNull(),
    );
    const inspector = screen.getByRole("complementary", { name: text.inspector });
    expect(within(inspector).getByRole("tab", { name: text.git })).toBeTruthy();
  });

  it("shows diff statistics in the status card and opens the change surface", async () => {
    const { api } = mockApi(fixture());
    vi.mocked(api.projectDiff).mockResolvedValue({
      git: true,
      files: [{ path: "src/app.ts", status: "modified", added: 5, removed: 2, binary: false }],
      added: 5,
      removed: 2,
      truncated: false,
    });
    render(<WorkbenchApp api={api} />);
    await screen.findByRole("region", { name: "Review changes" });
    fireEvent.click(screen.getByRole("button", { name: text.sessionStatus }));
    const panel = await screen.findByRole("dialog", { name: text.sessionStatus });
    fireEvent.click(await within(panel).findByRole("button", { name: "Changes: +5 −2" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: text.sessionStatus })).toBeNull(),
    );
    const inspector = screen.getByRole("complementary", { name: text.inspector });
    expect(await within(inspector).findByText("app.ts")).toBeTruthy();
    expect(within(inspector).getByText("src/")).toBeTruthy();
    expect(within(inspector).getByRole("tab", { name: text.projectDiff })).toBeTruthy();
  });

  it("keeps late file previews inside their original tab when switching projects", async () => {
    localStorage.setItem("oint.workbench.inspectorOpen", "true");
    const snapshot = fixture({
      projects: [
        ...fixture().projects,
        { id: "other-project", name: "Other", path: "D:\\other", createdAt },
      ],
      sessions: [
        session(),
        session({ id: "other", projectId: "other-project", title: "Other task" }),
      ],
    });
    const { api } = mockApi(snapshot);
    vi.mocked(api.listProjectFiles).mockResolvedValue({
      entries: [{ name: "README.md", path: "README.md", kind: "file" }],
      truncated: false,
    });
    let resolve: (value: Awaited<ReturnType<WorkbenchApi["readProjectFile"]>>) => void = () => {};
    vi.mocked(api.readProjectFile).mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: text.projectFiles }));
    fireEvent.click(await screen.findByRole("button", { name: "README.md" }));
    fireEvent.click(screen.getByRole("button", { name: "Other task" }));
    await act(async () =>
      resolve({ path: "README.md", size: 6, kind: "text", content: "stale preview" }),
    );
    expect(screen.queryByText("stale preview")?.closest("[hidden]")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: text.projectFiles }));
    await waitFor(() => expect(api.listProjectFiles).toHaveBeenCalledWith("other", ""));
    expect(screen.getByRole("tab", { name: text.projectFiles }).getAttribute("aria-selected")).toBe(
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
    expect(screen.getByText("stale preview").closest("[hidden]")).toBeNull();
  });

  it("opens native subagents in the same sidebar and updates the reported result", async () => {
    const nativeTool = {
      id: "native-agent",
      name: "Agent",
      input: JSON.stringify({ prompt: "Inspect native changes" }),
      output: "",
      status: "running" as const,
    };
    const initial = fixture({
      sessions: [
        session({
          status: "running",
          activeTurnId: "turn",
          messages: [
            {
              id: "answer",
              role: "assistant",
              text: "Parent progress",
              createdAt,
              turnId: "turn",
              tools: [nativeTool],
              parts: [{ type: "tool", toolId: nativeTool.id }],
            },
          ],
        }),
      ],
    });
    const { api, publish } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: /Inspect native changes/ }));
    const inspector = screen.getByRole("complementary", { name: text.inspector });
    expect(within(inspector).getAllByText("Inspect native changes").length).toBeGreaterThan(0);
    const next = structuredClone(initial);
    next.revision++;
    next.sessions[0]!.status = "idle";
    next.sessions[0]!.messages[0]!.outcome = "completed";
    next.sessions[0]!.messages[0]!.tools![0] = {
      ...nativeTool,
      status: "completed",
      output: JSON.stringify({
        native_task: { task_id: "task", status: "completed", summary: "Native review finished" },
      }),
    };
    act(() => publish(next));
    expect(await within(inspector).findByText("Native review finished")).toBeTruthy();
    expect(localStorage.getItem("oint.workbench.session")).toBe("parent");
  });

  it("does not revisit conversation history on sidebar and folder toggles, but renders new messages", async () => {
    const selected = session();
    const readMessages = vi.fn(() => []);
    Object.defineProperty(selected, "messages", { get: readMessages, enumerable: true });
    const initial = fixture({ sessions: [selected] });
    const { api, publish } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    await screen.findByRole("textbox", { name: text.placeholder });
    expect(readMessages).toHaveBeenCalled();
    readMessages.mockClear();

    const folder = screen.getByRole("button", { name: "Example", expanded: false });
    fireEvent.click(folder);
    fireEvent.click(folder);
    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    fireEvent.click(screen.getByRole("button", { name: text.showSidebar }));
    expect(readMessages).not.toHaveBeenCalled();

    act(() =>
      publish({
        ...initial,
        revision: 2,
        sessions: [
          session({
            messages: [{ id: "new", role: "assistant", text: "New live response", createdAt }],
          }),
        ],
      }),
    );
    expect(await screen.findByText("New live response")).toBeTruthy();
  });

  it("shows workspace folders above dated conversations and keeps history selection from expanding folders", async () => {
    const now = Date.now();
    const initial = fixture({ sessions: [session({ updatedAt: now })] });
    const { api } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    const history = await screen.findByRole("region", { name: text.sessionsByTime });
    const workspaces = screen.getByRole("region", { name: text.workspaces });
    expect(
      workspaces.compareDocumentPosition(history) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByRole("heading", { name: text.sessionsByTime })).toBeNull();
    expect(screen.getByRole("heading", { name: text.workspaces }).className).toBe(
      screen.getByRole("heading", { name: text.today }).className,
    );
    fireEvent.click(within(history).getByRole("button", { name: "Review changes" }));
    expect(screen.getByRole("button", { name: "Example" }).getAttribute("aria-expanded")).toBe(
      "false",
    );
    expect(within(workspaces).queryByRole("button", { name: "Review changes" })).toBeNull();
    expect(screen.queryByRole("region", { name: text.workingSessions })).toBeNull();
  });

  it("remembers expanded workspaces without changing their state when searching", async () => {
    localStorage.setItem("oint.workbench.expandedProjects", '["project"]');
    const { api } = mockApi(fixture());
    const view = render(<WorkbenchApp api={api} />);
    const folder = await screen.findByRole("button", { name: "Example", expanded: true });
    fireEvent.click(folder);
    expect(localStorage.getItem("oint.workbench.expandedProjects")).toBe("[]");
    fireEvent.click(screen.getByRole("button", { name: text.searchSessions }));
    fireEvent.change(screen.getByRole("textbox", { name: text.searchSessions }), {
      target: { value: "review" },
    });
    expect(folder.getAttribute("aria-expanded")).toBe("true");
    expect(localStorage.getItem("oint.workbench.expandedProjects")).toBe("[]");
    view.unmount();
    render(<WorkbenchApp api={api} />);
    expect(await screen.findByRole("button", { name: "Example", expanded: false })).toBeTruthy();
  });

  it("syncs working conversations across projects, hides owned sessions and removes the section when all finish", async () => {
    const initial = fixture({
      sessions: [
        session(),
        ...(["queued", "running", "waiting-child", "waiting-approval", "stopping"] as const).map(
          (status, index) =>
            session({
              id: status,
              title: `${status} task`,
              projectId: index % 2 ? "other" : "project",
              status,
              updatedAt: createdAt + index,
            }),
        ),
        session({
          id: "child",
          title: "Hidden child",
          status: "running",
          parentSessionId: "parent",
        }),
        session({ id: "member", title: "Hidden member", status: "running", teamRole: "teammate" }),
        session({
          id: "retired",
          title: "Hidden retired member",
          status: "running",
          teamLeadSessionId: "parent",
        }),
        session({
          id: "archive",
          title: "Hidden archive",
          status: "running",
          archivedAt: createdAt,
        }),
      ],
    });
    initial.projects.push({ id: "other", name: "Other", path: "D:/other", createdAt });
    const { api, publish } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    const working = await screen.findByRole("region", { name: text.workingSessions });
    const workspaces = screen.getByRole("region", { name: text.workspaces });
    const history = screen.getByRole("region", { name: text.sessionsByTime });
    expect(
      workspaces.compareDocumentPosition(working) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      working.compareDocumentPosition(history) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      [...working.querySelectorAll("[data-session-id]")].map((row) =>
        row.getAttribute("data-session-id"),
      ),
    ).toEqual(["stopping", "waiting-approval", "waiting-child", "running", "queued"]);
    fireEvent.click(within(working).getByRole("button", { name: "running task" }));
    expect(localStorage.getItem("oint.workbench.session")).toBe("running");
    expect(
      within(history).getByRole("button", { name: "running task" }).getAttribute("aria-current"),
    ).toBe("page");
    expect(screen.getByRole("button", { name: "Other", expanded: false })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: text.searchSessions }));
    fireEvent.change(screen.getByRole("textbox", { name: text.searchSessions }), {
      target: { value: "running task" },
    });
    expect(working.querySelectorAll("[data-session-id]")).toHaveLength(1);
    expect(history.querySelectorAll("[data-session-id]")).toHaveLength(1);
    act(() =>
      publish({
        ...initial,
        revision: 2,
        sessions: initial.sessions.map((item) => ({ ...item, status: "idle" })),
      }),
    );
    expect(screen.queryByRole("region", { name: text.workingSessions })).toBeNull();
    expect(within(history).getByRole("button", { name: "running task" })).toBeTruthy();
  });

  it("opens just one menu per entry when a conversation appears in all three sections", async () => {
    const { api } = mockApi(fixture({ sessions: [session({ status: "running" })] }));
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "Example", expanded: false }));
    for (const section of [text.workspaces, text.workingSessions, text.sessionsByTime]) {
      fireEvent.click(
        within(screen.getByRole("region", { name: section })).getByRole("button", {
          name: `${text.sessionOptions}: Review changes`,
        }),
      );
      const menu = await screen.findByRole("menu");
      expect(screen.getAllByRole("menu")).toHaveLength(1);
      expect(within(menu).getByRole("menuitem", { name: text.archiveSession })).toBeTruthy();
      fireEvent.keyDown(menu, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    }
  });

  it("keeps sidebar controls inaccessible when closed and restores keyboard focus and the filter", async () => {
    const { api } = mockApi(fixture());
    render(<WorkbenchApp api={api} />);
    const sidebar = await screen.findByRole("complementary", { name: text.projects });
    const hide = within(sidebar).getByRole("button", { name: text.hideSidebar });
    fireEvent.click(screen.getByRole("button", { name: text.searchSessions }));
    const search = screen.getByRole("textbox", { name: text.searchSessions });
    fireEvent.change(search, { target: { value: "Review" } });
    expect(document.activeElement).toBe(search);
    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    const show = screen.getByRole("button", { name: text.showSidebar });
    expect(document.activeElement).toBe(show);
    expect(screen.queryByRole("complementary", { name: text.projects })).toBeNull();
    expect(hide.closest("[inert]")).toBeTruthy();
    fireEvent.click(show);
    expect(screen.getByRole("textbox", { name: text.searchSessions })).toBe(search);
    expect(document.activeElement).toBe(search);
    expect((search as HTMLInputElement).value).toBe("Review");
    expect(
      within(screen.getByRole("region", { name: text.sessionsByTime })).getByRole("button", {
        name: "Review changes",
      }),
    ).toBeTruthy();
    expect(hide.closest("[inert]")).toBeNull();
  });

  it("opens a folded project for search and restores its fold when search is cleared", async () => {
    const { api } = mockApi(fixture());
    render(<WorkbenchApp api={api} />);
    const collapse = await screen.findByRole("button", { name: "Example", expanded: false });
    const workspaces = screen.getByRole("region", { name: text.workspaces });
    expect(collapse.getAttribute("aria-expanded")).toBe("false");
    expect(within(workspaces).queryByRole("button", { name: "Review changes" })).toBeNull();
    const panel = document.getElementById("project-sessions-project");
    expect(panel?.hasAttribute("inert")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: text.searchSessions }));
    fireEvent.change(screen.getByRole("textbox", { name: text.searchSessions }), {
      target: { value: "Review" },
    });
    expect(within(workspaces).getByRole("button", { name: "Review changes" })).toBeTruthy();
    expect(collapse.getAttribute("aria-expanded")).toBe("true");
    expect(panel?.hasAttribute("inert")).toBe(false);
    fireEvent.click(within(document.querySelector(".wb-search")!).getByRole("button"));
    expect(collapse.getAttribute("aria-expanded")).toBe("false");
    expect(within(workspaces).queryByRole("button", { name: "Review changes" })).toBeNull();
    expect(screen.getByRole("button", { name: "Review changes" })).toBeTruthy();
  });

  it("toggles a folder from its name or arrow without leaving the conversation or creating a session", async () => {
    const initial = fixture();
    initial.projects.push({ id: "other", name: "Other", path: "D:\\other", createdAt });
    const { api } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    const input = await screen.findByRole("textbox", { name: text.placeholder });
    fireEvent.change(input, { target: { value: "Keep this conversation and draft" } });
    const folder = screen.getByRole("button", { name: "Example", expanded: false });
    const workspaces = screen.getByRole("region", { name: text.workspaces });

    fireEvent.click(within(folder).getByText("Example"));
    expect(folder.getAttribute("aria-expanded")).toBe("true");
    expect(within(workspaces).getByRole("button", { name: "Review changes" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: text.placeholder })).toBe(input);
    fireEvent.click(folder.querySelector("svg")!);
    expect(folder.getAttribute("aria-expanded")).toBe("false");
    expect(within(workspaces).queryByRole("button", { name: "Review changes" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Review changes" }).getAttribute("aria-current"),
    ).toBe("page");

    const other = screen.getByRole("button", { name: "Other", expanded: false });
    fireEvent.click(within(other).getByText("Other"));
    expect(other.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("textbox", { name: text.placeholder })).toBe(input);
    expect((input as HTMLTextAreaElement).value).toBe("Keep this conversation and draft");
    expect(localStorage.getItem("oint.workbench.session")).toBe("parent");
    expect(localStorage.getItem("oint.workbench.project")).toBe("project");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector(".wb-workspace-empty")).toBeNull();
    expect(api.createSession).not.toHaveBeenCalled();
  });

  it("creates a new conversation from the folder action with the default agent", async () => {
    const initial = fixture();
    initial.projects.push({ id: "other", name: "Other", path: "D:\\other", createdAt });
    const { api } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    await screen.findByRole("textbox", { name: text.placeholder });
    const folder = screen.getByRole("button", { name: "Other", expanded: false });
    fireEvent.click(screen.getByRole("button", { name: "New conversation: Other" }));
    await waitFor(() =>
      expect(api.createSession).toHaveBeenCalledWith({
        projectId: "other",
        backend: "claude",
        model: "",
        permissionMode: "auto-edit",
      }),
    );
    await waitFor(() => expect(localStorage.getItem("oint.workbench.session")).toBe("created"));
    expect(folder.getAttribute("aria-expanded")).toBe("true");
    expect(
      within(screen.getByRole("region", { name: text.workspaces }))
        .getByRole("button", { name: "New task" })
        .getAttribute("aria-current"),
    ).toBe("page");
  });

  it("opens the created conversation before its snapshot update arrives", async () => {
    const initial = fixture();
    const { api, publish } = mockApi(initial);
    let created: ReturnType<typeof session> | undefined;
    vi.mocked(api.createSession).mockImplementationOnce(async (input) => {
      created = session({ ...input, id: "created", title: "New task" });
      return created;
    });
    render(<WorkbenchApp api={api} />);
    await screen.findByRole("textbox", { name: text.placeholder });
    fireEvent.click(screen.getByRole("button", { name: "New conversation: Example" }));
    expect(await screen.findByRole("region", { name: "New task" })).toBeTruthy();
    expect(localStorage.getItem("oint.workbench.session")).toBe("created");
    act(() =>
      publish({
        ...initial,
        revision: initial.revision + 1,
        sessions: [...initial.sessions, created!],
      }),
    );
    expect(screen.getByRole("region", { name: "New task" })).toBeTruthy();
    expect(localStorage.getItem("oint.workbench.session")).toBe("created");
  });

  it.each([null, "deleted-session"])(
    "opens the latest conversation in the remembered project when saved selection is %j",
    async (saved) => {
      if (saved) localStorage.setItem("oint.workbench.session", saved);
      else localStorage.removeItem("oint.workbench.session");
      localStorage.setItem("oint.workbench.project", "project");
      const { api } = mockApi(
        fixture({
          sessions: [
            session(),
            session({ id: "recent", title: "Recent task", updatedAt: createdAt + 10 }),
            session({ id: "other", projectId: "other", updatedAt: createdAt + 20 }),
            session({
              id: "worker",
              teamId: "team",
              teamRole: "teammate",
              updatedAt: createdAt + 30,
            }),
            session({
              id: "previous-worker",
              teamLeadSessionId: "parent",
              updatedAt: createdAt + 40,
            }),
          ],
        }),
      );
      render(<WorkbenchApp api={api} />);
      await screen.findByRole("textbox", { name: text.placeholder });
      expect(screen.getByRole("button", { name: "Recent task" }).getAttribute("aria-current")).toBe(
        "page",
      );
      expect(localStorage.getItem("oint.workbench.session")).toBe("recent");
      expect(document.querySelector(".wb-workspace-empty")).toBeNull();
      expect(api.createSession).not.toHaveBeenCalled();
    },
  );

  it("falls back to the most recent conversation across projects and keeps a valid selection on updates", async () => {
    localStorage.setItem("oint.workbench.session", "deleted-session");
    localStorage.setItem("oint.workbench.project", "deleted-project");
    const initial = fixture({
      sessions: [
        session(),
        session({ id: "recent", title: "Recent task", updatedAt: createdAt + 10 }),
        session({
          id: "worker",
          teamId: "team",
          teamRole: "teammate",
          updatedAt: createdAt + 20,
        }),
      ],
    });
    const { api, publish } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    const input = await screen.findByRole("textbox", { name: text.placeholder });
    expect(localStorage.getItem("oint.workbench.session")).toBe("recent");
    expect(localStorage.getItem("oint.workbench.project")).toBe("project");
    fireEvent.change(input, { target: { value: "Do not change my active conversation" } });
    act(() =>
      publish({
        ...initial,
        revision: 2,
        sessions: initial.sessions.map((item) =>
          item.id === "parent" ? { ...item, updatedAt: createdAt + 100 } : item,
        ),
      }),
    );
    expect(localStorage.getItem("oint.workbench.session")).toBe("recent");
    expect(screen.getByRole("textbox", { name: text.placeholder })).toBe(input);
    expect((input as HTMLTextAreaElement).value).toBe("Do not change my active conversation");
  });

  it("selects an existing conversation after deletion and leaves no project overview after the last one is removed", async () => {
    const { api } = mockApi(
      fixture({
        sessions: [session(), session({ id: "next", title: "Next task" })],
      }),
    );
    render(<WorkbenchApp api={api} />);
    await screen.findByRole("textbox", { name: text.placeholder });
    for (const title of ["Review changes", "Next task"]) {
      fireEvent.click(screen.getByRole("button", { name: `${text.sessionOptions}: ${title}` }));
      fireEvent.click(await screen.findByRole("menuitem", { name: text.delete }));
      const dialog = screen.getByRole("dialog", { name: text.delete });
      fireEvent.click(within(dialog).getByRole("button", { name: text.confirmDelete }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      if (title === "Review changes") {
        expect(localStorage.getItem("oint.workbench.session")).toBe("next");
        expect(screen.getByRole("textbox", { name: text.placeholder })).toBeTruthy();
      }
    }
    expect(localStorage.getItem("oint.workbench.session")).toBeNull();
    expect(document.querySelector(".wb-workspace-empty")).toBeNull();
    expect(screen.queryByRole("textbox", { name: text.placeholder })).toBeNull();
    expect(screen.getByRole("button", { name: "New conversation: Example" })).toBeTruthy();
    expect(api.createSession).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "removes a project and its Oint archives without restoring them when re-added (other project: %s)",
    async (keepOther) => {
      const initial = fixture({
        sessions: [
          session(),
          session({ id: "archived", title: "Archived task", archivedAt: createdAt }),
        ],
      });
      if (keepOther) {
        initial.projects.push({ id: "other", name: "Other", path: "D:\\other", createdAt });
        initial.sessions.push(
          session({ id: "other-session", projectId: "other", title: "Other task" }),
        );
      }
      const { api } = mockApi(initial);
      render(<WorkbenchApp api={api} />);
      await screen.findByRole("textbox", { name: text.placeholder });
      fireEvent.click(screen.getByRole("button", { name: `${text.projectOptions}: Example` }));
      fireEvent.click(await screen.findByRole("menuitem", { name: text.removeProject }));
      const dialog = screen.getByRole("dialog", { name: text.removeProject });
      expect(within(dialog).getByText(text.removeProjectDescription)).toBeTruthy();
      expect(api.removeProject).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByRole("button", { name: text.confirmRemove }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(api.removeProject).toHaveBeenCalledExactlyOnceWith("project");
      expect(screen.queryByRole("button", { name: "Example" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Review changes" })).toBeNull();
      expect(screen.queryByRole("region", { name: "Review changes" })).toBeNull();
      expect(localStorage.getItem("oint.workbench.session")).toBe(
        keepOther ? "other-session" : null,
      );
      expect(localStorage.getItem("oint.workbench.project")).toBe(keepOther ? "other" : null);
      if (keepOther) expect(screen.getByRole("region", { name: "Other task" })).toBeTruthy();
      else expect(screen.queryByRole("textbox", { name: text.placeholder })).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: text.settings }));
      const settings = screen.getByRole("dialog", { name: text.settings });
      fireEvent.click(within(settings).getByRole("tab", { name: text.archives }));
      expect(within(settings).getByText(text.archivesEmpty)).toBeTruthy();
      fireEvent.click(within(settings).getByRole("button", { name: text.close }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await act(() => api.addProject(initial.projects[0]!.path));
      expect(await screen.findByRole("button", { name: "Added" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Review changes" })).toBeNull();
      expect(screen.queryByText("Archived task")).toBeNull();
      expect(api.archiveSession).not.toHaveBeenCalled();
      expect(api.restoreSession).not.toHaveBeenCalled();
      expect(api.deleteSession).not.toHaveBeenCalled();
      expect(api.createSession).not.toHaveBeenCalled();
    },
  );

  it("archives the current conversation, restores it from settings and keeps its draft", async () => {
    const { api } = mockApi(
      fixture({ sessions: [session(), session({ id: "next", title: "Next task" })] }),
    );
    render(<WorkbenchApp api={api} />);
    fireEvent.change(await screen.findByRole("textbox", { name: text.placeholder }), {
      target: { value: "Keep this draft" },
    });
    fireEvent.click(screen.getByRole("button", { name: `${text.sessionOptions}: Review changes` }));
    fireEvent.click(await screen.findByRole("menuitem", { name: text.archiveSession }));
    await waitFor(() => expect(api.archiveSession).toHaveBeenCalledExactlyOnceWith("parent"));
    await waitFor(() => expect(localStorage.getItem("oint.workbench.session")).toBe("next"));
    expect(screen.queryByRole("button", { name: "Review changes" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: text.settings }));
    const settings = screen.getByRole("dialog", { name: text.settings });
    fireEvent.click(within(settings).getByRole("tab", { name: text.archives }));
    const row = within(settings).getByRole("listitem");
    expect(within(row).getByText("Review changes")).toBeTruthy();
    expect(within(row).getByText("Example")).toBeTruthy();
    fireEvent.click(
      within(row).getByRole("button", { name: `${text.restoreSession}: Review changes` }),
    );
    await waitFor(() => expect(api.restoreSession).toHaveBeenCalledExactlyOnceWith("parent"));
    expect(await within(settings).findByText(text.archivesEmpty)).toBeTruthy();
    expect(api.send).not.toHaveBeenCalled();
    fireEvent.click(within(settings).getByRole("button", { name: text.close }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
    expect(
      (screen.getByRole("textbox", { name: text.placeholder }) as HTMLTextAreaElement).value,
    ).toBe("Keep this draft");
  });

  it("skips archived selections and only lists roots in settings, with retryable restore and delete", async () => {
    localStorage.setItem("oint.workbench.session", "parent");
    const { api } = mockApi(
      fixture({
        sessions: [
          session({ archivedAt: createdAt + 10, updatedAt: createdAt + 50 }),
          session({
            id: "member",
            title: "Hidden member",
            teamLeadSessionId: "parent",
            archivedAt: createdAt + 10,
          }),
          session({
            id: "child",
            title: "Hidden child",
            parentSessionId: "member",
            archivedAt: createdAt + 10,
          }),
          session({ id: "visible", title: "Visible task" }),
        ],
      }),
    );
    vi.mocked(api.restoreSession).mockRejectedValueOnce(new Error("Restore failed"));
    vi.mocked(api.deleteSession).mockRejectedValueOnce(new Error("Delete failed"));
    render(<WorkbenchApp api={api} />);
    await screen.findByRole("textbox", { name: text.placeholder });
    expect(localStorage.getItem("oint.workbench.session")).toBe("visible");
    fireEvent.click(screen.getByRole("button", { name: text.settings }));
    const settings = screen.getByRole("dialog", { name: text.settings });
    fireEvent.click(within(settings).getByRole("tab", { name: text.archives }));
    expect(within(settings).getAllByRole("listitem")).toHaveLength(1);
    fireEvent.click(
      within(settings).getByRole("button", { name: `${text.restoreSession}: Review changes` }),
    );
    expect(await within(settings).findByRole("alert")).toHaveProperty(
      "textContent",
      "Restore failed",
    );
    expect(
      within(settings)
        .getByRole("button", { name: `${text.restoreSession}: Review changes` })
        .hasAttribute("disabled"),
    ).toBe(false);
    fireEvent.click(
      within(settings).getByRole("button", { name: `${text.delete}: Review changes` }),
    );
    const confirm = screen.getByRole("dialog", { name: text.delete });
    expect(api.deleteSession).not.toHaveBeenCalled();
    fireEvent.click(within(confirm).getByRole("button", { name: text.confirmDelete }));
    expect(await within(confirm).findByRole("alert")).toHaveProperty(
      "textContent",
      "Delete failed",
    );
    fireEvent.click(within(confirm).getByRole("button", { name: text.confirmDelete }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: text.delete })).toBeNull());
    expect(await screen.findByText(text.archivesEmpty)).toBeTruthy();
    expect(screen.getByRole("dialog", { name: text.settings })).toBeTruthy();
    expect(api.deleteSession).toHaveBeenLastCalledWith("parent");
  });

  it("leaves no archived fallback after the last conversation is archived", async () => {
    const { api } = mockApi(fixture());
    render(<WorkbenchApp api={api} />);
    fireEvent.click(
      await screen.findByRole("button", { name: `${text.sessionOptions}: Review changes` }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: text.archiveSession }));
    await waitFor(() => expect(localStorage.getItem("oint.workbench.session")).toBeNull());
    expect(screen.queryByRole("textbox", { name: text.placeholder })).toBeNull();
    expect(api.createSession).not.toHaveBeenCalled();
  });

  it("saves a custom project without starting a conversation and preserves the existing draft", async () => {
    const { api } = mockApi(fixture());
    vi.mocked(api.pickProjectDirectory).mockResolvedValue("D:\\added");
    render(<WorkbenchApp api={api} />);
    const input = await screen.findByRole("textbox", { name: text.placeholder });
    fireEvent.change(input, { target: { value: "Keep working" } });
    fireEvent.click(screen.getByRole("button", { name: text.openProject }));
    const projectDialog = await screen.findByRole("dialog", { name: text.openProject });
    expect(api.pickProject).not.toHaveBeenCalled();
    expect(api.pickProjectDirectory).not.toHaveBeenCalled();
    expect(api.addProject).not.toHaveBeenCalled();
    fireEvent.change(within(projectDialog).getByRole("textbox", { name: text.projectName }), {
      target: { value: "My custom workspace" },
    });
    fireEvent.click(
      within(projectDialog).getByRole("button", { name: text.chooseProjectDirectory }),
    );
    await waitFor(() =>
      expect(
        within(projectDialog)
          .getByRole("button", { name: text.openProject })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    fireEvent.click(within(projectDialog).getByRole("button", { name: text.openProject }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.addProject).toHaveBeenCalledWith("D:\\added", { name: "My custom workspace" });
    expect(screen.queryByRole("dialog", { name: text.newSession })).toBeNull();
    expect(screen.getByRole("textbox", { name: text.placeholder })).toBe(input);
    expect((input as HTMLTextAreaElement).value).toBe("Keep working");
    expect(localStorage.getItem("oint.workbench.session")).toBe("parent");
    expect(screen.getByRole("button", { name: "My custom workspace" })).toBeTruthy();
    expect(api.createSession).not.toHaveBeenCalled();
  });

  it("can cancel project setup after choosing a directory without creating a project or losing a draft", async () => {
    const { api } = mockApi(fixture());
    vi.mocked(api.pickProjectDirectory).mockResolvedValue("D:\\cancelled");
    render(<WorkbenchApp api={api} />);
    const input = await screen.findByRole("textbox", { name: text.placeholder });
    fireEvent.change(input, { target: { value: "Unsaved conversation draft" } });
    fireEvent.click(screen.getByRole("button", { name: text.openProject }));
    const dialog = await screen.findByRole("dialog", { name: text.openProject });
    fireEvent.click(within(dialog).getByRole("button", { name: text.chooseProjectDirectory }));
    await waitFor(() =>
      expect(
        (within(dialog).getByRole("textbox", { name: text.projectName }) as HTMLInputElement).value,
      ).toBe("cancelled"),
    );
    fireEvent.keyDown(window, { key: ",", ctrlKey: true });
    expect(screen.queryByRole("dialog", { name: text.settings })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: text.cancel }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.addProject).not.toHaveBeenCalled();
    expect(api.pickProject).not.toHaveBeenCalled();
    expect(api.createSession).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: text.placeholder })).toBe(input);
    expect((input as HTMLTextAreaElement).value).toBe("Unsaved conversation draft");
    expect(localStorage.getItem("oint.workbench.session")).toBe("parent");
  });

  it("edits project appearance from the menu and updates navigation without changing the current conversation", async () => {
    const { api } = mockApi(fixture());
    const icon = "data:image/png;base64,iVBORw0KGgo=";
    vi.mocked(api.pickProjectIcon).mockResolvedValue(icon);
    render(<WorkbenchApp api={api} />);
    const input = await screen.findByRole("textbox", { name: text.placeholder });
    fireEvent.change(input, { target: { value: "Keep this draft when renaming" } });
    fireEvent.click(screen.getByRole("button", { name: `${text.projectOptions}: Example` }));
    fireEvent.click(await screen.findByRole("menuitem", { name: text.editProject }));
    const dialog = await screen.findByRole("dialog", { name: text.editProject });
    fireEvent.change(within(dialog).getByRole("textbox", { name: text.projectName }), {
      target: { value: "Personal workspace" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: text.chooseProjectIcon }));
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: text.save }).hasAttribute("disabled")).toBe(
        false,
      ),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: text.save }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.updateProject).toHaveBeenCalledWith("project", { name: "Personal workspace", icon });
    const toggle = screen.getByRole("button", { name: "Personal workspace" });
    expect(toggle.getAttribute("title")).toBe("D:\\work\\example");
    expect(toggle.querySelector("img")?.getAttribute("src")).toBe(icon);
    expect(document.querySelector(".wb-breadcrumb")?.textContent).toContain("Personal workspace");
    expect(screen.getByRole("textbox", { name: text.placeholder })).toBe(input);
    expect((input as HTMLTextAreaElement).value).toBe("Keep this draft when renaming");
    expect(api.createSession).not.toHaveBeenCalled();
    expect(api.pickProjectDirectory).not.toHaveBeenCalled();
    expect(localStorage.getItem("oint.workbench.session")).toBe("parent");
  });

  it("returns keyboard focus to a collapsed project's actions after cancelling appearance edits", async () => {
    const { api } = mockApi(fixture({ sessions: [] }));
    render(<WorkbenchApp api={api} />);
    const project = await screen.findByRole("button", { name: "Example" });
    expect(project.getAttribute("aria-expanded")).toBe("false");
    const trigger = screen.getByRole("button", { name: `${text.projectOptions}: Example` });
    act(() => trigger.focus());
    fireEvent.keyDown(trigger, { key: "Enter", code: "Enter" });
    fireEvent.click(trigger, { detail: 0 });
    const edit = await screen.findByRole("menuitem", { name: text.editProject });
    await waitFor(() => expect(document.activeElement).toBe(edit));
    fireEvent.click(edit, { detail: 0 });
    const dialog = await screen.findByRole("dialog", { name: text.editProject });
    const input = within(dialog).getByRole("textbox", { name: text.projectName });
    await waitFor(() => expect(document.activeElement).toBe(input));
    fireEvent.keyDown(input, { key: "Escape", code: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(project.getAttribute("aria-expanded")).toBe("false");
    expect(api.updateProject).not.toHaveBeenCalled();
  });

  it("keeps project onboarding available before any project has been added", async () => {
    const { api } = mockApi(fixture({ projects: [], sessions: [] }));
    render(<WorkbenchApp api={api} />);
    await screen.findByRole("heading", { name: text.emptyTitle });
    expect(screen.getByText(text.emptyDescription)).toBeTruthy();
    fireEvent.click(
      within(document.querySelector<HTMLElement>(".wb-workspace-empty")!).getByRole("button", {
        name: text.openProject,
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: text.openProject });
    expect(within(dialog).getByRole("textbox", { name: text.projectName })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: text.chooseProjectDirectory })).toBeTruthy();
    expect(api.pickProject).not.toHaveBeenCalled();
    expect(api.pickProjectDirectory).not.toHaveBeenCalled();
    expect(api.addProject).not.toHaveBeenCalled();
    expect(api.createSession).not.toHaveBeenCalled();
  });

  it("preloads once and shares catalogs across settings and saved sessions", async () => {
    const { api } = mockApi(
      fixture({
        sessions: [
          session({ model: "saved-model", permissionMode: "plan", reasoningEffort: "high" }),
          session({ id: "other", title: "Another task", model: "claude-test-model" }),
        ],
      }),
    );
    render(<WorkbenchApp api={api} />);
    await waitFor(() => expect(api.backendOptions).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(api.backendCommands).toHaveBeenCalledTimes(1));
    const model = await screen.findByRole("combobox", { name: "Model" });
    await waitFor(() => expect(model.hasAttribute("disabled")).toBe(false));
    expect(model.dataset.value).toBe("saved-model");
    await openChoice(model);
    expect(screen.getByRole("combobox", { name: "Permission mode" }).dataset.value).toBe("plan");
    await closeChoice(model);

    for (let attempt = 0; attempt < 2; attempt++) {
      fireEvent.click(screen.getByRole("button", { name: "Settings" }));
      const settings = screen.getByRole("dialog", { name: "Settings" });
      fireEvent.click(within(settings).getByRole("tab", { name: "Agent" }));
      const claude = within(settings).getByRole("region", { name: "Claude Code" });
      expect(within(claude).getByRole("combobox", { name: "Model" }).hasAttribute("disabled")).toBe(
        false,
      );
      expect(within(claude).queryByText(text.readingCliOptions)).toBeNull();
      await waitFor(() =>
        expect(within(settings).queryAllByText(text.readingCliOptions)).toHaveLength(0),
      );
      fireEvent.click(within(settings).getByRole("button", { name: "Close" }));

      fireEvent.click(screen.getByRole("button", { name: "Another task" }));
      expect(screen.getByRole("combobox", { name: "Model" }).dataset.value).toBe(
        "claude-test-model",
      );
      fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
      expect(screen.getByRole("combobox", { name: "Model" }).dataset.value).toBe("saved-model");
    }
    expect(api.backendOptions).toHaveBeenCalledTimes(BACKEND_IDS.length);
    expect(api.configureSession).not.toHaveBeenCalled();
    expect(api.saveSettings).not.toHaveBeenCalled();
    const input = screen.getByRole("textbox", { name: text.placeholder });
    fireEvent.change(input, { target: { value: "Continue the saved conversation" } });
    fireEvent.click(screen.getByRole("button", { name: text.send }));
    await waitFor(() =>
      expect(api.send).toHaveBeenCalledWith({
        sessionId: "parent",
        text: "Continue the saved conversation",
        attachments: [],
      }),
    );
    expect(api.backendOptions).toHaveBeenCalledTimes(BACKEND_IDS.length);
  });

  it("shares explicit refreshes with the composer and retains usable choices after refresh failure", async () => {
    const { api } = mockApi(fixture());
    render(<WorkbenchApp api={api} />);
    await waitFor(() => expect(api.backendOptions).toHaveBeenCalledTimes(1));
    const composer = await screen.findByRole("combobox", { name: "Model" });
    await waitFor(() => expect(composer.hasAttribute("disabled")).toBe(false));
    let resolveRefresh:
      | ((options: Awaited<ReturnType<WorkbenchApi["backendOptions"]>>) => void)
      | undefined;
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const settings = screen.getByRole("dialog", { name: "Settings" });
    fireEvent.click(within(settings).getByRole("tab", { name: "Agent" }));
    await waitFor(() => expect(api.backendOptions).toHaveBeenCalledTimes(BACKEND_IDS.length));
    vi.mocked(api.backendOptions).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        }),
    );
    const claude = within(settings).getByRole("region", { name: "Claude Code" });
    fireEvent.click(within(claude).getByRole("button", { name: "Detect again" }));
    await waitFor(() =>
      expect(api.backendOptions).toHaveBeenLastCalledWith("claude", "project", true),
    );
    expect(api.backendCommands).toHaveBeenLastCalledWith("claude", "parent", true);
    expect(composer.hasAttribute("disabled")).toBe(false);
    await act(async () =>
      resolveRefresh?.({
        models: [{ id: "refreshed-model", label: "Refreshed model" }],
        permissionModes: [],
        defaultModel: "refreshed-model",
        defaultPermission: "",
      }),
    );
    fireEvent.click(within(settings).getByRole("button", { name: "Close" }));
    let list = await openChoice(composer);
    expect(within(list).getByRole("option", { name: "Refreshed model" })).toBeTruthy();
    await closeChoice(composer);

    vi.mocked(api.backendOptions).mockRejectedValueOnce(new Error("Refresh failed"));
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const reopened = screen.getByRole("dialog", { name: "Settings" });
    fireEvent.click(within(reopened).getByRole("tab", { name: "Agent" }));
    fireEvent.click(
      within(within(reopened).getByRole("region", { name: "Claude Code" })).getByRole("button", {
        name: "Detect again",
      }),
    );
    await within(reopened).findByText(/Refresh failed/);
    fireEvent.click(within(reopened).getByRole("button", { name: "Close" }));
    expect(composer.hasAttribute("disabled")).toBe(false);
    list = await openChoice(composer);
    expect(within(list).getByRole("option", { name: "Refreshed model" })).toBeTruthy();
    await closeChoice(composer);
    expect(api.backendOptions).toHaveBeenCalledTimes(BACKEND_IDS.length + 2);
  });

  it("creates a conversation with the enabled agent defaults", async () => {
    const initial = fixture();
    initial.settings.backends.claude.model = "claude-test-model";
    initial.settings.backends.claude.permissionMode = "plan";
    const { api } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "New conversation: Example" }));
    await waitFor(() =>
      expect(api.createSession).toHaveBeenCalledWith({
        projectId: "project",
        backend: "claude",
        model: "claude-test-model",
        permissionMode: "auto-edit",
      }),
    );
    await screen.findByRole("region", { name: "New task" });
  });

  it("creates a conversation with the configured default agent", async () => {
    const initial = fixture();
    initial.settings.defaultBackend = "pi";
    initial.settings.backends.pi.model = "pi-default-model";
    const { api } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "New conversation: Example" }));
    await waitFor(() =>
      expect(api.createSession).toHaveBeenCalledWith({
        projectId: "project",
        backend: "pi",
        model: "pi-default-model",
        permissionMode: "auto-edit",
      }),
    );
    await screen.findByRole("region", { name: "New task" });
  });

  it("falls back to the first enabled agent when the default agent is disabled", async () => {
    const initial = fixture();
    initial.settings.defaultBackend = "pi";
    initial.settings.backends.pi.enabled = false;
    initial.settings.backends.claude.model = "claude-default-model";
    const { api } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "New conversation: Example" }));
    await waitFor(() =>
      expect(api.createSession).toHaveBeenCalledWith({
        projectId: "project",
        backend: "claude",
        model: "claude-default-model",
        permissionMode: "auto-edit",
      }),
    );
  });

  it("creates an Antigravity conversation with its default model and unified permission", async () => {
    const initial = fixture();
    initial.settings.backends.claude.enabled = false;
    initial.settings.backends.codex.enabled = false;
    initial.settings.backends.pi.enabled = false;
    initial.settings.backends.antigravity.model = "antigravity-model";
    initial.settings.backends.antigravity.permissionMode = "auto-edit";
    const { api } = mockApi(initial);
    vi.mocked(api.backendOptions).mockImplementation(async (backend) => ({
      models: [
        { id: `${backend}-model`, label: `${backend} model`, reasoningEfforts: ["low", "high"] },
      ],
      permissionModes: backend === "antigravity" ? [] : [{ id: "plan", label: "Plan" }],
      defaultModel: `${backend}-model`,
      defaultPermission: "",
      defaultReasoningEffort: "high",
    }));
    render(<WorkbenchApp api={api} />);
    await screen.findByRole("region", { name: "Review changes" });
    expect(api.backendOptions).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "New conversation: Example" }));
    await waitFor(() =>
      expect(api.createSession).toHaveBeenCalledWith({
        projectId: "project",
        backend: "antigravity",
        model: "antigravity-model",
        permissionMode: "auto-edit",
      }),
    );
    await screen.findByRole("region", { name: "New task" });
    await waitFor(() => expect(api.backendOptions).toHaveBeenCalledWith("antigravity", "project"));
    const catalogCalls = vi.mocked(api.backendOptions).mock.calls.length;
    await chooseReasoning("Low");
    await waitFor(() =>
      expect(api.configureSession).toHaveBeenCalledWith("created", {
        model: "antigravity-model",
        permissionMode: "auto-edit",
        reasoningEffort: "low",
      }),
    );
    const history = within(screen.getByRole("region", { name: text.sessionsByTime }));
    fireEvent.click(history.getByRole("button", { name: "Review changes" }));
    fireEvent.click(history.getByRole("button", { name: "New task" }));
    expect(screen.getByRole("combobox", { name: text.model }).textContent).toContain("Low");
    expect(api.backendOptions).toHaveBeenCalledTimes(catalogCalls);
  });

  it("creates OpenCode with its default model and primary agent", async () => {
    const initial = fixture();
    initial.settings.backends.claude.enabled = false;
    initial.settings.backends.codex.enabled = false;
    initial.settings.backends.pi.enabled = false;
    initial.settings.backends.antigravity.enabled = false;
    initial.settings.backends.opencode.model = "anthropic/claude-sonnet-4-5";
    initial.settings.backends.opencode.agent = "team-review";
    const { api } = mockApi(initial);
    const originalCatalog = vi.mocked(api.backendOptions).getMockImplementation()!;
    vi.mocked(api.backendOptions).mockImplementation((backend, ...args) =>
      backend === "opencode"
        ? Promise.resolve({ ...openCodeCatalog, defaultAgent: "plan" })
        : originalCatalog(backend, ...args),
    );
    render(<WorkbenchApp api={api} />);
    await screen.findByRole("region", { name: "Review changes" });
    expect(api.backendOptions).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "New conversation: Example" }));
    await waitFor(() =>
      expect(api.createSession).toHaveBeenCalledWith({
        projectId: "project",
        backend: "opencode",
        model: "anthropic/claude-sonnet-4-5",
        permissionMode: "auto-edit",
        agent: "team-review",
      }),
    );
    await screen.findByRole("region", { name: "New task" });
    await waitFor(() => expect(api.backendOptions).toHaveBeenCalledWith("opencode", "project"));
    const catalogCalls = vi.mocked(api.backendOptions).mock.calls.length;
    const picker = await openComposerPicker();
    expect(screen.getByRole("combobox", { name: text.permission })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: text.agentMode }).textContent).toContain(
      "Team Review",
    );
    expect(screen.getByRole("radio", { name: "review-deep" })).toBeTruthy();
    await chooseReasoning("review-deep");
    await waitFor(() =>
      expect(api.configureSession).toHaveBeenLastCalledWith("created", {
        model: "anthropic/claude-sonnet-4-5",
        permissionMode: "auto-edit",
        agent: "team-review",
        reasoningEffort: "review-deep",
      }),
    );
    await openComposerPicker();
    await choose(screen.getByRole("combobox", { name: text.agentMode }), "plan");
    await waitFor(() =>
      expect(api.configureSession).toHaveBeenLastCalledWith("created", {
        model: "anthropic/claude-sonnet-4-5",
        permissionMode: "auto-edit",
        agent: "plan",
        reasoningEffort: "review-deep",
      }),
    );
    await closeChoice(picker);
    await choose(screen.getByRole("combobox", { name: text.model }), "openai/gpt-5");
    await waitFor(() =>
      expect(api.configureSession).toHaveBeenLastCalledWith("created", {
        model: "openai/gpt-5",
        permissionMode: "auto-edit",
        agent: "plan",
        reasoningEffort: "",
      }),
    );
    expect(screen.queryByRole("combobox", { name: text.reasoningEffort })).toBeNull();
    const history = within(screen.getByRole("region", { name: text.sessionsByTime }));
    fireEvent.click(history.getByRole("button", { name: "Review changes" }));
    fireEvent.click(history.getByRole("button", { name: "New task" }));
    await openComposerPicker();
    expect(screen.getByRole("combobox", { name: text.agentMode }).dataset.value).toBe("plan");
    expect(api.backendOptions).toHaveBeenCalledTimes(catalogCalls);
  });

  it("offers OpenCode settings with an executable, native model and agent defaults", async () => {
    const { api } = mockApi(fixture());
    const originalCatalog = vi.mocked(api.backendOptions).getMockImplementation()!;
    vi.mocked(api.backendOptions).mockImplementation((backend, ...args) =>
      backend === "opencode" ? Promise.resolve(openCodeCatalog) : originalCatalog(backend, ...args),
    );
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: text.settings }));
    const dialog = screen.getByRole("dialog", { name: text.settings });
    fireEvent.click(within(dialog).getByRole("tab", { name: text.agentCli }));
    expect(within(dialog).getAllByRole("region")).toHaveLength(BACKEND_IDS.length);
    const card = within(dialog).getByRole("region", { name: "OpenCode" });
    expect(card.querySelector(".wb-agent-icon-opencode svg")).toBeTruthy();
    expect(
      within(card).getByRole("textbox", { name: text.executable }).getAttribute("placeholder"),
    ).toContain("opencode");
    expect(
      within(card).getByRole("link", { name: text.installationGuide }).getAttribute("href"),
    ).toBe("https://opencode.ai/docs/");
    expect(within(card).queryByRole("combobox", { name: text.permission })).toBeNull();
    const agent = await within(card).findByRole("combobox", { name: text.agentMode });
    expect(agent.textContent).toContain("Build");
    await choose(
      within(card).getByRole("combobox", { name: text.model }),
      "anthropic/claude-sonnet-4-5",
    );
    await choose(agent, "team-review");
    await waitFor(() =>
      expect(api.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({
          backends: expect.objectContaining({
            opencode: {
              executable: "",
              model: "anthropic/claude-sonnet-4-5",
              permissionMode: "",
              agent: "team-review",
            },
          }),
        }),
      ),
    );
    fireEvent.change(within(card).getByRole("textbox", { name: text.executable }), {
      target: { value: "D:\\tools\\opencode.exe" },
    });
    fireEvent.click(within(card).getByRole("button", { name: text.saveAndDetect }));
    await waitFor(() =>
      expect(api.backendOptions).toHaveBeenLastCalledWith("opencode", "project", true),
    );
    expect((await api.snapshot()).settings.backends.opencode).toEqual({
      executable: "D:\\tools\\opencode.exe",
      model: "anthropic/claude-sonnet-4-5",
      permissionMode: "",
      agent: "team-review",
    });
    expect(api.configureSession).not.toHaveBeenCalled();
  });

  it("lets an existing OpenCode session clear a reasoning variant removed by a native catalog refresh", async () => {
    const { api } = mockApi(
      fixture({
        sessions: [
          session({
            backend: "opencode",
            model: openCodeCatalog.defaultModel,
            agent: "team-review",
            permissionMode: "",
            reasoningEffort: "high",
          }),
        ],
      }),
    );
    const originalCatalog = vi.mocked(api.backendOptions).getMockImplementation()!;
    vi.mocked(api.backendOptions).mockImplementation((backend, projectId, refresh) =>
      backend === "opencode"
        ? Promise.resolve({
            ...openCodeCatalog,
            models: openCodeCatalog.models.map((model) => ({
              ...model,
              reasoningEfforts: refresh ? [] : model.reasoningEfforts,
            })),
          })
        : originalCatalog(backend, projectId, refresh),
    );
    render(<WorkbenchApp api={api} />);
    const effort = await screen.findByRole("combobox", { name: text.model });
    await waitFor(() => expect(effort.hasAttribute("disabled")).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: text.settings }));
    const dialog = screen.getByRole("dialog", { name: text.settings });
    fireEvent.click(within(dialog).getByRole("tab", { name: text.agentCli }));
    fireEvent.click(
      within(within(dialog).getByRole("region", { name: "OpenCode" })).getByRole("button", {
        name: text.detect,
      }),
    );
    await waitFor(() =>
      expect(api.backendOptions).toHaveBeenLastCalledWith("opencode", "project", true),
    );
    await waitFor(() => expect(effort.textContent).toContain(text.unavailable));
    fireEvent.click(within(dialog).getByRole("button", { name: text.close }));
    await openChoice(effort);
    expect(
      screen.getByRole("radio", { name: `High (${text.unavailable})` }).hasAttribute("disabled"),
    ).toBe(true);
    await chooseReasoning(text.defaultOption);
    await waitFor(() =>
      expect(api.configureSession).toHaveBeenLastCalledWith("parent", {
        model: openCodeCatalog.defaultModel,
        agent: "team-review",
        permissionMode: "",
        reasoningEffort: "",
      }),
    );
    expect(screen.queryByRole("combobox", { name: text.reasoningEffort })).toBeNull();
  });

  it("sends text and picked attachments to the selected native session", async () => {
    const { api } = mockApi(fixture());
    const file: Attachment = {
      id: "image",
      name: "screen.png",
      path: "D:\\work\\screen.png",
      size: 2048,
      mimeType: "image/png",
    };
    vi.mocked(api.filePath).mockReturnValue(file.path);
    vi.mocked(api.importAttachments).mockResolvedValue([file]);
    render(<WorkbenchApp api={api} />);
    const send = await screen.findByRole("button", { name: text.send });
    expect(send.hasAttribute("disabled")).toBe(true);
    pickFile(new File(["image"], "screen.png", { type: "image/png" }));
    await screen.findByRole("button", { name: `${text.viewAttachment}: screen.png` });
    expect(send.hasAttribute("disabled")).toBe(false);
    const input = screen.getByRole("textbox", { name: text.placeholder });
    fireEvent.change(input, { target: { value: "Inspect this screenshot" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(api.send).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(api.send).toHaveBeenCalledWith({
        sessionId: "parent",
        text: "Inspect this screenshot",
        attachments: [file],
      }),
    );
    expect((input as HTMLTextAreaElement).value).toBe("");
    expect(screen.getByRole("button", { name: text.send }).hasAttribute("disabled")).toBe(true);
  });

  it("restores text and attachments if sending fails", async () => {
    const { api } = mockApi(fixture());
    const attachment: Attachment = {
      id: "doc",
      name: "notes.md",
      path: "D:\\work\\notes.md",
      size: 100,
      mimeType: "text/markdown",
    };
    vi.mocked(api.filePath).mockReturnValue(attachment.path);
    vi.mocked(api.importAttachments).mockResolvedValueOnce([attachment]);
    vi.mocked(api.send).mockRejectedValueOnce(new Error("CLI could not start"));
    render(<WorkbenchApp api={api} />);
    const input = await screen.findByRole("textbox", { name: text.placeholder });
    pickFile(new File(["notes"], "notes.md", { type: "text/markdown" }));
    await findAttachment("notes.md");
    fireEvent.change(input, { target: { value: "Keep this draft" } });
    fireEvent.click(screen.getByRole("button", { name: text.send }));
    await screen.findByText("CLI could not start");
    expect((input as HTMLTextAreaElement).value).toBe("Keep this draft");
    expect(attachmentItem("notes.md")).toBeTruthy();
  });

  it("keeps each conversation's draft while switching between CLIs", async () => {
    const { api } = mockApi(
      fixture({
        sessions: [session(), session({ id: "second", title: "Refactor module", backend: "pi" })],
      }),
    );
    render(<WorkbenchApp api={api} />);
    const input = await screen.findByRole("textbox", { name: text.placeholder });
    fireEvent.change(input, { target: { value: "My unfinished task" } });
    fireEvent.click(screen.getByRole("button", { name: "Refactor module" }));
    expect(
      (screen.getByRole("textbox", { name: text.placeholder }) as HTMLTextAreaElement).value,
    ).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
    expect(
      (screen.getByRole("textbox", { name: text.placeholder }) as HTMLTextAreaElement).value,
    ).toBe("My unfinished task");
  });

  it("loads native effort choices and stages composer configuration", async () => {
    const { api, publish } = mockApi(fixture());
    vi.mocked(api.backendOptions).mockResolvedValue({
      models: [
        { id: "model-a", label: "Model A", reasoningEfforts: ["low", "high"] },
        { id: "model-b", label: "Model B", reasoningEfforts: [] },
      ],
      defaultModel: "model-a",
      defaultPermission: "default",
      permissionModes: [{ id: "plan", label: "plan" }],
    });
    render(<WorkbenchApp api={api} />);
    const composer = (await screen.findByRole("textbox", { name: text.placeholder })).closest(
      '[data-slot="input-group"]',
    )!;
    const left = composer.querySelector('[data-slot="input-group-addon"][data-align="block-end"]')!;
    expect(left.contains(screen.getByRole("button", { name: text.attach }))).toBe(true);
    expect(left.contains(screen.getByRole("combobox", { name: "Model" }))).toBe(true);
    expect(within(composer as HTMLElement).getAllByRole("combobox")).toHaveLength(1);
    expect(composer.contains(screen.getByRole("button", { name: text.send }))).toBe(true);
    await openComposerPicker();
    expect(
      screen.getByRole("combobox", { name: text.permission }).closest(".wb-agent-model-footer"),
    ).toBeTruthy();
    await chooseReasoning("High");
    await waitFor(() =>
      expect(api.configureSession).toHaveBeenLastCalledWith("parent", {
        model: "",
        permissionMode: "default",
        reasoningEffort: "high",
      }),
    );
    await choose(screen.getByRole("combobox", { name: "Model" }), "model-b");
    await waitFor(() =>
      expect(api.configureSession).toHaveBeenLastCalledWith("parent", {
        model: "model-b",
        permissionMode: "default",
        reasoningEffort: "",
      }),
    );
    expect(screen.queryByRole("combobox", { name: "Reasoning effort" })).toBeNull();
    const picker = await openComposerPicker();
    expect(
      within(screen.getByRole("group", { name: text.reasoningEffort })).getAllByRole("radio"),
    ).toHaveLength(1);
    await choose(screen.getByRole("combobox", { name: "Permission mode" }), "auto-edit");
    await waitFor(() =>
      expect(api.configureSession).toHaveBeenLastCalledWith("parent", {
        model: "model-b",
        permissionMode: "auto-edit",
        reasoningEffort: "",
      }),
    );
    await closeChoice(picker);
    await choose(screen.getByRole("combobox", { name: "Model" }), "model-a");
    await waitFor(() =>
      expect(api.configureSession).toHaveBeenLastCalledWith("parent", {
        model: "model-a",
        permissionMode: "auto-edit",
        reasoningEffort: "",
      }),
    );
    act(() =>
      publish(
        fixture({
          revision: 20,
          sessions: [session({ status: "running", activeTurnId: "active" })],
        }),
      ),
    );
    for (const select of screen.getAllByRole("combobox"))
      expect(select.hasAttribute("disabled")).toBe(true);
  });

  it("blocks sending during configuration save and restores the previous selection on failure", async () => {
    const { api } = mockApi(fixture());
    let reject!: (error: Error) => void;
    vi.mocked(api.configureSession).mockImplementation(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
    );
    render(<WorkbenchApp api={api} />);
    fireEvent.change(await screen.findByRole("textbox", { name: text.placeholder }), {
      target: { value: "Wait for save" },
    });
    await choose(screen.getByRole("combobox", { name: "Model" }), "claude-test-model");
    expect(screen.getByRole("button", { name: text.send }).hasAttribute("disabled")).toBe(true);
    await act(async () => reject(new Error("Could not configure")));
    await screen.findByText("Could not configure");
    expect(screen.getByRole("combobox", { name: "Model" }).dataset.value).toBe("");
    expect(screen.getByRole("button", { name: text.send }).hasAttribute("disabled")).toBe(false);
  });

  it("stages agent switches for the next message while retaining history and draft", async () => {
    const { api } = mockApi(
      fixture({
        sessions: [
          session({
            permissionMode: "auto-edit",
            messages: [
              { id: "history", role: "user", text: "Keep earlier requirements", createdAt },
            ],
          }),
        ],
      }),
    );
    render(<WorkbenchApp api={api} />);
    const input = await screen.findByRole("textbox", { name: text.placeholder });
    fireEvent.change(input, { target: { value: "Continue my draft" } });
    await openComposerPicker();
    fireEvent.click(screen.getByRole("button", { name: "Codex" }));
    expect(api.configureSession).not.toHaveBeenCalled();
    const option = await screen.findByRole("option", { name: "Test model" });
    fireEvent.pointerDown(option, { pointerType: "mouse", button: 0 });
    fireEvent.click(option);
    await waitFor(() =>
      expect(api.configureSession).toHaveBeenCalledWith("parent", {
        backend: "codex",
        model: "codex-test-model",
        permissionMode: "auto-edit",
        reasoningEffort: "",
      }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Model" }).querySelector(".wb-agent-icon-codex"),
      ).toBeTruthy(),
    );
    // The conversation keeps its running agent until the staged switch is sent.
    expect(
      screen.getByRole("button", { name: "Review changes" }).querySelector(".wb-agent-icon-claude"),
    ).toBeTruthy();
    expect((input as HTMLTextAreaElement).value).toBe("Continue my draft");
    expect(screen.getByText("Keep earlier requirements")).toBeTruthy();
    expect(localStorage.getItem("oint.workbench.session")).toBe("parent");
    expect(api.createSession).not.toHaveBeenCalled();
  });

  it("restores a queued command and its attachments for editing, preserves the draft and deletes another entry", async () => {
    const attachment: Attachment = {
      id: "queued-image",
      name: "queued.png",
      path: "D:\\attachments\\queued.png",
      mimeType: "image/png",
      size: 1,
    };
    const command = {
      backend: "claude" as const,
      invocation: "/review",
      path: "D:\\skills\\review.md",
    };
    const { api } = mockApi(
      fixture({
        sessions: [
          session({
            status: "running",
            activeTurnId: "turn",
            pendingMessages: [
              {
                id: "edit",
                text: "/review changes",
                attachments: [attachment],
                command,
                createdAt,
              },
              { id: "delete", text: "discard this", attachments: [], createdAt },
            ],
          }),
        ],
      }),
    );
    render(<WorkbenchApp api={api} />);
    const input = (await screen.findByRole("textbox", {
      name: text.placeholder,
    })) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "Existing draft" } });
    const edit = document.querySelector('[data-queued-message-id="edit"]') as HTMLElement;
    expect(
      within(edit)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual([text.editQueuedMessage, text.sendNow, text.sendQueued, text.deleteQueuedMessage]);
    fireEvent.click(within(edit).getByRole("button", { name: text.editQueuedMessage }));
    await waitFor(() => expect(input.value).toBe("/review changes\n\nExisting draft"));
    expect(document.activeElement).toBe(input);
    await findAttachment("queued.png");
    expect(document.querySelector('[data-queued-message-id="edit"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: text.deleteQueuedMessage }));
    await waitFor(() =>
      expect(screen.queryByRole("list", { name: text.queuedMessages })).toBeNull(),
    );
    expect(input.value).toBe("/review changes\n\nExisting draft");
    expect(api.send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: text.queueMessage }));
    await waitFor(() =>
      expect(api.send).toHaveBeenCalledWith({
        sessionId: "parent",
        text: "/review changes\n\nExisting draft",
        attachments: [attachment],
        command,
        mode: "queue",
      }),
    );
  });

  it("retains a queued message and the draft if removal fails, and never restores an already delivered input", async () => {
    const { api } = mockApi(
      fixture({
        sessions: [
          session({
            status: "running",
            activeTurnId: "turn",
            pendingMessages: [{ id: "edit", text: "queued text", attachments: [], createdAt }],
          }),
        ],
      }),
    );
    vi.mocked(api.removeQueuedMessage)
      .mockRejectedValueOnce(new Error("Queue unavailable"))
      .mockResolvedValueOnce(undefined);
    render(<WorkbenchApp api={api} />);
    const input = (await screen.findByRole("textbox", {
      name: text.placeholder,
    })) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "Keep draft" } });
    fireEvent.click(screen.getByRole("button", { name: text.editQueuedMessage }));
    await screen.findByText("Queue unavailable");
    expect(screen.getByText("queued text")).toBeTruthy();
    expect(input.value).toBe("Keep draft");
    fireEvent.click(screen.getByRole("button", { name: text.editQueuedMessage }));
    await waitFor(() =>
      expect(screen.queryByRole("list", { name: text.queuedMessages })).toBeNull(),
    );
    expect(input.value).toBe("Keep draft");
  });

  it("renders live input between the output before and after insertion, including subsequent streamed updates", async () => {
    const before = {
      id: "assistant",
      role: "assistant" as const,
      text: "Before insertionAfter insertion",
      createdAt,
      turnId: "turn",
      parts: [
        { type: "text" as const, text: "Before insertion", phase: "commentary" as const },
        { type: "user-message" as const, messageId: "inserted" },
        { type: "text" as const, text: "After insertion" },
      ],
    };
    const inserted = {
      id: "inserted",
      role: "user" as const,
      text: "Live instruction",
      createdAt,
      turnId: "turn",
    };
    const initial = fixture({
      sessions: [
        session({ status: "running", activeTurnId: "turn", messages: [before, inserted] }),
      ],
    });
    const { api, publish } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    await screen.findByText("Live instruction");
    const rows = () =>
      [...document.querySelectorAll("[data-native-message-id]")].map((row) => row.textContent);
    expect(rows()).toEqual([
      expect.stringContaining("Before insertion"),
      expect.stringContaining("Live instruction"),
      expect.stringContaining("After insertion"),
    ]);
    act(() =>
      publish({
        ...initial,
        revision: 2,
        sessions: [
          session({
            status: "idle",
            messages: [
              {
                ...before,
                outcome: "completed",
                parts: [
                  ...before.parts,
                  { type: "text", text: "Final answer", phase: "final_answer" },
                ],
              },
              inserted,
            ],
          }),
        ],
      }),
    );
    await screen.findByText("Final answer");
    expect(rows()).toEqual([
      expect.stringContaining("Before insertion"),
      expect.stringContaining("Live instruction"),
      expect.stringContaining("Final answer"),
    ]);
    expect(screen.getAllByText("Live instruction")).toHaveLength(1);
  });

  it("keeps typing during generation and offers queued messages immediate and next-turn actions", async () => {
    const { api, publish } = mockApi(
      fixture({ sessions: [session({ status: "running", activeTurnId: "turn" })] }),
    );
    vi.mocked(api.send).mockImplementation(async (input) => {
      const current = await api.snapshot();
      publish({
        ...current,
        revision: current.revision + 1,
        sessions: current.sessions.map((item) => ({
          ...item,
          pendingMessages: [
            { id: "queued", text: input.text, attachments: input.attachments ?? [], createdAt },
          ],
        })),
      });
    });
    render(<WorkbenchApp api={api} />);
    const input = await screen.findByRole("textbox", { name: text.placeholder });
    expect(input.hasAttribute("disabled")).toBe(false);
    expect(document.querySelector('[aria-label="Send options"]')).toBeNull();
    fireEvent.change(input, { target: { value: "Follow up while running" } });
    fireEvent.click(screen.getByRole("button", { name: text.queueMessage }));
    await waitFor(() =>
      expect(api.send).toHaveBeenCalledWith({
        sessionId: "parent",
        text: "Follow up while running",
        attachments: [],
        mode: "queue",
      }),
    );
    const queue = await screen.findByRole("list", { name: text.queuedMessages });
    expect(within(queue).getByText("Follow up while running")).toBeTruthy();
    expect((input as HTMLTextAreaElement).value).toBe("");
    fireEvent.change(input, { target: { value: "A newer draft" } });
    fireEvent.click(within(queue).getByRole("button", { name: text.sendQueued }));
    await waitFor(() =>
      expect(api.sendQueuedMessage).toHaveBeenLastCalledWith("parent", "queued", "next"),
    );
    vi.mocked(api.sendQueuedMessage).mockRejectedValueOnce(new Error("Interruption unavailable"));
    const immediate = within(queue).getByRole("button", { name: text.sendNow });
    await waitFor(() => expect(immediate.hasAttribute("disabled")).toBe(false));
    fireEvent.click(immediate);
    await screen.findByText("Interruption unavailable");
    expect(api.sendQueuedMessage).toHaveBeenLastCalledWith("parent", "queued", "now");
    expect(within(queue).getByText("Follow up while running")).toBeTruthy();
    expect((input as HTMLTextAreaElement).value).toBe("A newer draft");
    vi.mocked(api.sendQueuedMessage).mockImplementationOnce(async () => {
      const current = await api.snapshot();
      publish({
        ...current,
        revision: current.revision + 1,
        sessions: current.sessions.map((item) => ({ ...item, pendingMessages: [] })),
      });
    });
    fireEvent.click(immediate);
    await waitFor(() =>
      expect(screen.queryByRole("list", { name: text.queuedMessages })).toBeNull(),
    );
    expect((input as HTMLTextAreaElement).value).toBe("A newer draft");
  });

  it.each(["", "A newer draft"])(
    "recovers a failed submission after reopening with draft %j",
    async (newText) => {
      const { api } = mockApi(
        fixture({
          sessions: [session(), session({ id: "second", title: "Other CLI", backend: "pi" })],
        }),
      );
      let reject!: (error: Error) => void;
      vi.mocked(api.send).mockImplementation(
        () =>
          new Promise((_resolve, fail) => {
            reject = fail;
          }),
      );
      render(<WorkbenchApp api={api} />);
      const input = await screen.findByRole("textbox", { name: text.placeholder });
      fireEvent.change(input, { target: { value: "Retain my pending message" } });
      fireEvent.click(screen.getByRole("button", { name: text.send }));
      await waitFor(() => expect(api.send).toHaveBeenCalled());
      fireEvent.click(screen.getByRole("button", { name: "Other CLI" }));
      fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
      if (newText)
        fireEvent.change(screen.getByRole("textbox", { name: text.placeholder }), {
          target: { value: newText },
        });
      await act(async () => reject(new Error("Send failed after switch")));
      const recovered = ["Retain my pending message", newText].filter(Boolean).join("\n\n");
      await waitFor(() =>
        expect(
          (screen.getByRole("textbox", { name: text.placeholder }) as HTMLTextAreaElement).value,
        ).toBe(recovered),
      );
      fireEvent.click(screen.getByRole("button", { name: "Other CLI" }));
      fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
      expect(
        (screen.getByRole("textbox", { name: text.placeholder }) as HTMLTextAreaElement).value,
      ).toBe(recovered);
    },
  );

  it.each(["", "New text while importing"])(
    "keeps a late image import with newer draft %j",
    async (newText) => {
      const { api } = mockApi(
        fixture({
          sessions: [session(), session({ id: "second", title: "Other CLI", backend: "pi" })],
        }),
      );
      let resolve!: (attachment: Attachment) => void;
      vi.mocked(api.importAttachmentData).mockImplementation(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      );
      render(<WorkbenchApp api={api} />);
      const input = await screen.findByRole("textbox", { name: text.placeholder });
      const file = new File(["image"], "slow.png", { type: "image/png" });
      Object.defineProperty(file, "arrayBuffer", {
        value: async () => new Uint8Array([1, 2]).buffer,
      });
      fireEvent.paste(input, { clipboardData: { files: [file] } });
      await waitFor(() => expect(api.importAttachmentData).toHaveBeenCalled());
      fireEvent.click(screen.getByRole("button", { name: "Other CLI" }));
      fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
      if (newText)
        fireEvent.change(screen.getByRole("textbox", { name: text.placeholder }), {
          target: { value: newText },
        });
      await act(async () =>
        resolve({
          id: "slow",
          name: "slow.png",
          path: "D:\\attachments\\slow.png",
          mimeType: "image/png",
          size: 2,
        }),
      );
      await screen.findByRole("button", { name: `${text.viewAttachment}: slow.png` });
      expect(
        (screen.getByRole("textbox", { name: text.placeholder }) as HTMLTextAreaElement).value,
      ).toBe(newText);
      fireEvent.click(screen.getByRole("button", { name: "Other CLI" }));
      fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
      expect(
        (screen.getByRole("textbox", { name: text.placeholder }) as HTMLTextAreaElement).value,
      ).toBe(newText);
      await screen.findByRole("button", { name: `${text.viewAttachment}: slow.png` });
    },
  );

  it("recovers an imported image when switching conversations before its preview resolves", async () => {
    const { api } = mockApi(
      fixture({
        sessions: [session(), session({ id: "second", title: "Other CLI", backend: "pi" })],
      }),
    );
    let resolvePreview!: (source: string) => void;
    vi.mocked(api.attachmentPreview).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePreview = resolve;
        }),
    );
    render(<WorkbenchApp api={api} />);
    const input = await screen.findByRole("textbox", { name: text.placeholder });
    const file = new File(["image"], "preview.png", { type: "image/png" });
    Object.defineProperty(file, "arrayBuffer", {
      value: async () => new Uint8Array([1, 2]).buffer,
    });
    fireEvent.paste(input, { clipboardData: { files: [file] } });
    await waitFor(() => expect(api.attachmentPreview).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Other CLI" }));
    await act(async () => resolvePreview("data:image/png;base64,iVBORw0KGgo="));
    fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
    await screen.findByRole("button", { name: `${text.viewAttachment}: image.png` });
    expect(
      screen.getAllByRole("button", { name: `${text.removeAttachment}: image.png` }),
    ).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: text.send }));
    await waitFor(() =>
      expect(api.send).toHaveBeenCalledWith({
        sessionId: "parent",
        text: "",
        attachments: [expect.objectContaining({ id: "paste" })],
      }),
    );
  });

  it("keeps one saved image when reopening and leaving again while its preview is pending", async () => {
    const { api } = mockApi(
      fixture({
        sessions: [session(), session({ id: "second", title: "Other CLI", backend: "pi" })],
      }),
    );
    const previews: Array<(source: string) => void> = [];
    vi.mocked(api.attachmentPreview)
      .mockResolvedValueOnce("data:image/png;base64,iVBORw0KGgo=")
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            previews.push(resolve);
          }),
      );
    render(<WorkbenchApp api={api} />);
    const input = await screen.findByRole("textbox", { name: text.placeholder });
    const file = new File(["image"], "saved.png", { type: "image/png" });
    Object.defineProperty(file, "arrayBuffer", {
      value: async () => new Uint8Array([1, 2]).buffer,
    });
    fireEvent.paste(input, { clipboardData: { files: [file] } });
    await screen.findByRole("button", { name: `${text.viewAttachment}: image.png` });
    fireEvent.click(screen.getByRole("button", { name: "Other CLI" }));
    fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
    await waitFor(() => expect(api.attachmentPreview).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: "Other CLI" }));
    await act(async () => {
      for (const resolve of previews) resolve("data:image/png;base64,iVBORw0KGgo=");
    });
    fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
    await waitFor(() => expect(api.attachmentPreview).toHaveBeenCalledTimes(3));
    await act(async () => previews.at(-1)!("data:image/png;base64,iVBORw0KGgo="));
    await screen.findByRole("button", { name: `${text.viewAttachment}: image.png` });
    expect(
      screen.getAllByRole("button", { name: `${text.removeAttachment}: image.png` }),
    ).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: text.send }));
    await waitFor(() =>
      expect(api.send).toHaveBeenCalledWith({
        sessionId: "parent",
        text: "",
        attachments: [expect.objectContaining({ id: "paste" })],
      }),
    );
  });

  it("accepts dropped files and does not submit while the IME is composing", async () => {
    const { api } = mockApi(fixture());
    const imported: Attachment = {
      id: "dropped",
      name: "notes.md",
      path: "D:\\attachments\\notes.md",
      mimeType: "text/markdown",
      size: 2,
    };
    vi.mocked(api.filePath).mockReturnValue("D:\\notes.md");
    vi.mocked(api.importAttachments).mockResolvedValue([imported]);
    render(<WorkbenchApp api={api} />);
    const input = await screen.findByRole("textbox", { name: text.placeholder });
    fireEvent.drop(screen.getByRole("region", { name: "Review changes" }), {
      dataTransfer: {
        files: [new File(["ok"], "notes.md", { type: "text/markdown" })],
        types: ["Files"],
      },
    });
    await findAttachment("notes.md");
    await waitFor(() => expect(api.importAttachments).toHaveBeenCalledWith(["D:\\notes.md"]));
    fireEvent.change(input, { target: { value: "输入中文" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true, keyCode: 229 });
    expect(api.send).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(api.send).toHaveBeenCalledWith({
        sessionId: "parent",
        text: "输入中文",
        attachments: [imported],
      }),
    );
  });

  it("imports pasted image bytes, previews them and preserves attachments when switching sessions", async () => {
    const { api } = mockApi(
      fixture({
        sessions: [session(), session({ id: "second", title: "Other CLI", backend: "pi" })],
      }),
    );
    render(<WorkbenchApp api={api} />);
    const input = await screen.findByRole("textbox", { name: text.placeholder });
    const image = new File([new Uint8Array([1, 2, 3])], "paste.png", { type: "image/png" });
    Object.defineProperty(image, "arrayBuffer", {
      value: async () => new Uint8Array([1, 2, 3]).buffer,
    });
    fireEvent.paste(input, { clipboardData: { files: [image] } });
    await waitFor(() =>
      expect(api.importAttachmentData).toHaveBeenCalledWith("paste.png", new Uint8Array([1, 2, 3])),
    );
    await waitFor(() => expect(api.attachmentPreview).toHaveBeenCalled());
    fireEvent.click(
      await screen.findByRole("button", { name: `${text.viewAttachment}: image.png` }),
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Other CLI" }));
    fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
    await screen.findByRole("button", { name: `${text.viewAttachment}: image.png` });
    fireEvent.click(screen.getByRole("button", { name: text.send }));
    await waitFor(() =>
      expect(api.send).toHaveBeenCalledWith(
        expect.objectContaining({ attachments: [expect.objectContaining({ id: "paste" })] }),
      ),
    );
  });

  it("keeps a single activity status from submission through native process and reply updates", async () => {
    const { api, publish } = mockApi(fixture());
    const turnId = "activity-turn";
    const userMessage: WorkbenchSession["messages"][number] = {
      id: "activity-user",
      role: "user",
      createdAt: Date.now(),
      turnId,
      text: "Inspect the project",
    };
    let revision = 1;
    const update = (status: WorkbenchSession["status"], messages: WorkbenchSession["messages"]) =>
      publish(
        fixture({
          revision: ++revision,
          sessions: [session({ status, activeTurnId: turnId, messages })],
        }),
      );
    vi.mocked(api.send).mockImplementation(async () => update("queued", [userMessage]));
    render(<WorkbenchApp api={api} />);
    const conversation = await screen.findByRole("region", { name: "Review changes" });
    const model = within(conversation).getByRole("combobox", { name: "Model" });
    await waitFor(() => expect(model.hasAttribute("disabled")).toBe(false));
    expect(liveStatuses(conversation)).toHaveLength(0);
    fireEvent.change(within(conversation).getByRole("textbox", { name: text.placeholder }), {
      target: { value: userMessage.text },
    });
    fireEvent.click(within(conversation).getByRole("button", { name: text.send }));
    await waitFor(() =>
      expect(api.send).toHaveBeenCalledWith({
        sessionId: "parent",
        text: userMessage.text,
        attachments: [],
      }),
    );
    await waitFor(() => expect(liveStatuses(conversation)[0]!.textContent).toContain("Queued"));
    expect(conversation.querySelectorAll('[data-part-type="run-status"]')).toHaveLength(1);
    expect(conversation.querySelectorAll('[data-role="assistant"]')).toHaveLength(0);

    await act(async () => update("running", [userMessage]));
    expect(liveStatuses(conversation)[0]!.textContent).toContain("Thinking…");
    expect(conversation.querySelectorAll('[data-part-type="run-status"]')).toHaveLength(1);
    expect(conversation.querySelectorAll('[data-role="assistant"]')).toHaveLength(0);

    const reasoning: WorkbenchSession["messages"][number] = {
      id: "activity-answer",
      role: "assistant",
      createdAt: userMessage.createdAt + 1,
      turnId,
      text: "",
      reasoning: "Inspecting the project structure",
      parts: [{ type: "reasoning", text: "Inspecting the project structure" }],
    };
    await act(async () => update("running", [userMessage, reasoning]));
    expect(liveStatuses(conversation)[0]!.textContent).toBe("Thinking…");
    expect(conversation.querySelector('[data-part-type="run-status"]')).toBeNull();
    expect(conversation.querySelectorAll('[data-part-type="reasoning"]')).toHaveLength(1);

    const notice: WorkbenchSession["messages"][number] = {
      id: "activity-notice",
      role: "system",
      createdAt: userMessage.createdAt + 2,
      turnId,
      text: "Native CLI connection ready",
    };
    await act(async () => update("running", [userMessage, reasoning, notice]));
    expect(liveStatuses(conversation)).toHaveLength(1);
    expect(conversation.querySelector('[data-part-type="run-status"]')).toBeNull();
    expect(conversation.querySelectorAll('[data-role="assistant"]')).toHaveLength(1);

    const working: WorkbenchSession["messages"][number] = {
      ...reasoning,
      parts: [...reasoning.parts!, { type: "tool", toolId: "activity-shell" }],
      tools: [
        {
          id: "activity-shell",
          name: "shell",
          input: JSON.stringify({ command: "pwd" }),
          output: "",
          status: "running",
        },
      ],
    };
    await act(async () => update("running", [userMessage, working, notice]));
    expect(liveStatuses(conversation)[0]!.textContent).toBe("Thinking…");
    expect(conversation.querySelector('[data-part-type="run-status"]')).toBeNull();
    expect(conversation.querySelectorAll("[data-tool-group]")).toHaveLength(0);
    expect(nativeTool(conversation, "shell").closest("[data-tool-group]")).toBeNull();

    const replying: WorkbenchSession["messages"][number] = {
      ...working,
      text: "I found the project entry point.",
      parts: [...working.parts!, { type: "text", text: "I found the project entry point." }],
      tools: working.tools!.map((tool) => ({
        ...tool,
        status: "completed",
        output: "D:\\work\\example",
      })),
    };
    await act(async () => update("running", [userMessage, replying]));
    await within(conversation).findByText(replying.text);
    expect(liveStatuses(conversation)[0]!.textContent).toContain("Responding…");
    expect(conversation.querySelectorAll('[data-part-type="run-status"]')).toHaveLength(1);
    expect(
      conversation.querySelectorAll('[data-final-process][data-status="running"]'),
    ).toHaveLength(0);
    expect(conversation.querySelectorAll('[data-part-type="reasoning"]')).toHaveLength(1);

    await act(async () => update("running", [userMessage, replying, notice]));
    expect(liveStatuses(conversation)).toHaveLength(1);
    expect(conversation.querySelectorAll('[data-part-type="run-status"]')).toHaveLength(1);
    expect(conversation.querySelectorAll('[data-role="assistant"]')).toHaveLength(1);

    await act(async () =>
      update("idle", [userMessage, { ...replying, outcome: "completed" }, notice]),
    );
    expect(liveStatuses(conversation)).toHaveLength(0);
    expect(conversation.querySelector('[data-part-type="run-status"]')).toBeNull();
    expect(conversation.querySelectorAll('[data-role="assistant"]')).toHaveLength(1);
  });

  it.each([
    {
      name: "a blank text delta after reasoning",
      parts: [
        { type: "reasoning" as const, text: "native thought" },
        { type: "text" as const, text: "\n" },
      ],
      process: true,
    },
    {
      name: "a blank reasoning delta",
      parts: [{ type: "reasoning" as const, text: " " }],
      process: false,
    },
    {
      name: "an unresolved tool reference",
      parts: [{ type: "tool" as const, toolId: "missing-native-tool" }],
      process: false,
    },
    {
      name: "an unresolved tool reference after reasoning",
      parts: [
        { type: "reasoning" as const, text: "native thought" },
        { type: "tool" as const, toolId: "missing-native-tool" },
      ],
      process: true,
    },
  ])("keeps one activity owner with $name", async ({ parts, process }) => {
    const { api } = mockApi(
      fixture({
        sessions: [
          session({
            status: "running",
            activeTurnId: "filtered-turn",
            messages: [
              {
                id: "filtered-user",
                role: "user",
                turnId: "filtered-turn",
                createdAt: Date.now(),
                text: "Inspect native events",
              },
              {
                id: "filtered-assistant",
                role: "assistant",
                turnId: "filtered-turn",
                createdAt: Date.now(),
                text: "",
                parts,
              },
            ],
          }),
        ],
      }),
    );
    render(<WorkbenchApp api={api} />);
    const conversation = await screen.findByRole("region", { name: "Review changes" });
    await waitFor(() => expect(api.backendOptions).toHaveResolved());
    await waitFor(() =>
      expect(within(conversation).queryByLabelText(text.readingCliOptions)).toBeNull(),
    );
    const status = liveStatuses(conversation)[0]!;
    expect(status.textContent).toContain("Thinking…");
    expect(conversation.querySelectorAll('[data-part-type="run-status"]')).toHaveLength(
      process ? 0 : 1,
    );
    expect(conversation.querySelectorAll('[data-part-type="reasoning"]')).toHaveLength(
      process ? 1 : 0,
    );
    if (process) expect(status.closest('[data-slot="message-content"]')).toBeTruthy();
    else expect(status.getAttribute("data-part-type")).toBe("run-status");
  });

  it.each(["cancelled", "error"] as const)(
    "keeps a previous %s process out of the next turn's live status",
    async (outcome) => {
      const historical: WorkbenchSession["messages"] = [
        {
          id: "historical-user",
          role: "user",
          turnId: "historical-turn",
          createdAt,
          text: "Inspect the earlier run",
        },
        {
          id: "historical-assistant",
          role: "assistant",
          turnId: "historical-turn",
          createdAt: createdAt + 1,
          text: "",
          parts: [{ type: "reasoning", text: "Earlier native thought" }],
          outcome,
        },
      ];
      const { api, publish } = mockApi(
        fixture({ sessions: [session({ activeTurnId: "historical-turn", messages: historical })] }),
      );
      const currentUser: WorkbenchSession["messages"][number] = {
        id: "next-user",
        role: "user",
        turnId: "next-turn",
        createdAt: Date.now(),
        text: "Start the next run",
      };
      vi.mocked(api.send).mockImplementation(async () =>
        publish(
          fixture({
            revision: 2,
            sessions: [
              session({
                status: "queued",
                activeTurnId: "next-turn",
                messages: [...historical, currentUser],
              }),
            ],
          }),
        ),
      );
      render(<WorkbenchApp api={api} />);
      const conversation = await screen.findByRole("region", { name: "Review changes" });
      const model = within(conversation).getByRole("combobox", { name: "Model" });
      await waitFor(() => expect(model.hasAttribute("disabled")).toBe(false));
      fireEvent.change(within(conversation).getByRole("textbox", { name: text.placeholder }), {
        target: { value: currentUser.text },
      });
      fireEvent.click(within(conversation).getByRole("button", { name: text.send }));
      await waitFor(() => expect(api.send).toHaveBeenCalled());
      await waitFor(() => expect(liveStatuses(conversation)[0]!.textContent).toContain("Queued"));
      const history = conversation.querySelector('[data-part-type="reasoning"]')!;
      expect(history).toBeTruthy();
      expect(history.querySelector('[role="status"]')).toBeNull();
      expect(conversation.querySelectorAll('[data-part-type="run-status"]')).toHaveLength(1);

      await act(async () =>
        publish(
          fixture({
            revision: 3,
            sessions: [
              session({
                status: "running",
                activeTurnId: "next-turn",
                messages: [
                  ...historical,
                  currentUser,
                  {
                    id: "next-assistant",
                    role: "assistant",
                    turnId: "next-turn",
                    createdAt: currentUser.createdAt + 1,
                    text: "",
                    parts: [{ type: "reasoning", text: "Current native thought" }],
                  },
                ],
              }),
            ],
          }),
        ),
      );
      const currentStatus = liveStatuses(conversation)[0]!;
      expect(currentStatus.textContent).toBe("Thinking…");
      expect(currentStatus.closest('[data-slot="message-content"]')).toBeTruthy();
      expect(conversation.querySelectorAll('[data-part-type="reasoning"]')).toHaveLength(2);
      expect(history.querySelector('[role="status"]')).toBeNull();
      expect(conversation.querySelector('[data-part-type="run-status"]')).toBeNull();
    },
  );

  it.each(["compacting", "retrying", "requesting"] as const)(
    "shows the native %s status once while reasoning and an unfinished tool are paused",
    async (phase) => {
      const current = session({
        status: "running",
        activeTurnId: "phase-turn",
        processStatus: { phase },
        messages: [
          { id: "user", role: "user", turnId: "phase-turn", text: "Inspect", createdAt },
          {
            id: "answer",
            role: "assistant",
            turnId: "phase-turn",
            text: "",
            createdAt: createdAt + 1,
            tools: [
              {
                id: "phase-shell",
                name: "shell",
                input: "npm test",
                output: "Last native partial output",
                status: "running",
              },
            ],
            parts: [
              { type: "tool", toolId: "phase-shell" },
              { type: "reasoning", text: "Native reasoning before the process pause" },
            ],
          },
        ],
      });
      const { api } = mockApi(fixture({ sessions: [current] }));
      render(<WorkbenchApp api={api} />);
      const conversation = await screen.findByRole("region", { name: "Review changes" });
      await waitFor(() => expect(api.backendOptions).toHaveResolved());
      await waitFor(() =>
        expect(within(conversation).queryByLabelText(text.readingCliOptions)).toBeNull(),
      );
      const expected =
        phase === "compacting"
          ? text.compacting
          : phase === "retrying"
            ? text.retrying
            : text.requesting;
      expect(liveStatuses(conversation)).toHaveLength(1);
      expect(liveStatuses(conversation)[0]!.textContent).toBe(expected);
      const native = conversation.querySelector('[data-native-tool-id="phase-shell"]')!;
      expect(native.getAttribute("data-native-status")).toBe("running");
      expect(native.getAttribute("data-activity-status")).toBe("pending");
      expect(native.querySelector('[data-status="running"]')).toBeNull();
      expect(native.querySelector(".animate-spin")).toBeNull();
      const thought = conversation.querySelector('[data-part-type="reasoning"]')!;
      expect(thought.querySelector('[data-status="running"]')).toBeNull();
      expect(
        thought
          .querySelector('[data-slot="trace-collapsible-trigger"]')
          ?.getAttribute("aria-expanded"),
      ).toBe("false");
      const busyRows = conversation.querySelectorAll(
        '[data-slot="trace-line"][data-status="running"]',
      );
      expect(busyRows).toHaveLength(1);
      expect(busyRows[0]!.closest('[data-part-type="run-status"]')).toBeTruthy();
    },
  );

  it("shows one waiting status after the final native tool finishes and before new response tokens arrive", async () => {
    const { api } = mockApi(
      fixture({
        sessions: [
          session({
            status: "running",
            activeTurnId: "tool-tail-turn",
            messages: [
              { id: "user", role: "user", turnId: "tool-tail-turn", text: "Inspect", createdAt },
              {
                id: "answer",
                role: "assistant",
                turnId: "tool-tail-turn",
                text: "",
                createdAt: createdAt + 1,
                tools: [
                  {
                    id: "completed-read",
                    name: "Read",
                    input: "src/file.ts",
                    output: "Native file output",
                    status: "completed",
                  },
                ],
                parts: [{ type: "tool", toolId: "completed-read" }],
              },
            ],
          }),
        ],
      }),
    );
    render(<WorkbenchApp api={api} />);
    const conversation = await screen.findByRole("region", { name: "Review changes" });
    await waitFor(() => expect(api.backendOptions).toHaveResolved());
    await waitFor(() =>
      expect(within(conversation).queryByLabelText(text.readingCliOptions)).toBeNull(),
    );
    expect(liveStatuses(conversation)).toHaveLength(1);
    expect(liveStatuses(conversation)[0]!.textContent).toBe(text.thinking);
    expect(liveStatuses(conversation)[0]!.getAttribute("data-part-type")).toBe("run-status");
    const tool = conversation.querySelector('[data-native-tool-id="completed-read"]')!;
    expect(tool.getAttribute("data-native-status")).toBe("completed");
    expect(tool.querySelector('[data-status="running"]')).toBeNull();
    expect(conversation.querySelectorAll('[data-part-type="run-status"]')).toHaveLength(1);
  });

  it("lets the consecutive tool group own activity while an earlier parallel call is still running", async () => {
    const { api } = mockApi(
      fixture({
        sessions: [
          session({
            status: "running",
            activeTurnId: "parallel-turn",
            messages: [
              { id: "user", role: "user", turnId: "parallel-turn", text: "Inspect", createdAt },
              {
                id: "answer",
                role: "assistant",
                turnId: "parallel-turn",
                text: "",
                createdAt: createdAt + 1,
                tools: [
                  { id: "running-a", name: "Read", input: "a.ts", output: "", status: "running" },
                  {
                    id: "completed-b",
                    name: "Grep",
                    input: "b.ts",
                    output: "Native matches",
                    status: "completed",
                  },
                ],
                parts: [
                  { type: "tool", toolId: "running-a" },
                  { type: "tool", toolId: "completed-b" },
                ],
              },
            ],
          }),
        ],
      }),
    );
    render(<WorkbenchApp api={api} />);
    const conversation = await screen.findByRole("region", { name: "Review changes" });
    await waitFor(() => expect(api.backendOptions).toHaveResolved());
    await waitFor(() =>
      expect(within(conversation).queryByLabelText(text.readingCliOptions)).toBeNull(),
    );
    const group = conversation.querySelector("[data-tool-group]")!;
    expect(group).toBeTruthy();
    expect(group.querySelector('[data-slot="trace-line"]')?.getAttribute("data-status")).toBe(
      "running",
    );
    expect(conversation.querySelector('[data-part-type="run-status"]')).toBeNull();
    expect(liveStatuses(conversation)).toHaveLength(1);
    expect(liveStatuses(conversation)[0]!.classList.contains("sr-only")).toBe(true);
    expect(liveStatuses(conversation)[0]!.textContent).toBe(text.thinking);
  });

  it("preserves ordered process details after the answer starts and stops without the removed context widget", async () => {
    const { api } = mockApi(
      fixture({
        sessions: [
          session({
            status: "running",
            activeTurnId: "active",
            contextUsage: { contextTokens: 1000, contextWindow: 10000, inputTokens: 900 },
            messages: [
              {
                id: "answer",
                role: "assistant",
                createdAt,
                turnId: "active",
                text: "BeforeAfter",
                reasoning: "Thinking",
                parts: [
                  { type: "text", text: "Before" },
                  { type: "reasoning", text: "Thinking" },
                  { type: "tool", toolId: "shell" },
                  { type: "text", text: "After" },
                ],
                tools: [
                  {
                    id: "shell",
                    name: "shell",
                    input: "npm test",
                    output: "partial result",
                    status: "running",
                  },
                ],
              },
            ],
          }),
        ],
      }),
    );
    render(<WorkbenchApp api={api} />);
    await screen.findByText("After");
    const process = screen.getByRole("button", { name: /Reasoning/ });
    const activity = process.closest('[data-part-type="reasoning"]')!;
    expect(process.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(process);
    expect(document.querySelector("[data-final-process]")).toBeNull();
    const tool = nativeTool(screen.getByRole("region", { name: "Review changes" }), "shell");
    expect(tool.textContent).not.toContain("No completion reported");
    expect(tool.querySelector('[data-status="running"]')).toBeTruthy();
    fireEvent.click(tool);
    expect(tool.getAttribute("aria-expanded")).toBe("true");
    expect((await screen.findAllByText("partial result")).length).toBeGreaterThan(0);
    expect(activity.querySelector('[data-slot="trace-title"]')?.textContent).toContain("Reasoning");
    const message = document.querySelector('[data-role="assistant"]')!;
    expect(message.textContent!.indexOf("Before")).toBeLessThan(
      message.textContent!.indexOf("Thinking"),
    );
    expect(message.textContent!.indexOf("Thinking")).toBeLessThan(
      message.textContent!.indexOf("partial result"),
    );
    expect(message.textContent!.indexOf("partial result")).toBeLessThan(
      message.textContent!.indexOf("After"),
    );
    expect(screen.queryByText("10%")).toBeNull();
    expect(screen.queryByRole("button", { name: "Context usage" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: text.stop }));
    await waitFor(() => expect(api.stop).toHaveBeenCalledWith("parent"));
  });

  it.each([
    ["claude", "plan"],
    ["codex", "read-only"],
  ] as const)("keeps the composer usable for %s in %s mode", async (backend, permissionMode) => {
    const { api } = mockApi(fixture({ sessions: [session({ backend, permissionMode })] }));
    render(<WorkbenchApp api={api} />);
    await screen.findByRole("textbox", { name: text.placeholder });
    expect(screen.getByRole("textbox", { name: text.placeholder })).toBeTruthy();
  });

  it("opens status from the header and inspects only the current conversation's descendants", async () => {
    const initial = fixture({
      sessions: [
        session({ cwd: "D:/trees/review", workspace: { mode: "worktree", branch: "review" } }),
        session({ id: "child", title: "Review API", parentSessionId: "parent", status: "running" }),
        session({ id: "nested", title: "Nested tests", parentSessionId: "child" }),
        session({ id: "other", title: "Another conversation" }),
        session({ id: "unrelated", title: "Other child", parentSessionId: "other" }),
      ],
    });
    const { api, publish } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    const trigger = await screen.findByRole("button", { name: text.sessionStatus });
    expect(trigger.textContent).toBe("");
    expect(document.querySelector(".wb-subagent-shortcut")).toBeNull();
    const sidebar = screen.getByRole("complementary", { name: text.projects });
    expect(within(sidebar).queryByRole("button", { name: "Review API" })).toBeNull();
    expect(within(sidebar).queryByRole("button", { name: "Nested tests" })).toBeNull();
    fireEvent.click(trigger);
    const panel = await screen.findByRole("dialog", { name: text.sessionStatus });
    expect(within(panel).getByRole("heading", { name: /Subagents.*1 running/ })).toBeTruthy();
    expect(within(panel).queryByText("review")).toBeNull();
    expect(within(panel).queryByText("Example")).toBeNull();
    expect(within(panel).getByRole("button", { name: /Nested tests.*Review API/ })).toBeTruthy();
    expect(within(panel).queryByText("Other child")).toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: text.fileExplorer }));
    expect(api.openWorkspace).toHaveBeenCalledWith("parent", "explorer");

    const next = structuredClone(initial);
    next.revision++;
    next.sessions[1]!.status = "idle";
    act(() => publish(next));
    expect(within(panel).getByRole("heading", { name: /Subagents.*2 total/ })).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: /Review API.*Claude/ }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: text.sessionStatus })).toBeNull(),
    );
    const inspector = screen.getByRole("complementary", { name: text.inspector });
    expect(within(inspector).getByRole("region", { name: "Review API" })).toBeTruthy();
    expect(localStorage.getItem("oint.workbench.session")).toBe("parent");

    fireEvent.click(trigger);
    await screen.findByRole("dialog", { name: text.sessionStatus });
    fireEvent.click(within(sidebar).getByRole("button", { name: "Another conversation" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: text.sessionStatus })).toBeNull(),
    );
    fireEvent.click(screen.getByRole("button", { name: text.sessionStatus }));
    const other = await screen.findByRole("dialog", { name: text.sessionStatus });
    expect(within(other).getByRole("button", { name: /Other child/ })).toBeTruthy();
    expect(within(other).queryByText("Review API")).toBeNull();
  });

  it("restores status trigger focus, opens the workspace and defaults to a main conversation", async () => {
    localStorage.removeItem("oint.workbench.session");
    const { api } = mockApi(
      fixture({
        sessions: [
          session({
            id: "recent-child",
            parentSessionId: "parent",
            title: "Recent child",
            updatedAt: createdAt + 1000,
          }),
          session(),
        ],
      }),
    );
    render(<WorkbenchApp api={api} />);
    await screen.findByRole("region", { name: "Review changes" });
    fireEvent.click(screen.getByRole("button", { name: text.sessionStatus }));
    const panel = await screen.findByRole("dialog", { name: text.sessionStatus });
    fireEvent.keyDown(panel, { key: "Escape", code: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: text.sessionStatus })).toBeNull(),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: text.sessionStatus })),
    );
    fireEvent.click(screen.getByRole("button", { name: text.sessionStatus }));
    fireEvent.click(
      within(await screen.findByRole("dialog", { name: text.sessionStatus })).getByRole("button", {
        name: text.fileExplorer,
      }),
    );
    await waitFor(() => expect(api.openWorkspace).toHaveBeenCalledWith("parent", "explorer"));
  });

  it("opens the current workspace in an installed editor and remembers the last successful choice", async () => {
    const initial = fixture({
      sessions: [session(), session({ id: "other", title: "Other workspace" })],
    });
    const { api } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: text.sessionStatus }));
    const panel = await screen.findByRole("dialog", { name: text.sessionStatus });
    await waitFor(() => expect(api.workspaceOpeners).toHaveBeenCalled());
    fireEvent.click(within(panel).getByRole("button", { name: text.openWith }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Winc" }));
    await waitFor(() => expect(api.openWorkspace).toHaveBeenCalledWith("parent", "winc"));
    await waitFor(() =>
      expect(within(panel).getByRole("button", { name: "Open in Winc" })).toBeTruthy(),
    );
    expect(localStorage.getItem("oint.workbench.workspaceOpener")).toBe("winc");

    fireEvent.click(within(panel).getByRole("button", { name: text.openWith }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "VS Code" }));
    await waitFor(() => expect(api.openWorkspace).toHaveBeenCalledWith("parent", "vscode"));
    await waitFor(() =>
      expect(within(panel).getByRole("button", { name: "Open in VS Code" })).toBeTruthy(),
    );
    fireEvent.keyDown(panel, { key: "Escape", code: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: text.sessionStatus })).toBeNull(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Other workspace" }));
    fireEvent.click(screen.getByRole("button", { name: text.sessionStatus }));
    fireEvent.click(await screen.findByRole("button", { name: "Open in VS Code" }));
    await waitFor(() => expect(api.openWorkspace).toHaveBeenLastCalledWith("other", "vscode"));
  });

  it("falls back when a preferred editor is unavailable and preserves the choice after an open failure", async () => {
    localStorage.setItem("oint.workbench.workspaceOpener", "winc");
    const { api } = mockApi(fixture());
    vi.mocked(api.workspaceOpeners).mockResolvedValue([
      { id: "explorer", label: "File Explorer" },
      { id: "vscode", label: "VS Code" },
    ]);
    vi.mocked(api.openWorkspace).mockRejectedValueOnce(new Error("Editor was uninstalled"));
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: text.sessionStatus }));
    const panel = await screen.findByRole("dialog", { name: text.sessionStatus });
    expect(within(panel).getByRole("button", { name: text.fileExplorer })).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: text.openWith }));
    expect(screen.queryByRole("menuitem", { name: "Winc" })).toBeNull();
    fireEvent.click(await screen.findByRole("menuitem", { name: "VS Code" }));
    await screen.findByText("Editor was uninstalled");
    expect(localStorage.getItem("oint.workbench.workspaceOpener")).toBe("winc");
    expect(within(panel).getByRole("button", { name: text.fileExplorer })).toBeTruthy();
  });

  it("opens hidden teammates through their lead and scopes subagents to their own member", async () => {
    const lead = session({ teamId: "team", teamRole: "lead" });
    const worker = session({
      id: "worker",
      title: "Team worker",
      teamId: "team",
      teamRole: "teammate",
      backend: "codex",
    });
    const child = session({
      id: "worker-child",
      title: "Worker review",
      parentSessionId: worker.id,
    });
    const initial = fixture({
      sessions: [lead, worker, child],
      teams: [
        {
          id: "team",
          projectId: "project",
          leadSessionId: lead.id,
          name: "Team",
          status: "active",
          createdAt,
          updatedAt: createdAt,
          members: [lead, worker].map((item) => ({
            id: item.id,
            sessionId: item.id,
            name: item.id === lead.id ? "lead" : "worker",
            role: item.teamRole!,
            backend: item.backend,
            model: "",
            status: "idle",
            joinedAt: createdAt,
            lastActiveAt: createdAt,
          })),
        },
      ],
    });
    const { api } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    const leadButton = await screen.findByRole("button", { name: lead.title });
    const sidebar = screen.getByRole("navigation", { name: text.projects });
    expect(within(sidebar).queryByRole("button", { name: worker.title })).toBeNull();
    expect(within(sidebar).queryByRole("button", { name: child.title })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: text.sessionStatus }));
    let status = await screen.findByRole("dialog", { name: text.sessionStatus });
    expect(within(status).queryByRole("heading", { name: /Subagents/ })).toBeNull();
    expect(document.querySelector(".wb-content-header .wb-team-trigger")).toBeNull();
    fireEvent.click(
      within(status).getByRole("button", { name: `${text.teamPanelTitle}: ${text.teamActive}` }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const panel = await screen.findByRole("tabpanel", { name: text.teamPanelTitle });
    fireEvent.click(
      within(panel).getByRole("button", { name: /Open member conversation: worker/ }),
    );
    const conversation = await screen.findByRole("region", { name: "Team worker" });
    expect(screen.queryByText(text.backToParent)).toBeNull();
    expect(screen.queryByText(text.childAgent)).toBeNull();
    expect(localStorage.getItem("oint.workbench.session")).toBe(worker.id);
    expect(
      screen.getByRole("tab", { name: text.teamPanelTitle }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByRole("tabpanel", { name: text.teamPanelTitle })).toBeTruthy();
    expect(leadButton.getAttribute("aria-current")).toBe("page");
    expect(within(sidebar).queryByRole("button", { name: worker.title })).toBeNull();
    fireEvent.change(within(conversation).getByRole("textbox", { name: text.placeholder }), {
      target: { value: "Continue working" },
    });
    fireEvent.click(within(conversation).getByRole("button", { name: text.send }));
    await waitFor(() =>
      expect(api.send).toHaveBeenCalledWith({
        sessionId: worker.id,
        text: "Continue working",
        attachments: [],
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: text.sessionStatus }));
    status = await screen.findByRole("dialog", { name: text.sessionStatus });
    expect(within(status).getByRole("heading", { name: /Subagents.*1 total/ })).toBeTruthy();
    expect(within(status).getByRole("button", { name: /Worker review/ })).toBeTruthy();
    fireEvent.keyDown(status, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(leadButton);
    expect(await screen.findByRole("region", { name: lead.title })).toBeTruthy();
    expect(localStorage.getItem("oint.workbench.session")).toBe(lead.id);
  });

  it("keeps retired member history hidden and highlights its lead when restoring the open conversation", async () => {
    const lead = session();
    const worker = session({
      id: "old-worker",
      title: "Previous worker",
      teamLeadSessionId: lead.id,
    });
    localStorage.setItem("oint.workbench.session", worker.id);
    const { api } = mockApi(fixture({ sessions: [lead, worker] }));
    render(<WorkbenchApp api={api} />);
    await screen.findByRole("region", { name: worker.title });
    const sidebar = screen.getByRole("navigation", { name: text.projects });
    expect(within(sidebar).queryByRole("button", { name: worker.title })).toBeNull();
    expect(
      within(sidebar).getByRole("button", { name: lead.title }).getAttribute("aria-current"),
    ).toBe("page");
    expect(screen.queryByText(text.backToParent)).toBeNull();
  });

  it("hides the empty subagent block and opens native children in the existing inspector", async () => {
    const initial = fixture();
    const { api, publish } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: text.sessionStatus }));
    const panel = await screen.findByRole("dialog", { name: text.sessionStatus });
    expect(within(panel).queryByText(text.noSubagents)).toBeNull();
    expect(within(panel).queryByRole("heading", { name: text.subagents })).toBeNull();
    expect(within(panel).queryByRole("button", { name: text.viewAllAgents })).toBeNull();
    const next = structuredClone(initial);
    next.revision++;
    next.sessions[0]!.status = "running";
    next.sessions[0]!.messages = [
      {
        id: "answer",
        role: "assistant",
        text: "",
        createdAt,
        tools: [
          {
            id: "native",
            name: "Agent",
            input: JSON.stringify({ description: "Native review", prompt: "Review the API" }),
            output: "Done",
            status: "completed",
          },
        ],
      },
    ];
    act(() => publish(next));
    expect(within(panel).getByRole("heading", { name: /Subagents.*1 total/ })).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: /Native review.*Completed/ }));
    const inspector = screen.getByRole("complementary", { name: text.inspector });
    expect(within(inspector).getByText(text.nativeAgentDetails)).toBeTruthy();
    expect(within(inspector).queryByRole("textbox", { name: text.placeholder })).toBeNull();
    expect(localStorage.getItem("oint.workbench.session")).toBe("parent");
  });

  it("opens a delegated child beside its parent and stops only that child", async () => {
    const snapshot = fixture({
      sessions: [
        session({ status: "waiting-child" }),
        session({
          id: "child",
          backend: "codex",
          title: "Run tests",
          parentSessionId: "parent",
          status: "running",
        }),
      ],
      tasks: [
        {
          id: "task",
          parentSessionId: "parent",
          parentTurnId: "turn",
          childSessionId: "child",
          attemptId: "attempt",
          requestId: "request",
          backend: "codex",
          task: "Run the relevant tests",
          status: "running",
          createdAt,
          updatedAt: createdAt,
        },
      ],
    });
    const { api } = mockApi(snapshot);
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: /Run the relevant tests/ }));
    const inspector = screen.getByRole("complementary", { name: text.inspector });
    expect(within(inspector).getByRole("textbox", { name: text.placeholder })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Review changes" })).toBeTruthy();
    expect(localStorage.getItem("oint.workbench.session")).toBe("parent");
    fireEvent.click(within(inspector).getByRole("button", { name: text.stopChild }));
    await waitFor(() => expect(api.stop).toHaveBeenCalledWith("child"));
    expect(within(inspector).getByRole("img", { name: /Codex/ })).toBeTruthy();
    fireEvent.click(within(inspector).getByRole("button", { name: text.backToAgents }));
    expect(within(inspector).queryByRole("tab", { name: "Run tests" })).toBeNull();
    expect(api.stop).toHaveBeenCalledTimes(1);
    expect(within(inspector).getByRole("button", { name: /Run tests.*Codex/ })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Review changes" })).toBeTruthy();
  });

  it("keeps separate child drafts across tabs, sends to the selected child and closes only the view", async () => {
    const { api } = mockApi(
      fixture({
        sessions: [
          session(),
          session({ id: "child-a", title: "Child A", parentSessionId: "parent" }),
          session({ id: "child-b", title: "Child B", parentSessionId: "parent" }),
        ],
      }),
    );
    render(<WorkbenchApp api={api} />);
    await screen.findByRole("region", { name: "Review changes" });
    fireEvent.click(screen.getByRole("button", { name: text.showInspector }));
    const inspector = screen.getByRole("complementary", { name: text.inspector });
    fireEvent.click(within(inspector).getByRole("button", { name: /Subagents/ }));
    fireEvent.click(within(inspector).getByRole("button", { name: /Child A.*Claude/ }));
    fireEvent.change(within(inspector).getByRole("textbox", { name: text.placeholder }), {
      target: { value: "Draft A" },
    });
    fireEvent.click(within(inspector).getByRole("tab", { name: text.subagents }));
    fireEvent.click(within(inspector).getByRole("button", { name: /Child B.*Claude/ }));
    fireEvent.change(within(inspector).getByRole("textbox", { name: text.placeholder }), {
      target: { value: "Draft B" },
    });
    fireEvent.click(within(inspector).getByRole("tab", { name: "Child A" }));
    expect(
      (within(inspector).getByRole("textbox", { name: text.placeholder }) as HTMLTextAreaElement)
        .value,
    ).toBe("Draft A");
    fireEvent.click(within(inspector).getByRole("button", { name: text.send }));
    await waitFor(() =>
      expect(api.send).toHaveBeenCalledWith({
        sessionId: "child-a",
        text: "Draft A",
        attachments: [],
      }),
    );
    fireEvent.click(within(inspector).getByRole("button", { name: `${text.close}: Child A` }));
    expect(api.stop).not.toHaveBeenCalled();
    expect(within(inspector).getByRole("navigation", { name: text.openSurface })).toBeTruthy();
    expect(within(inspector).queryByRole("tab", { name: "Child A" })).toBeNull();
    fireEvent.click(within(inspector).getByRole("tab", { name: "Child B" }));
    expect(
      (within(inspector).getByRole("textbox", { name: text.placeholder }) as HTMLTextAreaElement)
        .value,
    ).toBe("Draft B");
    expect(localStorage.getItem("oint.workbench.session")).toBe("parent");
  });

  it("previews completed native images from the owning child and keeps native execution read-only", async () => {
    const { api } = mockApi(
      fixture({
        sessions: [
          session(),
          session({
            id: "image-child",
            title: "Image child",
            parentSessionId: "parent",
            cwd: "D:\\worktrees\\image-child",
            messages: [
              {
                id: "child-answer",
                role: "assistant",
                text: "",
                createdAt,
                tools: [
                  {
                    id: "image-tool",
                    name: "imageView",
                    input: JSON.stringify({ path: "child.png" }),
                    output: "",
                    status: "completed",
                    nativeAgent: { id: "native-child", title: "Image reviewer" },
                  },
                  {
                    id: "unfinished-image",
                    name: "imageGeneration",
                    input: JSON.stringify({ path: "unfinished.png" }),
                    output: "",
                    status: "running",
                    nativeAgent: { id: "native-child", title: "Image reviewer" },
                  },
                ],
              },
            ],
          }),
        ],
      }),
    );
    render(<WorkbenchApp api={api} />);
    await screen.findByRole("region", { name: "Review changes" });
    fireEvent.click(screen.getByRole("button", { name: text.showInspector }));
    const inspector = screen.getByRole("complementary", { name: text.inspector });
    fireEvent.click(within(inspector).getByRole("button", { name: /Subagents/ }));
    expect(
      within(inspector).getByRole("button", { name: /Image reviewer.*Image child/ }),
    ).toBeTruthy();
    fireEvent.click(within(inspector).getByRole("button", { name: /Image child.*Claude/ }));
    await waitFor(() => expect(api.backendOptions).toHaveBeenCalledWith("claude", "image-child"));
    fireEvent.click(
      await within(inspector).findByRole("button", {
        name: `Image reviewer · ${text.toolUnconfirmed}`,
      }),
    );
    const thumbnail = await within(inspector).findByAltText("child.png");
    expect(api.toolImagePreview).toHaveBeenCalledWith("image-child", "image-tool");
    expect(api.toolImagePreview).not.toHaveBeenCalledWith("image-child", "unfinished-image");
    expect(within(inspector).queryByRole("textbox", { name: text.placeholder })).toBeNull();
    expect(screen.getByRole("region", { name: "Review changes" })).toBeTruthy();
    expect(localStorage.getItem("oint.workbench.session")).toBe("parent");
    fireEvent.load(thumbnail);
    fireEvent.click(
      within(inspector).getByRole("button", { name: `${text.viewAttachment}: child.png` }),
    );
    const viewer = await screen.findByRole("dialog");
    expect(
      within(viewer).getByRole("link", { name: text.downloadImage }).getAttribute("download"),
    ).toBe("child.png");
    fireEvent.keyDown(viewer, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(inspector.getAttribute("data-open")).toBe("true");
    expect(within(inspector).getByRole("tab", { selected: true }).getAttribute("aria-label")).toBe(
      "Image reviewer",
    );
  });

  it("collects a completed child card once inside final history even with a trailing native notice", async () => {
    const { api } = mockApi(
      fixture({
        sessions: [
          session({
            messages: [
              { id: "user", role: "user", turnId: "turn", text: "Inspect with a child", createdAt },
              {
                id: "answer",
                role: "assistant",
                turnId: "turn",
                text: "ProgressFinal report",
                createdAt: createdAt + 1,
                completedAt: createdAt + 83_000,
                outcome: "completed",
                parts: [
                  { type: "text", text: "Progress" },
                  { type: "reasoning", text: "Child report checked" },
                  { type: "text", text: "Final report" },
                ],
              },
              {
                id: "notice",
                role: "system",
                turnId: "turn",
                text: "Native notice",
                createdAt: createdAt + 83_000,
              },
            ],
          }),
        ],
        tasks: [
          {
            id: "folded-task",
            parentSessionId: "parent",
            parentTurnId: "turn",
            childSessionId: "child",
            attemptId: "attempt",
            requestId: "request",
            backend: "codex",
            task: "Inspect relevant code",
            status: "completed",
            createdAt,
            updatedAt: createdAt + 80_000,
            result: "Native child findings",
          },
        ],
      }),
    );
    const { container } = render(<WorkbenchApp api={api} />);
    await screen.findByText("Final report");
    const history = screen.getByRole("button", { name: "Took 1m 23s" });
    const outer = history.closest("[data-final-process]") as HTMLElement;
    expect(history.getAttribute("aria-expanded")).toBe("false");
    expect(within(outer).queryByRole("button", { name: /Inspect relevant code/ })).toBeNull();
    expect(screen.queryByRole("button", { name: text.viewExecution })).toBeNull();
    expect(screen.getByText("Final report").closest("[data-final-process]")).toBeNull();
    fireEvent.click(history);
    expect(container.querySelectorAll('[data-task-id="folded-task"]')).toHaveLength(1);
    expect(outer.querySelector('[data-task-id="folded-task"]')).toBeTruthy();
    expect(within(outer).getByText("Progress").closest("[hidden]")).toBeNull();
    expect(
      within(outer)
        .getByRole("button", { name: /Inspect relevant code/ })
        .hasAttribute("aria-expanded"),
    ).toBe(false);
    expect(history.getAttribute("aria-expanded")).toBe("true");
  });

  it("updates a failed child's capsule and opens its result in the inspector from final history", async () => {
    const initial = fixture({
      sessions: [
        session({
          status: "running",
          activeTurnId: "turn",
          messages: [
            { id: "user", role: "user", turnId: "turn", text: "Inspect with a child", createdAt },
            {
              id: "answer",
              role: "assistant",
              turnId: "turn",
              text: "Progress",
              createdAt: createdAt + 1,
              parts: [{ type: "text", text: "Progress", phase: "commentary" }],
            },
          ],
        }),
        session({
          id: "child",
          title: "Review child",
          parentSessionId: "parent",
          backend: "codex",
        }),
      ],
      tasks: [
        {
          id: "failed-task",
          parentSessionId: "parent",
          parentTurnId: "turn",
          childSessionId: "child",
          attemptId: "attempt",
          requestId: "request",
          backend: "codex",
          task: "Inspect relevant code",
          status: "running",
          createdAt,
          updatedAt: createdAt,
        },
      ],
    });
    const { api, publish } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    const avatar = await screen.findByRole("button", { name: /Inspect relevant code/ });
    expect(avatar.hasAttribute("aria-expanded")).toBe(false);
    const completed = structuredClone(initial);
    completed.revision++;
    completed.tasks[0]!.status = "failed";
    completed.tasks[0]!.result = "Child command could not finish";
    completed.sessions[0]!.status = "idle";
    delete completed.sessions[0]!.activeTurnId;
    Object.assign(completed.sessions[0]!.messages[1]!, {
      text: "Final report",
      outcome: "completed",
      completedAt: createdAt + 83_000,
      parts: [
        { type: "text", text: "Progress", phase: "commentary" },
        { type: "text", text: "Final report", phase: "final_answer" },
      ],
    });
    act(() => publish(completed));
    fireEvent.click(screen.getByRole("button", { name: "Took 1m 23s" }));
    const failed = screen.getByRole("button", { name: /Inspect relevant code.*Failed/ });
    expect(failed.querySelector('[data-state="failed"]')).toBeTruthy();
    expect(screen.queryByText("Child command could not finish")).toBeNull();
    fireEvent.click(failed);
    const inspector = screen.getByRole("complementary", { name: text.inspector });
    expect(within(inspector).getByText("Child command could not finish")).toBeTruthy();
    expect(within(inspector).getByRole("textbox", { name: text.placeholder })).toBeTruthy();
    expect(localStorage.getItem("oint.workbench.session")).toBe("parent");
    expect(failed.hasAttribute("aria-expanded")).toBe(false);
  });

  it.each([false, true])(
    "only creates history for a final-only answer when there is a child card: %s",
    async (hasChild) => {
      const { api } = mockApi(
        fixture({
          sessions: [
            session({
              messages: [
                { id: "user", role: "user", turnId: "turn", text: "Inspect", createdAt },
                {
                  id: "answer",
                  role: "assistant",
                  turnId: "turn",
                  text: "Final report",
                  createdAt: createdAt + 1,
                  completedAt: createdAt + 83_000,
                  outcome: "completed",
                  parts: [{ type: "text", text: "Final report", phase: "final_answer" }],
                },
              ],
            }),
          ],
          tasks: hasChild
            ? [
                {
                  id: "only-task",
                  parentSessionId: "parent",
                  parentTurnId: "turn",
                  childSessionId: "child",
                  attemptId: "attempt",
                  requestId: "request",
                  backend: "codex",
                  task: "Inspect relevant code",
                  status: "completed",
                  createdAt,
                  updatedAt: createdAt + 80_000,
                  result: "Native child findings",
                },
              ]
            : [],
        }),
      );
      const { container } = render(<WorkbenchApp api={api} />);
      await screen.findByText("Final report");
      expect(screen.getByText("Final report").closest("[data-final-process]")).toBeNull();
      const outer = container.querySelector("[data-final-process]");
      if (hasChild) {
        expect(outer).toBeTruthy();
        expect(container.querySelectorAll('[data-task-id="only-task"]')).toHaveLength(0);
        const history = screen.getByRole("button", { name: "Took 1m 23s" });
        expect(history.getAttribute("aria-expanded")).toBe("false");
        fireEvent.click(history);
        expect(container.querySelectorAll('[data-task-id="only-task"]')).toHaveLength(1);
        fireEvent.click(
          within(outer as HTMLElement).getByRole("button", { name: /Inspect relevant code/ }),
        );
        expect(within(outer as HTMLElement).queryByText("Native child findings")).toBeNull();
        expect(
          within(outer as HTMLElement)
            .getByRole("button", { name: /Inspect relevant code/ })
            .hasAttribute("aria-expanded"),
        ).toBe(false);
      } else {
        expect(outer).toBeNull();
        expect(screen.queryByRole("button", { name: "Took 1m 23s" })).toBeNull();
      }
    },
  );

  it.each(["parent", "worker", "unrelated"])(
    "handles team approvals above the current %s conversation's composer",
    async (selected) => {
      localStorage.setItem("oint.workbench.session", selected);
      const lead = session({ teamId: "team", teamRole: "lead" });
      const worker = session({
        id: "worker",
        title: "Team worker",
        backend: "codex",
        teamId: "team",
        teamRole: "teammate",
      });
      const child = session({
        id: "worker-child",
        title: "Worker child",
        parentSessionId: worker.id,
      });
      const initial = fixture({
        sessions: [lead, worker, child, session({ id: "unrelated", title: "Other work" })],
        teams: [
          {
            id: "team",
            projectId: "project",
            leadSessionId: lead.id,
            name: "Team",
            status: "active",
            createdAt,
            updatedAt: createdAt,
            members: [lead, worker].map((item) => ({
              id: item.id,
              sessionId: item.id,
              name: item.id === lead.id ? "lead" : "reviewer",
              role: item.teamRole!,
              backend: item.backend,
              model: "",
              status: "idle",
              joinedAt: createdAt,
              lastActiveAt: createdAt,
            })),
          },
        ],
        approvals: [
          {
            id: "worker-approval",
            sessionId: worker.id,
            turnId: "worker-turn",
            backend: "codex",
            kind: "permission",
            title: "Run verification",
            description: "Execute the project checks",
            createdAt,
            choices: [{ id: "allow", label: "Allow verification" }],
          },
          {
            id: "child-question",
            sessionId: child.id,
            turnId: "child-turn",
            backend: "claude",
            kind: "question",
            title: "Select scope",
            description: "Choose what to inspect",
            createdAt: createdAt + 1,
            choices: [{ id: "submit", label: "Confirm scope" }],
            questions: [
              { id: "scope", label: "Scope", options: [{ id: "all", label: "All files" }] },
            ],
          },
        ],
      });
      const { api, publish } = mockApi(initial);
      render(<WorkbenchApp api={api} />);
      const input = await screen.findByRole("textbox", { name: text.placeholder });
      fireEvent.change(input, { target: { value: "Keep my draft" } });
      const approvals = document.querySelector(".wb-composer-approvals")!;
      expect(approvals.nextElementSibling?.getAttribute("data-slot")).toBe("prompt-input");
      expect(approvals.closest('[data-slot="message-scroller"]')).toBeNull();
      expect(
        approvals.querySelector('[data-approval-id="worker-approval"] small')?.textContent,
      ).toBe(`${text.approvalSource} reviewer · Codex`);
      expect(
        approvals.querySelector('[data-approval-id="child-question"] small')?.textContent,
      ).toBe(`${text.approvalSource} reviewer · Claude Code`);
      fireEvent.click(screen.getByRole("button", { name: "Allow verification" }));
      await waitFor(() =>
        expect(api.respondApproval).toHaveBeenCalledWith("worker-approval", {
          choice: "allow",
          answers: {},
        }),
      );
      act(() => publish({ ...initial, revision: 2, approvals: initial.approvals.slice(1) }));
      expect(screen.queryByRole("button", { name: "Allow verification" })).toBeNull();
      fireEvent.click(screen.getByRole("radio", { name: "All files" }));
      fireEvent.click(screen.getByRole("button", { name: "Confirm scope" }));
      await waitFor(() =>
        expect(api.respondApproval).toHaveBeenLastCalledWith("child-question", {
          choice: "submit",
          answers: { scope: ["all"] },
        }),
      );
      act(() => publish({ ...initial, revision: 3, approvals: [] }));
      expect(document.querySelector(".wb-composer-approvals")).toBeNull();
      expect(localStorage.getItem("oint.workbench.session")).toBe(selected);
      expect((input as HTMLTextAreaElement).value).toBe("Keep my draft");
    },
  );

  it("shows child questions on the parent and submits the matching approval answers", async () => {
    const snapshot = fixture({
      sessions: [
        session({ status: "waiting-child" }),
        session({
          id: "child",
          backend: "codex",
          title: "Run tests",
          parentSessionId: "parent",
          status: "waiting-approval",
        }),
      ],
      tasks: [
        {
          id: "task",
          parentSessionId: "parent",
          parentTurnId: "turn",
          childSessionId: "child",
          attemptId: "attempt",
          requestId: "request",
          backend: "codex",
          task: "Run tests",
          status: "waiting-approval",
          createdAt,
          updatedAt: createdAt,
        },
      ],
      approvals: [
        {
          id: "approval-child",
          sessionId: "child",
          turnId: "child-turn",
          backend: "codex",
          kind: "question",
          title: "Choose the test scope",
          description: "Which tests should I run?",
          createdAt,
          choices: [{ id: "submit", label: "Confirm scope" }],
          questions: [
            {
              id: "scope",
              label: "Test scope",
              options: [
                { id: "unit", label: "Unit tests" },
                { id: "all", label: "All tests" },
              ],
            },
          ],
        },
      ],
    });
    const { api } = mockApi(snapshot);
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("radio", { name: "Unit tests" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm scope" }));
    await waitFor(() =>
      expect(api.respondApproval).toHaveBeenCalledWith("approval-child", {
        choice: "submit",
        answers: { scope: ["unit"] },
      }),
    );
    expect(screen.getByRole("region", { name: "Review changes" })).toBeTruthy();
  });

  it("applies appearance choices immediately without saving unfinished CLI inputs", async () => {
    const initial = fixture();
    const { api } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    fireEvent.click(within(dialog).getByRole("tab", { name: "Agent" }));
    fireEvent.change(within(dialog).getAllByRole("textbox", { name: "Executable path" })[0]!, {
      target: { value: "D:\\tools\\claude.cmd" },
    });
    fireEvent.click(within(dialog).getByRole("tab", { name: "General" }));
    expect(within(dialog).queryByRole("button", { name: "Save" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Dark" }));
    await waitFor(() =>
      expect(api.saveSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          theme: "dark",
          backends: initial.settings.backends,
        }),
      ),
    );
    await waitFor(() => expect(document.documentElement.classList.contains("dark")).toBe(true));
    fireEvent.click(within(dialog).getByRole("button", { name: "简体中文" }));
    await waitFor(() => expect(document.documentElement.lang).toBe("zh-CN"));
    expect(api.saveSettings).toHaveBeenLastCalledWith({
      ...initial.settings,
      theme: "dark",
      language: "zh-CN",
    });
    fireEvent.click(within(dialog).getByRole("tab", { name: "智能体" }));
    expect(
      (within(dialog).getAllByRole("textbox", { name: "可执行文件路径" })[0] as HTMLInputElement)
        .value,
    ).toBe("D:\\tools\\claude.cmd");
    fireEvent.click(within(dialog).getByRole("button", { name: "保存并检测" }));
    const notification = await screen.findByText("设置已保存");
    expect(notification.closest("[data-sonner-toast]")).toBeTruthy();
    expect(dialog.contains(notification)).toBe(false);
    expect(document.querySelectorAll("[data-sonner-toaster]")).toHaveLength(1);
    expect(document.querySelector(".wb-settings-feedback-bar")).toBeNull();
    expect(api.saveSettings).toHaveBeenLastCalledWith(
      expect.objectContaining({
        theme: "dark",
        language: "zh-CN",
        backends: expect.objectContaining({
          claude: expect.objectContaining({ executable: "D:\\tools\\claude.cmd" }),
        }),
      }),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "关闭" }));
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    const reopened = screen.getByRole("dialog", { name: "设置" });
    expect(
      within(reopened).getByRole("button", { name: "深色" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      within(reopened).getByRole("button", { name: "简体中文" }).getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("remembers each mode's palette, restores it on reopening and saves palettes quietly", async () => {
    const { api } = mockApi(fixture());
    const loading = vi.spyOn(toast, "loading");
    const success = vi.spyOn(toast, "success");
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    expect(within(dialog).getAllByRole("radio")).toHaveLength(4);
    expect(
      (within(dialog).getByRole("radio", { name: "Classic gray" }) as HTMLInputElement).checked,
    ).toBe(true);
    fireEvent.click(within(dialog).getByRole("radio", { name: "Warm sand" }));
    await waitFor(() => expect(document.documentElement.dataset.themeStyle).toBe("sand"));
    expect(document.documentElement.style.getPropertyValue("--wb-bg")).toBe("#faf7f2");
    expect(loading).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Dark" }));
    await waitFor(() => expect(document.documentElement.classList.contains("dark")).toBe(true));
    expect(document.documentElement.dataset.themeStyle).toBe("classic");
    fireEvent.click(within(dialog).getByRole("radio", { name: "Mist blue" }));
    await waitFor(() => expect(document.documentElement.dataset.themeStyle).toBe("blue"));
    expect(document.documentElement.style.getPropertyValue("--wb-bg")).toBe("#151c28");
    expect(api.saveSettings).toHaveBeenLastCalledWith(
      expect.objectContaining({ theme: "dark", themeStyles: { light: "sand", dark: "blue" } }),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Light" }));
    await waitFor(() => expect(document.documentElement.dataset.themeStyle).toBe("sand"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect((screen.getByRole("radio", { name: "Warm sand" }) as HTMLInputElement).checked).toBe(
      true,
    );
  });

  it("follows OS changes with the saved palettes and ignores them in an explicit mode", async () => {
    let dark = false;
    const changes = new EventTarget();
    const originalMatchMedia = window.matchMedia;
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query): MediaQueryList =>
        query === "(prefers-color-scheme: dark)"
          ? {
              ...originalMatchMedia(query),
              get matches() {
                return dark;
              },
              addEventListener: changes.addEventListener.bind(changes),
              removeEventListener: changes.removeEventListener.bind(changes),
            }
          : originalMatchMedia(query),
    );
    const initial = fixture();
    initial.settings.theme = "system";
    initial.settings.themeStyles = { light: "green", dark: "blue" };
    const { api } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    expect(document.documentElement.dataset.themeStyle).toBe("green");
    act(() => {
      dark = true;
      changes.dispatchEvent(Object.assign(new Event("change"), { matches: dark }));
    });
    expect(document.documentElement.dataset.themeStyle).toBe("blue");
    expect(screen.getByText("Current: Dark")).toBeTruthy();
    expect((screen.getByRole("radio", { name: "Mist blue" }) as HTMLInputElement).checked).toBe(
      true,
    );
    expect(api.saveSettings).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Light" }));
    await waitFor(() => expect(document.documentElement.dataset.themeStyle).toBe("green"));
    act(() => {
      dark = false;
      changes.dispatchEvent(Object.assign(new Event("change"), { matches: dark }));
    });
    act(() => {
      dark = true;
      changes.dispatchEvent(Object.assign(new Event("change"), { matches: dark }));
    });
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.dataset.themeStyle).toBe("green");
  });

  it("retains the applied palette on a failed save and allows a retry", async () => {
    const { api } = mockApi(fixture());
    vi.mocked(api.saveSettings).mockRejectedValueOnce(new Error("Could not save palette"));
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("radio", { name: "Pine green" }));
    expect(await screen.findByText("Could not save palette")).toBeTruthy();
    expect(document.documentElement.dataset.themeStyle).toBe("classic");
    expect((screen.getByRole("radio", { name: "Classic gray" }) as HTMLInputElement).checked).toBe(
      true,
    );
    fireEvent.click(screen.getByRole("radio", { name: "Pine green" }));
    await waitFor(() => expect(document.documentElement.dataset.themeStyle).toBe("green"));
  });

  it("keeps the saved appearance after a failed instant save and lets the user retry", async () => {
    const { api } = mockApi(fixture());
    let fail: ((reason: Error) => void) | undefined;
    vi.mocked(api.saveSettings).mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Dark" }));
    expect((await screen.findByText("Saving…")).closest("[data-sonner-toast]")).toBeTruthy();
    for (const button of within(within(dialog).getByRole("group", { name: "Theme" })).getAllByRole(
      "button",
    ))
      expect(button.hasAttribute("disabled")).toBe(true);
    await act(async () => fail?.(new Error("Could not save appearance")));
    const notification = await screen.findByText("Could not save appearance");
    expect(notification.closest("[data-sonner-toast]")?.getAttribute("data-type")).toBe("error");
    expect(dialog.contains(notification)).toBe(false);
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(within(dialog).getByRole("button", { name: "Light" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(within(dialog).queryByRole("button", { name: "Save" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Dark" }));
    await waitFor(() => expect(document.documentElement.classList.contains("dark")).toBe(true));
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("loads native models and unified permission choices and saves actual selections without default options", async () => {
    const { api } = mockApi(fixture());
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    expect(within(dialog).getAllByRole("tab")).toHaveLength(5);
    fireEvent.click(within(dialog).getByRole("tab", { name: "Agent" }));
    const claude = within(dialog).getByRole("region", { name: "Claude Code" });
    const permission = within(dialog).getByRole("combobox", { name: text.defaultPermission });
    const list = await openChoice(permission);
    expect(api.backendOptions).toHaveBeenCalledWith("claude", "project");
    expect(within(claude).getAllByRole("textbox")).toHaveLength(1);
    expect(within(list).getByRole("option", { name: "Auto edit" }).dataset.value).toBe("auto-edit");
    expect(within(list).queryByRole("option", { name: "plan" })).toBeNull();
    await closeChoice(permission);
    fireEvent.change(within(claude).getByRole("textbox", { name: "Executable path" }), {
      target: { value: "unfinished-path" },
    });
    await choose(within(claude).getByRole("combobox", { name: "Model" }), "claude-test-model");
    await screen.findByText("Settings saved");
    await choose(permission, "full-access");
    await waitFor(() =>
      expect(api.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({
          defaultPermissionMode: "full-access",
          backends: expect.objectContaining({
            claude: { executable: "", model: "claude-test-model", permissionMode: "" },
          }),
        }),
      ),
    );
    const model = within(claude).getByRole("combobox", { name: "Model" });
    const models = await openChoice(model);
    expect(
      within(models)
        .queryAllByRole("option")
        .every((item) => item.dataset.value !== ""),
    ).toBe(true);
    await closeChoice(model);
    const permissions = await openChoice(permission);
    expect(
      within(permissions)
        .queryAllByRole("option")
        .every((item) => item.dataset.value !== ""),
    ).toBe(true);
    await closeChoice(permission);
    const pi = within(dialog).getByRole("region", { name: "Pi" });
    expect(within(pi).queryByRole("combobox", { name: "Permission mode" })).toBeNull();
    expect(within(pi).queryByText("Permission mode")).toBeNull();
  });

  it("selects the default agent from enabled agents and saves it for new conversations", async () => {
    const initial = fixture();
    initial.settings.backends.pi.enabled = false;
    const { api } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    fireEvent.click(within(dialog).getByRole("tab", { name: "Agent" }));
    const control = within(dialog).getByRole("combobox", { name: "Default agent" });
    expect(control.textContent).toContain("Claude Code");
    const list = await openChoice(control);
    expect(within(list).queryByRole("option", { name: "Pi" })).toBeNull();
    await closeChoice(control);
    await choose(control, "codex");
    await waitFor(() =>
      expect(api.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ defaultBackend: "codex" }),
      ),
    );
    await waitFor(() => expect(control.textContent).toContain("Codex"));
    const permission = within(dialog).getByRole("combobox", { name: text.defaultPermission });
    expect(permission.dataset.value).toBe("auto-edit");
    expect(within(dialog).queryAllByRole("combobox", { name: text.permission })).toHaveLength(0);
    await choose(permission, "ask-for-approval");
    await waitFor(() => expect(permission.dataset.value).toBe("ask-for-approval"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "New conversation: Example" }));
    await waitFor(() =>
      expect(api.createSession).toHaveBeenCalledWith(
        expect.objectContaining({ backend: "codex", permissionMode: "ask-for-approval" }),
      ),
    );
  });

  it("switches Antigravity through Magpie, separates launch catalogs and preserves saved session configuration", async () => {
    const initial = fixture({
      sessions: [
        session({
          backend: "antigravity",
          model: "saved-model",
          permissionMode: "plan",
          reasoningEffort: "high",
        }),
      ],
    });
    const { api, publish } = mockApi(initial);
    vi.mocked(api.saveSettings).mockImplementation(async (settings) => {
      const current = await api.snapshot();
      publish({
        ...current,
        revision: current.revision + 1,
        settings,
        backends: current.backends.map((info) =>
          info.id === "antigravity"
            ? {
                ...info,
                launchMode: settings.backends.antigravity.launchMode ?? "direct",
                magpieExecutable:
                  settings.backends.antigravity.magpieExecutable || "C:\\Magpie\\magpie.exe",
              }
            : info,
        ),
      });
    });
    const catalogCalls = () =>
      vi.mocked(api.backendOptions).mock.calls.filter(([id]) => id === "antigravity");
    render(<WorkbenchApp api={api} />);
    await waitFor(() => expect(api.backendOptions).toHaveBeenCalledTimes(1));
    expect(api.backendOptions).toHaveBeenCalledWith("antigravity", "project");
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    fireEvent.click(within(dialog).getByRole("tab", { name: "Agent" }));
    const card = within(dialog).getByRole("region", { name: "Antigravity CLI" });
    const launchMode = within(card).getByRole("combobox", { name: text.cliLaunchMode });
    expect(launchMode.dataset.value).toBe("direct");
    expect(within(card).queryByRole("textbox", { name: "Magpie executable path" })).toBeNull();
    fireEvent.change(within(card).getByRole("textbox", { name: "Executable path" }), {
      target: { value: "unfinished-agy-path" },
    });
    await choose(launchMode, "magpie");
    const magpiePath = await within(card).findByRole("textbox", { name: "Magpie executable path" });
    await waitFor(() => expect(catalogCalls()).toHaveLength(2));
    expect((await api.snapshot()).settings.backends.antigravity).toMatchObject({
      executable: "",
      launchMode: "magpie",
    });
    expect(
      within(card).getByRole("textbox", { name: "Executable path" }).getAttribute("value"),
    ).toBe("unfinished-agy-path");
    fireEvent.change(within(card).getByRole("textbox", { name: "Executable path" }), {
      target: { value: "" },
    });
    fireEvent.change(magpiePath, { target: { value: "D:\\Magpie Apps\\magpie.exe" } });
    fireEvent.click(within(card).getByRole("button", { name: "Save and detect" }));
    await waitFor(() =>
      expect(api.backendOptions).toHaveBeenLastCalledWith("antigravity", "project", true),
    );
    await waitFor(() =>
      expect(within(card).getByRole("button", { name: text.detect }).hasAttribute("disabled")).toBe(
        false,
      ),
    );
    expect((await api.snapshot()).settings.backends.antigravity).toMatchObject({
      launchMode: "magpie",
      magpieExecutable: "D:\\Magpie Apps\\magpie.exe",
    });
    expect(
      vi.mocked(api.backendOptions).mock.calls.filter(([id]) => id !== "antigravity"),
    ).toHaveLength(BACKEND_IDS.length - 1);
    expect(api.configureSession).not.toHaveBeenCalled();
    expect((await api.snapshot()).sessions[0]).toMatchObject({
      model: "saved-model",
      permissionMode: "plan",
      reasoningEffort: "high",
    });

    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.getByRole("combobox", { name: "Model" }).dataset.value).toBe("saved-model");
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const reopened = screen.getByRole("dialog", { name: "Settings" });
    fireEvent.click(within(reopened).getByRole("tab", { name: "Agent" }));
    const reopenedCard = within(reopened).getByRole("region", { name: "Antigravity CLI" });
    const savedLaunchMode = within(reopenedCard).getByRole("combobox", {
      name: text.cliLaunchMode,
    });
    expect(savedLaunchMode.dataset.value).toBe("magpie");
    expect(
      within(reopenedCard)
        .getByRole("textbox", { name: "Magpie executable path" })
        .getAttribute("value"),
    ).toBe("D:\\Magpie Apps\\magpie.exe");
    const callsBeforeDirect = catalogCalls().length;
    const forcedBeforeDirect = catalogCalls().filter(([, , force]) => force === true).length;
    await choose(savedLaunchMode, "direct");
    await waitFor(() =>
      expect(
        within(reopenedCard).queryByRole("textbox", { name: "Magpie executable path" }),
      ).toBeNull(),
    );
    await waitFor(() => expect(catalogCalls()).toHaveLength(callsBeforeDirect + 1));
    expect(catalogCalls().slice(callsBeforeDirect)).toEqual([["antigravity", "project"]]);
    expect(catalogCalls().filter(([, , force]) => force === true)).toHaveLength(forcedBeforeDirect);
    const direct = await api.snapshot();
    expect(direct.settings.backends.antigravity.launchMode).toBe("direct");
    expect(direct.sessions[0]).toMatchObject({
      model: "saved-model",
      permissionMode: "plan",
      reasoningEffort: "high",
    });
    expect(api.configureSession).not.toHaveBeenCalled();
  });

  it("keeps installed disabled agents out of catalog loading and allows switching away from them", async () => {
    const initial = fixture();
    initial.settings.backends.claude.enabled = false;
    const { api } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    await screen.findByText(text.backendDisabled);
    expect(api.backendOptions).not.toHaveBeenCalled();
    expect(vi.mocked(api.backendOptions).mock.calls.some(([backend]) => backend === "claude")).toBe(
      false,
    );
    fireEvent.change(screen.getByRole("textbox", { name: text.placeholder }), {
      target: { value: "draft" },
    });
    expect(screen.getByRole("button", { name: text.send }).hasAttribute("disabled")).toBe(true);
    const picker = await openComposerPicker();
    expect(screen.getByRole("button", { name: "Claude Code" }).hasAttribute("disabled")).toBe(true);
    expect(api.backendOptions).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Codex" }));
    const model = await screen.findByRole("option", { name: "Test model" });
    expect(api.backendOptions).toHaveBeenCalledTimes(1);
    expect(api.backendOptions).toHaveBeenCalledWith("codex", "project");
    fireEvent.pointerDown(model, { pointerType: "mouse", button: 0 });
    fireEvent.click(model);
    await waitFor(() => expect(picker.getAttribute("aria-expanded")).toBe("false"));
    await waitFor(() =>
      expect(api.configureSession).toHaveBeenCalledWith(
        "parent",
        expect.objectContaining({ backend: "codex" }),
      ),
    );
    expect(
      (screen.getByRole("textbox", { name: text.placeholder }) as HTMLTextAreaElement).value,
    ).toBe("draft");
    expect(screen.getByRole("button", { name: text.send }).hasAttribute("disabled")).toBe(false);
  });

  it("persists agent switches and rolls back a failed switch save", async () => {
    const { api } = mockApi(fixture());
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: text.settings }));
    const dialog = screen.getByRole("dialog", { name: text.settings });
    fireEvent.click(within(dialog).getByRole("tab", { name: text.agentCli }));
    const card = within(dialog).getByRole("region", { name: "Codex" });
    const toggle = within(card).getByRole("switch", { name: "Enable Codex" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
    expect((await api.snapshot()).settings.backends.codex.enabled).toBe(false);
    expect(
      within(card).getByRole("textbox", { name: text.executable }).hasAttribute("disabled"),
    ).toBe(true);
    expect(within(card).getByText(text.agentDisabled)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: text.close }));
    fireEvent.click(screen.getByRole("button", { name: text.settings }));
    const reopened = screen.getByRole("dialog", { name: text.settings });
    fireEvent.click(within(reopened).getByRole("tab", { name: text.agentCli }));
    const saved = within(reopened).getByRole("switch", { name: "Enable Codex" });
    expect(saved.getAttribute("aria-checked")).toBe("false");
    vi.mocked(api.saveSettings).mockRejectedValueOnce(new Error("Cannot enable agent"));
    fireEvent.click(saved);
    await screen.findByText("Cannot enable agent");
    expect(saved.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(saved);
    await waitFor(() => expect(saved.getAttribute("aria-checked")).toBe("true"));
    expect((await api.snapshot()).settings.backends.codex.enabled).toBe(true);
  });

  it("keeps the previous Antigravity launch mode when saving the Magpie selection fails", async () => {
    const { api } = mockApi(fixture());
    vi.mocked(api.saveSettings).mockRejectedValueOnce(new Error("Cannot save launch preference"));
    render(<WorkbenchApp api={api} />);
    await waitFor(() => expect(api.backendOptions).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    fireEvent.click(within(dialog).getByRole("tab", { name: "Agent" }));
    await waitFor(() => expect(api.backendOptions).toHaveBeenCalledTimes(BACKEND_IDS.length));
    const card = within(dialog).getByRole("region", { name: "Antigravity CLI" });
    const launchMode = within(card).getByRole("combobox", { name: text.cliLaunchMode });
    await choose(launchMode, "magpie");
    await screen.findByText("Cannot save launch preference");
    expect(launchMode.dataset.value).toBe("direct");
    expect(within(card).queryByRole("textbox", { name: "Magpie executable path" })).toBeNull();
    expect(api.backendOptions).toHaveBeenCalledTimes(BACKEND_IDS.length);
    expect(api.configureSession).not.toHaveBeenCalled();
  });

  it("enables both collaboration tools by default and persists independent opt-outs", async () => {
    const { api } = mockApi(fixture());
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: text.settings }));
    const dialog = screen.getByRole("dialog", { name: text.settings });
    fireEvent.click(within(dialog).getByRole("tab", { name: text.builtinTools }));
    const collaboration = within(dialog).getByRole("region", { name: text.agentCollaboration });
    expect(within(collaboration).getByText("oint_delegate")).toBeTruthy();
    expect(within(collaboration).getByText("oint_team")).toBeTruthy();
    const delegation = within(collaboration).getByRole("switch", {
      name: `${text.enableAgent} ${text.delegationTool}`,
    });
    const teams = within(collaboration).getByRole("switch", {
      name: `${text.enableAgent} ${text.teamTool}`,
    });
    expect(delegation.getAttribute("aria-checked")).toBe("true");
    expect(teams.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(delegation);
    await waitFor(() =>
      expect(api.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ tools: { delegation: false } }),
      ),
    );
    await waitFor(() => expect(delegation.getAttribute("aria-checked")).toBe("false"));
    expect(teams.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(teams);
    await waitFor(() =>
      expect(api.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ tools: { delegation: false, teams: false } }),
      ),
    );
    await waitFor(() => expect(teams.getAttribute("aria-checked")).toBe("false"));
    const saved = (await api.snapshot()).settings.tools;
    expect(saved?.delegation).toBe(false);
    expect(saved?.teams).toBe(false);

    fireEvent.click(within(dialog).getByRole("button", { name: text.close }));
    fireEvent.click(screen.getByRole("button", { name: text.settings }));
    const reopened = screen.getByRole("dialog", { name: text.settings });
    fireEvent.click(within(reopened).getByRole("tab", { name: text.builtinTools }));
    for (const label of [text.delegationTool, text.teamTool]) {
      expect(
        within(reopened)
          .getByRole("switch", { name: `${text.enableAgent} ${label}` })
          .getAttribute("aria-checked"),
      ).toBe("false");
    }
  });

  it("opens the latest Markdown release notes from About when up to date without closing Settings", async () => {
    const { api } = mockApi(fixture());
    vi.mocked(api.updateState).mockResolvedValue({
      status: "up-to-date",
      currentVersion: "0.3.1",
      releaseNotes: "# Fixed release\n\n- Teams stay enabled",
    });
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: text.settings }));
    const settings = screen.getByRole("dialog", { name: text.settings });
    fireEvent.click(within(settings).getByRole("tab", { name: text.about }));
    fireEvent.click(await within(settings).findByRole("button", { name: text.viewReleaseNotes }));
    const notes = screen.getByRole("dialog", { name: text.releaseNotes });
    expect(within(notes).getByRole("heading", { name: "Fixed release" })).toBeTruthy();
    expect(within(notes).getByRole("listitem").textContent).toBe("Teams stay enabled");
    fireEvent.click(within(notes).getByRole("button", { name: text.close }));
    expect(screen.queryByRole("dialog", { name: text.releaseNotes })).toBeNull();
    expect(screen.getByRole("dialog", { name: text.settings })).toBeTruthy();
  });

  it("uses the same approval names in English and Chinese across all backends", async () => {
    const { api } = mockApi(fixture());
    vi.mocked(api.backendOptions).mockImplementation(async (backend) => ({
      models: [{ id: "native-model", label: "Native model", supportsAutoMode: true }],
      permissionModes: (backend === "claude"
        ? ["default", "auto", "acceptEdits", "bypassPermissions", "dontAsk", "plan"]
        : backend === "codex"
          ? [":full-access", ":ask-for-approval", ":approve-for-me"]
          : []
      ).map((id) => ({ id, label: id, description: "Raw CLI description" })),
      defaultModel: "native-model",
      defaultPermission:
        backend === "claude" ? "default" : backend === "codex" ? ":full-access" : "",
    }));
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    fireEvent.click(within(dialog).getByRole("tab", { name: "Agent" }));
    const claude = within(dialog).getByRole("region", { name: "Claude Code" });
    const codex = within(dialog).getByRole("region", { name: "Codex" });
    expect(within(claude).queryByRole("combobox", { name: text.permission })).toBeNull();
    expect(within(codex).queryByRole("combobox", { name: text.permission })).toBeNull();
    const claudePermission = within(dialog).getByRole("combobox", { name: text.defaultPermission });
    const codexPermission = claudePermission;
    await openChoice(claudePermission);
    expect(screen.getByRole("option", { name: "Ask for approval" }).dataset.value).toBe(
      "ask-for-approval",
    );
    expect(screen.getByRole("option", { name: "Auto edit" }).dataset.value).toBe("auto-edit");
    expect(screen.getByRole("option", { name: "Full access" }).dataset.value).toBe("full-access");
    expect(screen.queryByText("Raw CLI description")).toBeNull();
    await closeChoice(claudePermission);
    await openChoice(codexPermission);
    expect(screen.queryByRole("option", { name: "Default (Full access)" })).toBeNull();
    expect(screen.getAllByRole("option")).toHaveLength(3);
    expect(screen.getByRole("option", { name: "Ask for approval" }).dataset.value).toBe(
      "ask-for-approval",
    );
    expect(screen.getByRole("option", { name: "Auto edit" }).dataset.value).toBe("auto-edit");
    expect(screen.getByRole("option", { name: "Full access" }).dataset.value).toBe("full-access");
    await closeChoice(codexPermission);
    fireEvent.click(within(dialog).getByRole("tab", { name: "General" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "简体中文" }));
    await waitFor(() => expect(document.documentElement.lang).toBe("zh-CN"));
    fireEvent.click(within(dialog).getByRole("tab", { name: "智能体" }));
    await openChoice(claudePermission);
    expect(screen.getByRole("option", { name: "请求批准" }).dataset.value).toBe("ask-for-approval");
    expect(screen.getByRole("option", { name: "自动编辑" }).dataset.value).toBe("auto-edit");
    expect(screen.getByRole("option", { name: "完全访问" }).dataset.value).toBe("full-access");
    await closeChoice(claudePermission);
    await openChoice(codexPermission);
    expect(screen.getByRole("option", { name: "请求批准" }).dataset.value).toBe("ask-for-approval");
    expect(screen.getByRole("option", { name: "自动编辑" }).dataset.value).toBe("auto-edit");
    expect(screen.getByRole("option", { name: "完全访问" }).dataset.value).toBe("full-access");
    expect(screen.queryByRole("option", { name: "默认 (完全访问)" })).toBeNull();
    await closeChoice(codexPermission);
  });

  it("offers unified Pi permissions and uses its saved creation preference", async () => {
    const initial = fixture({
      sessions: [session({ backend: "pi", permissionMode: "auto-edit" })],
    });
    initial.settings.backends.pi.permissionMode = "auto-edit";
    initial.settings.backends.claude.enabled = false;
    initial.settings.backends.codex.enabled = false;
    initial.settings.backends.antigravity.enabled = false;
    initial.settings.backends.opencode.enabled = false;
    const { api } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    const composerModel = await screen.findByRole("combobox", { name: "Model" });
    await waitFor(() => expect(composerModel.hasAttribute("disabled")).toBe(false));
    expect(screen.queryByRole("combobox", { name: "Permission mode" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Reasoning effort" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const settings = screen.getByRole("dialog", { name: "Settings" });
    fireEvent.click(within(settings).getByRole("tab", { name: "Agent" }));
    const pi = within(settings).getByRole("region", { name: "Pi" });
    await waitFor(() =>
      expect(within(pi).getByRole("combobox", { name: "Model" }).hasAttribute("disabled")).toBe(
        false,
      ),
    );
    expect(within(pi).queryByRole("combobox", { name: "Permission mode" })).toBeNull();
    expect(within(pi).queryByText("Permission mode")).toBeNull();
    expect(api.saveSettings).not.toHaveBeenCalled();
    expect(api.configureSession).not.toHaveBeenCalled();
    fireEvent.click(within(settings).getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "New conversation: Example" }));
    await waitFor(() =>
      expect(api.createSession).toHaveBeenCalledWith({
        projectId: "project",
        backend: "pi",
        model: "",
        permissionMode: "auto-edit",
      }),
    );
    expect(initial.settings.backends.pi.permissionMode).toBe("auto-edit");
  });

  it("preserves unified auto-edit across models regardless of native auto support", async () => {
    const { api } = mockApi(
      fixture({ sessions: [session({ model: "supported", permissionMode: "auto-edit" })] }),
    );
    vi.mocked(api.backendOptions).mockResolvedValue({
      models: [
        { id: "supported", label: "Supports auto", supportsAutoMode: true },
        { id: "unsupported", label: "Manual approval", supportsAutoMode: false },
        { id: "unknown", label: "Unknown support" },
      ],
      permissionModes: ["default", "auto", "plan"].map((id) => ({ id, label: id })),
      defaultModel: "supported",
      defaultPermission: "default",
    });
    render(<WorkbenchApp api={api} />);
    const picker = await openComposerPicker();
    let permission = screen.getByRole("combobox", { name: "Permission mode" });
    await openChoice(permission);
    expect(screen.getByRole("option", { name: "Auto edit" }).dataset.value).toBe("auto-edit");
    await closeChoice(permission);
    await closeChoice(picker);
    await choose(screen.getByRole("combobox", { name: "Model" }), "unsupported");
    await waitFor(() =>
      expect(api.configureSession).toHaveBeenLastCalledWith("parent", {
        model: "unsupported",
        permissionMode: "auto-edit",
        reasoningEffort: "",
      }),
    );
    await openComposerPicker();
    permission = screen.getByRole("combobox", { name: text.permission });
    await openChoice(permission);
    expect(screen.getByRole("option", { name: "Auto edit" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Ask for approval" }).dataset.value).toBe(
      "ask-for-approval",
    );
    await closeChoice(permission);
    await closeChoice(picker);
    await choose(screen.getByRole("combobox", { name: "Model" }), "supported");
    await openComposerPicker();
    await choose(screen.getByRole("combobox", { name: text.permission }), "auto-edit");
    await closeChoice(picker);
    await choose(screen.getByRole("combobox", { name: "Model" }), "unknown");
    await waitFor(() =>
      expect(api.configureSession).toHaveBeenLastCalledWith("parent", {
        model: "unknown",
        permissionMode: "auto-edit",
        reasoningEffort: "",
      }),
    );
    await openComposerPicker();
    permission = screen.getByRole("combobox", { name: text.permission });
    await openChoice(permission);
    expect(screen.getByRole("option", { name: "Auto edit" })).toBeTruthy();
    await closeChoice(permission);
  });

  it("uses the saved Claude approval mode when creating a conversation", async () => {
    const initial = fixture();
    initial.settings.backends.claude.permissionMode = "default";
    const { api } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "New conversation: Example" }));
    await waitFor(() =>
      expect(api.createSession).toHaveBeenCalledWith({
        projectId: "project",
        backend: "claude",
        model: "",
        permissionMode: "auto-edit",
      }),
    );
    expect(initial.settings.backends.claude.permissionMode).toBe("default");
  });

  it("keeps the saved unified auto-edit policy when the model changes", async () => {
    const { api } = mockApi(fixture());
    vi.mocked(api.backendOptions).mockResolvedValue({
      models: [
        { id: "supported", label: "Supports auto", supportsAutoMode: true },
        { id: "unsupported", label: "Manual approval", supportsAutoMode: false },
      ],
      permissionModes: ["default", "auto", "plan"].map((id) => ({ id, label: id })),
      defaultModel: "supported",
      defaultPermission: "default",
    });
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    fireEvent.click(within(dialog).getByRole("tab", { name: "Agent" }));
    const region = within(dialog).getByRole("region", { name: "Claude Code" });
    const permission = within(dialog).getByRole("combobox", { name: text.defaultPermission });
    await choose(permission, "ask-for-approval");
    await choose(permission, "auto-edit");
    await waitFor(() => expect(permission.getAttribute("data-value")).toBe("auto-edit"));
    await choose(within(region).getByRole("combobox", { name: "Model" }), "unsupported");
    await waitFor(() =>
      expect(api.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({
          backends: expect.objectContaining({
            claude: { executable: "", model: "unsupported", permissionMode: "" },
          }),
        }),
      ),
    );
    expect(permission.getAttribute("data-value")).toBe("auto-edit");
  });

  it("shows a legacy permission as unavailable until a unified policy is selected", async () => {
    const { api } = mockApi(fixture({ sessions: [session({ permissionMode: "custom-policy" })] }));
    render(<WorkbenchApp api={api} />);
    await openComposerPicker();
    const permission = await screen.findByRole("combobox", { name: "Permission mode" });
    const list = await openChoice(permission);
    expect(within(list).getAllByRole("option")).toHaveLength(4);
    expect(
      within(list)
        .getByRole("option", { name: /custom-policy/ })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    expect(within(list).getByRole("option", { name: "Auto edit" }).dataset.value).toBe("auto-edit");
    expect(api.configureSession).not.toHaveBeenCalled();
    await closeChoice(permission);
    await choose(permission, "auto-edit");
    await waitFor(() =>
      expect(api.configureSession).toHaveBeenCalledWith("parent", {
        model: "",
        permissionMode: "auto-edit",
        reasoningEffort: "",
      }),
    );
  });

  it("preserves path drafts across tabs and reports a failed save", async () => {
    const { api } = mockApi(fixture());
    vi.mocked(api.saveSettings).mockRejectedValueOnce(new Error("Could not save preferences"));
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    act(() => within(dialog).getByRole("tab", { name: "General" }).focus());
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    await waitFor(() =>
      expect(document.activeElement).toBe(within(dialog).getByRole("tab", { name: "Agent" })),
    );
    const codex = within(dialog).getByRole("region", { name: "Codex" });
    fireEvent.change(within(codex).getByRole("textbox", { name: "Executable path" }), {
      target: { value: "D:\\tools\\codex.cmd" },
    });
    fireEvent.click(within(dialog).getByRole("tab", { name: "About" }));
    expect(within(dialog).getByRole("tabpanel", { name: "About" })).toBeTruthy();
    expect(api.saveSettings).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("tab", { name: "General" }));
    fireEvent.click(within(dialog).getByRole("tab", { name: "Agent" }));
    expect(
      (within(codex).getByRole("textbox", { name: "Executable path" }) as HTMLInputElement).value,
    ).toBe("D:\\tools\\codex.cmd");
    fireEvent.click(within(codex).getByRole("button", { name: "Save and detect" }));
    await screen.findByText("Could not save preferences");
    fireEvent.click(within(codex).getByRole("button", { name: "Save and detect" }));
    await screen.findByText("Settings saved");
    expect(api.saveSettings).toHaveBeenLastCalledWith(
      expect.objectContaining({
        backends: expect.objectContaining({
          codex: expect.objectContaining({ executable: "D:\\tools\\codex.cmd" }),
        }),
      }),
    );
  });

  it("filters model labels and ids without saving typed text, selects with the keyboard and restores focus", async () => {
    const { api } = mockApi(fixture());
    vi.mocked(api.backendOptions).mockResolvedValue({
      models: [
        { id: "provider/fast-model", label: "Fast model" },
        { id: "provider/deep-model", label: "Deep model" },
      ],
      permissionModes: [],
      defaultModel: "",
      defaultPermission: "",
    });
    render(<WorkbenchApp api={api} />);
    const model = await screen.findByRole("combobox", { name: "Model" });
    await openChoice(model);
    const search = screen.getByRole("combobox", { name: "Search options…" });
    fireEvent.change(search, { target: { value: "missing" } });
    expect(screen.getByText("No matching options")).toBeTruthy();
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    fireEvent.change(search, { target: { value: "DEEP MODEL" } });
    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(screen.getByRole("option", { name: "Deep model" })).toBeTruthy();
    fireEvent.change(search, { target: { value: "provider/fast" } });
    expect(screen.getByRole("option", { name: "Fast model" })).toBeTruthy();
    expect(api.configureSession).not.toHaveBeenCalled();
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "Enter" });
    await waitFor(() =>
      expect(api.configureSession).toHaveBeenCalledWith("parent", {
        model: "provider/fast-model",
        permissionMode: "default",
        reasoningEffort: "",
      }),
    );
    await waitFor(() => expect(document.activeElement).toBe(model));
    await openChoice(model);
    expect(
      (screen.getByRole("combobox", { name: "Search options…" }) as HTMLInputElement).value,
    ).toBe("");
    expect(screen.getAllByRole("option")).toHaveLength(2);
    await closeChoice(model);
  });

  it("closes a nested model popup with Escape before closing its settings dialog", async () => {
    const { api } = mockApi(fixture());
    render(<WorkbenchApp api={api} />);
    const settings = await screen.findByRole("button", { name: "Settings" });
    act(() => settings.focus());
    fireEvent.click(settings);
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    fireEvent.click(within(dialog).getByRole("tab", { name: "Agent" }));
    const claude = within(dialog).getByRole("region", { name: "Claude Code" });
    const model = within(claude).getByRole("combobox", { name: "Model" });
    await openChoice(model);
    await closeChoice(model);
    expect(screen.getByRole("dialog", { name: "Settings" })).toBe(dialog);
    await waitFor(() => expect(document.activeElement).toBe(model));
    fireEvent.keyDown(model, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(settings));
    expect(api.saveSettings).not.toHaveBeenCalled();
  });

  it("opens rename and delete from an unselected session row without changing selection", async () => {
    const { api } = mockApi(
      fixture({
        sessions: [session(), session({ id: "second", title: "Refactor module", backend: "pi" })],
      }),
    );
    render(<WorkbenchApp api={api} />);
    const parent = await screen.findByRole("button", { name: "Review changes" });
    const secondActions = document.querySelector<HTMLElement>(
      '.wb-session-history [data-session-actions="second"]',
    );
    expect(secondActions).toBeTruthy();
    const trigger = within(secondActions as HTMLElement).getByRole("button", {
      name: "Conversation actions: Refactor module",
    });
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename conversation" }));
    const dialog = screen.getByRole("dialog", { name: "Rename conversation" });
    const input = within(dialog).getByRole("textbox");
    expect((input as HTMLInputElement).value).toBe("Refactor module");
    fireEvent.change(input, { target: { value: "Renamed other" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.renameSession).toHaveBeenCalledWith("second", "Renamed other"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(parent.getAttribute("aria-current")).toBe("page");
    expect(document.querySelector('[data-session-id="second"]')?.textContent).toContain(
      "Renamed other",
    );

    const renamedActions = document.querySelector<HTMLElement>(
      '.wb-session-history [data-session-actions="second"]',
    );
    fireEvent.click(
      within(renamedActions as HTMLElement).getByRole("button", {
        name: "Conversation actions: Renamed other",
      }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete conversation" }));
    const confirm = screen.getByRole("dialog", { name: "Delete conversation" });
    expect(confirm.textContent).toContain("Renamed other");
    fireEvent.click(within(confirm).getByRole("button", { name: "Delete conversation" }));
    await waitFor(() => expect(api.deleteSession).toHaveBeenCalledWith("second"));
    await waitFor(() => expect(document.querySelector('[data-session-id="second"]')).toBeNull());
    expect(parent.getAttribute("aria-current")).toBe("page");
  });

  it("keeps the session row agent icon first and removes legacy row/header status controls", async () => {
    const { api } = mockApi(
      fixture({
        sessions: [session(), session({ id: "second", title: "Refactor module", backend: "pi" })],
      }),
    );
    render(<WorkbenchApp api={api} />);
    await screen.findByRole("button", { name: "Review changes" });
    for (const id of ["parent", "second"]) {
      const row = document.querySelector<HTMLElement>(`[data-session-id="${id}"]`);
      expect(row).toBeTruthy();
      expect(row?.firstElementChild?.classList.contains("wb-agent-icon")).toBe(true);
      expect(row?.querySelector(".wb-agent-icon")).toBe(row?.firstElementChild);
      expect(row?.querySelector(".lucide-message-square, .lucide-git-branch")).toBeNull();
      expect(row?.querySelector(".wb-status-dot")).toBeNull();
    }
    expect(document.querySelector(".wb-header-actions .wb-status")).toBeNull();
    expect(
      document.querySelector(".wb-header-actions [data-slot=dropdown-menu-trigger]"),
    ).toBeNull();
  });

  it.each(["queued", "running", "waiting-child", "waiting-approval", "stopping"] as const)(
    "shows activity and disables delete for an unselected %s session until it finishes",
    async (status) => {
      const initial = fixture({
        sessions: [
          session(),
          session({ id: "second", title: "Active other", backend: "pi", status }),
        ],
      });
      const { api, publish } = mockApi(initial);
      render(<WorkbenchApp api={api} />);
      await screen.findByRole("button", { name: "Review changes" });
      const actions = document.querySelector<HTMLElement>(
        '.wb-session-history [data-session-actions="second"]',
      );
      const trigger = within(actions as HTMLElement).getByRole("button", {
        name: "Conversation actions: Active other",
      });
      expect(trigger.querySelector(".wb-session-running")).toBeTruthy();
      expect(trigger.getAttribute("aria-description")).toBeTruthy();
      expect(
        document.querySelector('[data-session-actions="parent"] .wb-session-running'),
      ).toBeNull();
      fireEvent.click(trigger);
      const remove = await screen.findByRole("menuitem", { name: "Delete conversation" });
      expect(remove.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(remove);
      expect(api.deleteSession).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog", { name: "Delete conversation" })).toBeNull();
      fireEvent.keyDown(remove, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      act(() =>
        publish({
          ...initial,
          revision: 2,
          sessions: initial.sessions.map((item) => ({ ...item, status: "idle" })),
        }),
      );
      expect(trigger.querySelector(".wb-session-running")).toBeNull();
      expect(trigger.querySelector(".wb-session-unread-dot")).toBeTruthy();
      expect(trigger.getAttribute("aria-description")).toBe(text.sessionUnread);
      fireEvent.click(trigger);
      expect(
        (await screen.findByRole("menuitem", { name: "Delete conversation" })).getAttribute(
          "aria-disabled",
        ),
      ).not.toBe("true");
    },
  );

  it("shows a blue dot for a background completion until the conversation is opened", async () => {
    const initial = fixture({
      sessions: [
        session(),
        session({ id: "second", title: "Background task", backend: "pi", status: "running" }),
      ],
    });
    const { api, publish } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    await screen.findByRole("button", { name: "Review changes" });
    const projectTrigger = document.querySelector<HTMLElement>(".wb-project-actions-trigger");
    expect(projectTrigger?.classList.contains("is-unread")).toBe(false);
    expect(projectTrigger?.querySelector(".wb-project-unread-dot")).toBeNull();

    act(() =>
      publish({
        ...initial,
        revision: 2,
        sessions: initial.sessions.map((item) => ({ ...item, status: "idle" })),
      }),
    );

    const actions = document.querySelector<HTMLElement>(
      '.wb-session-history [data-session-actions="second"]',
    );
    const trigger = within(actions as HTMLElement).getByRole("button", {
      name: "Conversation actions: Background task",
    });
    await waitFor(() => expect(trigger.querySelector(".wb-session-unread-dot")).toBeTruthy());
    expect(projectTrigger?.classList.contains("is-unread")).toBe(true);
    expect(projectTrigger?.querySelector(".wb-project-unread-dot")).toBeTruthy();
    expect(trigger.getAttribute("aria-description")).toBe(text.sessionUnread);

    fireEvent.click(screen.getByRole("button", { name: "Background task" }));
    await waitFor(() => expect(trigger.querySelector(".wb-session-unread-dot")).toBeNull());
    expect(projectTrigger?.classList.contains("is-unread")).toBe(false);
    expect(projectTrigger?.querySelector(".wb-project-unread-dot")).toBeNull();
  });

  it("opens usage statistics from the footer next to settings", async () => {
    const { api } = mockApi(fixture());
    const report: UsageStatsReport = {
      ...emptyUsageReport(createdAt),
      today: "2026-12-06",
      empty: false,
      totals: {
        inputTokens: 1000,
        outputTokens: 200,
        cachedInputTokens: 400,
        reasoningTokens: 0,
        totalTokens: 1200,
      },
      sessions: {
        total: 1,
        tokens: 1200,
        chat: { sessions: 1, tokens: 1200 },
        subagent: { sessions: 0, tokens: 0 },
      },
      activeDays: 1,
      peak: { date: "2026-12-06", tokens: 1200 },
      streak: { current: 1, longest: 1 },
      days: [
        {
          date: "2026-12-06",
          tokens: 1200,
          inputTokens: 1000,
          outputTokens: 200,
          models: { "claude/test-model": 1200 },
        },
      ],
      models: [
        {
          key: "claude/test-model",
          backend: "claude",
          model: "test-model",
          tokens: 1200,
          share: 1,
        },
      ],
      agents: [{ backend: "claude", tokens: 1200, sessions: 1, models: 1, share: 1 }],
      projects: [{ projectId: "project", name: "Example", tokens: 1200, sessions: 1, share: 1 }],
    };
    vi.mocked(api.usageStats).mockResolvedValue(report);
    render(<WorkbenchApp api={api} />);
    await screen.findByRole("button", { name: "Review changes" });

    const footer = document.querySelector<HTMLElement>(".wb-sidebar-footer");
    expect(
      within(footer as HTMLElement)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Settings", "Usage"]);

    fireEvent.click(screen.getByRole("button", { name: "Usage" }));
    const dialog = await screen.findByRole("dialog", { name: "Usage" });
    // "Default" is the actual initial scope: the current project's sessions.
    expect(
      within(dialog).getByRole("button", { name: "Default" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(await within(dialog).findByText("Token activity")).toBeTruthy();
    expect(within(dialog).getByText("Usage by agent")).toBeTruthy();
    expect(within(dialog).getByText("Usage by project")).toBeTruthy();
    expect(within(dialog).getByText("Daily trend")).toBeTruthy();
    expect(within(dialog).getByText("Model usage")).toBeTruthy();
    expect(within(dialog).getByText("Total tokens")).toBeTruthy();
    // Agent, project, and model rankings all pair a share ring with their list.
    for (const slot of ["usage-agents", "usage-projects", "usage-models"]) {
      const section = dialog.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
      expect(section?.querySelector('[data-slot="usage-donut"]')).toBeTruthy();
    }
    // Four disjoint token-composition cards.
    expect(within(dialog).getByText("Cached input")).toBeTruthy();
    expect(within(dialog).getByText("Uncached input")).toBeTruthy();
    expect(within(dialog).getByText("Reasoning")).toBeTruthy();
    expect(within(dialog).getByText("Output")).toBeTruthy();
    expect(api.usageStats).toHaveBeenCalledWith({ source: "app" });
    // "All CLIs" is prefetched in the background so the scan does not block opening.
    expect(api.usageStats).toHaveBeenCalledWith({ source: "native" });

    fireEvent.click(within(dialog).getByRole("button", { name: "All CLIs" }));
    expect(within(dialog).getByText("Usage by agent")).toBeTruthy();
  });

  it("rolls projects past the top ten into a single other row", async () => {
    const { api } = mockApi(fixture());
    const projects = Array.from({ length: 12 }, (_, index) => ({
      projectId: `project-${index}`,
      name: `Project ${index}`,
      tokens: 1200 - index * 100,
      sessions: 1,
      share: (1200 - index * 100) / 7800,
    }));
    const report: UsageStatsReport = {
      ...emptyUsageReport(createdAt),
      empty: false,
      totals: {
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        reasoningTokens: 0,
        totalTokens: 7800,
      },
      projects,
    };
    vi.mocked(api.usageStats).mockResolvedValue(report);
    render(<WorkbenchApp api={api} />);
    await screen.findByRole("button", { name: "Review changes" });
    fireEvent.click(screen.getByRole("button", { name: "Usage" }));
    const dialog = await screen.findByRole("dialog", { name: "Usage" });

    expect(await within(dialog).findByText("Other projects")).toBeTruthy();
    const section = dialog.querySelector<HTMLElement>('[data-slot="usage-projects"]');
    expect(section?.querySelectorAll("span[title]")).toHaveLength(10);
    expect(within(section as HTMLElement).getByText("Project 8")).toBeTruthy();
    expect(within(section as HTMLElement).queryByText("Project 9")).toBeNull();
    expect(section?.querySelectorAll('[data-slot="donut-segment"]')).toHaveLength(10);
  });

  it("shows the usage empty state before any reading", async () => {
    const { api } = mockApi(fixture());
    render(<WorkbenchApp api={api} />);
    await screen.findByRole("button", { name: "Review changes" });
    fireEvent.click(screen.getByRole("button", { name: "Usage" }));
    const dialog = await screen.findByRole("dialog", { name: "Usage" });
    expect(await within(dialog).findByText("No usage recorded yet")).toBeTruthy();
  });

  it("opens a row menu from the keyboard, keeps it visible while focus moves, and restores focus", async () => {
    const { api } = mockApi(
      fixture({
        sessions: [session(), session({ id: "second", title: "Keyboard row", backend: "pi" })],
      }),
    );
    render(<WorkbenchApp api={api} />);
    await screen.findByRole("button", { name: "Review changes" });
    const actions = document.querySelector<HTMLElement>(
      '.wb-session-history [data-session-actions="second"]',
    );
    const trigger = within(actions as HTMLElement).getByRole("button", {
      name: "Conversation actions: Keyboard row",
    });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter", code: "Enter" });
    // jsdom does not dispatch a native button's keyboard activation click.
    fireEvent.click(trigger, { detail: 0 });
    const menu = await screen.findByRole("menu");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(menu.closest("[hidden]")).toBeNull();
    await waitFor(() => expect(document.activeElement?.getAttribute("role")).toBe("menuitem"));
    fireEvent.keyDown(document.activeElement as HTMLElement, {
      key: "ArrowDown",
      code: "ArrowDown",
    });
    expect(menu.closest("[hidden]")).toBeNull();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape", code: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(document.activeElement).toBe(trigger);
    expect(api.renameSession).not.toHaveBeenCalled();
  });

  it("retains multiple approval choices and free text after a failed response", async () => {
    const { api } = mockApi(
      fixture({
        approvals: [
          {
            id: "question",
            sessionId: "parent",
            turnId: "turn",
            backend: "claude",
            kind: "question",
            title: "Choose checks",
            description: "Select checks",
            createdAt,
            choices: [{ id: "submit", label: "Run checks" }],
            questions: [
              {
                id: "checks",
                label: "Checks",
                multiple: true,
                options: [
                  { id: "lint", label: "Lint" },
                  { id: "test", label: "Tests" },
                ],
              },
              { id: "notes", label: "Notes" },
            ],
          },
        ],
      }),
    );
    vi.mocked(api.respondApproval).mockRejectedValueOnce(new Error("Response failed"));
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Lint" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Tests" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Lint" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Notes" }), {
      target: { value: "Keep notes" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Run checks" }));
    await screen.findByText("Response failed");
    expect(screen.getByRole("checkbox", { name: "Tests" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect((screen.getByRole("textbox", { name: "Notes" }) as HTMLInputElement).value).toBe(
      "Keep notes",
    );
    fireEvent.click(screen.getByRole("button", { name: "Run checks" }));
    await waitFor(() =>
      expect(api.respondApproval).toHaveBeenLastCalledWith("question", {
        choice: "submit",
        answers: { checks: ["test"], notes: ["Keep notes"] },
      }),
    );
  });

  it("retains selections across CLI cards when earlier settings snapshots arrive late", async () => {
    const initial = fixture();
    const { api, publish } = mockApi(initial);
    vi.mocked(api.saveSettings).mockResolvedValue(undefined);
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    fireEvent.click(within(dialog).getByRole("tab", { name: "Agent" }));
    const claude = within(dialog).getByRole("region", { name: "Claude Code" });
    const codex = within(dialog).getByRole("region", { name: "Codex" });
    await choose(within(claude).getByRole("combobox", { name: "Model" }), "claude-test-model");
    await screen.findByText("Settings saved");
    const first = vi.mocked(api.saveSettings).mock.calls[0]![0];
    await choose(within(codex).getByRole("combobox", { name: "Model" }), "codex-test-model");
    await screen.findByText("Settings saved");
    act(() => publish({ ...initial, settings: first, revision: 2 }));
    await choose(
      within(dialog).getByRole("combobox", { name: text.defaultPermission }),
      "full-access",
    );
    await waitFor(() =>
      expect(api.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({
          backends: expect.objectContaining({
            claude: { executable: "", model: "claude-test-model", permissionMode: "" },
            codex: { executable: "", model: "codex-test-model", permissionMode: "" },
          }),
        }),
      ),
    );
  });

  it("keeps a newer live snapshot when the initial snapshot arrives late", async () => {
    const { api, publish } = mockApi(fixture());
    let resolveSnapshot: ((value: WorkbenchSnapshot) => void) | undefined;
    vi.mocked(api.snapshot).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSnapshot = resolve;
        }),
    );
    render(<WorkbenchApp api={api} />);
    act(() => publish(fixture({ revision: 8, sessions: [session({ title: "Latest session" })] })));
    await screen.findByRole("region", { name: "Latest session" });
    await act(async () =>
      resolveSnapshot?.(fixture({ revision: 2, sessions: [session({ title: "Stale session" })] })),
    );
    expect(screen.queryByRole("region", { name: "Stale session" })).toBeNull();
    expect(screen.getByRole("region", { name: "Latest session" })).toBeTruthy();
  });

  it("blocks keyboard submission when the selected CLI is unavailable", async () => {
    const snapshot = fixture();
    snapshot.backends[0]!.available = false;
    const { api } = mockApi(snapshot);
    render(<WorkbenchApp api={api} />);
    const input = await screen.findByRole("textbox", { name: text.placeholder });
    fireEvent.change(input, { target: { value: "Cannot send" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(api.send).not.toHaveBeenCalled();
  });
});
