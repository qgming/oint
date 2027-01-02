import { expect, open, test } from "nsh/test";
import { reconcileOverview } from "../src/workspace/overview";
import { groupSortedHistory, visibleSessions } from "../src/navigation/navigation";
import { UI_PREFERENCE_MIGRATION_KEY, UI_PREFERENCE_PREFIX } from "../src/preferences";
import { sessionTabId } from "../src/workspace/tabs";
import { createProjectAndSession, fakeWorkbench, openApp } from "./workbench";

test("startup reuses the initialized overview and loads the selected message page once", async () => {
  const fake = fakeWorkbench();
  const bridge = fake.modules["oint-workbench"];
  const project = await bridge["Workbench.addProject"]("C:/fixture/project");
  const session = await bridge["Workbench.createSession"](project.id);
  fake.model.storage.set("oint:ui-preference:v1:selectedSession", session.id);
  fake.model.storage.set("oint:ui-preferences-migrated:v1", "1");
  const app = await open("../App.tsx", { width: 1180, height: 780, modules: fake.modules });
  await app.waitFor("id:message-input");
  await app.waitUntil(() => fake.model.messageRequests.length > 0);
  await app.wait(160);
  expect(fake.model.initializeRequests).toBe(1);
  expect(fake.model.overviewRequests).toBe(0);
  expect(fake.model.messageRequests).toHaveLength(1);
  expect(fake.model.watchRequests).toBe(1);
});

test("startup rewrites stale board and internal tabs without losing the saved ordinary session", async () => {
  const { model, modules } = fakeWorkbench();
  const bridge = modules["oint-workbench"];
  const project = await bridge["Workbench.addProject"]("C:/fixture/project");
  const first = await bridge["Workbench.createSession"](project.id);
  const selected = await bridge["Workbench.createSession"](project.id);
  const archived = await bridge["Workbench.createSession"](project.id);
  archived.archived = true;
  const side = await bridge["Workbench.createSession"](project.id);
  side.ownerKind = "side";
  side.ownerId = selected.id;
  const child = await bridge["Workbench.createSession"](project.id);
  child.collaborationRootId = first.id;
  const sessionTab = (sessionId: string) => ({ id: sessionTabId(sessionId), kind: "session", sessionId });
  const legacy = { id: "kanban-board:old", kind: "kanban-board", boardId: "old" };
  const tabs = UI_PREFERENCE_PREFIX + "workspaceTabs";
  const active = UI_PREFERENCE_PREFIX + "activeTabId";
  model.storage.set(UI_PREFERENCE_MIGRATION_KEY, "1");
  model.storage.set(UI_PREFERENCE_PREFIX + "selectedSession", selected.id);
  model.storage.set(active, legacy.id);
  model.storage.set(tabs, JSON.stringify([legacy, ...[first.id, archived.id, side.id, child.id, selected.id, "deleted"].map(sessionTab)]));

  const app = await open("../App.tsx", { width: 1180, height: 780, modules });
  await app.waitFor(`id:workspace-tab-${sessionTabId(selected.id)}`);
  await app.waitUntil(() => model.storage.get(active) === sessionTabId(selected.id) && model.messageRequests.length > 0);
  expect(JSON.parse(model.storage.get(tabs)!)).toEqual([sessionTab(first.id), sessionTab(selected.id)]);
  expect(model.messageRequests.map(({ sessionId }) => sessionId)).toEqual([selected.id]);
  expect(app.shows(`id:workspace-tab-${sessionTabId(first.id)}`)).toBe(true);
  for (const id of [legacy.id, ...[archived.id, side.id, child.id, "deleted"].map(sessionTabId)]) {
    expect(app.shows(`id:workspace-tab-${id}`)).toBe(false);
  }
});

test("startup with only archived or owned sessions restores a fresh home draft", async () => {
  const { model, modules } = fakeWorkbench();
  const bridge = modules["oint-workbench"];
  const project = await bridge["Workbench.addProject"]("C:/fixture/project");
  const archived = await bridge["Workbench.createSession"](project.id);
  archived.archived = true;
  const owned = await bridge["Workbench.createSession"](project.id);
  owned.ownerKind = "legacy";
  const tabs = UI_PREFERENCE_PREFIX + "workspaceTabs";
  const active = UI_PREFERENCE_PREFIX + "activeTabId";
  const selection = UI_PREFERENCE_PREFIX + "selectedSession";
  model.storage.set(UI_PREFERENCE_MIGRATION_KEY, "1");
  model.storage.set(selection, owned.id);
  model.storage.set(active, sessionTabId(owned.id));
  model.storage.set(tabs, JSON.stringify([archived, owned].map(({ id }) => ({ id: sessionTabId(id), kind: "session", sessionId: id }))));

  const app = await open("../App.tsx", { width: 1180, height: 780, modules });
  await app.waitFor("id:workspace-tab-pending:home");
  await app.waitUntil(() => model.storage.get(active) === "" && model.storage.get(selection) === "");
  expect(JSON.parse(model.storage.get(tabs)!)).toEqual([]);
  expect(model.messageRequests).toEqual([]);
});

test("opening the project board preserves ordinary tabs and the selected conversation draft", async () => {
  const { app } = await openApp();
  await createProjectAndSession(app);
  await app.press("id:navigation-new-session-project-1");
  await app.waitFor("id:workspace-tab-session:session-3");
  await app.type("id:message-input", "Unsaved ordinary draft");
  await app.press("id:navigation-project-board");
  await app.waitFor("id:project-board-view-project-1");
  expect(app.shows("id:workspace-tab-strip")).toBe(false);
  await app.press("id:navigation-project-session-session-3");
  await app.waitFor("id:workspace-tab-session:session-3");
  expect(app.shows("id:workspace-tab-session:session-2")).toBe(true);
  expect(app.value("id:message-input")).toBe("Unsaved ordinary draft");
});

test("archiving the selected ordinary conversation does not close the project board", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  await app.press("id:navigation-new-session-project-1");
  await app.waitFor("id:workspace-tab-session:session-3");
  await app.press("id:navigation-project-board");
  await app.waitFor("id:project-board-view-project-1");
  const row = "id:navigation-project-session-session-3";
  await app.rightClick(row);
  await app.waitFor(`${row}-archive`);
  await app.press(`${row}-archive`);
  await app.waitFor(row, { state: "gone" });
  expect(model.overview.sessions.find((session) => session.id === "session-3")?.archived).toBe(true);
  expect(app.shows("id:project-board-view-project-1")).toBe(true);
  expect(app.shows("id:workspace-tab-strip")).toBe(false);
  await app.press("id:navigation-project-session-session-2");
  await app.waitFor("id:workspace-tab-session:session-2");
  expect(app.shows("id:workspace-tab-session:session-3")).toBe(false);
});

test("sidebar, project expansion and inspector toggles do not reload messages", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  await app.wait(200);
  const messageReads = model.messageRequests.length;
  const overviewReads = model.overviewRequests;
  await app.press("id:navigation-collapse");
  await app.press("id:toggle-sidebar");
  await app.press("id:navigation-project-project-1");
  await app.press("id:navigation-project-project-1");
  await app.press("id:toggle-inspector");
  await app.press("id:toggle-inspector");
  await app.wait(220);
  expect(model.messageRequests).toHaveLength(messageReads);
  expect(model.overviewRequests).toBe(overviewReads);
});

test("catalog and session metadata updates do not reread the selected transcript", async () => {
  const { app, model, changed } = await openApp();
  await createProjectAndSession(app);
  await app.wait(200);
  const messageReads = model.messageRequests.length;
  const overviewReads = model.overviewRequests;
  const catalogReads = model.catalogRequests;
  changed("preferences");
  changed("catalog");
  await app.waitUntil(() => model.catalogRequests > catalogReads);
  await app.wait(180);
  expect(model.messageRequests).toHaveLength(messageReads);
  expect(model.overviewRequests).toBe(overviewReads);
  model.overview.sessions[0].title = "Updated session";
  changed();
  changed("preferences");
  changed("catalog");
  await app.waitFor("text:Updated session");
  await app.wait(180);
  expect(model.messageRequests).toHaveLength(messageReads);
  expect(model.overviewRequests > overviewReads).toBe(true);
});

test("unchanged overview rows preserve identity and changed or removed rows remain reactive", async () => {
  const fake = fakeWorkbench();
  const bridge = fake.modules["oint-workbench"];
  const project = await bridge["Workbench.addProject"]("C:/fixture/project");
  await bridge["Workbench.createSession"](project.id);
  await bridge["Workbench.createSession"](project.id);
  const previous = fake.model.overview;
  const incoming = { ...previous, sequence: previous.sequence + 1, projects: previous.projects.map((row) => ({ ...row })), sessions: previous.sessions.map((row) => ({ ...row })) };
  const retained = reconcileOverview(previous, incoming);
  expect(retained.projects).toBe(previous.projects);
  expect(retained.sessions).toBe(previous.sessions);
  incoming.sessions[1].status = "running";
  const changed = reconcileOverview(previous, incoming);
  expect(changed.sessions[0]).toBe(previous.sessions[0]);
  expect(changed.sessions[1].status).toBe("running");
  expect(changed.sessions[1]).not.toBe(previous.sessions[1]);
  expect(reconcileOverview(previous, { ...incoming, sessions: [] }).sessions).toHaveLength(0);
  const restarted = { ...incoming, runtimeId: "new-runtime" };
  expect(reconcileOverview(previous, restarted)).toBe(restarted);
});

test("background session changes refresh sidebar notices without rereading the selected transcript", async () => {
  const fake = fakeWorkbench();
  const bridge = fake.modules["oint-workbench"];
  const project = await bridge["Workbench.addProject"]("C:/fixture/project");
  const selected = await bridge["Workbench.createSession"](project.id);
  const background = await bridge["Workbench.createSession"](project.id);
  fake.model.storage.set("oint:ui-preference:v1:selectedSession", selected.id);
  fake.model.storage.set("oint:ui-preference:v1:expandedProjects", JSON.stringify([project.id]));
  fake.model.storage.set("oint:ui-preferences-migrated:v1", "1");
  const app = await open("../App.tsx", { width: 1180, height: 780, modules: fake.modules });
  await app.waitFor("id:message-input");
  await app.wait(220);
  const messages = fake.model.messageRequests.length;
  const overview = fake.model.overviewRequests;
  const collaboration = fake.model.collaborationReads.length;
  background.status = "running";
  fake.changed("workspace", background.id);
  await app.waitFor(`id:navigation-project-session-${background.id}-loading`);
  background.status = "completed";
  fake.changed("workspace", background.id);
  await app.waitFor(`id:navigation-project-session-${background.id}-notice`);
  await app.wait(300);
  expect(fake.model.overviewRequests > overview).toBe(true);
  expect(fake.model.messageRequests).toHaveLength(messages);
  expect(fake.model.collaborationReads).toHaveLength(collaboration);
  selected.status = "running";
  fake.changed("workspace", selected.id);
  await app.waitUntil(() => fake.model.messageRequests.length > messages);
});

test("sorted history grouping keeps the same calendar groups without sorting twice", async () => {
  const fake = fakeWorkbench();
  const bridge = fake.modules["oint-workbench"];
  const project = await bridge["Workbench.addProject"]("C:/fixture/project");
  const first = await bridge["Workbench.createSession"](project.id);
  const second = await bridge["Workbench.createSession"](project.id);
  const now = new Date(2026, 11, 18, 12).getTime();
  const rows = [{ ...first, updatedAt: now - 10 * 86_400_000 }, { ...second, updatedAt: now }];
  const groups = groupSortedHistory(visibleSessions(rows), now);
  expect(groups.map((group) => [group.id, group.sessions.map((session) => session.id)])).toEqual([
    ["today", [second.id]],
    ["month", [first.id]],
  ]);
});
