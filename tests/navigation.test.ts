import { expect, open, test } from "nsh/test";
import { statusColor, statusTone } from "../src/design/status-dot";
import { visibleSessions } from "../src/navigation/navigation";
import { createNavNoticeRegistry, createOwnedNoticeRegistry, navigationActivity, sessionIndicator } from "../src/navigation/notices";
import { searchSessions } from "../src/navigation/session-search-modal";
import type { Overview, Session } from "../src/workbench";
import { createProjectAndSession, fakeWorkbench, openApp } from "./workbench";

const main: Session = {
  id: "main", projectId: "project", title: "Matching title", backend: "fixture", model: "", reasoningEffort: "",
  permissionMode: "ask-for-approval", sessionMode: "default", executionMode: "native", status: "failed", createdAt: 1, updatedAt: 1, archived: false,
};

function noticeOverview(sessions: Session[], boardNotices: Overview["boardNotices"] = []): Overview {
  return {
    runtimeId: "test", sequence: 1, workspaceSequence: 1, revision: 1,
    projects: [{ id: main.projectId, name: "Project", path: "C:/project", icon: "folder" }],
    sessions, boardNotices, collaboration: [],
  };
}

test("internal sessions stay out of project groups, archive, search and ordinary reminders", () => {
  const sessions = [main, ...(["board", "task", "side", "legacy"] as const).map((ownerKind) => ({ ...main, id: ownerKind, ownerKind })),
    { ...main, id: "child", collaborationRootId: main.id }];
  expect(visibleSessions(sessions)).toEqual([main]);
  expect(visibleSessions(sessions.map((session) => ({ ...session, archived: true })), "", true).map((session) => session.id)).toEqual([main.id]);
  expect(searchSessions(sessions, "matching")).toEqual([main]);
  expect(createNavNoticeRegistry().update(sessions)).toEqual({ main: "failed" });
});

test("sidebar section and history group expansion state persist and restore", async () => {
  const { app, model } = await openApp((current) => {
    current.preferences.set("navigationSections", JSON.stringify({
      projectsOpen: false,
      collapsedHistoryGroupIds: ["today"],
    }));
  });
  expect(app.accessibility("id:navigation-projects-toggle")?.expanded).toBe(false);

  await app.press("id:navigation-projects-toggle");
  expect(app.accessibility("id:navigation-projects-toggle")?.expanded).toBe(true);
  await createProjectAndSession(app);
  await app.waitFor("id:navigation-history-today-toggle");
  expect(app.accessibility("id:navigation-history-today-toggle")?.expanded).toBe(false);
  await app.press("id:navigation-history-today-toggle");
  expect(app.accessibility("id:navigation-history-today-toggle")?.expanded).toBe(true);
  await app.waitUntil(() => model.uiPreferences.has("navigationSections"));
  expect(JSON.parse(model.uiPreferences.get("navigationSections")!)).toEqual({
    projectsOpen: true,
    collapsedHistoryGroupIds: [],
  });
});

test("navigation row spacing is stable across reduced-motion and sidebar toggles", async () => {
  const fake = fakeWorkbench();
  const bridge = fake.modules["oint-workbench"];
  const project = await bridge["Workbench.addProject"]("C:/fixture/project");
  await bridge["Workbench.createSession"](project.id);
  const latest = await bridge["Workbench.createSession"](project.id);
  fake.model.storage.set("oint:ui-preference:v1:expandedProjects", JSON.stringify([project.id]));
  fake.model.storage.set("oint:ui-preferences-migrated:v1", "1");
  const app = await open("../App.tsx", { width: 1180, height: 780, platform: "windows", reducedMotion: false, modules: fake.modules });
  const projectRow = "id:navigation-project-" + project.id;
  const projectSession = "id:navigation-project-session-" + latest.id;
  const historySession = "id:navigation-history-session-" + latest.id;
  const motionSwitch = "id:settings-reduce-motion";
  const spacing = () => {
    const gap = (above: string, below: string) => {
      const top = app.layout(above)!;
      const bottom = app.layout(below)!;
      return bottom.y - top.y - top.height;
    };
    return [gap("id:navigation-projects-toggle", projectRow), gap("id:navigation-history-today-toggle", historySession)];
  };
  await app.waitFor(projectSession);
  await app.waitFor(historySession);
  const expected = spacing();
  await app.press("id:navigation-settings");
  await app.waitUntil(() => app.accessibility(motionSwitch)?.disabled === false);
  await app.press(motionSwitch);
  await app.keyboard.press("up");
  await app.keyboard.press("enter");
  await app.waitUntil(() => fake.model.uiPreferences.get("reduceMotion") === "on");
  await app.press("id:settings-window-close");
  expect(spacing()).toEqual(expected);
  await app.press("id:navigation-collapse");
  await app.press("id:toggle-sidebar");
  await app.waitFor(projectSession);
  expect(spacing()).toEqual(expected);
  await app.press("id:navigation-settings");
  await app.waitUntil(() => app.accessibility(motionSwitch)?.disabled === false);
  await app.press(motionSwitch);
  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  await app.waitUntil(() => fake.model.uiPreferences.get("reduceMotion") === "off");
  await app.press("id:settings-window-close");
  expect(spacing()).toEqual(expected);
});

test("owned notices acknowledge only the visible bound chat and rearm on change", () => {
  const registry = createOwnedNoticeRegistry();
  const side = { ...main, id: "side", ownerKind: "side", ownerId: main.id, notice: "delivered" };
  const snapshot = noticeOverview([main, side]);
  expect(registry.update(snapshot, { sideSessionId: main.id }).side).toEqual({ main: "completed" });
  expect(registry.update(snapshot, { sideSessionId: side.id }).side).toEqual({});
  expect(registry.update(snapshot, {}).side).toEqual({});
  side.notice = "awaitingApproval";
  expect(registry.update(snapshot, {}).side).toEqual({ main: "attention" });
  expect(registry.update(snapshot, { sideSessionId: side.id }).side).toEqual({});
  side.updatedAt += 1;
  expect(registry.update(snapshot, {}).side).toEqual({ main: "attention" });
  registry.update(snapshot, { sideSessionId: side.id });
  registry.update(noticeOverview([main]), {});
  expect(registry.update(snapshot, {}).side).toEqual({ main: "attention" });
});

test("archiving and restoring a side chat preserves its read state despite timestamp changes", () => {
  const registry = createOwnedNoticeRegistry();
  const parent = { ...main };
  const side = { ...main, id: "side", ownerKind: "side", ownerId: main.id, notice: "delivered" };
  const snapshot = noticeOverview([parent, side]);
  registry.update(snapshot, { sideSessionId: side.id });
  for (const archived of [true, false]) {
    parent.archived = side.archived = archived;
    side.updatedAt += 1;
    expect(registry.update(snapshot, {}).side).toEqual({});
  }
  side.updatedAt += 1;
  expect(registry.update(snapshot, {}).side).toEqual({ main: "completed" });
  parent.archived = side.archived = true;
  expect(registry.update(snapshot, {}).side).toEqual({});
  parent.archived = side.archived = false;
  expect(registry.update(snapshot, {}).side).toEqual({ main: "completed" });
});

test("bound merge notices open and acknowledge task details, while approvals require the chat", () => {
  const registry = createOwnedNoticeRegistry();
  const projectId = main.projectId;
  const taskId = "run";
  const task = { ...main, id: "task-chat", ownerKind: "task", ownerId: taskId, notice: "delivered" };
  const detail = { boardProjectId: projectId, taskId };
  const chat = { ...detail, boardSessionId: task.id };
  for (const notice of ["waitingMerge", "mergeConflict"]) {
    const snapshot = noticeOverview([task], [{ projectId, taskId, sessionId: task.id, notice }]);
    const target = { projectId, taskId, tone: notice === "waitingMerge" ? "attention" : "failed" };
    expect(registry.update(snapshot, {}).board).toEqual(target);
    expect(registry.update(snapshot, chat).board).toEqual(target);
    expect(registry.update(snapshot, detail).board).toBeUndefined();
    expect(registry.update(snapshot, {}).board).toBeUndefined();
  }
  task.notice = "awaitingApproval";
  const approval = noticeOverview([task], [{ projectId, taskId, sessionId: task.id, notice: task.notice }]);
  expect(registry.update(approval, detail).board).toEqual({ projectId, taskId, sessionId: task.id, tone: "attention" });
  expect(registry.update(approval, chat).board).toBeUndefined();
});

test("board notices prioritize approvals and failures, distinguishing chat from task details", () => {
  const registry = createOwnedNoticeRegistry();
  const projectId = main.projectId;
  const chat = { ...main, id: "chat", ownerKind: "board", ownerId: projectId, notice: "delivered" };
  const task = { ...main, id: "task-chat", ownerKind: "task", ownerId: "run", notice: "awaitingApproval" };
  const snapshot = noticeOverview([chat, task], [
    { projectId, taskId: "run", sessionId: task.id, notice: "awaitingApproval" },
    { projectId, taskId: "merge", notice: "waitingMerge" },
    { projectId, taskId: "blocked", sessionId: null, notice: "mergeConflict" },
  ]);
  expect(registry.update(snapshot, { boardProjectId: projectId, taskId: "run" }).boardChat).toBe("completed");
  expect(registry.update(snapshot, { boardProjectId: projectId, taskId: "run" }).board).toEqual({ tone: "attention", projectId, taskId: "run", sessionId: task.id });
  expect(registry.update(snapshot, { boardSessionId: task.id }).board).toEqual({ tone: "failed", projectId, taskId: "blocked" });
  expect(registry.update(snapshot, { boardProjectId: "another", taskId: "blocked" }).board?.taskId).toBe("blocked");
  expect(registry.update(snapshot, { boardProjectId: projectId, taskId: "blocked" }).board).toEqual({ tone: "attention", projectId, taskId: "merge" });
  expect(registry.update(snapshot, { boardProjectId: projectId, taskId: "merge" }).board).toEqual({ tone: "completed", projectId, sessionId: chat.id });
  expect(registry.update(snapshot, { boardSessionId: chat.id }).board).toBeUndefined();
  expect(registry.update(snapshot, {}).board).toBeUndefined();
  snapshot.boardNotices = [{ projectId, taskId: "run", notice: "interrupted" }];
  expect(registry.update(snapshot, {}).board).toEqual({ tone: "failed", projectId, taskId: "run", sessionId: task.id });
});

test("owned notices ignore legacy, archived, orphaned and mismatched targets", () => {
  const projectId = main.projectId;
  const invalid = { ...main, notice: "failed" };
  const snapshot = noticeOverview([
    { ...main, archived: true },
    { ...invalid, id: "legacy", ownerKind: "legacy", ownerId: "old" },
    { ...invalid, id: "archived-parent", ownerKind: "side", ownerId: main.id },
    { ...invalid, id: "missing-parent", ownerKind: "side", ownerId: "missing" },
    { ...invalid, id: "nested", ownerKind: "side", ownerId: "legacy" },
    { ...invalid, id: "bad-board", ownerKind: "board", ownerId: "wrong-project" },
    { ...invalid, id: "archived-task", ownerKind: "task", ownerId: "run", archived: true },
    { ...invalid, id: "deleted", projectId: "removed", ownerKind: "board", ownerId: "removed" },
  ], [
    { projectId: "removed", taskId: "orphan", notice: "failed" },
    { projectId, taskId: "run", sessionId: "archived-task", notice: "failed" },
    { projectId, taskId: "other", sessionId: "legacy", notice: "failed" },
  ]);
  expect(createOwnedNoticeRegistry().update(snapshot, {})).toEqual({ side: {} });
});

test("board follows new conversation and side reminders open the parent’s bound chat", async () => {
  const app = await open("fixtures/navigation.tsx", { platform: "windows", width: 460, height: 560, localeSettings: { languages: ["zh-CN"] } });
  const newSession = app.layout("id:navigation-new-session")!;
  const board = app.layout("id:navigation-project-board")!;
  const projects = app.layout("id:navigation-projects-toggle")!;
  expect(board.y >= newSession.y + newSession.height).toBe(true);
  expect(board.y < projects.y).toBe(true);
  await app.press("id:navigation-projects-toggle");
  await app.waitUntil(() => !app.shows("id:navigation-project-fixture-project"));
  const collapsedProjects = app.layout("id:navigation-projects-toggle")!;
  const today = app.layout("id:navigation-history-today-toggle")!;
  expect(today.y - (collapsedProjects.y + collapsedProjects.height)).toBe(4);
  await app.press("id:navigation-projects-toggle");
  await app.waitFor("id:navigation-project-fixture-project");
  await app.press("id:set-notice-attention");
  await app.waitFor("id:navigation-project-board-notice");
  await app.press("id:navigation-project-board");
  expect(app.accessibility("id:navigation-project-board")?.current).toBe("page");
  await app.press("id:navigation-project-session-fixture-session");
  await app.press("id:set-notice-failed");
  await app.press("id:navigation-project-session-fixture-session-side-notice");
  expect(app.texts()).toContain("side:fixture-session");
  expect(app.shows("id:navigation-history-session-fixture-session-side-notice")).toBe(true);
});

test("navigation reminders only track status transitions, clear on selection, and ignore deleted or archived sessions", () => {
  const registry = createNavNoticeRegistry();
  const initial = registry.update([
    { id: "old-completed", status: "completed" },
    { id: "running", status: "running" },
    { id: "archived", status: "idle", archived: true },
    { id: "needs-attention", status: "awaitingApproval" },
    { id: "historical-error", status: "interrupted" },
  ]);
  expect(initial).toEqual({ "needs-attention": "attention", "historical-error": "failed" });

  const awaiting = registry.update([
    { id: "old-completed", status: "completed" },
    { id: "running", status: "awaitingApproval" },
    { id: "archived", status: "idle", archived: true },
    { id: "needs-attention", status: "awaitingApproval" },
    { id: "historical-error", status: "interrupted" },
  ]);
  expect(awaiting).toEqual({ "needs-attention": "attention", "historical-error": "failed", running: "attention" });

  const completed = registry.update([
    { id: "old-completed", status: "completed" },
    { id: "running", status: "idle" },
    { id: "archived", status: "idle", archived: true },
    { id: "needs-attention", status: "awaitingApproval" },
    { id: "historical-error", status: "interrupted" },
  ]);
  expect(completed).toEqual({ "needs-attention": "attention", "historical-error": "failed", running: "completed" });
  expect(registry.update([
    { id: "old-completed", status: "completed" },
    { id: "running", status: "idle" },
    { id: "archived", status: "idle", archived: true },
    { id: "needs-attention", status: "awaitingApproval" },
    { id: "historical-error", status: "interrupted" },
  ])).toBe(completed);
  expect(registry.update([{ id: "old-completed", status: "completed" }, { id: "running", status: "idle" }, { id: "needs-attention", status: "awaitingApproval" }, { id: "historical-error", status: "interrupted" }], "running")).toEqual({ "needs-attention": "attention", "historical-error": "failed" });
  expect(registry.update([{ id: "old-completed", status: "completed" }])).toEqual({});
});

test("attention and failure states use consistent shared tones and never overlap loading indicators", () => {
  expect(sessionIndicator("running")).toBe("loading");
  expect(sessionIndicator("awaitingApproval", "attention")).toBe("attention");
  expect(sessionIndicator("idle", "failed")).toBe("failed");
  expect(sessionIndicator("idle")).toBeUndefined();
  expect(sessionIndicator("awaitingApproval")).toBeUndefined();
  expect(sessionIndicator("awaitingApproval", undefined, true)).toBeUndefined();
  expect(statusTone("running")).toBe("running");
  expect(statusColor("running")).toBe("bg-blue-500");
  expect(statusColor("completed")).toBe("bg-success");
  expect(statusColor("awaitingApproval")).toBe("bg-warning");
  expect(statusColor("failed")).toBe("bg-destructive");
});

test("navigation hydration avoids false completed reminders, keeps new idle sessions quiet, and excludes children", () => {
  const registry = createNavNoticeRegistry();
  expect(registry.update([])).toEqual({});
  const hydrated = [{ id: "completed", status: "completed" }, { id: "attention", status: "awaitingApproval" }];
  expect(registry.update(hydrated)).toEqual({ attention: "attention" });
  expect(registry.acknowledge("attention")).toEqual({});
  expect(registry.update(hydrated, "attention")).toEqual({});
  expect(registry.update(hydrated, "completed")).toEqual({});
  expect(registry.update([{ id: "completed", status: "completed" }, { id: "attention", status: "running" }])).toEqual({});
  expect(registry.update(hydrated)).toEqual({ attention: "attention" });

  const quiet = createNavNoticeRegistry();
  quiet.update([{ id: "existing", status: "idle" }]);
  expect(quiet.update([{ id: "existing", status: "idle" }, { id: "new", status: "idle" }])).toEqual({});
  expect(quiet.update([{ id: "existing", status: "awaitingApproval" }, { id: "child", status: "failed", collaborationRootId: "existing" }])).toEqual({ existing: "attention" });
  expect(quiet.update([{ id: "existing", status: "cancelled" }])).toEqual({});
});

test("background sessions show unread completion interaction and error reminders until viewed", async () => {
  const { app, model, changed } = await openApp();
  await createProjectAndSession(app);
  await app.press("id:navigation-new-session-project-1");
  const background = model.overview.sessions.find((session) => session.id === "session-2")!;
  const row = "navigation-project-session-session-2";

  expect(app.shows(`id:${row}-notice`)).toBe(false);
  background.status = "running";
  changed();
  await app.waitFor(`id:${row}-loading`);
  background.status = "completed";
  changed();
  await app.waitFor(`id:${row}-notice`);
  expect(app.shows(`id:${row}-loading`)).toBe(false);
  expect(app.accessibility(`id:${row}`)?.description).toBe("已完成 · 有未查看的完成结果");

  await app.press(`id:${row}`);
  await app.press("id:navigation-project-session-session-3");
  expect(app.shows(`id:${row}-notice`)).toBe(false);
  background.status = "awaitingApproval";
  changed();
  await app.waitFor(`id:${row}-notice`);
  expect(app.accessibility(`id:${row}`)?.description).toBe("等待审批 · 需要交互");
  await app.press(`id:${row}`);
  await app.press("id:navigation-project-session-session-3");
  expect(app.shows(`id:${row}-notice`)).toBe(false);

  background.status = "failed";
  changed();
  await app.waitFor(`id:${row}-notice`);
  expect(app.accessibility(`id:${row}`)?.description).toBe("失败 · 异常终止");
  await app.press(`id:${row}`);
  await app.press("id:navigation-project-session-session-3");
  expect(app.shows(`id:${row}-notice`)).toBe(false);
});

test("an idle background session uses the failed turn result instead of a completion reminder", async () => {
  const { app, model, changed } = await openApp();
  await createProjectAndSession(app);
  const background = model.overview.sessions[0]!;
  await app.press("id:navigation-project-board");
  await app.waitFor("id:project-board-view-project-1");
  const row = "id:navigation-project-session-" + background.id;
  background.status = "running";
  changed("workspace", background.id);
  await app.waitFor(row + "-loading");
  model.turns.set(background.id, { activeTurnId: null, lastStatus: "failed", error: "fixture failure" });
  background.status = "idle";
  changed("workspace", background.id);
  await app.waitFor(row + "-notice");
  expect(app.accessibility(row)?.description).toContain("异常终止");
  expect(model.messageRequests.filter((request) => request.before === 0)).toEqual([{ sessionId: background.id, before: 0 }]);
  await app.press(row);
  expect(app.shows(row + "-notice")).toBe(false);
});

test("hidden work protects only its project and related ordinary session", () => {
  const idle = { ...main, status: "idle" };
  for (const ownerKind of ["task", "board"]) {
    const work = navigationActivity([idle, { ...main, id: ownerKind, ownerKind, ownerId: main.id, status: "running" }]);
    expect(work.projectIds.has(main.projectId)).toBe(true);
    expect(work.sessionIds.has(main.id)).toBe(false);
  }
  const child = { ...main, id: "child", collaborationRootId: main.id, status: "running" };
  expect(navigationActivity([idle, child]).sessionIds.has(main.id)).toBe(true);
});

test("a hidden side approval blocks project removal and parent archive without exposing a new row", async () => {
  const { app, model, changed } = await openApp();
  await createProjectAndSession(app);
  const parent = model.overview.sessions[0]!;
  model.overview.sessions.push({ ...parent, id: "side", ownerKind: "side", ownerId: parent.id, status: "awaitingApproval", notice: "awaitingApproval" });
  changed();
  const row = "id:navigation-project-session-" + parent.id;
  await app.waitFor(row + "-side-notice");
  expect(app.shows("id:navigation-project-session-side")).toBe(false);
  expect(app.shows("id:navigation-history-session-side")).toBe(false);
  await app.rightClick(row);
  expect(app.enabled(row + "-archive")).toBe(false);
  expect(app.enabled(row + "-delete")).toBe(false);
  await app.keyboard.press("escape");
  await app.rightClick("id:navigation-project-" + parent.projectId);
  expect(app.enabled("id:project-remove")).toBe(false);
});

test("new session from the board restores the unsent home draft", async () => {
  const { app, model } = await openApp();
  await app.type("id:message-input", "Unsent home draft");
  await app.press("id:navigation-project-board");
  await app.waitFor("id:project-board-picker");
  await app.press("id:navigation-new-session");
  await app.waitFor("id:message-input");
  expect(app.value("id:message-input")).toBe("Unsent home draft");
  expect(model.overview.sessions[0]?.projectId).toBe("");
  expect(model.messages.get(model.overview.sessions[0]!.id) ?? []).toEqual([]);
});

test("project and session context menus expose the expected actions", async () => {
  const app = await open("fixtures/navigation.tsx", { platform: "windows", width: 460, height: 560, localeSettings: { languages: ["zh-CN"] } });

  await app.press("id:navigation-project-fixture-project");
  await app.rightClick("id:navigation-project-fixture-project");
  const contextProjectItems = app.texts().filter((text) => ["浏览项目文件", "编辑项目", "打开项目文件夹", "移除项目"].includes(text));
  expect(contextProjectItems.slice(-4)).toEqual(["浏览项目文件", "编辑项目", "打开项目文件夹", "移除项目"]);
  expect(app.enabled("id:project-remove")).toBe(false);
  await app.keyboard.press("escape");
  await app.rightClick("id:navigation-project-session-fixture-session");
  const contextSessionItems = app.texts().filter((text) => ["重命名", "归档", "删除"].includes(text));
  expect(contextSessionItems.slice(-3)).toEqual(["重命名", "归档", "删除"]);
  expect(app.enabled("id:navigation-project-session-fixture-session-archive")).toBe(false);
  expect(app.enabled("id:navigation-project-session-fixture-session-delete")).toBe(false);
  await app.press("id:navigation-project-session-fixture-session-rename");
  expect(app.texts()).toContain("session-rename");
  await app.keyboard.press("escape");
});

test("right-click menus close outside", async () => {
  const menuApp = await open("fixtures/navigation.tsx", { platform: "windows", width: 460, height: 560, localeSettings: { languages: ["zh-CN"] } });
  await menuApp.rightClick("id:navigation-project-fixture-project");
  expect(menuApp.shows("id:project-browse")).toBe(true);
  await menuApp.press("id:close-context-menu-outside");
  await menuApp.waitFor("id:project-browse", { state: "gone" });
});

test("session reminders share the loading slot and the update action sits beside settings", async () => {
  const app = await open("fixtures/navigation.tsx", { platform: "windows", width: 460, height: 560, localeSettings: { languages: ["zh-CN"] } });
  const row = "navigation-project-session-fixture-session";

  expect(app.shows(`id:${row}-loading`)).toBe(true);
  await app.press("id:set-notice-completed");
  expect(app.shows(`id:${row}-notice`)).toBe(true);
  expect(app.shows(`id:${row}-loading`)).toBe(false);
  await app.press("id:set-notice-attention");
  expect(app.shows(`id:${row}-notice`)).toBe(true);
  await app.press("id:set-notice-failed");
  expect(app.shows(`id:${row}-notice`)).toBe(true);
  await app.press(`id:${row}`);
  expect(app.shows(`id:${row}-notice`)).toBe(false);
  await app.press("id:clear-selection");
  expect(app.shows(`id:${row}-notice`)).toBe(false);
  expect(app.shows("id:persistent-agent-status")).toBe(true);

  expect(app.layout("id:navigation-update-hint")).not.toBeNull();
  expect(app.accessibility("id:navigation-update-hint")?.disabled).toBe(true);
  expect(app.layout("id:navigation-footer")).not.toBeNull();
  const icon = app.layout("id:navigation-update-icon")!;
  const label = app.layout("id:navigation-update-label")!;
  expect(icon.x + icon.width <= label.x).toBe(true);
  expect(app.layout("id:navigation-settings")!.x < app.layout("id:navigation-update-hint")!.x).toBe(true);
});

test("sidebar sections collapse independently and new session uses the home workspace", async () => {
  const app = await open("fixtures/navigation.tsx", { platform: "windows", width: 460, height: 560, localeSettings: { languages: ["zh-CN"] } });
  expect(app.layout("id:navigation-new-session")?.height).toBe(30);
  expect(app.layout("id:navigation-project-session-fixture-session")?.height).toBe(30);

  expect(app.accessibility("id:navigation-projects-toggle")?.expanded).toBe(true);
  expect(app.accessibility("id:navigation-history-today-toggle")?.expanded).toBe(true);
  expect(app.shows("id:navigation-project-sessions-fixture-project")).toBe(true);
  expect(app.shows("id:navigation-history-session-fixture-session")).toBe(true);

  await app.press("id:navigation-projects-toggle");
  expect(app.accessibility("id:navigation-projects-toggle")?.expanded).toBe(false);
  expect(app.shows("id:navigation-project-fixture-project")).toBe(false);
  expect(app.shows("id:navigation-history-session-fixture-session")).toBe(true);

  await app.press("id:navigation-history-today-toggle");
  expect(app.accessibility("id:navigation-history-today-toggle")?.expanded).toBe(false);
  expect(app.shows("id:navigation-history-session-fixture-session")).toBe(false);
  await app.press("id:navigation-history-today-toggle");
  expect(app.shows("id:navigation-history-session-fixture-session")).toBe(true);

  await app.press("id:navigation-new-session");
  expect(app.texts()).toContain("new-session:home");
});
