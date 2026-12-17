import { expect, test } from "nsh/test";
import { clearBackendModelCacheForTests } from "../src/agents/models";
import type { Project, Session, SessionPage } from "../src/workbench";
import { groupHistory, isActive, sessionStatus, visibleSessions } from "../src/navigation/navigation";
import { latestWindow, olderWindow, type MessageWindow } from "../src/conversation/message-window";
import { backendChoices, sessionDefaults } from "../src/configuration";
import { createProjectAndSession, fakeWorkbench, openApp } from "./workbench";

test("renders an empty workbench, opens a project and creates a local session", async () => {
  const { app, model } = await openApp();
  expect(app.texts()).toContain("从一个项目开始");
  await createProjectAndSession(app);
  expect(model.overview.projects).toHaveLength(1);
  expect(model.overview.sessions).toHaveLength(1);
  expect(model.overview.sessions[0]).toMatchObject({ backend: "pi", model: "", permissionMode: "ask-for-approval", executionMode: "native" });
  expect(app.texts()).toContain("准备好开始了");
});

test("built-in agent tools persist independent automatic-call switches", async () => {
  const { app, model } = await openApp();
  await app.press("id:navigation-settings");
  await app.press("id:settings-tab-tools");
  await app.waitFor("id:toggle-builtin-tool-oint_delegate");
  expect(app.accessibility("id:toggle-builtin-tool-oint_delegate")?.checked).toBe("true");
  expect(app.accessibility("id:toggle-builtin-tool-oint_team")?.checked).toBe("true");

  await app.press("id:toggle-builtin-tool-oint_delegate");
  await app.waitUntil(() => model.preferences.get("builtinTool.oint_delegate") === "false");
  expect(app.accessibility("id:toggle-builtin-tool-oint_delegate")?.checked).toBe("false");
  expect(model.preferences.get("builtinTool.oint_team")).toBeUndefined();
});

test("project expansion and session selection track reactive navigation state", async () => {
  const { app } = await openApp();
  await createProjectAndSession(app);
  expect(app.accessibility("label:project")?.expanded).toBe(true);
  expect(app.shows("id:navigation-project-sessions-project-1")).toBe(true);
  expect(app.accessibility("id:navigation-project-session-session-2")?.selected).toBe(true);
  await app.press("label:project");
  expect(app.accessibility("label:project")?.expanded).toBe(false);
  expect(app.shows("id:navigation-project-sessions-project-1")).toBe(false);
  await app.press("label:project");
  expect(app.accessibility("label:project")?.expanded).toBe(true);
  expect(app.shows("id:navigation-project-sessions-project-1")).toBe(true);
  await app.press("id:navigation-new-session-project-1");
  await app.waitFor("id:navigation-project-session-session-3");
  expect(app.accessibility("id:navigation-project-session-session-2")?.selected).toBe(false);
  expect(app.accessibility("id:navigation-project-session-session-3")?.selected).toBe(true);
});

test("collapsed and expanded sidebar toggles stay aligned", async () => {
  const { app } = await openApp();
  const initialToggle = app.layout("id:navigation-collapse");
  const initialHeaderToggle = app.layout("id:toggle-sidebar");
  expect(initialToggle).not.toBeNull();
  expect(initialHeaderToggle).toBeNull();

  await app.press("id:navigation-collapse");
  const collapsedHeaderToggle = app.layout("id:toggle-sidebar");
  expect(collapsedHeaderToggle).not.toBeNull();

  await app.press("id:toggle-sidebar");
  const restoredToggle = app.layout("id:navigation-collapse");
  expect(restoredToggle).not.toBeNull();
  expect(Math.abs(restoredToggle!.x - initialToggle!.x) <= 1).toBe(true);
  expect(Math.abs(restoredToggle!.y - initialToggle!.y) <= 1).toBe(true);
});

test("sends a prompt, requests approval and settles the turn", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  await app.type("id:message-input", "hello from UI");
  await app.press("id:send-message");
  await app.waitFor("text:fixture: hello from UI");
  expect(app.texts()).toContain("hello from UI");
  model.turnBehavior = "approve";
  await app.type("id:message-input", "needs approval");
  await app.press("id:send-message");
  await app.waitFor("text:需要确认");
  await app.press("text:允许");
  await app.waitFor("text:fixture: approved");
  expect(app.texts()).not.toContain("需要确认");
});

test("a failed direct send keeps the draft and retries with its original command id", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  model.failNextStarts = 1;
  await app.type("id:message-input", "keep and retry this");
  await app.press("id:send-message");
  await app.waitFor("text:fixture send failed");
  expect(app.value("id:message-input")).toBe("keep and retry this");
  expect(model.startRequests).toHaveLength(1);

  await app.press("id:send-message");
  await app.waitFor("text:fixture: keep and retry this");
  expect(model.startRequests).toHaveLength(2);
  expect(model.startRequests[0].commandId).toBe(model.startRequests[1].commandId);
});

test("cancels a delayed turn", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  model.turnBehavior = "wait";
  await app.type("id:message-input", "cancel me");
  await app.press("id:send-message");
  await app.waitFor("id:cancel-turn");
  expect(app.accessibility("id:navigation-project-session-session-2-menu")?.description).toBe("执行中");
  await app.press("id:cancel-turn");
  await app.waitUntil(() => app.accessibility("id:navigation-project-session-session-2-menu")?.description === "已取消");
  expect(app.accessibility("id:navigation-project-session-session-2-menu")?.description).toBe("已取消");
  expect(app.shows("id:cancel-turn")).toBe(false);
});

test("queues, edits and removes messages while a turn is running", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  model.turnBehavior = "wait";
  await app.type("id:message-input", "first task");
  await app.press("id:send-message");
  await app.waitFor("id:cancel-turn");

  await app.type("id:message-input", "queued task");
  await app.press("id:queue-message");
  await app.waitFor("id:queued-messages");
  expect(app.texts()).toContain("queued task");

  await app.press("label:编辑待发送消息");
  expect(app.value("id:message-input")).toBe("queued task");
  expect(app.shows("id:queued-messages")).toBe(false);
});

test("failed queued sends stay visible until explicitly retried", async () => {
  const { app, model, changed } = await openApp();
  await createProjectAndSession(app);
  model.turnBehavior = "wait";
  await app.type("id:message-input", "first task");
  await app.press("id:send-message");
  await app.waitFor("id:cancel-turn");
  await app.type("id:message-input", "retry this task");
  await app.press("id:queue-message");
  await app.waitFor("id:queued-messages");

  model.turnBehavior = "complete";
  model.failNextStarts = 1;
  model.overview.sessions[0].status = "completed";
  model.turns.set("session-2", { activeTurnId: null, lastStatus: "completed" });
  changed();
  await app.waitFor("label:重试发送待发送消息");
  expect(app.texts()).toContain("fixture send failed");
  expect(app.texts()).toContain("retry this task");
  expect(model.startRequests).toHaveLength(2);

  const attemptedCommand = model.startRequests[1].commandId;
  await app.press("label:重试发送待发送消息");
  await app.waitFor("text:fixture: retry this task");
  expect(model.startRequests).toHaveLength(3);
  expect(model.startRequests[2].commandId).toBe(attemptedCommand);
  expect(app.shows("id:queued-messages")).toBe(false);
});

test("queued messages consume serially after a turn and stay scoped to their session", async () => {
  const { app, model, changed } = await openApp();
  await createProjectAndSession(app);
  model.turnBehavior = "wait";
  await app.type("id:message-input", "first task");
  await app.press("id:send-message");
  await app.waitFor("id:cancel-turn");
  await app.type("id:message-input", "second task");
  await app.press("id:queue-message");
  await app.type("id:message-input", "third task");
  await app.press("id:queue-message");
  await app.waitUntil(() => app.texts().includes("second task") && app.texts().includes("third task"));

  model.turnBehavior = "complete";
  model.overview.sessions[0].status = "completed";
  model.turns.set("session-2", { activeTurnId: null, lastStatus: "completed" });
  changed();
  await app.waitUntil(() => model.startRequests.length === 3);
  await app.waitFor("text:fixture: third task");
  expect(model.startRequests.map((item) => item.text)).toEqual(["first task", "second task", "third task"]);

  model.turnBehavior = "wait";
  await app.type("id:message-input", "session one active turn");
  await app.press("id:send-message");
  await app.waitFor("id:cancel-turn");
  await app.type("id:message-input", "session one queue");
  await app.press("id:queue-message");
  await app.press("id:navigation-new-session-project-1");
  await app.waitUntil(() => model.overview.sessions.length === 2);
  const secondSessionId = model.overview.sessions[1].id;
  await app.waitFor(`id:navigation-project-session-${secondSessionId}`);
  expect(app.shows("id:queued-messages")).toBe(false);
  await app.press("id:navigation-project-session-session-2");
  await app.waitFor("text:session one queue");
  expect(app.shows("id:queued-messages")).toBe(true);
});

test("stopping an active turn pauses its queue until the user resumes it", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  model.turnBehavior = "wait";
  await app.type("id:message-input", "first task");
  await app.press("id:send-message");
  await app.waitFor("id:cancel-turn");
  await app.type("id:message-input", "keep this queued");
  await app.press("id:queue-message");
  await app.press("id:cancel-turn");
  await app.waitFor("id:resume-queued-messages");
  expect(model.startRequests).toHaveLength(1);

  model.turnBehavior = "complete";
  await app.press("id:resume-queued-messages");
  await app.waitFor("text:fixture: keep this queued");
  expect(model.startRequests.map((item) => item.text)).toEqual(["first task", "keep this queued"]);
});

test("immediate queued send cancels the active turn before dispatching the selected message", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  model.turnBehavior = "wait";
  await app.type("id:message-input", "current turn");
  await app.press("id:send-message");
  await app.waitFor("id:cancel-turn");
  await app.type("id:message-input", "send this immediately");
  await app.press("id:queue-message");
  await app.waitFor("label:立即发送待发送消息");

  model.turnBehavior = "complete";
  await app.press("label:立即发送待发送消息");
  await app.waitFor("text:fixture: send this immediately");
  expect(model.startRequests.map((item) => item.text)).toEqual(["current turn", "send this immediately"]);
  expect(app.shows("id:queued-messages")).toBe(false);
});

test("renames and archives a session, then restores it from history", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  await app.press("id:navigation-history-session-session-2-menu");
  await app.press("id:navigation-history-session-session-2-rename");
  await app.clear("id:session-rename-title");
  await app.type("id:session-rename-title", "Renamed session");
  await app.press("id:session-rename-dialog-confirm");
  await app.waitFor("text:Renamed session");
  await app.press("id:navigation-history-session-session-2-menu");
  await app.press("id:navigation-history-session-session-2-archive");
  await app.waitUntil(() => model.overview.sessions[0]?.archived === true);
  await app.press("label:显示已归档会话");
  await app.waitFor("text:Renamed session");
  await app.press("id:navigation-history-session-session-2");
  await app.waitFor("id:message-input");
  expect(app.enabled("id:message-input")).toBe(false);
  expect(app.enabled("id:send-message")).toBe(false);
  expect(app.texts()).toContain("已归档会话为只读");
  await app.press("id:navigation-history-session-session-2-menu");
  await app.press("id:navigation-history-session-session-2-archive");
  await app.waitUntil(() => model.overview.sessions[0]?.archived === false);
  await app.press("label:显示最近会话");
  await app.waitFor("text:Renamed session");
});

test("scrolling toward history loads an exclusive page without losing the latest reading anchor", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  const initialRequests = model.messageRequests.length;
  for (let index = 1; index <= 22; index++) {
    await app.type("id:message-input", `bulk ${index}`);
    await app.press("id:send-message");
    await app.waitUntil(() => model.messages.get("session-2")?.filter((message) => message.role === "user").length === index);
    await app.waitFor("id:message-input");
  }
  await app.waitUntil(() => model.messageRequests.length > initialRequests);
  await app.waitFor("text:fixture: bulk 22");
  expect(model.messageRequests.at(-1)?.before).toBeNull();
  await app.scroll("id:message-list", -50000);
  await app.waitFor("id:latest-messages");
  await app.waitUntil(() => model.messageRequests.some((request) => request.sessionId === "session-2" && request.before === 5));
  expect(model.messageRequests.at(-1)?.before).toBe(5);
  await app.waitFor("text:bulk 1");
  expect(app.shows("text:fixture: bulk 22")).toBe(false);
  await app.press("id:latest-messages");
  await app.waitFor("text:fixture: bulk 22");
  expect(app.shows("id:latest-messages")).toBe(false);
});

test("browses registered project files and shows a bounded text preview", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  model.files.set("project-1:README.md", "# local fixture\n");
  await app.press("id:navigation-project-menu-project-1");
  await app.press("id:project-browse");
  await app.waitFor("text:README.md");
  await app.press("text:README.md");
  await app.waitFor("text:# local fixture");
  await app.press("id:inspector-preview-back");
  await app.waitFor("text:src");
  await app.press("text:src");
  await app.waitFor("text:main.rs");
});

test("previews supported project images without treating them as text files", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-files");
  expect(app.shows("id:inspector-file-project")).toBe(false);
  expect(app.shows("id:inspector-files-refresh")).toBe(false);
  await app.press("id:inspector-file-screenshot.png");
  await app.waitFor("id:inspector-file-image");
  expect(model.imageReads).toBe(1);
  expect(model.fileReads).toBe(0);
  await app.press("id:inspector-preview-back");
  await app.waitFor("id:inspector-file-list");
});

test("panel visibility is persisted as a local preference", async () => {
  const { app, model } = await openApp();
  await app.press("id:toggle-inspector");
  await app.waitUntil(() => model.preferences.get("inspectorOpen") === "false");
  await app.press("id:toggle-inspector");
  await app.waitUntil(() => model.preferences.get("inspectorOpen") === "true");
});

async function openCliSettings(app: Awaited<ReturnType<typeof openApp>>["app"]) {
  await app.press("id:navigation-settings");
  await app.press("id:settings-tab-cli");
  await app.waitFor("id:default-backend");
}

test("CLI defaults save on selection while catalog refresh is running", async () => {
  const { app, model } = await openApp();
  await openCliSettings(app);
  await app.press("id:default-backend");
  await app.press("text:Pi");
  let release!: () => void;
  model.catalogGate = new Promise<void>((resolve) => { release = resolve; });
  const refreshAction = app.press("id:refresh-agents");
  await app.waitUntil(() => model.catalogRefreshes === 1);
  expect(app.enabled("id:refresh-agents")).toBe(false);
  await app.waitUntil(() => model.defaultChanges.length === 1);
  expect(app.texts()).toContain("检测中…");
  release();
  await refreshAction;
  await app.waitUntil(() => app.enabled("id:refresh-agents"));
  expect(model.defaultChanges.at(-1)).toEqual({ backend: "pi", permissionMode: "ask-for-approval" });
  expect(model.catalogRefreshes).toBe(1);
});

test("CLI settings save default selections and new sessions inherit backend without a pinned model", async () => {
  const { app, model } = await openApp((model) => {
    const codex = model.catalog.backends.find((item) => item.id === "codex")!;
    Object.assign(codex, { available: true, executablePath: "C:/fixture/codex.exe", status: "available", defaultModel: "fixture-model" });
  });
  await openCliSettings(app);
  await app.press("id:default-backend");
  await app.press("text:Codex");
  await app.waitUntil(() => model.defaultChanges.length === 1);
  await app.press("id:settings-close");
  await createProjectAndSession(app);
  expect(model.overview.sessions[0]).toMatchObject({ backend: "codex", model: "", permissionMode: "ask-for-approval", executionMode: "native" });
  expect(app.texts()).toContain("fixture-model");
  await app.press("id:session-model");
  expect(app.shows("id:session-permission")).toBe(true);
  await app.press("id:session-permission");
  expect(app.texts()).toContain("请求批准");
  await app.press("text:自动编辑");
  await app.waitUntil(() => model.overview.sessions[0].permissionMode === "auto-edit");
  await app.press("id:session-model");
  await app.press("id:session-permission");
  await app.press("text:请求批准");
  await app.waitUntil(() => model.overview.sessions[0].permissionMode === "ask-for-approval");
  await openCliSettings(app);
  expect(app.texts()).toContain("Codex");
  expect(app.texts()).toContain("请求批准");
  expect(model.defaultChanges).toHaveLength(1);
});

test("backend path model and enablement edits survive refresh and settings reopening", async () => {
  const { app, model } = await openApp((model) => {
    const claude = model.catalog.backends.find((item) => item.id === "claude")!;
    Object.assign(claude, { available: true, executablePath: "C:/fixture/claude.exe", status: "available" });
  });
  await openCliSettings(app);
  await app.waitFor("id:backend-version-claude");
  expect(app.texts()).toContain("Claude Code");
  expect(app.texts()).toContain("1.2.3");
  await app.press("id:edit-backend-claude");
  await app.waitFor("id:edit-backend-dialog-claude");
  await app.type("id:backend-path-claude", "C:/fixture/claude.cmd");
  await app.press("id:edit-backend-dialog-claude-confirm");
  await app.press("id:refresh-agents");
  await app.waitUntil(() => app.enabled("id:refresh-agents"));
  await app.press("id:edit-backend-claude");
  await app.waitFor("id:edit-backend-dialog-claude");
  expect(app.value("id:backend-path-claude")).toBe("C:/fixture/claude.cmd");
  await app.press("id:edit-backend-dialog-claude-cancel");
  expect(model.backendChanges.at(-1)).toEqual({ backend: "claude", enabled: true, path: "C:/fixture/claude.cmd", model: "" });
  await app.press("id:settings-close");
  await openCliSettings(app);
  await app.press("id:edit-backend-claude");
  await app.waitFor("id:edit-backend-dialog-claude");
  expect(app.value("id:backend-path-claude")).toBe("C:/fixture/claude.cmd");
  await app.press("id:edit-backend-dialog-claude-cancel");
  await app.press("id:toggle-backend-claude");
  await app.waitUntil(() => model.backendChanges.length === 2);
  expect(model.catalog.backends.find((item) => item.id === "claude")!.enabled).toBe(false);
});

test("session composer configures backend model and permissions without running native CLIs", async () => {
  const { app, model } = await openApp((model) => {
    model.catalog.defaultBackend = "pi";
    const codex = model.catalog.backends.find((item) => item.id === "codex")!;
    Object.assign(codex, { available: true, status: "available", defaultModel: "fixture-model" });
    model.modelCatalogs.set("codex", { models: ["fixture-model", "test-model-next"].map((id) => ({ id, label: id, description: "CLI test catalog", aliases: [], reasoningEfforts: ["low", "high"], defaultReasoningEffort: "low" })), defaultModel: "fixture-model", defaultReasoningEffort: "low" });
  });
  await createProjectAndSession(app);
  await app.press("id:session-model");
  expect(app.enabled("id:session-backend-choice-claude")).toBe(false);
  await app.press("id:session-backend-choice-codex");
  await app.waitUntil(() => app.enabled("id:model-choice-fixture-model"));
  await app.press("id:model-choice-fixture-model");
  await app.waitUntil(() => model.overview.sessions[0].backend === "codex");
  await app.press("id:session-model");
  await app.type("id:model-search", "test-model-next");
  await app.waitUntil(() => app.enabled("id:model-choice-test-model-next"));
  await app.press("id:model-choice-test-model-next");
  await app.waitFor("text:test-model-next");
  expect(app.texts()).toContain("Low");
  expect(model.overview.sessions[0].executionMode).toBe("native");
  expect(model.sessionChanges.at(-1)).toMatchObject({ backend: "codex", model: "test-model-next", permissionMode: "ask-for-approval" });
  await app.press("id:session-model");
  await app.waitUntil(() => app.enabled("id:reasoning-choice-high"));
  await app.press("id:reasoning-choice-high");
  await app.waitUntil(() => model.overview.sessions[0].reasoningEffort === "high");
  await app.press("id:session-model");
  await app.press("id:session-permission");
  await app.press("text:完全访问");
  await app.waitUntil(() => model.overview.sessions[0].permissionMode === "full-access");
  expect(model.sessionChanges.at(-1)).toMatchObject({ backend: "codex", model: "test-model-next", reasoningEffort: "high", permissionMode: "full-access" });
});

test("model picker serves persisted catalogs while quietly refreshing", async () => {
  clearBackendModelCacheForTests();
  const { app, model } = await openApp((model) => {
    model.catalog.defaultBackend = "pi";
    const pi = model.catalog.backends.find((item) => item.id === "pi")!;
    Object.assign(pi, { defaultModel: "cached-model" });
    model.modelCatalogs.set("pi", { models: [{ id: "cached-model", label: "Cached model", description: "", aliases: [], reasoningEfforts: [], defaultReasoningEffort: "" }], defaultModel: "cached-model", defaultReasoningEffort: "" });
  });
  await createProjectAndSession(app);
  await app.press("id:session-model");
  await app.waitUntil(() => model.modelRequests.some((request) => request.backend === "pi"));
  await app.waitUntil(() => app.enabled("id:model-choice-cached-model"));
  expect(app.texts()).not.toContain("正在读取 CLI 选项…");
  await app.press("id:model-dismiss");
  clearBackendModelCacheForTests();
});

test("selected session configuration remains visible and is never silently rerouted when its CLI disappears", async () => {
  const { app, model } = await openApp((model) => {
    model.catalog.defaultBackend = "pi";
    const codex = model.catalog.backends.find((item) => item.id === "codex")!;
    Object.assign(codex, { available: true, status: "available", executablePath: "C:/fixture/codex.exe" });
    model.modelCatalogs.set("codex", { models: [{ id: "fixture-model", label: "fixture-model", description: "", aliases: [], reasoningEfforts: [], defaultReasoningEffort: "" }], defaultModel: "fixture-model", defaultReasoningEffort: "" });
  });
  await createProjectAndSession(app);
  await app.press("id:session-model");
  await app.press("id:session-backend-choice-codex");
  await app.waitUntil(() => app.enabled("id:model-choice-fixture-model"));
  await app.press("id:model-choice-fixture-model");
  await app.waitUntil(() => model.overview.sessions[0].backend === "codex");
  const changesBeforeRediscovery = model.sessionChanges.length;
  Object.assign(model.catalog.backends.find((item) => item.id === "codex")!, { available: false, executablePath: "", status: "unavailable" });
  await openCliSettings(app);
  await app.press("id:refresh-agents");
  await app.waitUntil(() => app.enabled("id:refresh-agents"));
  await app.press("id:settings-close");
  expect(model.overview.sessions[0].backend).toBe("codex");
  expect(model.sessionChanges).toHaveLength(changesBeforeRediscovery);
  await app.press("id:session-model");
  expect(app.enabled("id:session-backend-choice-codex")).toBe(false);
});

test("session permissions remain configurable when the real CLI model catalog fails", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  model.modelError = "无法读取 CLI 模型目录";
  await app.press("id:session-model");
  await app.press("id:model-refresh");
  await app.waitUntil(() => app.texts().includes("无法读取 CLI 模型目录"));
  expect(app.texts()).not.toContain("默认（跟随 CLI）");
  expect(app.enabled("id:session-permission")).toBe(true);
  await app.press("id:session-permission");
  await app.press("text:完全访问");
  await app.waitUntil(() => model.overview.sessions[0].permissionMode === "full-access");
  expect(model.sessionChanges.at(-1)).toMatchObject({ backend: "pi", model: "", reasoningEffort: "", permissionMode: "full-access" });
});

test("project icon edits persist and reopen with the saved choice checked", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  await app.press("id:navigation-project-menu-project-1");
  await app.press("id:project-edit");
  await app.press("id:project-edit-icon");
  await app.press("id:project-edit-icon-code");
  await app.press("id:project-edit-dialog-confirm");
  await app.waitUntil(() => model.overview.projects[0].icon === "code");
  await app.press("id:navigation-project-menu-project-1");
  await app.press("id:project-edit");
  await app.press("id:project-edit-icon");
  expect(app.accessibility("id:project-edit-icon-code")?.checked).toBe("true");
});

test("catalog failures are visible and can be retried without changing saved defaults", async () => {
  const { app, model } = await openApp();
  model.catalogError = "passive discovery failed";
  await openCliSettings(app);
  await app.waitFor("text:passive discovery failed");
  expect(model.defaultChanges).toHaveLength(0);
  model.catalogError = "";
  await app.press("id:refresh-agents");
  await app.waitUntil(() => app.enabled("id:refresh-agents"));
  expect(app.texts()).not.toContain("passive discovery failed");
});

test("backend choices exclude fixture and reject missing or disabled native backends", () => {
  const { model } = fakeWorkbench();
  const claude = model.catalog.backends.find((item) => item.id === "claude")!;
  const codex = model.catalog.backends.find((item) => item.id === "codex")!;
  Object.assign(claude, { available: true, enabled: false });
  Object.assign(codex, { available: true, defaultModel: "fallback-model" });
  expect(backendChoices(model.catalog).filter((item) => item.value === "fixture")).toHaveLength(0);
  expect(backendChoices(model.catalog).find((item) => item.value === "claude")!.disabled).toBe(true);
  expect(sessionDefaults(model.catalog)).toEqual({ backend: "codex", model: "", permissionMode: "ask-for-approval" });
  model.catalog.defaultBackend = "pi";
  expect(sessionDefaults(model.catalog).backend).toBe("pi");
});

test("navigation filters by project and archive state and groups local calendar dates", () => {
  const project: Project = { id: "p", name: "Alpha workspace", path: "C:/Alpha", icon: "folder" };
  const session = (id: string, updatedAt: number, archived = false): Session => ({
    id,
    projectId: project.id,
    title: `Session ${id}`,
    backend: "pi",
    model: "",
    reasoningEffort: "",
    permissionMode: "ask-for-approval",
    executionMode: "native",
    status: "idle",
    createdAt: updatedAt,
    updatedAt,
    archived,
  });
  const today = new Date(2026, 2, 9, 12).getTime();
  const yesterday = new Date(2026, 2, 8, 12).getTime();
  const items = [session("b", today), session("a", today), session("old", yesterday, true), { ...session("child", today), collaborationRootId: "a" }];
  expect(isActive("awaitingApproval")).toBe(true);
  expect(isActive("awaiting_approval")).toBe(false);
  expect(sessionStatus("awaitingApproval")).toBe("等待审批");
  expect(visibleSessions(items, "alpha", false, [project]).map((item) => item.id)).toEqual(["a", "b"]);
  expect(visibleSessions(items, "", true, [project]).map((item) => item.id)).toEqual(["old"]);
  expect(items.map((item) => item.id)).toEqual(["b", "a", "old", "child"]);
  const groups = groupHistory(items.filter((item) => !item.collaborationRootId), today);
  expect(groups[0].label).toBe("今天");
  expect(groups[0].sessions.map((item) => item.id)).toEqual(["a", "b"]);
  expect(groups[1].label).toBe("昨天");
});

test("message windows prepend exclusive older pages and keep update location", () => {
  const page = (start: number, count: number, nextBefore: number | null): SessionPage => ({
    runtimeId: "runtime",
    sequence: 1,
    sessionId: "session",
    items: Array.from({ length: count }, (_, index) => ({
      id: `m${start + index}`,
      sequence: start + index,
      role: "user",
      createdAt: 0, turnId: "", turnStartedAt: null, turnFinishedAt: null, backend: "fixture", turnStatus: "completed",
      toolName: "", toolStatus: "", toolInput: "", toolInputBytes: 0, contentVersion: 0,
      text: `${start + index}`,
      textBytes: 1,
      textTruncated: false,
    })),
    nextBefore,
    approvals: [],
    activeTurnId: null,
    lastStatus: "idle",
    error: null,
  });
  const latest = page(81, 40, 81);
  const window: MessageWindow = latestWindow(latest);
  const prepended = olderWindow(window, page(41, 40, 41));
  expect(prepended.items.map((item) => item.sequence)).toEqual(Array.from({ length: 80 }, (_, i) => i + 41));
  expect(prepended.nextBefore).toBe(41);
  const full = olderWindow(prepended, page(1, 40, null));
  expect(full.items).toHaveLength(120);
  expect(full.items[0].sequence).toBe(1);
  expect(full.atLatest).toBe(false);
  const refreshedWhileReading = latestWindow(page(121, 40, 121), full);
  expect(refreshedWhileReading.items[0].sequence).toBe(1);
  expect(refreshedWhileReading.items.at(-1)?.sequence).toBe(120);
  expect(refreshedWhileReading.lastStatus).toBe("idle");
});
