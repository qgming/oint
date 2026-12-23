import { afterEach, expect, test } from "nsh/test";
import { setLocale } from "nsh/i18n";
import { applyLanguage } from "../src/i18n";
import { INSPECTOR_SURFACES } from "../src/inspector/inspector-panel";
import { parseTabs, serializeTabs, truncateTabTitle } from "../src/workspace/tabs";
import { createProjectAndSession, openApp } from "./workbench";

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
