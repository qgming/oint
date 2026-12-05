import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MotionProvider } from "@/renderer/lib/motion";
import type { WorkbenchProject, WorkbenchSession } from "@/shared/workbench";
import { emptyProjectSessions, indexProjectSessions, ProjectFolder } from "./ProjectFolder";
import { strings } from "./strings";

const text = strings("en-US");
const project: WorkbenchProject = {
  id: "project",
  name: "Example",
  path: "D:\\work\\example",
  createdAt: 1,
};

function session(id: string, overrides: Partial<WorkbenchSession> = {}): WorkbenchSession {
  return {
    id,
    projectId: project.id,
    backend: "claude",
    title: id,
    createdAt: 1,
    updatedAt: 1,
    status: "idle",
    model: "",
    permissionMode: "default",
    messages: [],
    ...overrides,
  };
}

function folder(sessions: WorkbenchSession[], query = "", menu: string | null = null) {
  const actions = {
    onToggle: vi.fn(),
    onSelect: vi.fn(),
    onMenuChange: vi.fn(),
    onNewSession: vi.fn(),
    onRename: vi.fn(),
    onDelete: vi.fn(),
    onOpenFolder: vi.fn(),
    onRemove: vi.fn(),
  };
  const view = render(
    <MotionProvider>
      <ProjectFolder
        project={project}
        sessions={indexProjectSessions(sessions, query).get(project.id) ?? emptyProjectSessions}
        current
        collapsed={false}
        searching={Boolean(query)}
        selectedId={null}
        menu={menu}
        text={text}
        language="en-US"
        {...actions}
      />
    </MotionProvider>,
  );
  const visibleSessions = () =>
    [...view.container.querySelectorAll<HTMLButtonElement>("[data-session-id]")].map(
      (button) => button.querySelector("span:last-child")?.textContent,
    );
  return { ...view, ...actions, visibleSessions };
}

afterEach(() => cleanup());

describe("project folder sessions", () => {
  it("orders recent parent sessions first and keeps each parent's children in creation order", () => {
    const { visibleSessions } = folder([
      session("Older task", { updatedAt: 10 }),
      session("Later child", { parentSessionId: "Recent task", createdAt: 5, updatedAt: 100 }),
      session("Recent task", { updatedAt: 20 }),
      session("Earlier child", { parentSessionId: "Recent task", createdAt: 2, updatedAt: 200 }),
      session("Other project", { projectId: "other", updatedAt: 300 }),
      session("Older task child", { parentSessionId: "Older task", updatedAt: 400 }),
    ]);
    expect(visibleSessions()).toEqual([
      "Recent task",
      "Earlier child",
      "Later child",
      "Older task",
      "Older task child",
    ]);
  });

  it("keeps matching children selectable when their parent does not match or no longer exists", () => {
    const { visibleSessions, onSelect } = folder(
      [
        session("Unmatched parent", { updatedAt: 30 }),
        session("Review child", { parentSessionId: "Unmatched parent", updatedAt: 20 }),
        session("Review orphan", { parentSessionId: "deleted", updatedAt: 10 }),
      ],
      "review",
    );
    expect(visibleSessions()).toEqual(["Review child", "Review orphan"]);
    fireEvent.click(screen.getByRole("button", { name: "Review child" }));
    expect(onSelect).toHaveBeenCalledWith("Review child");
    fireEvent.click(screen.getByRole("button", { name: "Review orphan" }));
    expect(onSelect).toHaveBeenLastCalledWith("Review orphan");
  });

  it("disables project removal when a running session is hidden by search", async () => {
    const { visibleSessions, onRemove } = folder(
      [session("Visible result"), session("Hidden running task", { status: "running" })],
      "visible",
      `project:${project.id}`,
    );
    expect(visibleSessions()).toEqual(["Visible result"]);
    const remove = await screen.findByRole("menuitem", { name: text.removeProject });
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    expect(remove.getAttribute("title")).toBe(text.stopBeforeRemove);
    fireEvent.click(remove);
    expect(onRemove).not.toHaveBeenCalled();
  });
});
