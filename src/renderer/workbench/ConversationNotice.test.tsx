import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkbenchApi, WorkbenchSession, WorkbenchSnapshot } from "@/shared/workbench";
import { Conversation } from "./Conversation";
import { strings } from "./strings";

const text = strings("zh-CN");
const recoveryError = "上次执行已中断。请确认项目状态后发送消息继续；不会自动重跑。";

async function fixture(overrides: Partial<WorkbenchSession> = {}) {
  const session: WorkbenchSession = {
    id: "session",
    projectId: "project",
    backend: "pi",
    title: "Project review",
    status: "interrupted",
    model: "",
    permissionMode: "",
    createdAt: 1,
    updatedAt: 1,
    messages: [],
    ...overrides,
  };
  const snapshot: WorkbenchSnapshot = {
    revision: 1,
    projects: [{ id: "project", name: "Example", path: "D:\\example", createdAt: 1 }],
    sessions: [session],
    tasks: [],
    approvals: [],
    backends: [
      {
        id: "pi",
        label: "Pi",
        available: true,
        path: "C:\\cli\\pi.cmd",
        version: "1.0",
        capabilities: { images: true, resume: true, delegation: true },
      },
    ],
    settings: {
      language: "zh-CN",
      theme: "light",
      backends: {
        claude: { executable: "", model: "", permissionMode: "" },
        codex: { executable: "", model: "", permissionMode: "" },
        pi: { executable: "", model: "", permissionMode: "" },
        antigravity: { executable: "", model: "", permissionMode: "" },
        opencode: { executable: "", model: "", permissionMode: "" },
      },
    },
  };
  const api = {
    backendOptions: vi.fn(async () => ({
      models: [],
      permissionModes: [],
      defaultModel: "",
      defaultPermission: "",
    })),
  } as unknown as WorkbenchApi;
  const callbacks = { onSelect: vi.fn(), reportError: vi.fn(), onDraftChange: vi.fn() };
  const content = (current: WorkbenchSession) => (
    <Conversation
      session={current}
      snapshot={{ ...snapshot, sessions: [current] }}
      api={api}
      text={text}
      {...callbacks}
    />
  );
  const view = render(content(session));
  await act(async () => {});
  return {
    ...view,
    update: (next: Partial<WorkbenchSession>) => view.rerender(content({ ...session, ...next })),
  };
}

afterEach(cleanup);

describe("conversation notices", () => {
  it("shows the detailed recovery notice once instead of also showing the generic interruption notice", async () => {
    const { container } = await fixture({ error: recoveryError });
    expect(screen.getAllByText(recoveryError)).toHaveLength(1);
    expect(screen.getByRole("alert").textContent).toBe(recoveryError);
    expect(screen.queryByText(text.taskInterrupted)).toBeNull();
    expect(container.querySelectorAll(".wb-inline-notice, .wb-session-error")).toHaveLength(1);
  });

  it("shows the localized fallback when an interrupted session has no detailed error", async () => {
    const { container } = await fixture();
    expect(screen.getAllByText(text.taskInterrupted)).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(container.querySelectorAll(".wb-inline-notice, .wb-session-error")).toHaveLength(1);
  });

  it("preserves a concrete shutdown error on an interrupted session", async () => {
    const error = "后端停止尚未确认：进程未退出。此目录暂不启动新任务。";
    await fixture({ error });
    expect(screen.getByRole("alert").textContent).toBe(error);
    expect(screen.queryByText(text.taskInterrupted)).toBeNull();
  });

  it("continues to display ordinary session errors", async () => {
    const error = "CLI authentication expired";
    await fixture({ status: "error", error });
    expect(screen.getByRole("alert").textContent).toBe(error);
    expect(screen.queryByText(text.taskInterrupted)).toBeNull();
  });

  it.each(["idle", "running"] as const)(
    "removes the fallback when an interrupted session becomes %s",
    async (status) => {
      const { update } = await fixture();
      expect(screen.getByText(text.taskInterrupted)).toBeTruthy();
      update({ status });
      expect(screen.queryByText(text.taskInterrupted)).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it("retains historical system messages when the current session error clears", async () => {
    const history = "执行已取消。已经写入的文件不会自动回滚。";
    const { update } = await fixture({
      error: recoveryError,
      messages: [{ id: "history", role: "system", text: history, createdAt: 1 }],
    });
    expect(screen.getByText(history)).toBeTruthy();
    update({ status: "idle", error: undefined });
    expect(screen.getByText(history)).toBeTruthy();
    expect(screen.queryByText(recoveryError)).toBeNull();
    expect(screen.queryByText(text.taskInterrupted)).toBeNull();
  });
});
