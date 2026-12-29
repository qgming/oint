import { afterEach, expect, open, test } from "nsh/test";
import { setLocale } from "nsh/i18n";
import { applyLanguage } from "../src/i18n";
import { computeTabOverflow } from "../src/design/tab-overflow-menu";
import { themeTokens } from "../src/design/theme";
import { INSPECTOR_SURFACES } from "../src/inspector/inspector-panel";
import { parseTabs, serializeTabs, truncateTabTitle } from "../src/workspace/tabs";
import { createProjectAndSession, fakeWorkbench, openApp } from "./workbench";

setLocale("zh-CN");
afterEach(() => { applyLanguage("zh-CN"); });

test("tabs: truncateTabTitle caps titles at 10 characters and round-trips durable tabs", () => {
  expect(truncateTabTitle("短标题")).toBe("短标题");
  expect(truncateTabTitle("一二三四五六七八九十")).toBe("一二三四五六七八九十");
  expect(truncateTabTitle("一二三四五六七八九十一二三")).toBe("一二三四五六七八九…");
  expect(Array.from(truncateTabTitle("12345678901234567890")).length).toBe(10);

  const encoded = serializeTabs([
    { id: "session:s1", kind: "session", sessionId: "s1" },
    { id: "pending:home", kind: "pending-session", projectId: "" },
    { id: "kanban-board:b1", kind: "kanban-board", boardId: "b1" },
    { id: "agent:a1", kind: "agent-detail", parentSessionId: "s1", agentId: "a1", name: "worker", backend: "claude" },
  ]);
  expect(parseTabs(encoded)).toEqual([
    { id: "session:s1", kind: "session", sessionId: "s1" },
    { id: "kanban-board:b1", kind: "kanban-board", boardId: "b1" },
  ]);
});

test("inspector: kanban surface is positioned directly above agents (subagents)", () => {
  const kanbanIdx = INSPECTOR_SURFACES.indexOf("kanban");
  const agentsIdx = INSPECTOR_SURFACES.indexOf("agents");
  expect(kanbanIdx).toBeGreaterThan(-1);
  expect(agentsIdx).toBe(kanbanIdx + 1);
});

test("tabs: closing the last tab shows EmptyWorkspaceScreen and quick actions recover workspace", async () => {
  const { app } = await openApp();
  await app.waitFor("id:workspace-tab-close-pending:home");
  await app.press("id:workspace-tab-close-pending:home");
  await app.waitFor("id:empty-workspace-actions");
  expect(app.texts()).toContain("新建会话");
  expect(app.texts()).toContain("Ctrl+N");

  await app.press("id:empty-action-new-session");
  await app.waitFor("id:message-input");
  expect(app.shows("id:empty-workspace-actions")).toBe(false);
});

test("tabs: multiple sessions open as switchable tabs in the top bar", async () => {
  const { app } = await openApp();
  await createProjectAndSession(app);
  await app.waitFor("id:workspace-tab-session:session-2");
  await app.press("id:navigation-new-session-project-1");
  await app.waitFor("id:workspace-tab-session:session-3");

  expect(app.shows("id:workspace-tab-session:session-2")).toBe(true);
  expect(app.shows("id:workspace-tab-session:session-3")).toBe(true);

  await app.press("id:workspace-tab-close-session:session-3");
  expect(app.shows("id:workspace-tab-session:session-3")).toBe(false);
  expect(app.shows("id:workspace-tab-session:session-2")).toBe(true);
});

test("default workspace distinguishes hover and selection in light and dark modes", async () => {
  const app = await open("../App.tsx", { platform: "windows", width: 1180, height: 780, modules: fakeWorkbench().modules });
  await app.waitFor("id:empty-state");
  await createProjectAndSession(app);
  await app.press("id:navigation-new-session-project-1");
  await app.waitFor("id:workspace-tab-session:session-3");
  await app.press("id:inspector-choose-files");
  await app.press("id:inspector-add-surface");
  await app.press("id:inspector-add-git");
  const inactiveSession = "id:navigation-project-session-session-2";
  const activeSession = "id:navigation-project-session-session-3";
  const inactiveTab = "id:workspace-tab-item-session:session-2";
  const activeTab = "id:workspace-tab-item-session:session-3";
  const inactiveInspectorTab = "id:inspector-tab-item-files";
  const activeInspectorTab = "id:inspector-tab-item-git";

  for (const mode of ["light", "dark"] as const) {
    await app.setColorScheme(mode);
    const colors = themeTokens(mode, "classic");
    expect(app.viewStyle("id:navigation-sidebar")?.backgroundColor).toBe(colors.sidebar + "ff");
    const workspaceStrip = app.viewStyle("id:workspace-tab-strip");
    const inspectorStrip = app.viewStyle("id:inspector-tab-strip");
    expect(app.viewStyle("id:conversation-canvas")?.backgroundColor).toBe(colors.background + "ff");
    expect(app.viewStyle("id:inspector-panel")?.backgroundColor).toBe(colors.background + "ff");
    expect(workspaceStrip?.backgroundColor).toBe(colors.background + "ff");
    expect(inspectorStrip?.backgroundColor).toBe(colors.background + "ff");
    expect(workspaceStrip?.borderWidths).toBeFalsy();
    expect(inspectorStrip?.borderWidths).toBeFalsy();

    await app.hover(inactiveSession);
    expect(app.viewStyle(`${inactiveSession}-row`)?.backgroundColor).toBe(colors.hover + "ff");
    expect(app.viewStyle(`${activeSession}-row`)?.backgroundColor).toBe(colors.accent + "ff");
    await app.hover(activeSession);
    expect(app.viewStyle(`${inactiveSession}-row`)?.backgroundColor).toBeFalsy();
    expect(app.viewStyle(`${activeSession}-row`)?.backgroundColor).toBe(colors.accent + "ff");

    for (const [inactive, active] of [[inactiveTab, activeTab], [inactiveInspectorTab, activeInspectorTab]]) {
      await app.hover(inactive);
      expect(app.viewStyle(inactive)?.backgroundColor).toBe(colors.hover + "ff");
      expect(app.viewStyle(inactive)?.borderWidths).toBeFalsy();
      expect(app.viewStyle(active)?.backgroundColor).toBe(colors.accent + "ff");
      expect(app.viewStyle(active)?.borderWidths).toBeFalsy();
      await app.hover(active);
      expect(app.viewStyle(inactive)?.backgroundColor).toBeFalsy();
      expect(app.viewStyle(active)?.backgroundColor).toBe(colors.accent + "ff");
    }
  }
});

test("kanban: right-sidebar surface attaches to normal session, prompts git init, expands to center tab, and preserves main session on delete", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  await app.waitFor("id:workspace-tab-session:session-2");

  // Left sidebar no longer shows standalone Kanban hub or per-project Kanban buttons.
  expect(app.shows("id:navigation-kanban")).toBe(false);
  expect(app.shows("id:navigation-project-kanban-project-1")).toBe(false);

  model.gitProbes.set("project-1", {
    isGitRepo: false,
    unborn: true,
    gitRoot: "",
    branch: "",
    headCommit: "",
    subprojectPrefix: "",
  });

  // Open Kanban from the right-sidebar surface chooser.
  await app.waitFor("id:inspector-choose-kanban");
  await app.press("id:inspector-choose-kanban");
  await app.waitFor("id:kanban-surface-empty");

  // Create a session-attached Kanban board -> prompts git init automatically for non-Git folder.
  await app.press("id:kanban-surface-create");
  await app.waitFor("id:kanban-create-dialog");
  await app.type("id:kanban-create-title", "支付系统重构");
  await app.press("id:kanban-create-dialog-confirm");

  await app.waitFor("id:kanban-git-init-dialog");
  await app.press("id:kanban-git-init-dialog-confirm");

  await app.waitFor("id:kanban-surface-expand");
  expect(model.gitProbes.get("project-1")?.isGitRepo).toBe(true);
  expect(model.kanbanBoards).toHaveLength(1);
  expect(model.kanbanBoards[0]!.orchestratorSessionId).toBe("session-2");

  // Normal main session remains visible in the left sidebar.
  expect(app.shows("id:navigation-history-session-session-2")).toBe(true);

  // Add a stage and a module in the right-sidebar Kanban surface.
  await app.press("id:kanban-surface-add-stage");
  await app.waitFor("id:kanban-add-stage-dialog");
  await app.type("id:kanban-stage-title", "阶段 1：接口与模型");
  await app.press("id:kanban-add-stage-dialog-confirm");
  await app.waitFor("text:阶段 1：接口与模型");
  const boardId = model.kanbanBoards[0]!.id;
  const stageId = model.kanbanBoards[0]!.stages[0]!.id;
  await app.waitFor(`id:kanban-surface-stage-${stageId}`);

  await app.press(`id:kanban-surface-add-module-${stageId}`);
  await app.waitFor("id:kanban-module-dialog");
  await app.type("id:kanban-module-title", "订单 API 模块");
  await app.press("id:kanban-module-dialog-confirm");
  await app.waitFor("text:订单 API 模块");
  const mod = model.kanbanBoards[0]!.stages[0]!.modules[0]!;
  await app.waitFor(`id:kanban-surface-module-${mod.id}`);

  // Plan Gate start button is visible in the right sidebar before execution begins.
  expect(app.shows("id:kanban-surface-start")).toBe(true);

  const moduleSessionId = mod.sessionId;
  // Auto-spawned module worker sessions stay hidden from left sidebar history.
  expect(app.shows(`id:navigation-history-session-${moduleSessionId}`)).toBe(false);

  // Clicking the module card opens its independent session as a center tab.
  await app.press(`id:kanban-surface-module-${mod.id}`);
  await app.waitFor(`id:workspace-tab-session:${moduleSessionId}`);
  await app.waitFor("id:message-input");

  // Clicking top-right expand button opens the full-width horizontal Kanban board in a center tab.
  await app.press("id:kanban-surface-expand");
  await app.waitFor(`id:kanban-board-view-${boardId}`);
  expect(app.shows(`id:workspace-tab-kanban-board:${boardId}`)).toBe(true);

  // Expanded board tab does not show redundant back-to-session buttons; switch via workspace tabs.
  expect(app.shows("id:kanban-open-orchestrator")).toBe(false);
  expect(app.shows("id:kanban-surface-back-orchestrator")).toBe(false);
  await app.press("id:workspace-tab-session:session-2");
  await app.waitFor("id:message-input");

  // Deleting the Kanban board removes board + module worker session, while preserving the main session.
  await app.press("id:kanban-surface-delete");
  await app.waitFor("id:confirmation-dialog-confirm");
  await app.press("id:confirmation-dialog-confirm");
  await app.waitFor("id:kanban-surface-empty");

  expect(model.kanbanBoards).toHaveLength(0);
  expect(model.overview.sessions.some((s) => s.id === "session-2")).toBe(true);
  expect(model.overview.sessions.some((s) => s.id === moduleSessionId)).toBe(false);
});

test("subagent tabs: CLI managed subagent has interactive bottom composer while native subagent stays read-only", async () => {
  const { app, model } = await openApp((model) => {
    model.overview.sessions.push({
      id: "cli-child",
      projectId: "project-1",
      title: "CLI worker",
      backend: "claude",
      model: "",
      permissionMode: "ask-for-approval",
      reasoningEffort: "",
      sessionMode: "default",
      executionMode: "native",
      status: "idle",
      createdAt: 1,
      updatedAt: 1,
      archived: false,
      collaborationRootId: "session-2",
    });
    model.collaborations.set("session-2", {
      root: "session-2",
      agents: [{
        id: "cli-child",
        parent: "session-2",
        name: "CLI worker",
        backend: "claude",
        model: "",
        cwd: "",
        role: "worker",
        group: "",
        status: "idle",
        member: false,
        stopped: false,
        lastReadSeq: 0,
        lastWokenSeq: 0,
        lastActivityAt: 0,
      }],
      tasks: [],
      swarm: null,
      posts: [],
      nextSeq: 0,
      mailbox: [],
      board: [],
      receipts: [],
      nativeAgents: [{
        id: "native-child",
        owner: "session-2",
        backend: "claude",
        model: "",
        parentId: "",
        parentToolId: "",
        name: "Native worker",
        instruction: "inspect only",
        status: "completed",
        startedAt: 1,
        updatedAt: 2,
        truncated: false,
        messages: [],
      }],
    });
  });
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-agents");
  await app.waitFor("id:agent-row-cli-child");

  // Open CLI-backed subagent tab -> has bottom ConversationComposer and can send input.
  await app.press("id:agent-row-cli-child");
  await app.waitFor("id:agent-detail-tab");
  expect(app.shows("id:conversation-composer")).toBe(true);
  expect(app.shows("id:message-input")).toBe(true);
  await app.type("id:message-input", "继续补充单元测试");
  await app.press("id:send-message");
  await app.waitFor("text:fixture: 继续补充单元测试");
  expect(model.messages.get("cli-child")?.some((m) => m.text === "继续补充单元测试")).toBe(true);

  const cliComposerLayout = app.layout("id:conversation-composer");
  const cliMsg = model.messages.get("cli-child")!.find((m) => m.text === "继续补充单元测试")!;
  const cliMsgLayout = app.layout(`id:message-${cliMsg.id}`);
  expect(cliComposerLayout).toBeDefined();
  expect(cliMsgLayout).toBeDefined();
  expect(cliMsgLayout!.width).toBe(cliComposerLayout!.width);
  expect(cliMsgLayout!.x).toBe(cliComposerLayout!.x);

  // Switch back to normal session tab and verify exact same width & x alignment.
  await app.press("id:workspace-tab-session:session-2");
  await app.waitFor("id:message-list");
  await app.type("id:message-input", "主会话对齐检查");
  await app.press("id:send-message");
  await app.waitFor("text:fixture: 主会话对齐检查");
  const mainComposerLayout = app.layout("id:conversation-composer");
  const mainMsg = model.messages.get("session-2")!.find((m) => m.text === "主会话对齐检查")!;
  const mainMsgLayout = app.layout(`id:message-${mainMsg.id}`);
  expect(mainComposerLayout!.width).toBe(cliComposerLayout!.width);
  expect(mainComposerLayout!.x).toBe(cliComposerLayout!.x);
  expect(mainMsgLayout!.width).toBe(cliMsgLayout!.width);
  expect(mainMsgLayout!.x).toBe(cliMsgLayout!.x);

  // Open native subagent tab -> exact same adaptive width without bottom ConversationComposer.
  await app.press("id:native-agent-row-native-child");
  await app.waitFor("id:native-agent-detail-tab");
  expect(app.shows("id:conversation-composer")).toBe(false);
  expect(app.shows("id:message-input")).toBe(false);
  const nativeMsgLayout = app.layout("id:message-native-instruction");
  expect(nativeMsgLayout).toBeDefined();
  expect(nativeMsgLayout!.width).toBe(mainMsgLayout!.width);
  expect(nativeMsgLayout!.x).toBe(mainMsgLayout!.x);

  // Collapsing both sidebars dynamically adapts subagent width identically to normal sessions.
  await app.press("id:navigation-collapse");
  await app.press("id:toggle-inspector");
  await app.wait(260);
  const expandedNativeLayout = app.layout("id:message-native-instruction");
  expect(expandedNativeLayout!.width).toBeGreaterThan(nativeMsgLayout!.width);

  await app.press("id:workspace-tab-agent:cli-child");
  await app.waitFor("id:agent-detail-tab");
  const expandedCliMsgLayout = app.layout(`id:message-${cliMsg.id}`);
  const expandedCliComposerLayout = app.layout("id:conversation-composer");

  await app.press("id:workspace-tab-session:session-2");
  await app.waitFor("id:message-list");
  const expandedMainLayout = app.layout(`id:message-${mainMsg.id}`);
  const expandedMainComposerLayout = app.layout("id:conversation-composer");

  expect(expandedNativeLayout!.width).toBe(expandedMainLayout!.width);
  expect(expandedNativeLayout!.x).toBe(expandedMainLayout!.x);
  expect(expandedCliMsgLayout!.width).toBe(expandedMainLayout!.width);
  expect(expandedCliMsgLayout!.x).toBe(expandedMainLayout!.x);
  expect(expandedCliComposerLayout!.width).toBe(expandedMainComposerLayout!.width);
  expect(expandedCliComposerLayout!.x).toBe(expandedMainComposerLayout!.x);
});

test("tabs: computeTabOverflow applies button-footprint hysteresis without oscillation", () => {
  // Fits comfortably without button.
  expect(computeTabOverflow(false, 300, 260, 34, false)).toBe(false);
  expect(computeTabOverflow(false, 300, 300, 34, false)).toBe(false);
  // Exceeds available width -> turns on overflow.
  expect(computeTabOverflow(false, 300, 305, 34, false)).toBe(true);
  // Before viewport shrinks to account for button, stays overflowing.
  expect(computeTabOverflow(true, 300, 305, 34, false)).toBe(true);
  // After viewport shrinks by 34px (to 266), stays overflowing.
  expect(computeTabOverflow(true, 266, 305, 34, true)).toBe(true);
  // Once content fits back inside the un-shrunken 300px, hides cleanly.
  expect(computeTabOverflow(true, 266, 298, 34, true)).toBe(false);
  // After hiding and expanding back to 300px, stays hidden (no bounce).
  expect(computeTabOverflow(false, 300, 298, 34, false)).toBe(false);
});

test("tabs: overflowing workspace tabs show a dropdown to the left of session status and activate & reveal the chosen tab", async () => {
  const { app } = await openApp();
  await createProjectAndSession(app);
  await app.waitFor("id:workspace-tab-session:session-2");

  // With only one session tab open, overflow trigger is hidden.
  expect(app.shows("id:workspace-tabs-overflow")).toBe(false);

  // Open enough sessions to overflow the workspace header tab strip.
  for (let i = 0; i < 8; i += 1) {
    await app.press("id:navigation-new-session-project-1");
  }
  await app.waitFor("id:workspace-tab-session:session-10");
  await app.waitFor("id:workspace-tabs-overflow");

  // Overflow trigger sits to the left of the session status icon.
  const overflowLayout = app.layout("id:workspace-tabs-overflow")!;
  const statusLayout = app.layout("id:session-status")!;
  expect(overflowLayout.width).toBeGreaterThan(0);
  expect(overflowLayout.clipped).toBe(false);
  expect(overflowLayout.x + overflowLayout.width).toBeLessThanOrEqual(statusLayout.x);

  // Open the dropdown and verify all tabs are listed with the active tab checked.
  await app.press("id:workspace-tabs-overflow");
  await app.waitFor("id:workspace-tab-overflow-item-session:session-2");
  await app.waitFor("id:workspace-tab-overflow-item-session:session-10");
  expect(app.accessibility("id:workspace-tab-overflow-item-session:session-10")?.checked).toBe("true");
  expect(app.accessibility("id:workspace-tab-overflow-item-session:session-2")?.checked).toBe("false");

  // Clicking the first tab activates it and reveals it inside the visible tab bar.
  await app.press("id:workspace-tab-overflow-item-session:session-2");
  await app.waitUntil(() => !app.shows("id:workspace-tab-overflow-item-session:session-2"));
  await app.waitUntil(() => app.accessibility("id:workspace-tab-session:session-2")?.selected === true);
  await app.waitUntil(() => {
    const firstTab = app.layout("id:workspace-tab-item-session:session-2");
    return Boolean(firstTab && firstTab.width > 0 && !firstTab.clipped);
  });

  // Closing excess tabs removes the overflow button once the remaining tabs fit.
  for (let id = 10; id >= 4; id -= 1) {
    await app.press(`id:workspace-tab-close-session:session-${id}`);
  }
  await app.waitUntil(() => !app.shows("id:workspace-tabs-overflow"));
});

test("inspector: overflowing right-sidebar tabs show a dropdown to the left of the collapse button and activate & reveal the chosen tab", async () => {
  const { app } = await openApp();
  await createProjectAndSession(app);
  await app.waitFor("id:inspector-choose-files");

  // No overflow trigger before tabs fill the inspector header.
  expect(app.shows("id:inspector-tabs-overflow")).toBe(false);

  // Open surfaces and a terminal until the right-sidebar tab strip overflows.
  await app.press("id:inspector-choose-files");
  for (const surface of ["git", "index", "kanban", "agents", "team"]) {
    await app.press("id:inspector-add-surface");
    await app.press(`id:inspector-add-${surface}`);
  }
  await app.press("id:inspector-add-surface");
  await app.press("id:inspector-add-terminal");
  await app.waitFor("id:inspector-tabs-overflow");

  // Overflow trigger sits to the left of the collapse sidebar icon and to the right of "+".
  const addLayout = app.layout("id:inspector-add-surface")!;
  const overflowLayout = app.layout("id:inspector-tabs-overflow")!;
  const collapseLayout = app.layout("id:toggle-inspector")!;
  expect(overflowLayout.width).toBeGreaterThan(0);
  expect(overflowLayout.clipped).toBe(false);
  expect(addLayout.x + addLayout.width).toBeLessThanOrEqual(overflowLayout.x);
  expect(overflowLayout.x + overflowLayout.width).toBeLessThanOrEqual(collapseLayout.x);

  // Open the dropdown and verify all surfaces are listed with the active one checked.
  await app.press("id:inspector-tabs-overflow");
  await app.waitFor("id:inspector-tab-overflow-item-files");
  await app.waitFor("id:inspector-tab-overflow-item-terminal-t-1");
  expect(app.accessibility("id:inspector-tab-overflow-item-terminal-t-1")?.checked).toBe("true");
  expect(app.accessibility("id:inspector-tab-overflow-item-files")?.checked).toBe("false");

  // Clicking the first tab ("files") activates it and reveals it in the visible inspector tab bar.
  await app.press("id:inspector-tab-overflow-item-files");
  await app.waitUntil(() => !app.shows("id:inspector-tab-overflow-item-files"));
  await app.waitUntil(() => app.accessibility("id:inspector-tab-files")?.selected === true);
  await app.waitUntil(() => {
    const firstTab = app.layout("id:inspector-tab-files");
    return Boolean(firstTab && firstTab.width > 0 && !firstTab.clipped);
  });

  // Closing excess surfaces hides the overflow button once remaining tabs fit.
  await app.press("id:inspector-close-terminal-t-1");
  for (const surface of ["team", "agents", "kanban", "index", "git"]) {
    await app.press(`id:inspector-close-${surface}`);
  }
  await app.waitUntil(() => !app.shows("id:inspector-tabs-overflow"));
});
