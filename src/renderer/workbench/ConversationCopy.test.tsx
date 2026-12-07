import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkbenchApi, WorkbenchSession, WorkbenchSnapshot } from "@/shared/workbench";
import { Conversation } from "./Conversation";
import { strings } from "./strings";

const text = strings("zh-CN");

async function fixture(overrides: Partial<WorkbenchSession> = {}) {
  const session: WorkbenchSession = {
    id: "session",
    projectId: "project",
    backend: "pi",
    title: "Project review",
    titleSource: "prompt",
    status: "idle",
    model: "",
    permissionMode: "",
    createdAt: 1,
    updatedAt: 1,
    messages: [{ id: "user", role: "user", text: "请检查这段实现", createdAt: 1 }],
    ...overrides,
  };
  const snapshot: WorkbenchSnapshot = {
    revision: 1,
    projects: [{ id: "project", name: "Example", path: "D:\\example", createdAt: 1 }],
    sessions: [session],
    tasks: [],
    teams: [],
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
  const view = render(
    <Conversation
      session={session}
      snapshot={snapshot}
      api={api}
      text={text}
      onSelect={vi.fn()}
      reportError={vi.fn()}
      onDraftChange={vi.fn()}
    />,
  );
  await act(async () => {});
  return view;
}

afterEach(cleanup);

describe("user message copy", () => {
  it("keeps the copy control inside the message box so hover can reveal it", async () => {
    const { container } = await fixture();
    const copy = container.querySelector("[data-user-copy]");
    expect(copy).not.toBeNull();
    // The scroller item clips its paint area, so copy controls positioned
    // outside the message box are never visible when hovered.
    expect(copy?.closest("[data-slot=message-content]")).not.toBeNull();
    expect(copy?.className).toContain("group-hover/message:opacity-100");
    expect(screen.getByRole("button", { name: text.copy })).toBeTruthy();
  });
});
