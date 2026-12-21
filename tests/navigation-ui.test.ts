import { expect, open, test } from "nsh/test";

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
