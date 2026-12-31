import { expect, test } from "nsh/test";
import type { CollaborationAgent, CollaborationState } from "../src/collaboration/types";
import type { Message } from "../src/workbench";
import { createProjectAndSession, openApp } from "./workbench";

function isolatedState(overrides: Partial<CollaborationState> = {}): CollaborationState {
  return { root: "session-2", agents: [], tasks: [], swarm: null, posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [], ...overrides };
}

function isolatedAgent(overrides: Partial<CollaborationAgent> = {}): CollaborationAgent {
  return { id: "isolated-child", parent: "session-2", name: "verifier", backend: "pi", model: "", member: false, stopped: false, cwd: "C:/fixture/project", status: "waiting-approval", role: "worker", group: "", lastReadSeq: 0, lastWokenSeq: 0, lastActivityAt: 0, ...overrides };
}

function isolatedMessage(id: string, sequence: number, role: string, text: string, overrides: Partial<Message> = {}): Message {
  return { id, sequence, role, text, createdAt: sequence, turnId: "isolated-turn", turnStartedAt: null, turnFinishedAt: null, backend: "pi", turnStatus: "completed", toolName: "", toolStatus: "", toolInput: "", toolInputBytes: 0, contentVersion: 0, textBytes: new TextEncoder().encode(text).length, textTruncated: false, ...overrides };
}

test("collaboration UI: Agents and Swarm sidebars are read-only observers without redundant management forms", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  expect(app.enabled("id:inspector-choose-agents")).toBe(true);
  expect(app.enabled("id:inspector-choose-team")).toBe(true);
  await app.press("id:inspector-choose-agents");
  await app.waitFor("text:当前会话还没有子智能体。");
  expect(app.shows("id:agent-messages")).toBe(false);
  expect(app.shows("id:agents-list-refresh")).toBe(false);
  expect(app.shows("id:agents-refresh")).toBe(false);
  expect(app.shows("id:agents-delegate")).toBe(false);
  expect(app.shows("id:delegate-form")).toBe(false);
  expect(app.shows("id:collaboration-retry")).toBe(false);
  await app.press("id:inspector-close-agents");
  expect(app.shows("id:inspector-panel")).toBe(false);
  await app.press("id:toggle-inspector");
  await app.press("id:inspector-choose-team");
  await app.waitFor("text:还没有蜂群成员。在主会话中输入 /swarm <任务> 或让智能体组建蜂群协作即可。");
  expect(app.shows("id:team-messages")).toBe(false);
  expect(app.shows("id:swarm-coordinator-toggle")).toBe(false);
  expect(app.shows("id:team-create-member")).toBe(false);
  expect(app.shows("id:team-actions-menu")).toBe(false);
  expect(app.shows("id:team-empty-create")).toBe(false);
  expect(app.shows("id:team-spawn-form")).toBe(false);
  expect(app.shows("id:team-refresh")).toBe(false);
  expect(model.collaborationRequests).toHaveLength(0);
});

test("collaboration UI: Swarm observer displays shared #seq board, minutes, channels, members roster, graph, and read-only task board", async () => {
  const { app, model } = await openApp((model) => {
    model.collaborations.set("session-2", isolatedState({
      nextSeq: 3,
      agents: [
        isolatedAgent({ id: "isolated-active", name: "builder", backend: "codex", member: true, status: "running", role: "worker", group: "core", lastReadSeq: 2 }),
        isolatedAgent({ id: "isolated-member", name: "reviewer", backend: "claude", member: true, status: "waiting", role: "reviewer", group: "qa", lastReadSeq: 1 }),
        isolatedAgent({ id: "isolated-retired", name: "legacy", backend: "pi", member: true, stopped: true, status: "stopped", role: "worker", group: "", lastReadSeq: 1 }),
      ],
      swarm: { id: "isolated-swarm", name: "隔离测试蜂群", status: "active", minutes: "核对会话和审批链路。", coordinatorMode: true, coordinatorReadSeq: 1, coordinatorWokenSeq: 0 },
      board: [{ id: "isolated-card", subject: "核对权限控制", description: "检查完全访问模式。", owner: "isolated-member", status: "pending", result: "", blockedBy: [] }],
      posts: [
        { seq: 1, id: "post-1", author: "session-2", authorName: "coordinator", channel: "general", kind: "brief", text: "@reviewer 请核对 CLI 权限映射。", mentions: ["isolated-member"], mentionNames: ["reviewer"], fyi: [], createdAt: 1 },
        { seq: 2, id: "post-2", author: "isolated-member", authorName: "reviewer", channel: "review", kind: "verdict", text: "@coordinator 已完成核对。", mentions: ["session-2"], mentionNames: ["coordinator"], fyi: [], createdAt: 2 },
        { seq: 3, id: "post-3", author: "isolated-active", authorName: "builder", channel: "general", kind: "post", text: "@coordinator 正在执行构建检查。", mentions: ["session-2"], mentionNames: ["coordinator"], fyi: [], createdAt: 3 },
      ],
    }));
  });
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-team");
  await app.waitFor("id:team-message-1");
  await app.waitFor("id:team-message-2");
  await app.waitFor("id:team-message-3");
  // Header shows real swarm title, live status indicator, and read-only coordinator badge.
  expect(app.texts()).toContain("隔离测试蜂群");
  expect(app.shows("id:swarm-live-indicator")).toBe(true);
  expect(app.shows("id:swarm-coordinator-badge")).toBe(true);
  expect(app.shows("id:swarm-coordinator-toggle")).toBe(false);
  expect(app.shows("id:team-message-composer")).toBe(false);
  expect(app.shows("id:team-create-member")).toBe(false);
  expect(app.shows("id:team-actions-menu")).toBe(false);
  expect(app.shows("id:team-refresh")).toBe(false);
  // New unread divider appears before post #2 because coordinatorReadSeq is 1.
  expect(app.shows("id:swarm-new-divider")).toBe(true);
  expect(app.shows("id:swarm-board-follow")).toBe(true);
  expect(app.texts()).toContain("核对会话和审批链路。");
  expect(app.texts()).toContain("@reviewer 请核对 CLI 权限映射。");
  expect(app.texts()).toContain("@coordinator 已完成核对。");

  // Search filter narrows board posts and clears cleanly.
  await app.type("id:swarm-board-search", "构建检查");
  await app.waitUntil(() => !app.shows("id:team-message-1") && !app.shows("id:team-message-2"));
  expect(app.shows("id:team-message-3")).toBe(true);
  await app.press("id:swarm-board-search-clear");
  await app.waitFor("id:team-message-1");

  // Member filter pill row is omitted; board defaults to all members.
  expect(app.shows("id:swarm-filter-member-all")).toBe(false);
  expect(app.shows("id:swarm-filter-member-lead")).toBe(false);
  expect(app.shows("id:swarm-filter-member-isolated-member")).toBe(false);

  // Channel filter works without mutating swarm state.
  await app.press("id:swarm-channel-review");
  await app.waitUntil(() => !app.shows("id:team-message-1"));
  expect(app.shows("id:team-message-2")).toBe(true);

  // Switch to Members tab: grouped into Active, Standing by, and collapsible Retired; supports search.
  await app.press("id:swarm-tab-members");
  await app.waitFor("id:team-members");
  await app.waitFor("id:swarm-members-active");
  await app.waitFor("id:swarm-members-waiting");
  await app.waitFor("id:swarm-retired-toggle");
  expect(app.shows("id:team-member-isolated-active")).toBe(true);
  expect(app.shows("id:team-member-isolated-member")).toBe(true);
  expect(app.shows("id:team-member-isolated-retired")).toBe(false);
  await app.press("id:swarm-retired-toggle");
  await app.waitFor("id:team-member-isolated-retired");
  expect(app.shows("id:team-member-menu-isolated-member")).toBe(false);
  expect(app.texts()).toContain("审查者 (reviewer)");
  expect(app.texts()).toContain("@qa");
  expect(app.texts()).toContain("#1/3");

  await app.type("id:swarm-members-search", "reviewer");
  await app.waitUntil(() => !app.shows("id:team-member-isolated-active"));
  expect(app.shows("id:team-member-isolated-member")).toBe(true);
  await app.press("id:swarm-members-search-clear");
  await app.waitFor("id:team-member-isolated-active");

  // Switch to Graph tab: weighted graph, step/live Replay controls, and read-only task board.
  await app.press("id:swarm-tab-graph");
  await app.waitFor("id:team-graph");
  await app.waitFor("id:team-replay-controls");
  await app.waitFor("id:team-board");
  expect(app.shows("id:team-graph-refresh")).toBe(false);
  expect(app.shows("id:team-task-create")).toBe(false);
  expect(app.shows("id:team-task-edit-isolated-card")).toBe(false);
  expect(app.shows("id:team-task-transition-isolated-card")).toBe(false);
  expect(app.texts()).toContain("核对权限控制");

  // Step backward enters Replay mode with post preview, then Live returns to live state.
  await app.press("id:team-replay-prev");
  await app.waitFor("id:team-replay-post");
  expect(app.enabled("id:team-replay-live")).toBe(true);
  await app.press("id:team-replay-live");
  await app.waitUntil(() => !app.shows("id:team-replay-post"));
  expect(model.collaborationRequests).toHaveLength(0);
});

test("collaboration UI: isolated session status selects the same child again after returning to the list", async () => {
  const { app, model } = await openApp((model) => {
    model.collaborations.set("session-2", isolatedState({ agents: [isolatedAgent()] }));
  });
  await createProjectAndSession(app);
  model.turnBehavior = "wait";
  await app.type("id:message-input", "检查协作状态。");
  await app.press("id:send-message");
  await app.waitFor("id:cancel-turn");
  await app.press("id:session-status");
  await app.waitFor("id:session-status-agent-isolated-child");
  expect(app.accessibility("id:session-status-agent-isolated-child")?.label).toBe("verifier · Pi · 等待审批");
  await app.press("id:session-status-agent-isolated-child");
  await app.waitFor("id:agent-messages");
  expect(app.shows("id:session-status-panel")).toBe(false);
  expect(app.shows("id:agents-refresh")).toBe(false);
  expect(app.shows("id:agent-open-session")).toBe(false);
  expect(app.shows("id:agent-read-isolated-task")).toBe(false);
  expect(app.shows("id:agent-cancel-task")).toBe(false);
  expect(app.shows("id:agents-back")).toBe(false);
  expect(app.shows("id:workspace-tab-status-agent:isolated-child")).toBe(true);
  await app.press("id:workspace-tab-close-agent:isolated-child");
  await app.waitFor("id:message-input");
  expect(app.shows("id:agent-messages")).toBe(false);
  await app.press("id:session-status");
  await app.waitFor("id:session-status-agent-isolated-child");
  await app.press("id:session-status-agent-isolated-child");
  await app.waitFor("id:agent-messages");
  expect(app.shows("id:agents-back")).toBe(false);
  expect(model.uiPreferences.get("selectedSession")).toBe("session-2");
});

test("collaboration UI: isolated session status exposes collaboration errors without Git state", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  await app.waitUntil(() => model.gitRequests > 0);
  const composerGitRequests = model.gitRequests;
  model.gitError = "隔离测试：无法读取 Git 状态";
  model.collaborationError = "隔离测试：无法读取协作状态";
  await app.press("id:session-status");
  await app.waitFor("id:session-status-group-error");
  expect(app.texts().some((content) => content.includes("隔离测试：无法读取协作状态"))).toBe(true);
  expect(app.shows("id:session-status-all-agents")).toBe(false);
  expect(app.shows("id:session-status-branch")).toBe(false);
  expect(app.shows("id:session-status-diff")).toBe(false);
  expect(model.gitRequests).toBe(composerGitRequests);
});

test("collaboration UI: isolated agent snapshot recovers after a refresh error", async () => {
  const { app, model, changed } = await openApp((model) => {
    model.collaborations.set("session-2", isolatedState({ agents: [isolatedAgent({ status: "running" })] }));
  });
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-agents");
  await app.waitFor("id:agent-row-isolated-child");

  model.collaborationError = "隔离测试：协作状态暂时不可用";
  changed("workspace", "session-2");
  await app.waitUntil(() => app.texts().some((content) => content.includes("隔离测试：协作状态暂时不可用")));

  model.collaborationError = "";
  model.collaborations.set("session-2", isolatedState({ agents: [isolatedAgent({ status: "completed" })] }));
  changed("workspace", "session-2");
  await app.waitUntil(() => !app.texts().some((content) => content.includes("隔离测试：协作状态暂时不可用")));
  expect(app.accessibility("id:agent-row-isolated-child")?.label).toContain("已完成");
});

test("collaboration UI: isolated completed timeline collapses reasoning and expands completed tool input output", async () => {
  const input = JSON.stringify({ command: "git diff --check" });
  const { app, model } = await openApp((model) => {
    model.collaborations.set("session-2", isolatedState({ agents: [isolatedAgent({ status: "completed" })] }));
    model.messages.set("isolated-child", [
      isolatedMessage("isolated-reasoning", 1, "reasoning", "先核对工作区，再检查当前改动。"),
      isolatedMessage("isolated-tool", 2, "tool", JSON.stringify({ aggregatedOutput: "工作区检查通过。" }), { toolName: "shell", toolStatus: "completed", toolInput: input, toolInputBytes: new TextEncoder().encode(input).length }),
      isolatedMessage("isolated-answer", 3, "assistant", "已检查当前改动。"),
    ]);
  });
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-agents");
  await app.waitFor("id:agent-row-isolated-child");
  expect(app.texts()).not.toContain("等待审批");
  await app.press("id:agent-row-isolated-child");
  await app.waitFor("id:message-isolated-answer");
  expect(app.texts()).not.toContain("工作目录");
  expect(app.texts()).not.toContain("共享项目工作区");
  expect(model.messageRequests.some((request) => request.sessionId === "isolated-child")).toBe(true);
  expect(app.texts()).toContain("已检查当前改动。");
  await app.waitFor("id:process-isolated-turn");
  expect(app.accessibility("id:process-isolated-turn")?.expanded).toBe(false);
  expect(app.shows("id:trace-step-isolated-reasoning")).toBe(false);
  await app.press("id:process-isolated-turn");
  await app.waitFor("id:trace-step-isolated-reasoning");
  expect(app.accessibility("label:思考过程")?.expanded).toBe(false);
  await app.press("label:git diff --check");
  await app.waitFor("id:tool-command-isolated-tool");
  await app.waitFor("text:工作区检查通过。");
  expect(app.accessibility("label:git diff --check")?.expanded).toBe(true);
  expect(app.texts()).not.toContain("执行中…");
});

test("collaboration UI: selected child timeline automatically loads the complete paged transcript", async () => {
  const { app, model } = await openApp((model) => {
    model.collaborations.set("session-2", isolatedState({ agents: [isolatedAgent({ status: "completed" })] }));
    model.messages.set("isolated-child", Array.from({ length: 45 }, (_, index) => isolatedMessage(
      "isolated-message-" + (index + 1), index + 1, "assistant", "完整子代理记录 " + (index + 1) + "。",
      { turnId: "isolated-turn-" + (index + 1) },
    )));
  });
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-agents");
  await app.waitFor("id:agent-row-isolated-child");
  await app.press("id:agent-row-isolated-child");
  await app.waitFor("id:message-isolated-message-45");
  expect(model.messageRequests.some((request) => request.sessionId === "isolated-child" && request.before != null)).toBe(true);
  await app.scroll("id:agent-messages", -5000);
  await app.waitFor("id:message-isolated-message-1");
});

test("collaboration UI: child history retains its viewport across snapshots and parent sends", async () => {
  const task: CollaborationState["tasks"][number] = {
    taskId: "stable-agent-task", parent: "session-2", childSessionId: "isolated-child", requestId: "stable-agent-request",
    task: "检查子代理阅读位置", status: "completed", result: "协作快照更新前。", turn: "isolated-turn", createdAt: 1,
    finishedAt: 2, notify: false, prompt: "检查子代理阅读位置", fingerprint: "stable-agent-fingerprint", freshContext: false, restart: false,
  };
  const { app, model, changed } = await openApp((model) => {
    model.collaborations.set("session-2", isolatedState({ agents: [isolatedAgent({ status: "completed" })], tasks: [task] }));
    model.messages.set("isolated-child", Array.from({ length: 45 }, (_, index) => isolatedMessage(
      "stable-agent-message-" + (index + 1), index + 1, "assistant", "普通子代理历史记录 " + (index + 1) + "。",
      { turnId: "stable-agent-turn-" + (index + 1) },
    )));
  });
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-agents");
  await app.waitFor("id:agent-row-isolated-child");
  await app.press("id:agent-row-isolated-child");
  await app.waitFor("id:message-stable-agent-message-45");
  await app.press("id:agent-task-stable-agent-task");
  await app.waitFor("text:协作快照更新前。");
  await app.scroll("id:agent-messages", -50000);
  await app.waitFor("id:message-stable-agent-message-1");
  const readingPosition = () => app.layout("id:message-stable-agent-message-1")!.y - app.layout("id:agent-messages")!.y;
  const readingAnchor = readingPosition();
  const olderRequests = model.messageRequests.filter((request) => request.sessionId === "isolated-child" && request.before != null).length;
  const messagesBeforeRefresh = model.messageRequests.filter((request) => request.sessionId === "isolated-child").length;
  model.collaborations.set("session-2", isolatedState({ agents: [isolatedAgent({ status: "running" })], tasks: [{ ...task, status: "running", result: "协作快照更新后。" }] }));
  model.messages.get("isolated-child")!.push(isolatedMessage("stable-agent-message-46", 46, "assistant", "子代理新增回复不会打断历史阅读。", { turnId: "stable-agent-turn-46" }));
  changed("workspace", "session-2");
  changed("content", "isolated-child");
  await app.waitFor("text:协作快照更新后。");
  await app.waitUntil(() => model.messageRequests.filter((request) => request.sessionId === "isolated-child").length > messagesBeforeRefresh);
  expect(app.shows("id:message-stable-agent-message-1")).toBe(true);
  expect(Math.abs(readingPosition() - readingAnchor)).toBeLessThan(1);
  expect(app.accessibility("id:agent-task-stable-agent-task")?.expanded).toBe(true);
  const messagesBeforeSend = model.messageRequests.filter((request) => request.sessionId === "isolated-child").length;
  model.collaborations.set("session-2", isolatedState({ agents: [isolatedAgent({ status: "running" })], tasks: [{ ...task, status: "running", result: "主会话发送后快照。" }] }));
  await app.press("id:workspace-tab-session:session-2");
  await app.type("id:message-input", "继续主会话，不移动子代理阅读位置。");
  await app.press("id:send-message");
  await app.waitFor("text:fixture: 继续主会话，不移动子代理阅读位置。");
  await app.press("id:workspace-tab-agent:isolated-child");
  await app.waitFor("text:主会话发送后快照。");
  await app.waitUntil(() => model.messageRequests.filter((request) => request.sessionId === "isolated-child").length > messagesBeforeSend);
  expect(app.shows("id:agent-older-messages")).toBe(false);
  expect(model.messageRequests.filter((request) => request.sessionId === "isolated-child" && request.before != null).length).toBeGreaterThanOrEqual(olderRequests);
});

test("collaboration UI: switching selected children resets the transcript and initial viewport", async () => {
  const { app } = await openApp((model) => {
    model.collaborations.set("session-2", isolatedState({ agents: [
      isolatedAgent({ status: "completed" }),
      isolatedAgent({ id: "isolated-second-child", name: "second verifier", status: "completed" }),
    ] }));
    model.messages.set("isolated-child", Array.from({ length: 45 }, (_, index) => isolatedMessage(
      "first-child-message-" + (index + 1), index + 1, "assistant", "第一个子代理的消息 " + (index + 1) + "。",
      { turnId: "first-child-turn-" + (index + 1) },
    )));
    model.messages.set("isolated-second-child", [isolatedMessage("second-child-message", 1, "assistant", "第二个子代理独立的会话内容。")]);
  });
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-agents");
  await app.waitFor("id:agent-row-isolated-child");
  await app.press("id:agent-row-isolated-child");
  await app.waitFor("id:message-first-child-message-45");
  await app.scroll("id:agent-messages", -50000);
  await app.waitFor("id:message-first-child-message-1");
  await app.press("id:session-status");
  await app.waitFor("id:session-status-agent-isolated-second-child");
  await app.press("id:session-status-agent-isolated-second-child");
  await app.waitFor("id:message-second-child-message");
  expect(app.texts()).toContain("第二个子代理独立的会话内容。");
  expect(app.shows("id:message-first-child-message-1")).toBe(false);
  expect(app.shows("id:message-first-child-message-45")).toBe(false);
  await app.press("id:session-status");
  await app.waitFor("id:session-status-agent-isolated-child");
  await app.press("id:session-status-agent-isolated-child");
  await app.waitFor("id:message-first-child-message-45");
  expect(app.shows("id:message-second-child-message")).toBe(false);
  expect(app.shows("id:message-first-child-message-1")).toBe(false);
});

test("collaboration UI: managed and native agents keep completed status dots after viewing", async () => {
  const { app, model, changed } = await openApp((model) => {
    model.collaborations.set("session-2", isolatedState({
      agents: [isolatedAgent({ status: "running" })],
      nativeAgents: [{ id: "native-status-child", owner: "session-2", backend: "codex", model: "", parentId: "", parentToolId: "", name: "native verifier", instruction: "", status: "running", startedAt: 1, updatedAt: 1, truncated: false }],
    }));
  });
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-agents");
  const managedDot = "id:agent-status-isolated-child";
  const nativeDot = "id:native-agent-status-native-status-child";
  await app.waitFor(managedDot);
  await app.waitFor(nativeDot);
  const runningColor = app.viewStyle(managedDot)!.backgroundColor;
  expect(runningColor).toBeTruthy();
  expect(app.viewStyle(nativeDot)?.backgroundColor).toBe(runningColor);
  const group = model.collaborations.get("session-2")!;
  model.collaborations.set("session-2", {
    ...group, agents: group.agents.map((agent) => ({ ...agent, status: "completed" })),
    nativeAgents: group.nativeAgents!.map((agent) => ({ ...agent, status: "completed", updatedAt: 2 })),
  });
  changed("workspace", "session-2");
  await app.waitUntil(() => app.viewStyle(managedDot)?.backgroundColor !== runningColor);
  const completedColor = app.viewStyle(managedDot)!.backgroundColor;
  expect(completedColor).toBeTruthy();
  expect(app.viewStyle(nativeDot)?.backgroundColor).toBe(completedColor);
  await app.press("id:agent-row-isolated-child");
  await app.waitFor("id:agent-messages");
  expect(app.shows("id:agents-back")).toBe(false);
  expect(app.viewStyle("id:workspace-tab-status-agent:isolated-child")?.backgroundColor).toBe(completedColor);
  await app.press("id:workspace-tab-close-agent:isolated-child");
  await app.waitFor(managedDot);
  expect(app.viewStyle(managedDot)?.backgroundColor).toBe(completedColor);
  await app.press("id:native-agent-row-native-status-child");
  await app.waitFor("id:native-agent-transcript");
  expect(app.shows("id:agents-back")).toBe(false);
  expect(app.viewStyle("id:workspace-tab-status-native-agent:session-2:codex:native-status-child")?.backgroundColor).toBe(completedColor);
  await app.press("id:workspace-tab-close-native-agent:session-2:codex:native-status-child");
  await app.waitFor(nativeDot);
  expect(app.viewStyle(nativeDot)?.backgroundColor).toBe(completedColor);
});
