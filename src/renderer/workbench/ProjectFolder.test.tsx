import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MotionProvider } from "@/renderer/lib/motion";
import type { WorkbenchProject, WorkbenchSession } from "@/shared/workbench";
import { ProjectFolder } from "./ProjectFolder";
import { emptyProjectSessions, indexProjectSessions } from "./sessionGroups";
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
    titleSource: "prompt",
    createdAt: 1,
    updatedAt: 1,
    status: "idle",
    model: "",
    permissionMode: "default",
    messages: [],
    ...overrides,
  };
}

function folder(
  sessions: WorkbenchSession[],
  query = "",
  menu: string | null = null,
  appearance = project,
  unread: ReadonlySet<string> = new Set(),
) {
  const actions = {
    onToggle: vi.fn(),
    onSelect: vi.fn(),
    onMenuChange: vi.fn(),
    onNewSession: vi.fn(),
    onRename: vi.fn(),
    onArchive: vi.fn(),
    onDelete: vi.fn(),
    onOpenFolder: vi.fn(),
    onEdit: vi.fn(),
    onRemove: vi.fn(),
  };
  const content = (collapsed: boolean) => (
    <MotionProvider>
      <ProjectFolder
        project={appearance}
        sessions={indexProjectSessions(sessions, query).get(project.id) ?? emptyProjectSessions}
        unread={unread}
        current
        collapsed={collapsed}
        searching={Boolean(query)}
        selectedId={null}
        menu={menu}
        text={text}
        language="en-US"
        {...actions}
      />
    </MotionProvider>
  );
  const view = render(content(false));
  const visibleSessions = () =>
    [...view.container.querySelectorAll<HTMLButtonElement>("[data-session-id]")].map(
      (button) => button.querySelector("span:last-child")?.textContent,
    );
  return {
    ...view,
    ...actions,
    visibleSessions,
    setCollapsed: (collapsed: boolean) => view.rerender(content(collapsed)),
  };
}

afterEach(() => cleanup());

describe("project folder sessions", () => {
  it("allows archiving a running conversation through its menu", async () => {
    const current = session("Running task", { status: "running" });
    const { onArchive } = folder([current], "", `session:${current.id}`);
    fireEvent.click(await screen.findByRole("menuitem", { name: text.archiveSession }));
    expect(onArchive).toHaveBeenCalledExactlyOnceWith(current);
  });

  it("shows the default folder's open and closed states while retaining the accessible toggle", () => {
    const { setCollapsed, onToggle } = folder([session("Task")]);
    const toggle = screen.getByRole("button", { name: project.name });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.querySelector(".lucide-folder-open")).not.toBeNull();
    expect(toggle.getAttribute("title")).toBe(project.path);

    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenLastCalledWith(project.id, false);
    setCollapsed(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.querySelector(".lucide-folder-open")).toBeNull();
    expect(toggle.querySelector(".lucide-folder")).not.toBeNull();

    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenLastCalledWith(project.id, true);
    setCollapsed(false);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.querySelector(".lucide-folder-open")).not.toBeNull();
  });

  it("retains a custom image and custom project name when the folder is toggled", () => {
    const icon = "data:image/png;base64,iVBORw0KGgo=";
    const custom = { ...project, name: "My workspace", icon };
    const { setCollapsed } = folder([session("Task")], "", null, custom);
    const toggle = screen.getByRole("button", { name: custom.name });
    const image = toggle.querySelector("img");
    expect(image?.getAttribute("src")).toBe(icon);
    expect(image?.getAttribute("alt")).toBe("");
    expect(toggle.querySelector("svg")).toBeNull();

    setCollapsed(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.querySelector("img")).toBe(image);
    expect(image?.getAttribute("src")).toBe(icon);
    setCollapsed(false);
    expect(toggle.querySelector("img")).toBe(image);
    expect(toggle.textContent).toBe(custom.name);
  });

  it("marks background completions on the session row and the project's actions trigger", () => {
    const { container } = folder(
      [session("Finished task", { updatedAt: 20 }), session("Viewed task", { updatedAt: 10 })],
      "",
      null,
      project,
      new Set(["Finished task"]),
    );
    const row = container.querySelector<HTMLElement>('[data-session-actions="Finished task"]');
    const trigger = row?.querySelector<HTMLElement>(".wb-session-actions-trigger");
    expect(trigger?.classList.contains("is-unread")).toBe(true);
    expect(trigger?.querySelector(".wb-session-unread-dot")).toBeTruthy();
    expect(trigger?.getAttribute("aria-description")).toBe(text.sessionUnread);

    const projectTrigger = container.querySelector<HTMLElement>(".wb-project-actions-trigger");
    expect(projectTrigger?.classList.contains("is-unread")).toBe(true);
    expect(projectTrigger?.querySelector(".wb-project-unread-dot")).toBeTruthy();
    expect(projectTrigger?.getAttribute("aria-description")).toBe(text.projectUnread);

    const viewed = container.querySelector<HTMLElement>('[data-session-actions="Viewed task"]');
    expect(viewed?.querySelector(".wb-session-unread-dot")).toBeNull();
  });

  it("orders recent main conversations first and hides team members and child sessions", () => {
    const { visibleSessions } = folder([
      session("Older task", { updatedAt: 10 }),
      session("Archived task", { updatedAt: 900, archivedAt: 1000 }),
      session("Later child", { parentSessionId: "Recent task", createdAt: 5, updatedAt: 100 }),
      session("Recent task", { teamId: "team", teamRole: "lead", updatedAt: 20 }),
      session("Team worker", { teamId: "team", teamRole: "teammate", updatedAt: 600 }),
      session("Previous worker", { teamLeadSessionId: "Recent task", updatedAt: 700 }),
      session("Earlier child", { parentSessionId: "Recent task", createdAt: 2, updatedAt: 200 }),
      session("Other project", { projectId: "other", updatedAt: 300 }),
      session("Older task child", { parentSessionId: "Older task", updatedAt: 400 }),
      session("Nested child", { parentSessionId: "Earlier child", updatedAt: 500 }),
    ]);
    expect(visibleSessions()).toEqual(["Recent task", "Older task"]);
  });

  it("searches only main conversations without promoting matching members, children or orphans", () => {
    const { visibleSessions, onSelect } = folder(
      [
        session("Unmatched parent", { teamId: "team", teamRole: "lead", updatedAt: 30 }),
        session("Review worker", { teamId: "team", teamRole: "teammate", updatedAt: 40 }),
        session("Review former worker", { teamLeadSessionId: "Unmatched parent", updatedAt: 50 }),
        session("Review child", { parentSessionId: "Unmatched parent", updatedAt: 20 }),
        session("Review orphan", { parentSessionId: "deleted", updatedAt: 10 }),
        session("Review task", { updatedAt: 5 }),
        session("Review archive", { updatedAt: 100, archivedAt: 200 }),
      ],
      "review",
    );
    expect(visibleSessions()).toEqual(["Review task"]);
    fireEvent.click(screen.getByRole("button", { name: "Review task" }));
    expect(onSelect).toHaveBeenCalledWith("Review task");
  });

  it.each<Partial<WorkbenchSession>>([
    { parentSessionId: "Visible result" },
    { teamId: "team", teamRole: "teammate" },
    { teamLeadSessionId: "Visible result" },
  ])("disables project removal when a running session is hidden: %j", async (relationship) => {
    const { visibleSessions, onRemove } = folder(
      [
        session("Visible result"),
        session("Hidden running task", { status: "running", ...relationship }),
      ],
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

  it("allows editing project appearance while a task is active", async () => {
    const { onEdit, onRemove } = folder(
      [session("Running task", { status: "running" })],
      "",
      `project:${project.id}`,
    );
    const remove = await screen.findByRole("menuitem", { name: text.removeProject });
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    const edit = screen.getByRole("menuitem", { name: text.editProject });
    expect(edit.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(edit);
    expect(onEdit).toHaveBeenCalledExactlyOnceWith(project);
    expect(onRemove).not.toHaveBeenCalled();
  });
});
