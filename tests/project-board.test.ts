import { expect, test } from "nsh/test";
import { themeTokens } from "../src/design/theme";
import { createProjectAndSession, openApp } from "./workbench";

type Fixture = Awaited<ReturnType<typeof openApp>>;

async function createTask({ app, model }: Fixture, projectId: string, title: string) {
  await app.press("id:project-board-new-task");
  await app.type("id:project-task-title", title);
  await app.press("id:project-task-dialog-confirm");
  const task = model.boards.get(projectId)!.tasks.find((item) => item.title === title)!;
  await app.waitFor("id:project-board-task-" + task.id);
  return task;
}

test("project board opens outside workspace tabs and keeps each project's tasks separate", async () => {
  const fixture = await openApp((model) => {
    model.overview.projects = [
      { id: "alpha", name: "Alpha", path: "C:/fixture/alpha", icon: "folder" },
      { id: "beta", name: "Beta", path: "C:/fixture/beta", icon: "folder" },
    ];
  });
  const { app, model } = fixture;
  expect(model.boards.size).toBe(0);
  expect(app.layout("id:navigation-project-board")!.y).toBeGreaterThan(app.layout("id:navigation-new-session")!.y);
  await app.press("id:navigation-project-board");
  await app.waitFor("id:project-board-picker");
  await app.press("id:project-board-pick-alpha");
  await app.waitFor("id:project-board-view-alpha");
  expect(app.viewStyle("id:project-board-page")?.backgroundColor).toBe(app.viewStyle("id:navigation-sidebar")?.backgroundColor);
  expect(app.viewStyle("id:project-board-surface")?.backgroundColor).toBe("#ffffffff");
  expect(model.boards.size).toBe(1);
  expect(model.boards.get("alpha")!.lanes.map((lane) => lane.kind)).toEqual([
    "backlog", "todo", "inProgress", "review", "blocked", "completed", "cancelled",
  ]);
  expect(app.shows("id:workspace-tab-strip")).toBe(false);
  expect(app.shows("id:project-board-panel")).toBe(false);
  const task = await createTask(fixture, "alpha", "Alpha only");
  expect(task.agent).toBe("pi");
  expect(task.statusId).toBe("backlog");
  expect(model.ownedSessions.size).toBe(0);

  await app.press("id:project-board-selector");
  await app.press("id:project-board-option-beta");
  await app.waitFor("id:project-board-view-beta");
  expect(app.shows("id:project-board-task-" + task.id)).toBe(false);
  expect(model.boards.get("beta")!.tasks).toEqual([]);
  await app.press("id:project-board-selector");
  await app.press("id:project-board-option-alpha");
  await app.waitFor("id:project-board-task-" + task.id);
  await app.press("id:navigation-new-session");
  await app.waitFor("id:message-input");
  await app.press("id:navigation-project-board");
  await app.waitFor("id:project-board-task-" + task.id);
});

test("project board sidebar menu uses independent cards instead of recoloring its panel", async () => {
  const { app } = await openApp();
  await createProjectAndSession(app);
  await app.press("id:navigation-project-board");
  await app.waitFor("id:project-board-view-project-1");
  await app.press("id:project-board-toggle-inspector");
  await app.waitFor("id:project-board-choose-chat");
  expect(app.viewStyle("id:project-board-panel")?.backgroundColor).toBe(themeTokens("light", "classic").sidebar + "ff");
  expect(app.viewStyle("id:right-panel-frame")?.cornerRadii).toBeFalsy();
  expect(app.viewStyle("id:right-panel-frame")?.borderWidths).toBeFalsy();
  expect(app.viewStyle("id:project-board-panel-surface")?.borderWidths).toEqual([1, 1, 1, 1]);
  expect(app.viewStyle("id:project-board-panel-surface")?.cornerRadii?.every((radius) => radius > 0)).toBe(true);
  const colors = themeTokens("light", "classic");
  for (const id of ["project-board-choose-chat", "project-board-choose-task", "project-board-choose-git", "project-board-choose-files"]) {
    const card = app.viewStyle(`id:${id}`);
    expect(card?.backgroundColor).toBe(colors["panel-surface"] + "ff");
    expect(card?.borderColors).toEqual(Array(4).fill(colors.border + "ff"));
    expect(card?.cornerRadii?.every((radius) => radius > 0)).toBe(true);
    expect(app.layout(`id:${id}`)!.height).toBeLessThanOrEqual(42);
  }
});

test("explicit host acceptance queues the selected test without exposing manual merge", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  await app.press("id:navigation-project-board");
  await app.waitFor("id:project-board-view-project-1");
  await app.press("id:project-board-new-task");
  await app.type("id:project-task-title", "Verify on host");
  await app.press("id:project-task-verification");
  await app.press("id:project-task-verification-option-cargo");
  await app.press("id:project-task-dialog-confirm");
  const task = model.boards.get("project-1")!.tasks[0]!;
  expect(task).toMatchObject({ statusId: "todo", runStatus: "queued", verification: "cargo" });
  await app.press(`id:project-board-task-${task.id}`);
  await app.waitFor("id:project-task-stop");
  expect(app.shows("id:project-task-complete")).toBe(false);
  await app.press("id:project-task-conversation");
  await app.waitFor("id:side-session-readonly");
  expect(app.shows("id:side-session-input")).toBe(false);
});

test("an existing task runs the chosen offline preset only after explicit authorization", async () => {
  const fixture = await openApp();
  const { app, model } = fixture;
  await createProjectAndSession(app);
  await app.press("id:navigation-project-board");
  await app.waitFor("id:project-board-view-project-1");
  const task = await createTask(fixture, "project-1", "Test an existing task");
  await app.press(`id:project-board-task-${task.id}`);
  await app.waitFor("id:project-task-verification");
  await app.press("id:project-task-verification");
  await app.press("id:project-task-verification-option-nsh");
  expect(task.runStatus).toBe("idle");
  expect(task.verification).toBe("");
  expect(app.shows("id:project-task-complete")).toBe(false);
  await app.press("id:project-task-run");
  await app.waitFor("id:project-task-stop");
  expect(model.boardActions.at(-1)).toEqual({ action: "run_verified", taskId: task.id, verification: "nsh" });
});

test("task form prefers the configured usable CLI and can reassign an existing task", async () => {
  const fixture = await openApp((model) => {
    model.catalog.defaultBackend = "pi";
    model.catalog.backends.find((item) => item.id === "codex")!.available = true;
  });
  const { app, model } = fixture;
  await createProjectAndSession(app);
  await app.press("id:navigation-project-board");
  await app.waitFor("id:project-board-view-project-1");
  const task = await createTask(fixture, "project-1", "Reassign CLI");
  expect(task.agent).toBe("pi");
  await app.press("id:project-board-task-" + task.id);
  await app.waitFor("id:project-task-edit");
  await app.press("id:project-task-edit");
  await app.press("id:project-task-agent");
  expect(app.enabled("id:project-task-agent-option-claude")).toBe(false);
  await app.press("id:project-task-agent-option-codex");
  await app.press("id:project-task-dialog-confirm");
  expect(model.boardActions.at(-1)).toEqual({ action: "update_task", taskId: task.id, agent: "codex" });
  expect(task.agent).toBe("codex");
});

test("a streaming update keeps an open task edit dialog and its draft mounted", async () => {
  const fixture = await openApp();
  const { app, changed } = fixture;
  await createProjectAndSession(app);
  await app.press("id:navigation-project-board");
  await app.waitFor("id:project-board-view-project-1");
  const task = await createTask(fixture, "project-1", "Stable task title");
  await app.press("id:project-board-task-" + task.id);
  await app.waitFor("id:project-task-edit");
  await app.press("id:project-task-edit");
  await app.waitFor("id:project-task-dialog");
  await app.type("id:project-task-title", " title draft");

  changed("board", "project-1");

  await app.waitUntil(() => app.value("id:project-task-title") === "Stable task title title draft");
  expect(app.shows("id:project-task-dialog")).toBe(true);
  expect(app.value("id:project-task-title")).toBe("Stable task title title draft");
  await app.press("id:project-task-dialog-cancel");
  await app.waitFor("id:project-task-dialog", { state: "gone" });
});

test("project board cards move across columns and reorder above a card in the same column", async () => {
  const fixture = await openApp();
  const { app, model } = fixture;
  await createProjectAndSession(app);
  await app.press("id:navigation-project-board");
  await app.waitFor("id:project-board-view-project-1");
  const first = await createTask(fixture, "project-1", "First card");
  const second = await createTask(fixture, "project-1", "Second card");
  const firstId = "id:project-board-task-" + first.id;
  const secondId = "id:project-board-task-" + second.id;
  const source = app.layout(secondId)!;
  const anchor = app.layout(firstId)!;
  await app.drag(secondId, { x: 0, y: anchor.y + 8 - (source.y + source.height / 2) });
  expect(model.boardActions.at(-1)).toMatchObject({ action: "move_task", taskId: second.id, statusId: "backlog", beforeTaskId: first.id });
  expect(model.boards.get("project-1")!.tasks.map((item) => item.id)).toEqual([second.id, first.id]);
  await app.drag(firstId, "id:project-board-lane-todo");
  expect(model.boardActions.at(-1)).toMatchObject({ action: "move_task", taskId: first.id, statusId: "todo" });
  expect(model.boards.get("project-1")!.tasks.find((item) => item.id === first.id)!.statusId).toBe("todo");
  await app.type("id:project-board-search", "Second card");
  expect(app.shows(secondId)).toBe(true);
  expect(app.shows(firstId)).toBe(false);
});

test("dropping on Completed asks first, while reordering completed cards stays a move", async () => {
  const fixture = await openApp();
  const { app, model } = fixture;
  await app.setViewport(2100, 780);
  await createProjectAndSession(app);
  await app.press("id:navigation-project-board");
  await app.waitFor("id:project-board-view-project-1");
  const first = await createTask(fixture, "project-1", "First to finish");
  const second = await createTask(fixture, "project-1", "Second to finish");
  const firstId = "id:project-board-task-" + first.id;
  const secondId = "id:project-board-task-" + second.id;
  const completed = "id:project-board-lane-completed";
  await app.drag(firstId, completed);
  await app.press("id:project-board-confirm-cancel");
  expect(model.boardActions).toHaveLength(2);
  expect(first.statusId).toBe("backlog");
  await app.drag(firstId, completed);
  await app.press("id:project-board-confirm-confirm");
  expect(model.boardActions.at(-1)).toEqual({ action: "complete_task", taskId: first.id });
  await app.drag(secondId, firstId);
  await app.press("id:project-board-confirm-confirm");
  expect(model.boardActions.at(-1)).toEqual({ action: "complete_task", taskId: second.id });
  await app.drag(firstId, completed);
  expect(model.boardActions.at(-1)).toMatchObject({ action: "move_task", taskId: first.id, statusId: "completed" });
  expect(app.shows("id:project-board-confirm")).toBe(false);
});

test("active tasks must wait or stop before completion but can be deleted with confirmation", async () => {
  const fixture = await openApp();
  const { app, model } = fixture;
  await app.setViewport(2500, 780);
  await createProjectAndSession(app);
  await app.press("id:navigation-project-board");
  await app.waitFor("id:project-board-view-project-1");
  const task = await createTask(fixture, "project-1", "Active task");
  const card = "id:project-board-task-" + task.id;
  await app.press(card);
  await app.waitFor("id:project-task-run");
  await app.press("id:project-task-run");
  await app.waitFor("id:project-task-stop");
  expect(app.shows("id:project-task-complete")).toBe(false);
  await app.drag(card, "id:project-board-lane-completed");
  expect(app.texts().some((text) => text.includes("请等待任务执行结束"))).toBe(true);
  expect(model.boardActions.at(-1)?.action).toBe("run_task");
  await app.press("id:project-task-delete");
  expect(app.texts().some((text) => text.includes("工作树") && text.includes("未合并") && text.includes("会话记录"))).toBe(true);
  await app.press("id:project-board-confirm-confirm");
  expect(model.boardActions.at(-1)).toEqual({ action: "delete_task", taskId: task.id, confirmed: true });
  await app.waitFor(card, { state: "gone" });
});

test("project board shares one resizable panel across details, conversations, Git and files", async () => {
  const fixture = await openApp();
  const { app, model, changed } = fixture;
  await createProjectAndSession(app);
  await app.press("id:navigation-project-board");
  await app.waitFor("id:project-board-view-project-1");
  const toggle = "id:project-board-toggle-inspector";
  const menu = "id:project-board-panel-menu";
  const back = "id:project-board-panel-back";
  expect(app.count(toggle)).toBe(1);
  expect(app.layout(toggle)!.x).toBeGreaterThan(app.layout("id:project-board-selector")!.x);
  expect(app.accessibility(toggle)?.expanded).toBe(false);
  await app.press(toggle);
  await app.waitFor(menu);
  expect(app.count(toggle)).toBe(1);
  expect(app.accessibility(toggle)?.expanded).toBe(true);
  expect(app.enabled(menu + " >> id:project-board-choose-task")).toBe(false);
  for (const surface of ["chat", "git", "files"]) {
    expect(app.enabled(menu + " >> id:project-board-choose-" + surface)).toBe(true);
    expect(app.shows("id:project-board-toolbar >> id:project-board-choose-" + surface)).toBe(false);
  }
  expect(model.ownedSessions.size).toBe(0);
  await app.press(toggle);
  await app.waitFor("id:project-board-panel", { state: "gone" });
  const task = await createTask(fixture, "project-1", "Task with discussion");
  await app.press("id:project-board-task-" + task.id);
  await app.waitFor("id:project-board-detail");
  expect(model.ownedSessions.size).toBe(0);

  const width = app.layout("id:project-board-panel")!.width;
  await app.drag("id:workbench-resize-inspector", { x: -45, y: 0 });
  await app.waitUntil(() => (app.layout("id:project-board-panel")?.width ?? 0) > width);
  await app.waitUntil(() => model.uiPreferences.has("boardInspectorWidth"));
  await app.press("id:project-task-conversation");
  await app.waitFor("id:side-session-input");
  await app.type("id:side-session-input", "Task discussion");
  await app.press("id:side-session-send");
  await app.waitFor("text:fixture: Task discussion");
  const taskChat = [...model.ownedSessions.values()].find((item) => item.ownerKind === "task")!;
  expect(taskChat.ownerId).toBe(task.id);
  await app.press(back);
  await app.waitFor("id:project-board-detail");
  await app.press("id:project-task-complete");
  await app.press("id:project-board-confirm-confirm");
  await app.waitFor("id:project-task-reopen");
  expect(app.shows("id:project-task-complete")).toBe(false);
  await app.press("id:project-task-reopen");
  expect(model.boardActions.at(-1)).toEqual({ action: "update_task", taskId: task.id, statusId: "backlog" });
  await app.press("id:project-task-conversation");
  await app.waitFor("text:fixture: Task discussion");
  expect(task.sessionId).toBe(taskChat.id);
  await app.press(back);
  await app.waitFor("id:project-board-detail");
  await app.press(back);
  await app.waitFor(menu);
  expect(app.enabled("id:project-board-choose-task")).toBe(true);
  await app.press("id:project-board-choose-task");
  await app.waitFor("id:project-board-detail");
  await app.press(back);
  await app.waitFor(menu);

  await app.press(toggle);
  await app.waitFor("id:project-board-panel", { state: "gone" });
  await app.press(toggle);
  await app.waitFor(menu);
  await app.press("id:project-board-choose-chat");
  await app.waitFor("id:side-session-input");
  expect(app.shows("text:fixture: Task discussion")).toBe(false);
  await app.type("id:side-session-input", "Board draft");
  await app.press(toggle);
  await app.waitFor("id:project-board-panel", { state: "gone" });
  await app.press(toggle);
  await app.waitFor("id:side-session-input");
  expect(app.value("id:side-session-input")).toBe("Board draft");
  await app.press(back);
  await app.waitFor(menu);
  const boardChat = [...model.ownedSessions.values()].find((item) => item.ownerKind === "board")!;
  boardChat.status = "idle";
  boardChat.notice = "delivered";
  boardChat.updatedAt += 1;
  changed("workspace", boardChat.id);
  await app.waitFor("id:project-board-chat-notice");
  expect(app.accessibility("id:project-board-choose-chat")?.description).toBe("有未查看的完成结果");
  await app.press("id:project-board-choose-chat");
  await app.waitFor("id:side-session-input");
  expect(app.value("id:side-session-input")).toBe("Board draft");
  expect([...model.ownedSessions.values()].map((item) => item.ownerKind).sort()).toEqual(["board", "task"]);

  await app.waitFor("id:navigation-project-board-notice", { state: "gone" });
  await app.press(back);
  await app.waitFor(menu);
  expect(app.shows("id:project-board-chat-notice")).toBe(false);
  await app.press("id:project-board-choose-git");
  await app.waitFor("id:git-surface");
  expect(app.shows("id:project-board-scope-path")).toBe(false);
  await app.press(back);
  await app.waitFor(menu);
  await app.press("id:project-board-choose-files");
  await app.waitFor("id:inspector-file-README.md");
  expect(app.shows("id:project-board-scope-path")).toBe(false);
  await app.press("id:project-board-task-" + task.id);
  await app.waitFor("id:project-task-delete");
  await app.press("id:project-task-delete");
  await app.waitFor("id:project-board-confirm");
  await app.keyboard.press("escape");
  await app.waitFor("id:project-board-confirm", { state: "gone" });
  expect(app.shows("id:project-board-detail")).toBe(true);
  await app.press("id:project-task-delete");
  await app.press("id:project-board-confirm-confirm");
  await app.waitFor("id:project-board-task-" + task.id, { state: "gone" });
  await app.waitFor("id:project-board-panel", { state: "gone" });
  await app.press(toggle);
  await app.waitFor(menu);
  expect(app.enabled("id:project-board-choose-task")).toBe(false);
  expect(model.ownedSessions.has(taskChat.id)).toBe(false);
  expect(model.messages.has(taskChat.id)).toBe(false);
  expect(model.overview.sessions.every((item) => !item.ownerKind)).toBe(true);
});

test("ordinary side conversation is created on demand, resumes, and belongs to its main session", async () => {
  const { app, model, changed } = await openApp();
  await createProjectAndSession(app);
  expect(model.ownedSessions.size).toBe(0);
  await app.press("id:inspector-choose-side-session");
  await app.waitFor("id:side-session-input");
  const side = [...model.ownedSessions.values()][0]!;
  expect(side).toMatchObject({ ownerKind: "side", ownerId: "session-2" });
  await app.type("id:side-session-input", "Isolated conversation");
  await app.press("id:side-session-send");
  await app.waitFor("text:fixture: Isolated conversation");
  expect(model.messages.get("session-2")).toEqual([]);
  expect(app.shows("id:navigation-project-session-" + side.id)).toBe(false);
  expect(app.shows("id:workspace-tab-session:" + side.id)).toBe(false);
  await app.press("id:inspector-add-surface");
  await app.press("id:inspector-add-files");
  side.status = "awaitingApproval";
  side.notice = "awaitingApproval";
  side.updatedAt += 1;
  changed("workspace", side.id);
  await app.waitFor("id:inspector-tab-side-session-notice");
  expect(app.accessibility("id:inspector-tab-side-session")?.description).toBe("需要交互");
  await app.press("id:toggle-inspector");
  await app.waitFor("id:inspector-panel", { state: "gone" });
  await app.waitFor("id:navigation-project-session-session-2-side-notice");
  await app.press("id:navigation-project-session-session-2-side-notice");
  await app.waitFor("id:side-session-input");
  await app.waitFor("id:navigation-project-session-session-2-side-notice", { state: "gone" });
  expect(app.shows("id:inspector-tab-side-session-notice")).toBe(false);
  await app.waitFor("text:fixture: Isolated conversation");
  await app.type("id:side-session-input", "Unsent side question");
  await app.press("id:toggle-inspector");
  await app.waitFor("id:inspector-panel", { state: "gone" });
  await app.press("id:toggle-inspector");
  await app.waitFor("id:side-session-input");
  expect(app.value("id:side-session-input")).toBe("Unsent side question");
  expect(model.ownedSessions.size).toBe(1);
});

test("Escape collapses the board sidebar and preserves its open content", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  await app.press("id:navigation-project-board");
  await app.waitFor("id:project-board-view-project-1");
  await app.press("id:project-board-toggle-inspector");
  await app.waitFor("id:project-board-panel-menu");
  await app.press("id:project-board-choose-chat");
  await app.waitFor("id:side-session-input");
  expect(model.ownedSessions.size).toBe(1);
  await app.type("id:side-session-input", "/");
  await app.waitFor("id:slash-command-menu");
  await app.keyboard.press("escape");
  await app.waitFor("id:slash-command-menu", { state: "gone" });
  expect(app.shows("id:side-session-input")).toBe(true);
  await app.clear("id:side-session-input");
  await app.type("id:side-session-input", "Unsent question");
  await app.keyboard.press("escape");
  await app.waitUntil(() => app.accessibility("id:project-board-toggle-inspector")?.expanded === false);
  await app.waitFor("id:project-board-panel", { state: "gone" });
  expect(app.shows("id:project-board-page")).toBe(true);
  await app.press("id:project-board-toggle-inspector");
  await app.waitFor("id:side-session-input");
  expect(app.value("id:side-session-input")).toBe("Unsent question");
  expect(model.ownedSessions.size).toBe(1);
  await app.keyboard.press("escape");
  await app.waitFor("id:project-board-toggle-inspector");
  await app.waitFor("id:project-board-panel", { state: "gone" });
  expect(model.ownedSessions.size).toBe(1);
});
