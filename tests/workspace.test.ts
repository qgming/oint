import { afterEach, expect, open, test } from "nsh/test";
import { setLocale } from "nsh/i18n";
import { resolve } from "path";
import { pathToFileURL } from "url";
import { pasteAttachments } from "../src/conversation/attachments";
import { clearBackendModelCacheForTests } from "../src/agents/models";
import type { Message, Project, Session, SessionPage } from "../src/workbench";
import { groupSortedHistory, isActive, sessionStatus, visibleSessions } from "../src/navigation/navigation";
import { latestWindow, olderWindow, type MessageWindow } from "../src/conversation/message-window";
import { backendChoices, sessionDefaults } from "../src/configuration";
import { applyLanguage } from "../src/i18n";
import { UI_PREFERENCE_PREFIX } from "../src/preferences";
import { createProjectAndSession, fakeWorkbench, openApp } from "./workbench";

setLocale("zh-CN");
afterEach(() => { applyLanguage("zh-CN"); });

test("renders an empty workbench, opens a project and creates a local session", async () => {
  const { app, model } = await openApp();
  expect(app.texts()).toContain("我们要构建什么？");
  expect(app.texts()).not.toContain("准备好开始了");
  expect(app.texts()).not.toContain("描述你的任务，Agent 会在这个项目中工作。");
  await createProjectAndSession(app);
  expect(model.overview.projects).toHaveLength(1);
  expect(model.overview.sessions).toHaveLength(1);
  expect(model.overview.sessions[0]).toMatchObject({ backend: "pi", model: "", permissionMode: "ask-for-approval", executionMode: "native" });
  expect(app.texts()).toContain("你想让我们在project中构建什么？");
});

test("blank conversation sends into a user-home session outside projects", async () => {
  const { app, model } = await openApp();
  await app.type("id:message-input", "start from home");
  await app.press("id:send-message");
  await app.waitFor("text:fixture: start from home");
  expect(model.overview.projects).toHaveLength(0);
  expect(model.overview.sessions).toHaveLength(1);
  expect(model.overview.sessions[0]).toMatchObject({ projectId: "", title: "新会话" });
});

test("sidebar new session creates a user-home conversation without a project", async () => {
  const { app, model } = await openApp();
  await app.press("id:navigation-new-session");
  await app.waitFor("id:message-input");
  expect(model.overview.projects).toHaveLength(0);
  expect(model.overview.sessions).toHaveLength(1);
  expect(model.overview.sessions[0]?.projectId).toBe("");
});

test("saved English preference renders the workbench and settings in English", async () => {
  const { app } = await openApp((model) => {
    model.storage.set("oint:ui-preference:v1:language", "en");
    model.storage.set("oint:ui-preferences-migrated:v1", "1");
  });
  expect(app.texts()).toContain("What should we build?");
  expect(app.texts()).not.toContain("我们要构建什么？");
  await app.press("id:navigation-settings");
  await app.press("id:settings-tab-general");
  await app.waitFor("id:settings-language");
  expect(app.texts()).toContain("General");
  expect(app.texts()).toContain("Appearance");
  expect(app.texts()).toContain("Language");
  expect(app.texts()).toContain("Theme");
  applyLanguage("zh-CN");
});

test("general settings group language below appearance", async () => {
  const { app } = await openApp();
  await app.press("id:navigation-settings");
  await app.waitFor("id:settings-language");
  expect(app.texts()).toContain("外观");
  expect(app.texts()).toContain("语言");
  const appearance = app.layout("id:settings-appearance-card");
  const themeStyle = app.layout("id:settings-theme-style-card");
  const language = app.layout("id:settings-language-card");
  expect(appearance).not.toBeNull();
  expect(themeStyle).not.toBeNull();
  expect(language).not.toBeNull();
  expect(themeStyle!.y).toBeGreaterThan(appearance!.y);
  expect(language!.y).toBeGreaterThan(themeStyle!.y);
});

test("settings language switches the app to English and persists", async () => {
  const { app, model } = await openApp();
  await app.press("id:navigation-settings");
  await app.press("id:settings-tab-general");
  await app.waitFor("id:settings-language");
  expect(app.texts()).toContain("通用");
  await app.press("id:settings-language");
  await app.waitFor("text:English");
  await app.press("text:English");
  await app.waitUntil(() => model.uiPreferences.get("language") === "en");
  await app.waitUntil(() => app.texts().includes("General"));
  expect(app.texts()).toContain("Language");
  expect(app.texts()).toContain("Theme");
  expect(app.texts()).not.toContain("通用");
  await app.press("id:settings-language");
  await app.waitFor("text:简体中文");
  await app.press("text:简体中文");
  await app.waitUntil(() => model.uiPreferences.get("language") === "zh-CN");
  await app.waitUntil(() => app.texts().includes("通用"));
});

test("built-in agent tools group cards under section headings and persist independent automatic-call switches", async () => {
  const { app, model } = await openApp();
  await app.press("id:navigation-settings");
  await app.press("id:settings-tab-tools");
  await app.waitFor("id:toggle-builtin-tool-oint_swarm");
  expect(app.shows("id:settings-tools-group-collaboration")).toBe(true);
  expect(app.shows("id:settings-tools-group-resources")).toBe(true);
  expect(app.shows("id:settings-tools-group-progress")).toBe(true);
  expect(app.shows("id:settings-tools-group-runtime")).toBe(true);
  expect(app.texts()).toContain("协作");
  expect(app.texts()).toContain("资料");
  expect(app.texts()).toContain("任务与进度");
  expect(app.texts()).toContain("运行");
  expect(app.texts()).toContain("oint_swarm");
  expect(app.texts()).toContain("oint_skills");
  expect(app.accessibility("id:toggle-builtin-tool-oint_swarm")?.checked).toBe("true");
  expect(app.accessibility("id:toggle-builtin-tool-oint_board_post")?.checked).toBe("true");
  expect(app.accessibility("id:toggle-builtin-tool-oint_board_read")?.checked).toBe("true");
  expect(app.accessibility("id:toggle-builtin-tool-oint_delegate")?.checked).toBe("true");

  await app.press("id:toggle-builtin-tool-oint_delegate");
  await app.waitUntil(() => model.preferences.get("builtinTool.oint_delegate") === "false");
  expect(app.accessibility("id:toggle-builtin-tool-oint_delegate")?.checked).toBe("false");
  expect(model.preferences.get("builtinTool.oint_swarm")).toBeUndefined();
  expect(app.window("builtin-tool-details").state()).toBe(null);
  await app.press("id:toggle-builtin-tool-oint_skills");
  await app.waitUntil(() => model.preferences.get("builtinTool.oint_skills") === "false");
  expect(app.window("builtin-tool-details").state()).toBe(null);
});

test("built-in tool cards open a separate detail window", async () => {
  const { app, model } = await openApp();
  await app.press("id:navigation-settings");
  await app.press("id:settings-tab-tools");
  await app.press("id:builtin-tool-oint_delegate");
  await app.waitFor("id:builtin-tool-details-page");
  expect(app.windowIds()).toContain("builtin-tool-details");
  await app.waitFor("id:builtin-tool-definition-content");
  expect(model.toolDefinitionRequests).toContain("oint_delegate");
  const displayed = app.texts().join("\n");
  expect(displayed).toContain("Original Agent definition for oint_delegate.");
  expect(displayed).toContain("inputSchema");
  expect(displayed).toContain("oint_tools");
  expect(app.layout("id:builtin-tool-definition")!.height).toBeGreaterThan(200);
  await app.window("builtin-tool-details").pressClose();
  await app.waitUntil(() => app.window("builtin-tool-details").state() === null);
  expect(app.window("settings").state()).not.toBe(null);
});

test("built-in tool switches refresh external preference changes without opening a detail window", async () => {
  const { app, model, changed } = await openApp();
  await app.press("id:navigation-settings");
  await app.press("id:settings-tab-tools");
  await app.waitUntil(() => app.accessibility("id:toggle-builtin-tool-oint_skills")?.disabled === false);
  model.preferences.set("builtinTool.oint_skills", "false");
  changed("preferences");
  await app.waitUntil(() => app.accessibility("id:toggle-builtin-tool-oint_skills")?.checked === "false");
  expect(app.window("builtin-tool-details").state()).toBe(null);
  await app.press("id:toggle-builtin-tool-oint_skills");
  await app.waitUntil(() => model.preferences.get("builtinTool.oint_skills") === "true");
  expect(app.accessibility("id:toggle-builtin-tool-oint_skills")?.checked).toBe("true");
});

test("built-in web search settings persist free sources, language and timeout", async () => {
  const { app, model } = await openApp();
  await app.press("id:navigation-settings");
  await app.press("id:settings-tab-tools");
  await app.waitFor("id:builtin-tool-oint_search");
  expect(app.accessibility("id:toggle-builtin-tool-oint_search")?.checked).toBe("true");
  await app.press("id:builtin-tool-oint_search");
  await app.waitFor("id:builtin-tool-details-page");
  await app.press("id:builtin-tool-tab-configuration");
  await app.waitFor("id:builtin-tool-parameters");
  expect(app.texts().some((text) => text.includes("API 来源默认不启用"))).toBe(true);
  expect(app.accessibility("id:toggle-search-source-bing")?.checked).toBe("true");
  expect(app.accessibility("id:toggle-search-source-baidu")?.checked).toBe("true");
  expect(app.accessibility("id:toggle-search-source-sogou")?.checked).toBe("true");
  expect(app.accessibility("id:toggle-search-source-360")?.checked).toBe("true");
  await app.press("id:toggle-search-source-360");
  await app.waitUntil(() => model.preferences.get("builtinTool.oint_search.sources") === "bing,baidu,sogou");
  await app.press("id:search-language");
  await app.waitFor("text:中文");
  await app.press("text:中文");
  await app.waitUntil(() => model.preferences.get("builtinTool.oint_search.language") === "zh");
  await app.press("id:search-timeout");
  await app.waitFor("text:15 秒");
  await app.press("text:15 秒");
  await app.waitUntil(() => model.preferences.get("builtinTool.oint_search.timeoutSeconds") === "15");
});

test("built-in tool search setting rolls back when its preference write fails", async () => {
  const { app, model } = await openApp();
  await app.press("id:navigation-settings");
  await app.press("id:settings-tab-tools");
  await app.press("id:builtin-tool-oint_search");
  await app.press("id:builtin-tool-tab-configuration");
  await app.waitFor("id:toggle-search-source-360");
  model.preferenceWriteError = "fixture preference write failed";
  await app.press("id:toggle-search-source-360");
  await app.waitFor("text:fixture preference write failed");
  expect(app.accessibility("id:toggle-search-source-360")?.checked).toBe("true");
  expect(model.preferences.get("builtinTool.oint_search.sources")).toBeUndefined();
});

test("tool definitions retry failures and refresh when a detail window is reused", async () => {
  const { app, model } = await openApp((model) => { model.toolDefinitionError = "Definition is temporarily unavailable."; });
  await app.press("id:navigation-settings");
  await app.press("id:settings-tab-tools");
  await app.press("id:builtin-tool-oint_skills");
  await app.waitFor("id:builtin-tool-definition-retry");
  expect(app.texts().join("\n")).toContain("Definition is temporarily unavailable.");
  model.toolDefinitionError = "";
  await app.press("id:builtin-tool-definition-retry");
  await app.waitFor("id:builtin-tool-definition-content");
  expect(app.texts("id:builtin-tool-definition-content").join("\n")).toContain("Original Agent definition for oint_skills.");

  await app.press("id:builtin-tool-oint_search");
  await app.waitUntil(() => app.texts("id:builtin-tool-definition-content").join("\n").includes("Original Agent definition for oint_search."));
  await app.press("id:builtin-tool-tab-configuration");
  await app.waitFor("id:builtin-tool-search-options");
  await app.press("id:builtin-tool-oint_fetch");
  await app.waitUntil(() => app.texts("id:builtin-tool-definition-content").join("\n").includes("Original Agent definition for oint_fetch."));
  expect(app.texts("id:builtin-tool-definition-content").join("\n")).not.toContain("Original Agent definition for oint_search.");
  await app.press("id:builtin-tool-tab-configuration");
  await app.waitFor("id:builtin-tool-fetch-options");
  expect(app.shows("id:builtin-tool-search-options")).toBe(false);
});

test("progress tool keeps the automatic checkpoint setting and refreshes its definition", async () => {
  const { app, model } = await openApp();
  await app.press("id:navigation-settings");
  await app.press("id:settings-tab-tools");
  expect(app.shows("id:builtin-tool-oint_checkpoint")).toBe(false);
  await app.press("id:builtin-tool-oint_todo");
  await app.waitFor("id:builtin-tool-definition-content");
  await app.press("id:builtin-tool-tab-configuration");
  await app.waitFor("id:toggle-builtin-tool-oint_checkpoint");
  await app.press("id:toggle-builtin-tool-oint_checkpoint");
  await app.waitUntil(() => model.preferences.get("builtinTool.oint_checkpoint") === "false");
  expect(app.accessibility("id:toggle-builtin-tool-oint_checkpoint")?.checked).toBe("false");
});

test("paid web search sources stay off until a key is saved and can be removed", async () => {
  const { app, model } = await openApp();
  await app.press("id:navigation-settings");
  await app.press("id:settings-tab-tools");
  await app.press("id:builtin-tool-oint_search");
  await app.waitFor("id:builtin-tool-details-page");
  await app.press("id:builtin-tool-tab-configuration");
  expect(app.accessibility("id:toggle-search-source-tavily")?.checked).toBe("false");
  expect(app.accessibility("id:toggle-search-source-anysearch")?.checked).toBe("false");
  await app.type("id:search-key-tavily", "fixture-tavily-key");
  await app.press("id:save-search-key-tavily");
  await app.waitUntil(() => model.searchCredentials.get("tavily") === "fixture-tavily-key");
  expect(app.accessibility("id:toggle-search-source-tavily")?.checked).toBe("false");
  await app.press("id:toggle-search-source-tavily");
  await app.waitUntil(() => model.preferences.get("builtinTool.oint_search.sources")?.includes("tavily") === true);
  expect(app.accessibility("id:toggle-search-source-tavily")?.checked).toBe("true");
  expect([...model.preferences.values()].some((value) => value.includes("fixture-tavily-key"))).toBe(false);
  await app.press("id:remove-search-key-tavily");
  await app.waitUntil(() => !model.searchCredentials.has("tavily"));
  expect(app.accessibility("id:toggle-search-source-tavily")?.checked).toBe("false");
});

test("built-in web fetch settings persist timeout and content limit", async () => {
  const { app, model } = await openApp();
  await app.press("id:navigation-settings");
  await app.press("id:settings-tab-tools");
  await app.waitFor("id:builtin-tool-oint_fetch");
  expect(app.accessibility("id:toggle-builtin-tool-oint_fetch")?.checked).toBe("true");
  await app.press("id:builtin-tool-oint_fetch");
  await app.waitFor("id:builtin-tool-details-page");
  await app.press("id:builtin-tool-tab-configuration");
  await app.waitFor("id:builtin-tool-parameters");
  expect(app.texts().some((text) => text.includes("最多跟随 5 次重定向"))).toBe(true);
  await app.press("id:fetch-timeout");
  await app.waitFor("text:15 秒");
  await app.press("text:15 秒");
  await app.waitUntil(() => model.preferences.get("builtinTool.oint_fetch.timeoutSeconds") === "15");
  await app.press("id:fetch-max-chars");
  const twelveThousand = app.texts().find((text) => text.includes("12") && text.includes("字符"));
  expect(!!twelveThousand).toBe(true);
  await app.press(`text:${twelveThousand}`);
  await app.waitUntil(() => model.preferences.get("builtinTool.oint_fetch.maxChars") === "12000");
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

test("picks image and document attachments, removes one, then sends image-only and restores cards", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZV8AAAAASUVORK5CYII=";
  const imageBytes = new Uint8Array(Buffer.from(png, "base64"));
  const documentBytes = new TextEncoder().encode("# hello");
  app.onPick((pick) => {
    expect(pick.kind).toBe("files");
    expect(pick.multiple).toBe(true);
    expect(pick.limit).toBe(100);
    expect(pick.maxSize).toBe(10 * 1024 * 1024);
    expect(pick.filters).toHaveLength(0);
    return [
      { name: "photo.png", type: "image/png", data: imageBytes },
      { name: "notes.md", type: "text/plain", data: documentBytes },
    ];
  });
  await app.press("id:composer-attach");
  expect(app.texts()).toContain("添加文件");
  expect(app.texts()).toContain("添加图片");
  expect(app.texts()).toContain("画板绘制");
  await app.press("id:composer-attach-file");
  await app.waitFor("id:composer-attachments");
  expect(model.importedAttachments.map((item) => [item.name, item.mediaType])).toEqual([["photo.png", "image/png"], ["notes.md", "text/markdown"]]);
  expect(model.importedAttachments.map((item) => item.size)).toEqual([imageBytes.byteLength, documentBytes.byteLength]);
  const imageId = model.importedAttachments[0]!.id;
  const documentId = model.importedAttachments[1]!.id;
  expect(imageId).not.toBe(documentId);
  await app.waitFor(`id:composer-attachments-image-${imageId}`);
  await app.waitFor(`id:composer-attachments-${documentId}`);
  await app.press(`id:composer-attachments-remove-${documentId}`);
  await app.waitUntil(() => !app.shows(`id:composer-attachments-${documentId}`));
  expect(app.shows(`id:composer-attachments-${imageId}`)).toBe(true);
  await app.press("id:send-message");
  await app.waitUntil(() => model.startRequests.length === 1);
  await app.waitUntil(() => app.value("id:message-input") === "");
  expect(model.startRequests[0]).toMatchObject({ text: "", attachments: [{ id: imageId, name: "photo.png", mediaType: "image/png" }] });
  const userMessage = model.messages.get("session-2")!.find((message) => message.role === "user")!;
  expect(userMessage.attachments).toEqual([model.importedAttachments[0]]);
  await app.waitFor(`id:message-attachments-${userMessage.id}`);
  expect(app.shows(`id:message-attachments-${userMessage.id}-${imageId}`)).toBe(true);
  await app.press("id:navigation-new-session-project-1");
  await app.waitFor("id:message-input");
  await app.press("id:navigation-project-session-session-2");
  await app.waitFor(`id:message-attachments-${userMessage.id}`);
  expect(app.shows(`id:message-attachments-${userMessage.id}-${imageId}`)).toBe(true);
});

test("attachment image action uses the image picker and imports selected images", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  const bytes = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZV8AAAAASUVORK5CYII=", "base64"));
  app.onPick((pick) => {
    expect(pick.kind).toBe("images");
    expect(pick.multiple).toBe(true);
    return [{ name: "sketch.png", type: "image/png", data: bytes }];
  });
  await app.press("id:composer-attach");
  expect(app.picks()).toHaveLength(0);
  const trigger = app.layout("id:composer-attach")!;
  for (const action of ["file", "image", "drawing"]) {
    const item = app.layout(`id:composer-attach-${action}`)!;
    expect(item.y + item.height).toBeLessThan(trigger.y);
  }
  await app.press("id:composer-attach-image");
  await app.waitUntil(() => model.importedAttachments.length === 1);
  const attachment = model.importedAttachments[0]!;
  expect(attachment).toMatchObject({ name: "sketch.png", mediaType: "image/png", size: bytes.byteLength });
  await app.waitFor(`id:composer-attachments-image-${attachment.id}`);
});

test("drawing board supports independent strokes, tools, undo, clear and a fresh board on reopen", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  await app.press("id:composer-attach");
  await app.press("id:composer-attach-drawing");
  await app.waitFor("id:drawing-board");
  const board = app.layout("id:drawing-board")!;
  expect(board.width).toBeGreaterThanOrEqual(1100);
  expect(board.height).toBeGreaterThanOrEqual(700);
  expect(app.enabled("id:drawing-add-attachment")).toBe(false);
  expect(app.enabled("id:drawing-undo")).toBe(false);
  expect(app.accessibility("id:drawing-tool-brush")?.selected).toBe(true);

  await app.drag("id:drawing-board-canvas", { x: 80, y: 30 });
  expect(app.enabled("id:drawing-add-attachment")).toBe(true);
  await app.press("id:drawing-tool-highlighter");
  await app.press("id:drawing-color-1677d2");
  await app.press("id:drawing-width-7");
  expect(app.accessibility("id:drawing-tool-highlighter")?.selected).toBe(true);
  expect(app.accessibility("id:drawing-color-1677d2")?.selected).toBe(true);
  expect(app.accessibility("id:drawing-width-7")?.selected).toBe(true);
  await app.drag("id:drawing-board-canvas", { x: -60, y: 20 });
  await app.press("id:drawing-tool-eraser");
  await app.drag("id:drawing-board-canvas", { x: 30, y: 10 });
  await app.press("id:drawing-undo");
  await app.press("id:drawing-undo");
  expect(app.enabled("id:drawing-undo")).toBe(true);
  await app.press("id:drawing-undo");
  expect(app.enabled("id:drawing-undo")).toBe(false);
  expect(app.enabled("id:drawing-add-attachment")).toBe(false);

  await app.drag("id:drawing-board-canvas", { x: 40, y: 10 });
  await app.press("id:drawing-clear");
  expect(app.enabled("id:drawing-undo")).toBe(false);
  await app.drag("id:drawing-board-canvas", { x: 40, y: 10 });
  await app.press("id:drawing-board-close");
  await app.waitFor("id:drawing-board", { state: "gone" });
  expect(model.importedAttachments).toHaveLength(0);
  await app.press("id:composer-attach");
  await app.press("id:composer-attach-drawing");
  await app.waitFor("id:drawing-board");
  expect(app.enabled("id:drawing-add-attachment")).toBe(false);
  expect(app.accessibility("id:drawing-tool-brush")?.selected).toBe(true);

  const original = app.layout("id:drawing-board-canvas")!;
  await app.setViewport(860, 600);
  const canvas = app.layout("id:drawing-board-canvas")!;
  const toolbar = app.layout("id:drawing-toolbar")!;
  expect(canvas.width).toBeGreaterThan(650);
  expect(canvas.height).toBeGreaterThan(300);
  expect(Math.abs(canvas.width / canvas.height - original.width / original.height)).toBeLessThan(0.02);
  expect(toolbar.y).toBeGreaterThanOrEqual(canvas.y + canvas.height);
  expect(toolbar.y + toolbar.height).toBeLessThanOrEqual(600);
  await app.press("id:drawing-board-close");
});

test("drawing board ends the active stroke when its finger lifts before another finger", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  await app.press("id:composer-attach");
  await app.press("id:composer-attach-drawing");
  await app.touch([
    { id: 1, actions: [
      { type: "down", target: "id:drawing-board-canvas", position: { x: 100, y: 100 } },
      { type: "move", position: { x: 180, y: 140 } }, { type: "up" },
    ] },
    { id: 2, actions: [
      { type: "pause" }, { type: "down", target: "id:drawing-board-canvas", position: { x: 220, y: 120 } },
      { type: "pause" }, { type: "move", position: { x: 260, y: 160 } }, { type: "up" },
    ] },
  ]);
  expect(app.enabled("id:drawing-undo")).toBe(true);
  await app.drag("id:drawing-board-canvas", { x: 50, y: 20 });
  await app.press("id:drawing-undo");
  expect(app.enabled("id:drawing-undo")).toBe(true);
  await app.press("id:drawing-undo");
  expect(app.enabled("id:drawing-undo")).toBe(false);
  const sessionCount = model.overview.sessions.length;
  for (const key of ["Control+n", "Control+k", "Control+Shift+k", "Control+,"]) await app.keyboard.press(key);
  expect(model.overview.sessions.length).toBe(sessionCount);
  expect(app.shows("id:drawing-board")).toBe(true);
  expect(app.shows("id:settings-dialog")).toBe(false);
  await app.press("id:drawing-board-close");
});

test("attachment menu labels follow language changes without remounting the composer", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  await app.press("id:navigation-settings");
  await app.waitFor("id:settings-dialog");
  await app.press("id:settings-language");
  await app.press("text:English");
  await app.waitUntil(() => model.uiPreferences.get("language") === "en");
  await app.window("settings").pressClose();
  await app.press("id:composer-attach");
  expect(app.texts()).toContain("Add files");
  expect(app.texts()).toContain("Add images");
  expect(app.texts()).toContain("Draw on a canvas");
});

test("drawing board retains strokes when PNG export is unavailable in headless tests", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  await app.press("id:composer-attach");
  await app.press("id:composer-attach-drawing");
  await app.waitFor("id:drawing-board");
  await app.drag("id:drawing-board-canvas", { x: 60, y: 20 });
  await app.press("id:drawing-add-attachment");
  await app.waitFor("id:drawing-error");
  expect(app.texts("id:drawing-error").join("")).toContain("画作导出失败");
  expect(app.enabled("id:drawing-add-attachment")).toBe(true);
  expect(app.enabled("id:drawing-undo")).toBe(true);
  expect(model.importedAttachments).toHaveLength(0);
  await app.press("id:drawing-board-close");
});

test("renders streamed output instead of thinking and clears active status on completion", async () => {
  const { app, model, changed } = await openApp();
  await createProjectAndSession(app);
  model.turnBehavior = "wait";
  await app.type("id:message-input", "stream response");
  await app.press("id:send-message");
  await app.waitFor("id:cancel-turn");
  expect(app.texts()).toContain("思考中…");
  expect(app.enabled("id:message-input")).toBe(true);
  await app.type("id:message-input", "draft while streaming");
  expect(app.value("id:message-input")).toBe("draft while streaming");

  const turnId = model.turns.get("session-2")!.activeTurnId!;
  const startedAt = Date.now();
  const answer: Message = {
    id: "streamed-answer", sequence: 2, role: "assistant", createdAt: startedAt, turnId,
    turnStartedAt: startedAt, turnFinishedAt: null, backend: "fixture", turnStatus: "running",
    toolName: "", toolStatus: "", toolInput: "", toolInputBytes: 0, contentVersion: 1,
    text: "Partial streamed answer", textBytes: 22, textTruncated: false,
  };
  model.messages.get("session-2")!.push(answer);
  changed("content", "session-2");
  await app.waitFor("text:Partial streamed answer");
  expect(app.texts()).not.toContain("思考中…");
  expect(app.value("id:message-input")).toBe("draft while streaming");
  await app.type("id:message-input", " continues");
  expect(app.value("id:message-input")).toBe("draft while streaming continues");

  const messages = model.messages.get("session-2")!;
  messages[messages.length - 1] = { ...answer, text: "Final streamed answer", textBytes: 21, contentVersion: 2 };
  changed("content", "session-2");
  await app.waitFor("text:Final streamed answer");
  expect(app.value("id:message-input")).toBe("draft while streaming continues");
  messages[messages.length - 1] = { ...messages[messages.length - 1]!, turnStatus: "completed", turnFinishedAt: Date.now(), contentVersion: 3 };
  model.overview.sessions[0]!.status = "completed";
  model.turns.set("session-2", { activeTurnId: null, lastStatus: "completed" });
  changed("workspace", "session-2");
  await app.waitUntil(() => !app.shows("id:cancel-turn"));
  expect(app.texts()).toContain("Final streamed answer");
  expect(app.value("id:message-input")).toBe("draft while streaming continues");
  expect(app.texts()).not.toContain("思考中…");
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
  changed("workspace", "session-2");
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
  changed("workspace", "session-2");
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

test("renames and archives a session, then views and restores it through archive settings", async () => {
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
  await app.press("id:navigation-settings");
  await app.press("id:settings-tab-archive");
  await app.waitFor("id:settings-archived-session-2");
  await app.press("id:settings-open-archive-session-2");
  await app.waitFor("id:message-input");
  expect(app.enabled("id:message-input")).toBe(false);
  expect(app.enabled("id:send-message")).toBe(false);
  expect(app.texts()).toContain("已归档会话为只读");
  await app.press("id:navigation-settings");
  await app.press("id:settings-tab-archive");
  await app.press("id:settings-restore-session-2");
  await app.waitUntil(() => model.overview.sessions[0]?.archived === false);
});

test("scrolling toward history loads an exclusive page without losing the latest reading anchor", async () => {
  const { app, model, changed } = await openApp();
  await createProjectAndSession(app);
  const initialRequests = model.messageRequests.length;
  model.messages.set("session-2", Array.from({ length: 44 }, (_, index) => {
    const number = Math.floor(index / 2) + 1;
    const role = index % 2 === 0 ? "user" : "assistant";
    const text = role === "user" ? `bulk ${number}` : `fixture: bulk ${number}`;
    return {
      id: `history-message-${index + 1}`, sequence: index + 1, role, text, createdAt: index + 1,
      turnId: "", turnStartedAt: null, turnFinishedAt: null, backend: "fixture", turnStatus: "completed",
      toolName: "", toolStatus: "", toolInput: "", toolInputBytes: 0, contentVersion: 0,
      textBytes: new TextEncoder().encode(text).length, textTruncated: false,
    };
  }));
  changed("content", "session-2");
  await app.waitUntil(() => model.messageRequests.length > initialRequests);
  await app.waitFor("text:fixture: bulk 22");
  expect(model.messageRequests.at(-1)?.before).toBeNull();
  await app.scroll("id:message-list", -50000);
  await app.waitFor("id:latest-messages");
  await app.waitUntil(() => model.messageRequests.some((request) => request.sessionId === "session-2" && request.before === 5));
  expect(model.messageRequests.at(-1)?.before).toBe(5);
  await app.waitFor("text:bulk 1");
  expect(app.shows("text:fixture: bulk 22")).toBe(false);
  await app.scroll("id:message-list", 50000);
  await app.waitFor("text:fixture: bulk 22");
  await app.waitUntil(() => !app.shows("id:latest-messages"));
  await app.scroll("id:message-list", -50000);
  await app.waitFor("id:latest-messages");
  await app.press("id:latest-messages");
  expect(app.texts().some((text) => text.includes("bulk "))).toBe(true);
  await app.waitFor("text:fixture: bulk 22");
  expect(app.shows("id:latest-messages")).toBe(false);
});

test("sending while reading history retains the page and fills multi-page streamed output", async () => {
  const { app, model, changed } = await openApp();
  await createProjectAndSession(app);
  const history: Message[] = Array.from({ length: 44 }, (_, index) => ({
    id: `reading-history-${index + 1}`, sequence: index + 1, role: index % 2 ? "assistant" : "user",
    text: `History entry ${index + 1}`, textBytes: new TextEncoder().encode(`History entry ${index + 1}`).length, textTruncated: false, createdAt: index + 1,
    turnId: "", turnStartedAt: null, turnFinishedAt: null, backend: "fixture", turnStatus: "completed",
    toolName: "", toolStatus: "", toolInput: "", toolInputBytes: 0, contentVersion: 0,
  }));
  model.messages.set("session-2", history);
  changed("content", "session-2");
  await app.waitFor("text:History entry 44");
  await app.scroll("id:message-list", -50000);
  await app.waitFor("text:History entry 1");
  await app.waitFor("id:latest-messages");
  model.turnBehavior = "wait";
  await app.type("id:message-input", "Continue while I read history");
  expect(app.texts()).toContain("History entry 1");
  expect(app.shows("id:latest-messages")).toBe(true);
  await app.press("id:send-message");
  await app.waitFor("id:cancel-turn");
  expect(app.texts()).toContain("History entry 1");
  expect(app.shows("id:latest-messages")).toBe(true);
  const turnId = model.turns.get("session-2")!.activeTurnId!;
  const createdAt = Date.now();
  const outputs: Message[] = Array.from({ length: 60 }, (_, index) => {
    const text = `Burst response ${index + 1}`;
    return {
      id: `burst-response-${index + 1}`, sequence: index + 46, role: "assistant", createdAt: createdAt + index, turnId,
      turnStartedAt: createdAt, turnFinishedAt: null, backend: "fixture", turnStatus: "running",
      toolName: "", toolStatus: "", toolInput: "", toolInputBytes: 0, contentVersion: 1,
      text, textBytes: new TextEncoder().encode(text).length, textTruncated: false,
    };
  });
  model.messages.get("session-2")!.push(...outputs);
  changed("content", "session-2");
  await app.waitUntil(() => model.messageRequests.some((request) => request.sessionId === "session-2" && request.before === 66));
  expect(app.texts()).toContain("History entry 1");
  expect(app.shows("id:latest-messages")).toBe(true);
  await app.press("id:latest-messages");
  await app.waitFor("text:Burst response 60");
  expect(app.texts()).not.toContain("思考中…");
  expect(app.shows("id:latest-messages")).toBe(false);
  const visibleOutputs = new Set(app.texts().filter((text) => /^Burst response \d+$/.test(text)));
  for (let step = 0; step < 24 && visibleOutputs.size < outputs.length; step++) {
    await app.wheel("id:message-list", { y: -400 });
    for (const text of app.texts()) {
      if (/^Burst response \d+$/.test(text)) visibleOutputs.add(text);
    }
    if (app.shows("text:History entry 1")) break;
  }
  expect(visibleOutputs.size).toBe(outputs.length);
  expect(visibleOutputs.has("Burst response 1")).toBe(true);
  expect(app.shows("id:latest-messages")).toBe(false);
});

test("streaming replies preserve the reader position until returning to latest", async () => {
  const { app, model, changed } = await openApp();
  await createProjectAndSession(app);
  await app.type("id:message-input", "stream a long response");
  await app.press("id:send-message");
  await app.waitFor("text:fixture: stream a long response");
  const messages = model.messages.get("session-2")!;
  const answer = messages.at(-1)!;
  const paragraphs = Array.from({ length: 30 }, (_, index) => `Streaming response paragraph ${index + 1}. This reply has enough content to scroll while retaining the latest message window.`);
  messages[messages.length - 1] = { ...answer, text: paragraphs.join("\n\n"), contentVersion: answer.contentVersion + 1 };
  changed("content", "session-2");
  await app.waitFor("text:Streaming response paragraph 30. This reply has enough content to scroll while retaining the latest message window.");
  await app.scroll("id:message-list", -350);
  await app.waitFor("id:latest-messages");
  expect(model.messageRequests.every((request) => request.before == null)).toBe(true);
  const requestsBeforeIncoming = model.messageRequests.length;
  const latest = messages.at(-1)!;
  const backgroundTail = "Background streamed tail stays below the reading position.";
  messages[messages.length - 1] = { ...latest, text: latest.text + "\n\n" + backgroundTail, contentVersion: latest.contentVersion + 1 };
  changed("content", "session-2");
  await app.waitUntil(() => model.messageRequests.length > requestsBeforeIncoming);
  await app.wait(100);
  expect(app.shows("id:latest-messages")).toBe(true);
  expect(app.shows("text:" + backgroundTail)).toBe(true);
  expect(model.messageRequests.every((request) => request.before == null)).toBe(true);

  await app.press("id:latest-messages");
  await app.waitFor("text:" + backgroundTail);
  expect(app.shows("id:latest-messages")).toBe(false);
  expect(app.shows("id:message-list")).toBe(true);
  const newest = messages.at(-1)!;
  const followingTail = "Streamed tail while following the latest reply.";
  messages[messages.length - 1] = { ...newest, text: newest.text + "\n\n" + followingTail, contentVersion: newest.contentVersion + 1 };
  changed("content", "session-2");
  await app.waitFor("text:" + followingTail);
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

test("image editing reuses the full image as paper and keeps the original attachment unchanged", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  app.onPick(() => [{ name: "original.png", type: "image/png", data: new Uint8Array(Buffer.from(model.imageSource.split(",")[1]!, "base64")) }]);
  await app.press("id:composer-attach");
  await app.press("id:composer-attach-image");
  await app.waitUntil(() => model.importedAttachments.length === 1);
  const original = { ...model.importedAttachments[0]! };
  await app.press(`id:composer-attachments-preview-${original.id}`);
  await app.waitUntil(() => app.enabled("id:image-lightbox-edit"));
  await app.press("id:image-lightbox-edit");
  await app.waitFor("id:drawing-board");
  expect(app.shows("id:image-lightbox")).toBe(false);
  expect(app.texts("id:drawing-board").join("")).toContain("original.png");
  expect(app.shows("id:drawing-target")).toBe(false);
  expect(app.texts("id:drawing-board").join("")).not.toContain("在原图上圈写标注");
  const canvas = app.layout("id:drawing-board-canvas")!;
  expect(Math.abs(canvas.width / canvas.height - 1.6)).toBeLessThan(0.02);
  expect(app.enabled("id:drawing-add-attachment")).toBe(true);
  await app.drag("id:drawing-board-canvas", { x: 65, y: 25 });
  await app.press("id:drawing-tool-eraser");
  await app.drag("id:drawing-board-canvas", { x: 20, y: 10 });
  await app.press("id:drawing-undo");
  expect(app.enabled("id:drawing-undo")).toBe(true);
  await app.press("id:drawing-clear");
  expect(app.enabled("id:drawing-undo")).toBe(false);
  expect(app.enabled("id:drawing-add-attachment")).toBe(true);
  await app.setViewport(860, 600);
  const resized = app.layout("id:drawing-board-canvas")!;
  expect(Math.abs(resized.width / resized.height - 1.6)).toBeLessThan(0.02);
  await app.press("id:drawing-board-close");
  expect(model.importedAttachments).toEqual([original]);
  expect(app.shows(`id:composer-attachments-${original.id}`)).toBe(true);
});

test("panel visibility is persisted as a local preference", async () => {
  const { app, model } = await openApp();
  await app.press("id:toggle-inspector");
  await app.waitUntil(() => model.uiPreferences.get("inspectorOpen") === "false");
  await app.press("id:toggle-inspector");
  await app.waitUntil(() => model.uiPreferences.get("inspectorOpen") === "true");
});

test("a narrow window restores an open inspector and its toggle for a normal session", async () => {
  const { model, modules } = fakeWorkbench();
  const sessionId = "restored-session";
  model.overview.sessions.push({
    id: sessionId, projectId: "", title: "Restored session", ...sessionDefaults(model.catalog),
    reasoningEffort: "", executionMode: "native", status: "idle", createdAt: 1, updatedAt: 1, archived: false,
  });
  model.storage.set(UI_PREFERENCE_PREFIX + "inspectorOpen", "true");
  const app = await open("../App.tsx", { width: 980, height: 720, platform: "windows", modules });
  await app.waitFor("id:workspace-tab-session:" + sessionId);
  await app.waitFor("id:inspector-chooser");
  expect(app.shows("id:inspector-panel")).toBe(true);
  expect(app.shows("id:inspector-chooser")).toBe(true);
  expect(app.accessibility("id:toggle-inspector")?.expanded).toBe(true);
  expect(model.uiPreferences.has("inspectorOpen")).toBe(false);

  await app.press("id:toggle-inspector");
  await app.waitFor("id:inspector-panel", { state: "gone" });
  expect(app.accessibility("id:toggle-inspector")?.expanded).toBe(false);

  await app.press("id:toggle-inspector");
  await app.waitFor("id:inspector-chooser");
  expect(app.shows("id:inspector-panel")).toBe(true);
  expect(app.accessibility("id:toggle-inspector")?.expanded).toBe(true);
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
  await app.press("id:default-backend-option-pi");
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
  await app.press("id:default-backend-option-codex");
  await app.waitUntil(() => model.defaultChanges.length === 1);
  await app.window("settings").pressClose();
  await createProjectAndSession(app);
  expect(model.overview.sessions[0]).toMatchObject({ backend: "codex", model: "", permissionMode: "ask-for-approval", sessionMode: "default", executionMode: "native" });
  expect(app.texts()).toContain("fixture-model");
  expect(app.shows("id:session-mode")).toBe(true);
  expect(app.shows("id:session-permission")).toBe(true);
  await app.press("id:session-mode");
  expect(app.texts()).toContain("默认");
  expect(app.texts()).toContain("持续");
  await app.press("text:持续");
  await app.waitUntil(() => model.overview.sessions[0].sessionMode === "persistent" && app.texts().includes("持续"));
  await app.press("id:session-mode");
  await app.press("text:默认");
  await app.waitUntil(() => model.overview.sessions[0].sessionMode === "default" && app.texts().includes("默认"));
  await app.press("id:session-permission");
  expect(app.texts()).toContain("请求批准");
  await app.press("text:自动编辑");
  await app.waitUntil(() => model.overview.sessions[0].permissionMode === "auto-edit");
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
  await app.window("settings").pressClose();
  await openCliSettings(app);
  await app.press("id:edit-backend-claude");
  await app.waitFor("id:edit-backend-dialog-claude");
  expect(app.value("id:backend-path-claude")).toBe("C:/fixture/claude.cmd");
  await app.press("id:edit-backend-dialog-claude-cancel");
  await app.press("id:toggle-backend-claude");
  await app.waitUntil(() => model.backendChanges.length === 2);
  expect(model.catalog.backends.find((item) => item.id === "claude")!.enabled).toBe(false);
});

test("a late backend version cannot reappear after the CLI is disabled", async () => {
  let release!: (value: string) => void;
  const gate = new Promise<string>((resolve) => { release = resolve; });
  const { app } = await openApp((model) => {
    const claude = model.catalog.backends.find((item) => item.id === "claude")!;
    Object.assign(claude, { available: true, enabled: true, executablePath: "C:/fixture/claude.exe", status: "available" });
    model.versionGates.set("claude", gate);
  });
  await openCliSettings(app);
  await app.waitFor("id:backend-row-claude");
  await app.press("id:toggle-backend-claude");
  await app.waitUntil(() => app.accessibility("id:toggle-backend-claude")?.checked === "false");
  release("claude 99.8.7");
  await app.wait(10);
  expect(app.texts("id:backend-row-claude")).not.toContain("99.8.7");
  expect(app.texts("id:backend-row-claude")).not.toContain("1.2.3");
});

test("CLI settings group enabled, disabled and supported backends in order", async () => {
  const { app, model } = await openApp((model) => {
    const claude = model.catalog.backends.find((item) => item.id === "claude")!;
    Object.assign(claude, { available: true, enabled: false, executablePath: "C:/fixture/claude.exe", status: "available" });
    const pi = model.catalog.backends.find((item) => item.id === "pi")!;
    Object.assign(pi, { available: true, enabled: true, executablePath: "C:/fixture/pi.exe", status: "available" });
  });
  await openCliSettings(app);
  await app.waitFor("id:cli-group-enabled-title");
  expect(app.texts()).not.toContain("CLI 配置");
  expect(app.texts()).toContain("已启用");
  expect(app.texts()).toContain("未启用");
  expect(app.texts()).toContain("已支持");
  const enabledTitle = app.layout("id:cli-group-enabled-title")!.y;
  const pi = app.layout("id:backend-row-pi")!.y;
  const disabledTitle = app.layout("id:cli-group-disabled-title")!.y;
  const claude = app.layout("id:backend-row-claude")!.y;
  const supportedTitle = app.layout("id:cli-group-supported-title")!.y;
  const codex = app.layout("id:backend-row-codex")!.y;
  expect(enabledTitle).toBeLessThan(pi);
  expect(pi).toBeLessThan(disabledTitle);
  expect(disabledTitle).toBeLessThan(claude);
  expect(claude).toBeLessThan(supportedTitle);
  expect(supportedTitle).toBeLessThan(codex);

  await app.press("id:toggle-backend-pi");
  await app.waitUntil(() => model.catalog.backends.find((item) => item.id === "pi")?.enabled === false);
  await app.waitUntil(() => app.layout("id:backend-row-pi")!.y > app.layout("id:cli-group-disabled-title")!.y);
  expect(app.layout("id:backend-row-pi")!.y).toBeGreaterThan(app.layout("id:cli-group-disabled-title")!.y);
  expect(app.layout("id:backend-row-pi")!.y).toBeLessThan(app.layout("id:cli-group-supported-title")!.y);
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
  expect(app.layout("id:session-backend-choice-claude")).toBeNull();
  expect(app.shows("id:session-backend-choice-codex")).toBe(true);
  expect(app.shows("id:session-backend-choice-pi")).toBe(true);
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
  await app.press("id:session-permission");
  await app.press("text:完全访问");
  await app.waitUntil(() => model.overview.sessions[0].permissionMode === "full-access");
  expect(model.sessionChanges.at(-1)).toMatchObject({ backend: "codex", model: "test-model-next", reasoningEffort: "high", permissionMode: "full-access", sessionMode: "default" });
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

test("a late CLI catalog cannot replace the selected Magpie models or exceed the UTF-8 cache budget", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const { app, model } = await openApp((model) => {
    model.catalog.defaultBackend = "pi";
    model.modelGates.set("pi", gate);
    const agy = model.catalog.backends.find((item) => item.id === "antigravity")!;
    Object.assign(agy, { available: true, launchMode: "magpie", defaultModel: "magpie/first", executablePath: "C:/fixture/agy.exe" });
    const choice = (id: string) => ({ id, label: id, description: "目录".repeat(200), aliases: [], reasoningEfforts: [], defaultReasoningEffort: "" });
    model.modelCatalogs.set("pi", { models: [choice("late-pi")], defaultModel: "late-pi", defaultReasoningEffort: "" });
    model.modelCatalogs.set("antigravity", { models: [choice("magpie/first"), ...Array.from({ length: 20 }, (_, i) => choice(`magpie/extra-${i}`))], defaultModel: "magpie/first", defaultReasoningEffort: "" });
  });
  const cache = () => model.uiPreferences.get("oint:model-catalogs:v1") ?? "";
  try {
    await createProjectAndSession(app);
    await app.press("id:session-model");
    await app.waitUntil(() => model.modelRequests.some((request) => request.backend === "pi"));
    await app.press("id:session-backend-choice-antigravity");
    await app.waitUntil(() => app.enabled("id:model-choice-magpie/first"));
    await app.waitUntil(() => cache().includes("magpie/first"));
    expect(new TextEncoder().encode(cache()).length).toBeLessThan(15 * 1024 + 1);
    expect(JSON.parse(cache())[0][1].catalog.models.length).toBeLessThan(21);
    await app.type("id:model-search", "extra-19");
    await app.waitFor("id:model-choice-magpie/extra-19");
    await app.clear("id:model-search");
  } finally { release(); }
  await app.waitUntil(() => cache().includes("late-pi"));
  expect(app.enabled("id:model-choice-magpie/first")).toBe(true);
  expect(app.shows("id:model-choice-late-pi")).toBe(false);
  expect(model.sessionChanges).toHaveLength(0);
});

test("model picker rechecks Rust when returning to a source and preserves its snapshot on failure", async () => {
  clearBackendModelCacheForTests();
  const { app, model } = await openApp((model) => {
    model.catalog.defaultBackend = "pi";
    const pi = model.catalog.backends.find((item) => item.id === "pi")!;
    const codex = model.catalog.backends.find((item) => item.id === "codex")!;
    Object.assign(pi, { defaultModel: "cached-model" });
    Object.assign(codex, { available: true, status: "available", executablePath: "C:/fixture/codex.exe", defaultModel: "codex-model" });
    for (const [backend, id] of [["pi", "cached-model"], ["codex", "codex-model"]]) {
      model.modelCatalogs.set(backend, { models: [{ id, label: id, description: "", aliases: [], reasoningEfforts: [], defaultReasoningEffort: "" }], defaultModel: id, defaultReasoningEffort: "" });
    }
  });
  await createProjectAndSession(app);
  await app.press("id:session-model");
  await app.waitUntil(() => app.enabled("id:model-choice-cached-model"));
  const previousReads = model.modelRequests.filter((request) => request.backend === "pi").length;
  expect(model.modelRequests.filter((request) => request.backend === "pi").at(-1)?.refresh).toBe(false);
  await app.press("id:session-backend-choice-codex");
  await app.waitUntil(() => app.enabled("id:model-choice-codex-model"));
  model.modelError = "刷新模型目录失败";
  await app.press("id:session-backend-choice-pi");
  await app.waitUntil(() => model.modelRequests.filter((request) => request.backend === "pi").length > previousReads);
  await app.waitFor("text:刷新模型目录失败");
  expect(model.modelRequests.at(-1)?.refresh).toBe(false);
  expect(app.enabled("id:model-choice-cached-model")).toBe(true);
  expect(app.layout("id:model-choice-codex-model")).toBeNull();
  model.modelError = "";
  await app.press("id:model-retry");
  await app.waitUntil(() => !app.texts().includes("刷新模型目录失败"));
  expect(model.modelRequests.at(-1)?.refresh).toBe(true);
  expect(app.enabled("id:model-choice-cached-model")).toBe(true);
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
  await app.window("settings").pressClose();
  expect(model.overview.sessions[0].backend).toBe("codex");
  expect(model.sessionChanges).toHaveLength(changesBeforeRediscovery);
  await app.press("id:session-model");
  expect(app.layout("id:session-backend-choice-codex")).toBeNull();
});

test("session permissions remain configurable when the real CLI model catalog fails", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  model.modelError = "无法读取 CLI 模型目录";
  await app.press("id:session-model");
  await app.press("id:model-refresh");
  await app.waitUntil(() => app.texts().includes("无法读取 CLI 模型目录"));
  expect(app.texts()).not.toContain("默认（跟随 CLI）");
  await app.press("id:model-dismiss");
  expect(app.enabled("id:session-permission")).toBe(true);
  await app.press("id:session-permission");
  await app.press("text:完全访问");
  await app.waitUntil(() => model.overview.sessions[0].permissionMode === "full-access");
  expect(model.sessionChanges.at(-1)).toMatchObject({ backend: "pi", model: "", reasoningEffort: "", permissionMode: "full-access", sessionMode: "default" });
});

test("project emoji edits persist and reopen with the saved choice checked", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  await app.press("id:navigation-project-menu-project-1");
  await app.press("id:project-edit");
  expect(app.texts()).not.toContain("在 Oint 中显示的项目头像");
  expect(app.texts()).not.toContain("选择外部图片");
  await app.press("id:project-edit-icon");
  await app.press("id:project-edit-icon-emoji-rocket");
  await app.press("id:project-edit-dialog-confirm");
  await app.waitUntil(() => model.overview.projects[0].icon === "emoji-rocket");
  await app.press("id:navigation-project-menu-project-1");
  await app.press("id:project-edit");
  await app.press("id:project-edit-icon");
  expect(app.accessibility("id:project-edit-icon-emoji-rocket")?.checked).toBe("true");
});

test("project emoji picker browses categorized faces and persists the selection", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  await app.press("id:navigation-project-menu-project-1");
  await app.press("id:project-edit");
  await app.press("id:project-edit-icon");
  await app.press("id:project-edit-emoji-category-表情");
  expect(app.layout("id:project-edit-icon-emoji-smile")).toBeTruthy();
  await app.press("id:project-edit-icon-emoji-smile");
  await app.press("id:project-edit-dialog-confirm");
  await app.waitUntil(() => model.overview.projects[0]!.icon === "emoji-smile");
});

test("oversized pasted attachments report the input size limit", async () => {
  await expect(pasteAttachments([], {
    text: "", html: "", files: [], uris: [], tooLarge: [{ name: "large.png", type: "image/png", size: 11 * 1024 * 1024 }],
  })).rejects.toThrow("large.png 超过 10 MiB");
});

test("project emoji category tabs show their category emoji before the label", async () => {
  const { app } = await openApp();
  await createProjectAndSession(app);
  await app.press("id:navigation-project-menu-project-1");
  await app.press("id:project-edit");
  await app.press("id:project-edit-icon");
  expect(app.texts()).toContain("常用");
  expect(app.texts()).toContain("🚀");
  await app.press("id:project-edit-emoji-category-表情");
  expect(app.texts()).toContain("😀");
  await app.press("id:project-edit-icon-emoji-smile");
  await app.press("id:project-edit-icon");
  expect(app.layout("id:project-edit-external-icon")!.y).toBe(app.layout("id:project-edit-reset-icon")!.y);
});

test("message input preserves pasted text and adds pasted file attachments", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  await app.paste("id:message-input", { text: "从剪贴板粘贴的文本" });
  expect(app.value("id:message-input")).toBe("从剪贴板粘贴的文本");
  await app.paste("id:message-input", { files: [resolve("assets/branding/oint.png")] });
  await app.waitUntil(() => model.importedAttachments.some((attachment) => attachment.name === "oint.png"));
  expect(app.value("id:message-input")).toBe("从剪贴板粘贴的文本");
  expect(app.shows("id:composer-attachments-" + model.importedAttachments[0]!.id)).toBe(true);
});

test("message input imports copied local file URLs and sends them as attachments", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  await app.paste("id:message-input", { uris: [pathToFileURL(resolve("tests/fixtures/pasted-file.md")).href] });
  await app.waitUntil(() => model.importedAttachments.length === 1);
  const attachment = model.importedAttachments[0]!;
  expect(attachment.name).toBe("pasted-file.md");
  expect(attachment.mediaType).toBe("text/markdown");
  expect(app.value("id:message-input")).toBe("");
  await app.press("id:send-message");
  await app.waitUntil(() => model.startRequests.length === 1);
  expect(model.startRequests[0]!.attachments).toEqual([attachment]);
});

test("project avatars use the native image picker and save without changing the directory", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  const originalPath = model.overview.projects[0]!.path;
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZV8AAAAASUVORK5CYII=";
  app.onPick((pick) => {
    expect(pick.kind).toBe("images");
    expect(pick.multiple).toBe(false);
    expect(pick.maxDimension).toBe(1024);
    expect(pick.format).toBe("compatible");
    return [{ name: "avatar.png", type: "image/png", data: new Uint8Array(Buffer.from(png, "base64")) }];
  });
  await app.press("id:navigation-project-menu-project-1");
  await app.press("id:project-edit");
  expect(app.layout("id:project-edit-icon")!.y).toBeLessThan(app.layout("id:project-edit-name")!.y);
  await app.press("id:project-edit-icon");
  await app.press("id:project-edit-external-icon");
  await app.waitUntil(() => app.enabled("id:project-edit-dialog-confirm"));
  await app.press("id:project-edit-dialog-confirm");
  await app.waitUntil(() => model.overview.projects[0]!.icon === "data:image/png;base64," + png);
  expect(model.overview.projects[0]!.path).toBe(originalPath);
  await app.press("id:navigation-project-menu-project-1");
  await app.press("id:project-edit");
  await app.press("id:project-edit-icon");
  await app.press("id:project-edit-reset-icon");
  await app.press("id:project-edit-dialog-confirm");
  await app.waitUntil(() => model.overview.projects[0]!.icon === "folder");
  expect(model.overview.projects[0]!.path).toBe(originalPath);
});

test("cancelling an external avatar pick keeps the draft unchanged", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  app.onPick(() => null);
  await app.press("id:navigation-project-menu-project-1");
  await app.press("id:project-edit");
  await app.press("id:project-edit-icon");
  await app.press("id:project-edit-external-icon");
  await app.waitUntil(() => app.enabled("id:project-edit-icon"));
  expect(app.enabled("id:project-edit-dialog-confirm")).toBe(false);
  expect(model.overview.projects[0]!.icon).toBe("folder");
});

test("settings reopen starts a fresh catalog resource request", async () => {
  const { app, model } = await openApp();
  await openCliSettings(app);
  const initial = model.catalogRequests;
  await app.window("settings").pressClose();
  await app.waitUntil(() => app.window("settings").state() === null);
  await openCliSettings(app);
  await app.waitUntil(() => model.catalogRequests > initial);
  expect(app.shows("id:cli-group-enabled-title")).toBe(true);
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
  expect(sessionDefaults(model.catalog)).toEqual({ backend: "codex", model: "", permissionMode: "ask-for-approval", sessionMode: "default" });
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
    sessionMode: "default",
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
  const groups = groupSortedHistory([...visibleSessions(items), ...visibleSessions(items, "", true)], today);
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
  expect(refreshedWhileReading.items.at(-1)?.sequence).toBe(160);
  expect(refreshedWhileReading.nextBefore).toBeNull();
  expect(refreshedWhileReading.lastStatus).toBe("idle");
});
