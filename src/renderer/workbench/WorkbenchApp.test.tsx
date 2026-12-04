import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type Attachment,
  BACKEND_IDS,
  BACKEND_LABELS,
  type WorkbenchApi,
  type WorkbenchSession,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import { WorkbenchApp } from "./WorkbenchApp";

const createdAt = 1_730_000_000_000;

function session(overrides: Partial<WorkbenchSession> = {}): WorkbenchSession {
  return {
    id: "parent",
    projectId: "project",
    backend: "claude",
    title: "Review changes",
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
    approvals: [],
    settings: {
      language: "en-US",
      theme: "light",
      backends: {
        claude: { executable: "", model: "", permissionMode: "default" },
        codex: { executable: "", model: "", permissionMode: "workspace-write" },
        pi: { executable: "", model: "", permissionMode: "native" },
      },
    },
    backends: BACKEND_IDS.map((id) => ({
      id,
      label: BACKEND_LABELS[id],
      available: true,
      path: `C:\\cli\\${id}.cmd`,
      version: "1.0",
      models: [{ id: `${id}-test-model`, label: "Test model" }],
      permissionModes: [
        {
          id: id === "codex" ? "workspace-write" : id === "pi" ? "native" : "default",
          label: "Native permissions",
        },
      ],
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
    snapshot: vi.fn(async () => current),
    subscribe: vi.fn((callback) => {
      listeners.add(callback);
      return () => listeners.delete(callback);
    }),
    detectBackends: vi.fn(async () => current.backends),
    saveSettings: vi.fn(async (settings) =>
      publish({ ...current, settings, revision: current.revision + 1 }),
    ),
    pickProject: vi.fn(async () => null),
    addProject: vi.fn(async () => current.projects[0]!),
    removeProject: vi.fn(async () => {}),
    createSession: vi.fn(async (input) => {
      const created = session({ ...input, id: "created", title: "New task" });
      publish({
        ...current,
        sessions: [...current.sessions, created],
        revision: current.revision + 1,
      });
      return created;
    }),
    renameSession: vi.fn(async () => {}),
    deleteSession: vi.fn(async () => {}),
    send: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    respondApproval: vi.fn(async () => {}),
    pickAttachments: vi.fn(async () => []),
    importAttachments: vi.fn(async () => []),
    filePath: vi.fn(() => ""),
    changes: vi.fn(async () => ({ source: "git" as const, description: "", diff: "", files: [] })),
    openPath: vi.fn(async () => {}),
    window: vi.fn(async () => {}),
  };
  return { api, publish };
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("oint.workbench.session", "parent");
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.removeAttribute("open");
    },
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.documentElement.classList.remove("dark");
});

describe("CLI workbench", () => {
  it("creates a conversation with the chosen CLI, model and permission mode", async () => {
    const { api } = mockApi(fixture());
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "New conversation" }));
    const dialog = screen.getByRole("dialog", { name: "New conversation" });
    fireEvent.click(within(dialog).getByRole("radio", { name: /Codex/ }));
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Model" }), {
      target: { value: "codex-test-model" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create conversation" }));
    await waitFor(() =>
      expect(api.createSession).toHaveBeenCalledWith({
        projectId: "project",
        backend: "codex",
        model: "codex-test-model",
        permissionMode: "workspace-write",
      }),
    );
    await screen.findByRole("region", { name: "New task" });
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
    vi.mocked(api.pickAttachments).mockResolvedValue([file]);
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "Add files or images" }));
    await screen.findByText("screen.png");
    const input = screen.getByRole("textbox", { name: /Describe a task/ });
    fireEvent.change(input, { target: { value: "Inspect this screenshot" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(api.send).toHaveBeenCalledWith({
        sessionId: "parent",
        text: "Inspect this screenshot",
        attachments: [file],
      }),
    );
    expect((input as HTMLTextAreaElement).value).toBe("");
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
    vi.mocked(api.pickAttachments).mockResolvedValueOnce([attachment]);
    vi.mocked(api.send).mockRejectedValueOnce(new Error("CLI could not start"));
    render(<WorkbenchApp api={api} />);
    const input = await screen.findByRole("textbox", { name: /Describe a task/ });
    fireEvent.click(screen.getByRole("button", { name: "Add files or images" }));
    await screen.findByText("notes.md");
    fireEvent.change(input, { target: { value: "Keep this draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText("CLI could not start");
    expect((input as HTMLTextAreaElement).value).toBe("Keep this draft");
    expect(screen.getByText("notes.md")).toBeTruthy();
  });

  it("keeps each conversation's draft while switching between CLIs", async () => {
    const { api } = mockApi(
      fixture({
        sessions: [session(), session({ id: "second", title: "Refactor module", backend: "pi" })],
      }),
    );
    render(<WorkbenchApp api={api} />);
    const input = await screen.findByRole("textbox", { name: /Describe a task/ });
    fireEvent.change(input, { target: { value: "My unfinished task" } });
    fireEvent.click(screen.getByRole("button", { name: /Refactor module/ }));
    expect(
      (screen.getByRole("textbox", { name: /Describe a task/ }) as HTMLTextAreaElement).value,
    ).toBe("");
    fireEvent.click(screen.getByRole("button", { name: /Review changes/ }));
    expect(
      (screen.getByRole("textbox", { name: /Describe a task/ }) as HTMLTextAreaElement).value,
    ).toBe("My unfinished task");
  });

  it.each([
    ["claude", "plan"],
    ["codex", "read-only"],
  ] as const)("does not offer delegation for %s in %s mode", async (backend, permissionMode) => {
    const { api } = mockApi(fixture({ sessions: [session({ backend, permissionMode })] }));
    render(<WorkbenchApp api={api} />);
    await screen.findByText("This permission mode does not support delegating to subagents.");
    expect(screen.queryByRole("textbox", { name: /delegate to another/ })).toBeNull();
    expect(screen.getByRole("textbox", { name: "Describe your task…" })).toBeTruthy();
  });

  it("opens a delegated child as read-only and stops it without stopping an unrelated session", async () => {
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
    fireEvent.click(await screen.findByRole("button", { name: "Open child conversation" }));
    expect(screen.queryByRole("textbox", { name: /Describe a task/ })).toBeNull();
    expect(screen.getByText(/This is a child conversation/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stop child task" }));
    await waitFor(() => expect(api.stop).toHaveBeenCalledWith("child"));
    fireEvent.click(screen.getByRole("button", { name: "Back to parent" }));
    expect(screen.getByRole("region", { name: "Review changes" })).toBeTruthy();
  });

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

  it("saves executable preferences and the selected language and theme", async () => {
    const { api } = mockApi(fixture());
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    fireEvent.change(within(dialog).getAllByRole("textbox", { name: "Executable path" })[0]!, {
      target: { value: "D:\\tools\\claude.cmd" },
    });
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Theme" }), {
      target: { value: "dark" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(api.saveSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          theme: "dark",
          backends: expect.objectContaining({
            claude: expect.objectContaining({ executable: "D:\\tools\\claude.cmd" }),
          }),
        }),
      ),
    );
    await waitFor(() => expect(document.documentElement.classList.contains("dark")).toBe(true));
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
    const input = await screen.findByRole("textbox", { name: /Describe a task/ });
    fireEvent.change(input, { target: { value: "Cannot send" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(api.send).not.toHaveBeenCalled();
  });
});
