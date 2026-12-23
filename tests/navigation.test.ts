import { expect, open, test } from "nsh/test";
import { statusColor, statusTone } from "../src/design/status-dot";
import { createNavNoticeRegistry, sessionIndicator } from "../src/navigation/notices";
import { createProjectAndSession, openApp } from "./workbench";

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
  expect(statusColor("completed")).toBe("bg-emerald-500");
  expect(statusColor("awaitingApproval")).toBe("bg-amber-500");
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

test("project and session context menus match their hover action menus", async () => {
  const app = await open("fixtures/navigation.tsx", { platform: "windows", width: 460, height: 560, localeSettings: { languages: ["zh-CN"] } });

  await app.press("id:navigation-project-fixture-project");
  await app.rightClick("id:navigation-project-fixture-project");
  const contextProjectItems = app.texts().filter((text) => ["浏览项目文件", "编辑项目", "打开项目文件夹", "移除项目"].includes(text));
  expect(contextProjectItems).toEqual(["浏览项目文件", "编辑项目", "打开项目文件夹", "移除项目"]);
  expect(app.enabled("id:project-remove")).toBe(false);
  await app.press("id:project-edit");
  expect(app.texts()).toContain("project-edit");
  await app.press("id:navigation-project-menu-fixture-project");
  expect(app.texts().filter((text) => contextProjectItems.includes(text))).toEqual(contextProjectItems);
  expect(app.enabled("id:project-remove")).toBe(false);
  await app.keyboard.press("escape");

  await app.rightClick("id:navigation-project-session-fixture-session");
  const contextSessionItems = app.texts().filter((text) => ["重命名会话", "归档会话", "删除会话"].includes(text));
  expect(contextSessionItems).toEqual(["重命名会话", "归档会话", "删除会话"]);
  expect(app.enabled("id:navigation-project-session-fixture-session-archive")).toBe(false);
  expect(app.enabled("id:navigation-project-session-fixture-session-delete")).toBe(false);
  await app.press("id:navigation-project-session-fixture-session-rename");
  expect(app.texts()).toContain("session-rename");
  await app.keyboard.press("escape");
  await app.press("id:navigation-project-session-fixture-session-menu");
  expect(app.texts().filter((text) => contextSessionItems.includes(text))).toEqual(contextSessionItems);
  await app.keyboard.press("escape");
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
