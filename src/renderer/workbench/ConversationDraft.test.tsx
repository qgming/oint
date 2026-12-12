import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useCallback, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type Attachment,
  BACKEND_IDS,
  BACKEND_LABELS,
  emptyUsageReport,
  type WorkbenchApi,
  type WorkbenchSession,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import { Conversation, type ConversationDraft } from "./Conversation";
import { strings } from "./strings";

const createdAt = 1_730_000_000_000;
const imageSource =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlWQAAAAASUVORK5CYII=";
const attachment: Attachment = {
  id: "draft-image",
  name: "retained.png",
  path: "D:\\attachments\\retained.png",
  mimeType: "image/png",
  size: 68,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function session(id: string, backend: WorkbenchSession["backend"]): WorkbenchSession {
  return {
    id,
    projectId: "project",
    backend,
    title: `Conversation ${id}`,
    titleSource: "prompt",
    createdAt,
    updatedAt: createdAt,
    status: "idle",
    model: "",
    permissionMode: "",
    messages: [],
  };
}

function fixture() {
  const sessions = [session("A", "claude"), session("B", "pi")];
  const snapshot: WorkbenchSnapshot = {
    revision: 1,
    projects: [{ id: "project", name: "Example", path: "D:\\example", createdAt }],
    sessions,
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
  };
  const api: WorkbenchApi = {
    backgroundTasks: vi.fn(async () => []),
    updateState: vi.fn(async () => ({
      status: "idle" as const,
      currentVersion: "0.1.0",
    })),
    subscribeUpdates: vi.fn(() => () => {}),
    checkForUpdates: vi.fn(async () => ({
      status: "idle" as const,
      currentVersion: "0.1.0",
    })),
    downloadUpdate: vi.fn(async () => ({
      status: "idle" as const,
      currentVersion: "0.1.0",
    })),
    installUpdate: vi.fn(async () => {}),
    teamDetail: vi.fn(async () => ({ tasks: [], messages: [] })),
    teamAction: vi.fn(async () => ({ teamId: "team", text: "" })),
    createTerminal: vi.fn(async () => ({ id: "terminal", pid: 1, cwd: "" })),
    writeTerminal: vi.fn(),
    resizeTerminal: vi.fn(),
    closeTerminal: vi.fn(async () => {}),
    readyTerminal: vi.fn(),
    subscribeTerminal: vi.fn(() => () => {}),
    listProjectFiles: vi.fn(async () => ({ entries: [], truncated: false })),
    readProjectFile: vi.fn(async (_projectId, path) => ({
      path,
      size: 0,
      kind: "text" as const,
      content: "",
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
    snapshot: vi.fn(async () => snapshot),
    usageStats: vi.fn(async () => emptyUsageReport()),
    subscribe: vi.fn(() => () => {}),
    detectBackends: vi.fn(async () => snapshot.backends),
    backendCommands: vi.fn(async () => ({ commands: [] })),
    subscribeBackendCommands: vi.fn(() => () => {}),
    backendOptions: vi.fn(async () => ({
      models: [],
      permissionModes: [],
      defaultModel: "",
      defaultPermission: "",
    })),
    saveSettings: vi.fn(async () => {}),
    pickProject: vi.fn(async () => null),
    pickProjectDirectory: vi.fn(async () => null),
    pickProjectIcon: vi.fn(async () => null),
    addProject: vi.fn(async () => snapshot.projects[0]!),
    updateProject: vi.fn(async () => snapshot.projects[0]!),
    removeProject: vi.fn(async () => {}),
    createSession: vi.fn(async () => sessions[0]!),
    renameSession: vi.fn(async () => {}),
    configureSession: vi.fn(async () => sessions[0]!),
    archiveSession: vi.fn(async () => {}),
    restoreSession: vi.fn(async () => {}),
    deleteSession: vi.fn(async () => {}),
    send: vi.fn(async () => {}),
    sendQueuedMessage: vi.fn(async () => {}),
    removeQueuedMessage: vi.fn(async () => undefined),
    stop: vi.fn(async () => {}),
    respondApproval: vi.fn(async () => {}),
    pickAttachments: vi.fn(async () => []),
    importAttachments: vi.fn(async () => []),
    importAttachmentData: vi.fn(async () => attachment),
    attachmentPreview: vi.fn(async () => imageSource),
    toolImagePreview: vi.fn(async () => imageSource),
    filePath: vi.fn(() => ""),
    openPath: vi.fn(async () => {}),
    workspaceOpeners: vi.fn(async () => [{ id: "explorer" as const, label: "File Explorer" }]),
    openWorkspace: vi.fn(async () => {}),
    window: vi.fn(async () => {}),
  };
  return { snapshot, api };
}

function DraftFixture({
  snapshot,
  api,
  reportError,
  saved,
}: {
  snapshot: WorkbenchSnapshot;
  api: WorkbenchApi;
  reportError: (error: unknown) => void;
  saved: (sessionId: string, draft: ConversationDraft) => void;
}) {
  const [selected, setSelected] = useState("A");
  const [drafts, setDrafts] = useState<Record<string, ConversationDraft>>({
    A: { text: "Send the restored image", attachments: [attachment] },
    B: { text: "Other CLI draft", attachments: [] },
  });
  const onDraftChange = useCallback(
    (sessionId: string, draft: ConversationDraft) => {
      saved(sessionId, draft);
      setDrafts((previous) => ({ ...previous, [sessionId]: draft }));
    },
    [saved],
  );
  const current = snapshot.sessions.find((item) => item.id === selected)!;
  return (
    <>
      <button type="button" onClick={() => setSelected("A")}>
        Switch to A
      </button>
      <button type="button" onClick={() => setSelected("B")}>
        Switch to B
      </button>
      <Conversation
        key={current.id}
        session={current}
        snapshot={snapshot}
        text={strings("en-US")}
        api={api}
        onSelect={setSelected}
        reportError={reportError}
        initialDraft={drafts[current.id]}
        onDraftChange={onDraftChange}
      />
    </>
  );
}

function draftInput() {
  return screen.getByRole("textbox") as HTMLTextAreaElement;
}

function draftAttachment() {
  const title = screen.getByText(attachment.name);
  const root = title.closest<HTMLElement>('[data-slot="attachment"]');
  if (!root) throw new Error("The restored native attachment is missing");
  return root;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("conversation composer primary action", () => {
  const text = strings("en-US");

  it.each(["running", "queued", "waiting-child", "waiting-approval"] as const)(
    "switches one button between stop and send while %s without losing focus or submitting an empty draft",
    async (status) => {
      const { snapshot, api } = fixture();
      snapshot.sessions[0]!.status = status;
      const view = render(
        <Conversation
          session={snapshot.sessions[0]!}
          snapshot={snapshot}
          text={text}
          api={api}
          onSelect={vi.fn()}
          reportError={vi.fn()}
          onDraftChange={vi.fn()}
        />,
      );
      await act(async () => {});
      const action = screen.getByRole("button", { name: text.stop });
      expect(action.getAttribute("type")).toBe("button");
      expect(screen.queryByRole("button", { name: text.queueMessage })).toBeNull();
      expect(
        view.container.querySelectorAll('[data-slot="input-group"] button[type="submit"]'),
      ).toHaveLength(0);
      fireEvent.keyDown(draftInput(), { key: "Enter", code: "Enter" });
      expect(api.send).not.toHaveBeenCalled();
      expect(api.stop).not.toHaveBeenCalled();

      action.focus();
      fireEvent.change(draftInput(), { target: { value: "Next instruction" } });
      expect(screen.getByRole("button", { name: text.queueMessage })).toBe(action);
      expect(document.activeElement).toBe(action);
      expect(action.getAttribute("type")).toBe("submit");
      expect(screen.queryByRole("button", { name: text.stop })).toBeNull();
      expect(action.hasAttribute("disabled")).toBe(false);
      fireEvent.change(draftInput(), { target: { value: "   " } });
      expect(screen.getByRole("button", { name: text.stop })).toBe(action);
      fireEvent.click(action);
      await waitFor(() => expect(api.stop).toHaveBeenCalledExactlyOnceWith("A"));
      expect(api.send).not.toHaveBeenCalled();
    },
  );

  it.each(["text", "attachment"] as const)(
    "queues a %s draft from the single action and switches back to stop after sending",
    async (content) => {
      const { snapshot, api } = fixture();
      snapshot.sessions[0]!.status = "running";
      const submitted = deferred<void>();
      vi.mocked(api.send).mockReturnValueOnce(submitted.promise);
      render(
        <Conversation
          session={snapshot.sessions[0]!}
          snapshot={snapshot}
          text={text}
          api={api}
          onSelect={vi.fn()}
          reportError={vi.fn()}
          onDraftChange={vi.fn()}
          initialDraft={
            content === "attachment"
              ? { text: "", attachments: [attachment] }
              : { text: "Next instruction", attachments: [] }
          }
        />,
      );
      await act(async () => {});
      const action = screen.getByRole("button", { name: text.queueMessage });
      expect(screen.queryByRole("button", { name: text.stop })).toBeNull();
      fireEvent.click(action);
      expect(api.send).toHaveBeenCalledExactlyOnceWith({
        sessionId: "A",
        text: content === "text" ? "Next instruction" : "",
        attachments: content === "attachment" ? [attachment] : [],
        mode: "queue",
      });
      expect(screen.getByRole("button", { name: text.queueMessage })).toBe(action);
      expect(action.hasAttribute("disabled")).toBe(true);
      expect(screen.queryByRole("button", { name: text.stop })).toBeNull();
      await act(async () => submitted.resolve());
      expect(screen.getByRole("button", { name: text.stop })).toBe(action);
      expect(action.hasAttribute("disabled")).toBe(false);
      expect(screen.queryByRole("button", { name: text.queueMessage })).toBeNull();
      expect(api.stop).not.toHaveBeenCalled();
    },
  );

  it("restores the send action and draft after a failed queued send", async () => {
    const { snapshot, api } = fixture();
    snapshot.sessions[0]!.status = "running";
    const reportError = vi.fn();
    vi.mocked(api.send).mockRejectedValueOnce(new Error("Queue failed"));
    render(
      <Conversation
        session={snapshot.sessions[0]!}
        snapshot={snapshot}
        text={text}
        api={api}
        onSelect={vi.fn()}
        reportError={reportError}
        onDraftChange={vi.fn()}
        initialDraft={{ text: "Keep my instruction", attachments: [] }}
      />,
    );
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: text.queueMessage }));
    await waitFor(() => expect(reportError).toHaveBeenCalled());
    expect(draftInput().value).toBe("Keep my instruction");
    expect(screen.queryByRole("button", { name: text.stop })).toBeNull();
    expect(screen.getByRole("button", { name: text.queueMessage }).hasAttribute("disabled")).toBe(
      false,
    );
  });

  it.each([false, true])(
    "disables the single action while stopping (draft: %s)",
    async (withDraft) => {
      const { snapshot, api } = fixture();
      snapshot.sessions[0]!.status = "stopping";
      render(
        <Conversation
          session={snapshot.sessions[0]!}
          snapshot={snapshot}
          text={text}
          api={api}
          onSelect={vi.fn()}
          reportError={vi.fn()}
          onDraftChange={vi.fn()}
          initialDraft={{ text: withDraft ? "Wait for stop" : "", attachments: [] }}
        />,
      );
      await act(async () => {});
      const action = screen.getByRole("button", {
        name: withDraft ? text.queueMessage : text.stop,
      });
      expect(action.hasAttribute("disabled")).toBe(true);
      expect(
        screen.queryByRole("button", { name: withDraft ? text.stop : text.queueMessage }),
      ).toBeNull();
      fireEvent.click(action);
      expect(api.send).not.toHaveBeenCalled();
      expect(api.stop).not.toHaveBeenCalled();
    },
  );
});

describe("conversation draft attachment restoration", () => {
  it("copies the original user message from a control inside its visible message box", async () => {
    const { snapshot, api } = fixture();
    const content = "  原始请求\nKeep whitespace and `quotes`.\n";
    snapshot.sessions[0]!.messages = [{ id: "user", role: "user", text: content, createdAt }];
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    try {
      const { container } = render(
        <Conversation
          session={snapshot.sessions[0]!}
          snapshot={snapshot}
          text={strings("en-US")}
          api={api}
          onSelect={vi.fn()}
          reportError={vi.fn()}
          onDraftChange={vi.fn()}
        />,
      );
      await act(async () => {});
      const copy = screen.getByRole("button", { name: strings("en-US").copy });
      expect(
        container
          .querySelector("[data-user-copy]")
          ?.closest("[data-slot=message-content]")
          ?.contains(copy),
      ).toBe(true);
      fireEvent.click(copy);
      await waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith(content));
    } finally {
      if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("keeps a selected native skill and exact path in the draft and send request", async () => {
    const { snapshot, api } = fixture();
    snapshot.sessions[0]!.backend = "codex";
    vi.mocked(api.backendCommands).mockResolvedValue({
      commands: [
        {
          name: "test",
          invocation: "$test",
          description: "Native skill",
          kind: "skill",
          path: "D:/project/SKILL.md",
          scope: "project",
        },
      ],
    });
    render(
      <Conversation
        session={snapshot.sessions[0]!}
        snapshot={snapshot}
        text={strings("en-US")}
        api={api}
        onSelect={vi.fn()}
        reportError={vi.fn()}
        onDraftChange={vi.fn()}
      />,
    );
    const input = draftInput();
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "$test" } });
    const option = await screen.findByRole("option", { name: /Native skill/ });
    fireEvent.mouseDown(option);
    fireEvent.click(option);
    expect(input.value).toBe("$test ");
    expect(api.send).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "$test verify all" } });
    fireEvent.click(screen.getByRole("button", { name: strings("en-US").send }));
    await waitFor(() =>
      expect(api.send).toHaveBeenCalledExactlyOnceWith({
        sessionId: "A",
        text: "$test verify all",
        attachments: [],
        command: { backend: "codex", invocation: "$test", path: "D:/project/SKILL.md" },
      }),
    );
  });
  it("keeps native image identity through A → B → A while previews are pending, with no duplicate restore", async () => {
    const { snapshot, api } = fixture();
    const firstPreview = deferred<string>();
    const reopenedPreview = deferred<string>();
    vi.mocked(api.attachmentPreview)
      .mockImplementationOnce(() => firstPreview.promise)
      .mockImplementationOnce(() => reopenedPreview.promise);
    const saved = vi.fn();
    const reportError = vi.fn();
    render(<DraftFixture snapshot={snapshot} api={api} reportError={reportError} saved={saved} />);
    await waitFor(() => expect(api.attachmentPreview).toHaveBeenCalledTimes(1));
    expect(api.attachmentPreview).toHaveBeenLastCalledWith(attachment.path, true);
    expect(draftInput().value).toBe("Send the restored image");
    expect(draftAttachment().querySelector("img")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Switch to B" }));
    expect(draftInput().value).toBe("Other CLI draft");
    fireEvent.click(screen.getByRole("button", { name: "Switch to A" }));
    await waitFor(() => expect(api.attachmentPreview).toHaveBeenCalledTimes(2));
    expect(draftInput().value).toBe("Send the restored image");

    // A thumbnail from the disposed conversation cannot change the reopened native draft.
    await act(async () => firstPreview.resolve(imageSource));
    expect(draftAttachment().querySelector("img")).toBeNull();
    await act(async () => reopenedPreview.resolve(imageSource));
    await waitFor(() =>
      expect(draftAttachment().querySelector("img")?.getAttribute("src")).toBe(imageSource),
    );
    expect(screen.getAllByText(attachment.name)).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Switch to B" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch to A" }));
    await waitFor(() =>
      expect(draftAttachment().querySelector("img")?.getAttribute("src")).toBe(imageSource),
    );
    expect(screen.getAllByText(attachment.name)).toHaveLength(1);
    for (const [sessionId, draft] of saved.mock.calls as [string, ConversationDraft][]) {
      if (sessionId === "A") expect(draft.attachments).toEqual([attachment]);
    }
    fireEvent.click(screen.getByRole("button", { name: strings("en-US").send }));
    await waitFor(() =>
      expect(api.send).toHaveBeenCalledExactlyOnceWith({
        sessionId: "A",
        text: "Send the restored image",
        attachments: [attachment],
      }),
    );
    expect(api.importAttachments).not.toHaveBeenCalled();
    expect(api.importAttachmentData).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
  });

  it.each(["resolved", "rejected"] as const)(
    "sends the complete native attachment while its preview is pending and ignores a later %s preview",
    async (outcome) => {
      const { snapshot, api } = fixture();
      const preview = deferred<string>();
      vi.mocked(api.attachmentPreview).mockImplementation(() => preview.promise);
      const reportError = vi.fn();
      render(
        <DraftFixture snapshot={snapshot} api={api} reportError={reportError} saved={vi.fn()} />,
      );
      await waitFor(() => expect(api.attachmentPreview).toHaveBeenCalledTimes(1));
      const send = screen.getByRole("button", { name: strings("en-US").send });
      await waitFor(() => expect(send.hasAttribute("disabled")).toBe(false));
      fireEvent.click(send);
      await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1));
      expect(api.send).toHaveBeenCalledWith({
        sessionId: "A",
        text: "Send the restored image",
        attachments: [attachment],
      });
      await waitFor(() => expect(screen.queryByText(attachment.name)).toBeNull());
      expect(draftInput().value).toBe("");
      await act(async () => {
        if (outcome === "resolved") preview.resolve(imageSource);
        else preview.reject(new Error("Preview unavailable"));
      });
      expect(screen.queryByText(attachment.name)).toBeNull();
      expect(draftInput().value).toBe("");
      expect(api.send).toHaveBeenCalledTimes(1);
      expect(reportError).not.toHaveBeenCalled();
    },
  );

  it("shows a real loading state until a requested preview fails and keeps the native draft sendable", async () => {
    const { snapshot, api } = fixture();
    const preview = deferred<string>();
    vi.mocked(api.attachmentPreview).mockImplementation(() => preview.promise);
    const reportError = vi.fn();
    render(
      <DraftFixture snapshot={snapshot} api={api} reportError={reportError} saved={vi.fn()} />,
    );
    const text = strings("en-US");
    const opener = screen.getByRole("button", {
      name: `${text.viewAttachment}: ${attachment.name}`,
    });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole("dialog", { name: attachment.name });
    expect(within(dialog).getByRole("status").textContent).toBe(text.loadingPreview);
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(within(dialog).queryByRole("img")).toBeNull();

    await act(async () => preview.reject(new Error("Native thumbnail unavailable")));
    await waitFor(() =>
      expect(within(dialog).getByRole("alert").textContent).toBe(text.attachmentFailed),
    );
    expect(within(dialog).queryByRole("status")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: text.close }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
    expect(draftAttachment().getAttribute("data-attachment-id")).toBe(attachment.id);
    expect(draftInput().value).toBe("Send the restored image");
    fireEvent.click(screen.getByRole("button", { name: text.send }));
    await waitFor(() =>
      expect(api.send).toHaveBeenCalledExactlyOnceWith({
        sessionId: "A",
        text: "Send the restored image",
        attachments: [attachment],
      }),
    );
    expect(reportError).not.toHaveBeenCalled();
  });

  it("turns an actual image decode error into a preview failure without discarding the original attachment", async () => {
    const { snapshot, api } = fixture();
    const reportError = vi.fn();
    render(
      <DraftFixture snapshot={snapshot} api={api} reportError={reportError} saved={vi.fn()} />,
    );
    const text = strings("en-US");
    await waitFor(() => expect(draftAttachment().querySelector("img")).toBeTruthy());
    const opener = screen.getByRole("button", {
      name: `${text.viewAttachment}: ${attachment.name}`,
    });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole("dialog", { name: attachment.name });
    const image = within(dialog).getByRole("img", { name: attachment.name });
    expect(image.getAttribute("src")).toBe(imageSource);
    expect(api.attachmentPreview).toHaveBeenLastCalledWith(attachment.path);
    fireEvent.error(image);
    await waitFor(() =>
      expect(within(dialog).getByRole("alert").textContent).toBe(text.attachmentFailed),
    );
    expect(within(dialog).queryByRole("img")).toBeNull();
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
    expect(draftAttachment().getAttribute("data-attachment-id")).toBe(attachment.id);
    // Full-size decoding and the independently generated thumbnail have
    // separate lifetimes; a usable thumbnail remains on the sendable draft.
    expect(draftAttachment().querySelector("img")?.getAttribute("src")).toBe(imageSource);
    fireEvent.click(screen.getByRole("button", { name: text.send }));
    await waitFor(() =>
      expect(api.send).toHaveBeenCalledExactlyOnceWith({
        sessionId: "A",
        text: "Send the restored image",
        attachments: [attachment],
      }),
    );
    expect(reportError).not.toHaveBeenCalled();
  });
});
