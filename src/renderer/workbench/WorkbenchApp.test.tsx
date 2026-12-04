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
        claude: { executable: "", model: "", permissionMode: "" },
        codex: { executable: "", model: "", permissionMode: "" },
        pi: { executable: "", model: "", permissionMode: "" },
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
    snapshot: vi.fn(async () => current),
    subscribe: vi.fn((callback) => {
      listeners.add(callback);
      return () => listeners.delete(callback);
    }),
    detectBackends: vi.fn(async () => current.backends),
    backendOptions: vi.fn(async (backend) => ({
      models: [{ id: `${backend}-test-model`, label: "Test model" }],
      permissionModes:
        backend === "pi"
          ? []
          : [{ id: backend === "claude" ? "plan" : ":read-only", label: "Read only" }],
      defaultModel: `${backend}-configured-model`,
      defaultPermission: backend === "pi" ? "" : "configured-permissions",
    })),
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
    configureSession: vi.fn(async (id, configuration) => {
      const updated = {
        ...current.sessions.find((session) => session.id === id)!,
        ...configuration,
      };
      publish({
        ...current,
        revision: current.revision + 1,
        sessions: current.sessions.map((session) => (session.id === id ? updated : session)),
      });
      return updated;
    }),
    deleteSession: vi.fn(async () => {}),
    send: vi.fn(async () => {}),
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
    filePath: vi.fn(() => ""),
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
    await within(dialog).findByRole("option", { name: "Test model" });
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Model" }), {
      target: { value: "codex-test-model" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create conversation" }));
    await waitFor(() =>
      expect(api.createSession).toHaveBeenCalledWith({
        projectId: "project",
        backend: "codex",
        model: "codex-test-model",
        permissionMode: "",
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

  it("loads native effort choices and saves composer configuration immediately", async () => {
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
    await screen.findByRole("option", { name: "High" });
    fireEvent.change(screen.getByRole("combobox", { name: "Reasoning effort" }), {
      target: { value: "high" },
    });
    await waitFor(() =>
      expect(api.configureSession).toHaveBeenLastCalledWith("parent", {
        model: "",
        permissionMode: "default",
        reasoningEffort: "high",
      }),
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Model" }), {
      target: { value: "model-b" },
    });
    await waitFor(() =>
      expect(api.configureSession).toHaveBeenLastCalledWith("parent", {
        model: "model-b",
        permissionMode: "default",
        reasoningEffort: "",
      }),
    );
    expect(
      screen.getByRole("combobox", { name: "Reasoning effort" }).hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.change(screen.getByRole("combobox", { name: "Permission mode" }), {
      target: { value: "plan" },
    });
    await waitFor(() =>
      expect(api.configureSession).toHaveBeenLastCalledWith("parent", {
        model: "model-b",
        permissionMode: "plan",
        reasoningEffort: "",
      }),
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Model" }), { target: { value: "" } });
    await waitFor(() =>
      expect(api.configureSession).toHaveBeenLastCalledWith("parent", {
        model: "",
        permissionMode: "plan",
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
    await screen.findByRole("option", { name: "Test model" });
    fireEvent.change(screen.getByRole("textbox", { name: /Describe a task/ }), {
      target: { value: "Wait for save" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Model" }), {
      target: { value: "claude-test-model" },
    });
    expect(screen.getByRole("button", { name: "Send" }).hasAttribute("disabled")).toBe(true);
    await act(async () => reject(new Error("Could not configure")));
    await screen.findByText("Could not configure");
    expect((screen.getByRole("combobox", { name: "Model" }) as HTMLSelectElement).value).toBe("");
    expect(screen.getByRole("button", { name: "Send" }).hasAttribute("disabled")).toBe(false);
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
      const input = await screen.findByRole("textbox", { name: /Describe a task/ });
      fireEvent.change(input, { target: { value: "Retain my pending message" } });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() => expect(api.send).toHaveBeenCalled());
      fireEvent.click(screen.getByRole("button", { name: /Other CLI/ }));
      fireEvent.click(screen.getByRole("button", { name: /Review changes/ }));
      if (newText)
        fireEvent.change(screen.getByRole("textbox", { name: /Describe a task/ }), {
          target: { value: newText },
        });
      await act(async () => reject(new Error("Send failed after switch")));
      const recovered = ["Retain my pending message", newText].filter(Boolean).join("\n\n");
      await waitFor(() =>
        expect(
          (screen.getByRole("textbox", { name: /Describe a task/ }) as HTMLTextAreaElement).value,
        ).toBe(recovered),
      );
      fireEvent.click(screen.getByRole("button", { name: /Other CLI/ }));
      fireEvent.click(screen.getByRole("button", { name: /Review changes/ }));
      expect(
        (screen.getByRole("textbox", { name: /Describe a task/ }) as HTMLTextAreaElement).value,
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
      const input = await screen.findByRole("textbox", { name: /Describe a task/ });
      const file = new File(["image"], "slow.png", { type: "image/png" });
      Object.defineProperty(file, "arrayBuffer", {
        value: async () => new Uint8Array([1, 2]).buffer,
      });
      fireEvent.paste(input, { clipboardData: { files: [file] } });
      await waitFor(() => expect(api.importAttachmentData).toHaveBeenCalled());
      fireEvent.click(screen.getByRole("button", { name: /Other CLI/ }));
      fireEvent.click(screen.getByRole("button", { name: /Review changes/ }));
      if (newText)
        fireEvent.change(screen.getByRole("textbox", { name: /Describe a task/ }), {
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
      await screen.findByText("slow.png");
      expect(
        (screen.getByRole("textbox", { name: /Describe a task/ }) as HTMLTextAreaElement).value,
      ).toBe(newText);
      fireEvent.click(screen.getByRole("button", { name: /Other CLI/ }));
      fireEvent.click(screen.getByRole("button", { name: /Review changes/ }));
      expect(
        (screen.getByRole("textbox", { name: /Describe a task/ }) as HTMLTextAreaElement).value,
      ).toBe(newText);
      await screen.findByText("slow.png");
    },
  );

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
    const input = await screen.findByRole("textbox", { name: /Describe a task/ });
    fireEvent.drop(screen.getByRole("region", { name: "Review changes" }), {
      dataTransfer: {
        files: [new File(["ok"], "notes.md", { type: "text/markdown" })],
        types: ["Files"],
      },
    });
    await screen.findByText("notes.md");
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
    const input = await screen.findByRole("textbox", { name: /Describe a task/ });
    const image = new File([new Uint8Array([1, 2, 3])], "paste.png", { type: "image/png" });
    Object.defineProperty(image, "arrayBuffer", {
      value: async () => new Uint8Array([1, 2, 3]).buffer,
    });
    fireEvent.paste(input, { clipboardData: { files: [image] } });
    await waitFor(() =>
      expect(api.importAttachmentData).toHaveBeenCalledWith("paste.png", new Uint8Array([1, 2, 3])),
    );
    await waitFor(() => expect(api.attachmentPreview).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Open attachment: paste.png" }));
    expect(screen.getByRole("dialog", { name: "paste.png" })).toBeTruthy();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: /Other CLI/ }));
    fireEvent.click(screen.getByRole("button", { name: /Review changes/ }));
    await screen.findByText("image.png");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(api.send).toHaveBeenCalledWith(
        expect.objectContaining({ attachments: [expect.objectContaining({ id: "paste" })] }),
      ),
    );
  });

  it("shows ordered reasoning and preliminary tool output, context usage and stops the active turn", async () => {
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
    await screen.findByText("partial result");
    await screen.findByText("After");
    const message = document.querySelector(".wb-message")!;
    expect(message.textContent!.indexOf("Before")).toBeLessThan(
      message.textContent!.indexOf("Thinking"),
    );
    expect(message.textContent!.indexOf("Thinking")).toBeLessThan(
      message.textContent!.indexOf("partial result"),
    );
    expect(message.textContent!.indexOf("partial result")).toBeLessThan(
      message.textContent!.indexOf("After"),
    );
    expect(screen.getByText("10%")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(api.stop).toHaveBeenCalledWith("parent"));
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

  it("applies appearance choices immediately without saving unfinished CLI inputs", async () => {
    const initial = fixture();
    const { api } = mockApi(initial);
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    fireEvent.click(within(dialog).getByRole("tab", { name: "Agent CLI" }));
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
    fireEvent.click(within(dialog).getByRole("tab", { name: "Agent CLI" }));
    expect(
      (within(dialog).getAllByRole("textbox", { name: "可执行文件路径" })[0] as HTMLInputElement)
        .value,
    ).toBe("D:\\tools\\claude.cmd");
    fireEvent.click(within(dialog).getByRole("button", { name: "保存并检测" }));
    await within(dialog).findByText("设置已保存");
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
    expect(within(dialog).getByText("Saving…")).toBeTruthy();
    expect(within(dialog).getByRole("group", { name: "Theme" }).hasAttribute("disabled")).toBe(
      true,
    );
    await act(async () => fail?.(new Error("Could not save appearance")));
    expect(within(dialog).getByRole("alert").textContent).toBe("Could not save appearance");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(within(dialog).getByRole("button", { name: "Light" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(within(dialog).queryByRole("button", { name: "Save" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Dark" }));
    await waitFor(() => expect(document.documentElement.classList.contains("dark")).toBe(true));
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("loads native model and permission choices, saves selections immediately and restores CLI defaults", async () => {
    const { api } = mockApi(fixture());
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    expect(within(dialog).getAllByRole("tab")).toHaveLength(2);
    fireEvent.click(within(dialog).getByRole("tab", { name: "Agent CLI" }));
    const claude = within(dialog).getByRole("region", { name: "Claude Code" });
    await within(claude).findByRole("option", { name: "Test model" });
    expect(api.backendOptions).toHaveBeenCalledWith("claude", "project");
    expect(within(claude).getByRole("combobox", { name: "Model" }).tagName).toBe("SELECT");
    expect(within(claude).getAllByRole("textbox")).toHaveLength(1);
    expect(within(claude).getByRole("option", { name: "Plan mode" }).getAttribute("value")).toBe(
      "plan",
    );
    expect(within(claude).queryByRole("option", { name: "plan" })).toBeNull();
    fireEvent.change(within(claude).getByRole("textbox", { name: "Executable path" }), {
      target: { value: "unfinished-path" },
    });
    fireEvent.change(within(claude).getByRole("combobox", { name: "Model" }), {
      target: { value: "claude-test-model" },
    });
    await within(dialog).findByText("Settings saved");
    fireEvent.change(within(claude).getByRole("combobox", { name: "Permission mode" }), {
      target: { value: "plan" },
    });
    await waitFor(() =>
      expect(api.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({
          backends: expect.objectContaining({
            claude: { executable: "", model: "claude-test-model", permissionMode: "plan" },
          }),
        }),
      ),
    );
    fireEvent.change(within(claude).getByRole("combobox", { name: "Model" }), {
      target: { value: "" },
    });
    await waitFor(() =>
      expect(api.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({
          backends: expect.objectContaining({
            claude: { executable: "", model: "", permissionMode: "plan" },
          }),
        }),
      ),
    );
    fireEvent.change(within(claude).getByRole("combobox", { name: "Permission mode" }), {
      target: { value: "" },
    });
    await waitFor(() =>
      expect(api.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({
          backends: expect.objectContaining({
            claude: { executable: "", model: "", permissionMode: "" },
          }),
        }),
      ),
    );
    const pi = within(dialog).getByRole("region", { name: "Pi" });
    expect(
      within(within(pi).getByRole("combobox", { name: "Permission mode" })).getAllByRole("option"),
    ).toHaveLength(1);
  });

  it("translates native permission labels with the UI language without changing their values", async () => {
    const { api } = mockApi(fixture());
    vi.mocked(api.backendOptions).mockImplementation(async (backend) => ({
      models: [],
      permissionModes: (backend === "claude"
        ? ["manual", "auto", "acceptEdits", "bypassPermissions", "dontAsk", "plan"]
        : backend === "codex"
          ? [":read-only", ":workspace", ":danger-full-access"]
          : []
      ).map((id) => ({ id, label: id, description: "Raw CLI description" })),
      defaultModel: "",
      defaultPermission:
        backend === "claude" ? "default" : backend === "codex" ? "danger-full-access · never" : "",
    }));
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    fireEvent.click(within(dialog).getByRole("tab", { name: "Agent CLI" }));
    await within(dialog).findByRole("option", { name: "Bypass permissions" });
    expect(
      within(dialog).getByRole("option", { name: "Default (Full access · Never ask)" }),
    ).toBeTruthy();
    expect(within(dialog).getByRole("option", { name: "Read only" }).getAttribute("value")).toBe(
      ":read-only",
    );
    expect(within(dialog).queryByText("Raw CLI description")).toBeNull();
    fireEvent.click(within(dialog).getByRole("tab", { name: "General" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "简体中文" }));
    await waitFor(() => expect(document.documentElement.lang).toBe("zh-CN"));
    fireEvent.click(within(dialog).getByRole("tab", { name: "Agent CLI" }));
    expect(within(dialog).getByRole("option", { name: "标准审批" }).getAttribute("value")).toBe(
      "manual",
    );
    expect(within(dialog).getByRole("option", { name: "只读" }).getAttribute("value")).toBe(
      ":read-only",
    );
    expect(
      within(dialog).getByRole("option", { name: "默认 (完全访问 · 不请求审批)" }),
    ).toBeTruthy();
  });

  it("preserves path drafts across tabs and reports a failed save", async () => {
    const { api } = mockApi(fixture());
    vi.mocked(api.saveSettings).mockRejectedValueOnce(new Error("Could not save preferences"));
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    fireEvent.keyDown(within(dialog).getByRole("tab", { name: "General" }), { key: "ArrowDown" });
    expect(document.activeElement).toBe(within(dialog).getByRole("tab", { name: "Agent CLI" }));
    const codex = within(dialog).getByRole("region", { name: "Codex" });
    fireEvent.change(within(codex).getByRole("textbox", { name: "Executable path" }), {
      target: { value: "D:\\tools\\codex.cmd" },
    });
    fireEvent.click(within(dialog).getByRole("tab", { name: "General" }));
    fireEvent.click(within(dialog).getByRole("tab", { name: "Agent CLI" }));
    expect(
      (within(codex).getByRole("textbox", { name: "Executable path" }) as HTMLInputElement).value,
    ).toBe("D:\\tools\\codex.cmd");
    fireEvent.click(within(codex).getByRole("button", { name: "Save and detect" }));
    await within(dialog).findByText("Could not save preferences");
    fireEvent.click(within(codex).getByRole("button", { name: "Save and detect" }));
    await within(dialog).findByText("Settings saved");
    expect(api.saveSettings).toHaveBeenLastCalledWith(
      expect.objectContaining({
        backends: expect.objectContaining({
          codex: expect.objectContaining({ executable: "D:\\tools\\codex.cmd" }),
        }),
      }),
    );
  });

  it("offers defaults and a retry when a native catalog cannot be read", async () => {
    const { api } = mockApi(fixture());
    vi.mocked(api.backendOptions)
      .mockRejectedValueOnce(new Error("Catalog unavailable"))
      .mockRejectedValueOnce(new Error("Catalog unavailable"));
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "New conversation" }));
    const dialog = screen.getByRole("dialog", { name: "New conversation" });
    await within(dialog).findByText(/Catalog unavailable/);
    const model = within(dialog).getByRole("combobox", { name: "Model" });
    expect(within(model).getAllByRole("option")).toHaveLength(1);
    expect((model as HTMLSelectElement).value).toBe("");
    fireEvent.click(within(dialog).getByRole("button", { name: "Retry" }));
    await within(dialog).findByRole("option", { name: "Test model" });
  });

  it("blocks an unavailable saved model and refreshes choices when the project changes", async () => {
    const initial = fixture();
    initial.settings.backends.claude.model = "removed-model";
    initial.projects.push({ id: "other", name: "Other", path: "D:\\other", createdAt });
    const { api } = mockApi(initial);
    vi.mocked(api.backendOptions).mockImplementation(async (_backend, projectId) => ({
      models: [{ id: projectId!, label: `Model for ${projectId}` }],
      permissionModes: [],
      defaultModel: "",
      defaultPermission: "",
    }));
    render(<WorkbenchApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "New conversation" }));
    const dialog = screen.getByRole("dialog", { name: "New conversation" });
    await within(dialog).findByRole("option", { name: "Model for project" });
    expect(
      within(dialog).getByRole("button", { name: "Create conversation" }).hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Project" }), {
      target: { value: "other" },
    });
    await within(dialog).findByRole("option", { name: "Model for other" });
    expect(within(dialog).queryByRole("option", { name: "Model for project" })).toBeNull();
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Model" }), {
      target: { value: "" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create conversation" }));
    await waitFor(() =>
      expect(api.createSession).toHaveBeenCalledWith({
        projectId: "other",
        backend: "claude",
        model: "",
        permissionMode: "",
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
    fireEvent.click(within(dialog).getByRole("tab", { name: "Agent CLI" }));
    const claude = within(dialog).getByRole("region", { name: "Claude Code" });
    const codex = within(dialog).getByRole("region", { name: "Codex" });
    await within(claude).findByRole("option", { name: "Test model" });
    fireEvent.change(within(claude).getByRole("combobox", { name: "Model" }), {
      target: { value: "claude-test-model" },
    });
    await within(dialog).findByText("Settings saved");
    const first = vi.mocked(api.saveSettings).mock.calls[0]![0];
    fireEvent.change(within(codex).getByRole("combobox", { name: "Model" }), {
      target: { value: "codex-test-model" },
    });
    await within(dialog).findByText("Settings saved");
    act(() => publish({ ...initial, settings: first, revision: 2 }));
    fireEvent.change(within(claude).getByRole("combobox", { name: "Permission mode" }), {
      target: { value: "plan" },
    });
    await waitFor(() =>
      expect(api.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({
          backends: expect.objectContaining({
            claude: { executable: "", model: "claude-test-model", permissionMode: "plan" },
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
    const input = await screen.findByRole("textbox", { name: /Describe a task/ });
    fireEvent.change(input, { target: { value: "Cannot send" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(api.send).not.toHaveBeenCalled();
  });
});
