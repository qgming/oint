import { expect, test } from "nsh/test";
import type { CollaborationAgent, CollaborationState } from "../src/collaboration/types";
import type { Message } from "../src/workbench";
import { createProjectAndSession, openApp } from "./workbench";

function isolatedState(overrides: Partial<CollaborationState> = {}): CollaborationState {
  return { root: "session-2", agents: [], tasks: [], team: null, mailbox: [], board: [], receipts: [], ...overrides };
}

function isolatedAgent(overrides: Partial<CollaborationAgent> = {}): CollaborationAgent {
  return { id: "isolated-child", parent: "session-2", name: "verifier", backend: "pi", model: "", member: false, stopped: false, cwd: "C:/fixture/project", status: "waiting-approval", ...overrides };
}

function isolatedMessage(id: string, sequence: number, role: string, text: string, overrides: Partial<Message> = {}): Message {
  return { id, sequence, role, text, createdAt: sequence, turnId: "isolated-turn", turnStartedAt: null, turnFinishedAt: null, backend: "pi", turnStatus: "completed", toolName: "", toolStatus: "", toolInput: "", toolInputBytes: 0, contentVersion: 0, textBytes: new TextEncoder().encode(text).length, textTruncated: false, ...overrides };
}

test("collaboration UI: Agents is read-only while Team retains management actions", async () => {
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
  await app.waitFor("text:还没有团队。在对话中让 Agent 创建成员，这个会话会成为 Lead。");
  expect(app.shows("id:team-messages")).toBe(false);
  expect(app.enabled("id:team-empty-create")).toBe(true);
  expect(model.collaborationRequests).toHaveLength(0);
});

test("collaboration UI: isolated Team creation submits member name task and shared workspace", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-team");
  await app.waitFor("id:team-empty-create");
  await app.press("id:team-empty-create");
  await app.waitFor("id:team-spawn-form");
  await app.type("id:team-member-name", "  reviewer  ");
  await app.type("id:collaboration-task", "  审查子代理工具执行和团队消息的实现。  ");
  await app.press("id:collaboration-spawn-submit");
  await app.waitUntil(() => model.collaborationRequests.length === 1);
  await app.waitUntil(() => !app.shows("id:team-spawn-form"));
  expect(model.collaborationRequests[0]).toMatchObject({ sessionId: "session-2", tool: "oint_team", input: { action: "spawn", cli: "pi", model: "", reasoningEffort: "", name: "reviewer", prompt: "审查子代理工具执行和团队消息的实现。", workspace: "shared" } });
  expect(model.collaborationRequests[0].input.permissionMode).toBeUndefined();
});

test("collaboration UI: Team creation keeps its draft during snapshot refreshes", async () => {
  const { app, model, changed } = await openApp();
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-team");
  await app.waitFor("id:team-empty-create");
  await app.press("id:team-empty-create");
  await app.waitFor("id:team-spawn-form");
  await app.type("id:team-member-name", "snapshot reviewer");
  await app.type("id:collaboration-task", "协作状态刷新时保留成员名称与任务草稿。");
  const snapshotsBeforeRefresh = model.collaborationReads.length;
  model.collaborations.set("session-2", isolatedState());
  changed();
  await app.waitUntil(() => model.collaborationReads.length > snapshotsBeforeRefresh);
  expect(app.shows("id:team-spawn-form")).toBe(true);
  expect(app.enabled("id:collaboration-spawn-submit")).toBe(true);
  await app.press("id:collaboration-spawn-submit");
  await app.waitUntil(() => model.collaborationRequests.length === 1);
  await app.waitUntil(() => !app.shows("id:team-spawn-form"));
  expect(model.collaborationRequests[0]).toMatchObject({
    sessionId: "session-2", tool: "oint_team",
    input: { action: "spawn", cli: "pi", name: "snapshot reviewer", prompt: "协作状态刷新时保留成员名称与任务草稿。", workspace: "shared" },
  });
});

test("collaboration UI: Team shows its graph, minutes and messages without extra panels", async () => {
  const { app, model } = await openApp((model) => {
    model.collaborations.set("session-2", isolatedState({
      agents: [isolatedAgent({ id: "isolated-member", name: "reviewer", member: true, status: "running" })],
      team: { id: "isolated-team", name: "隔离测试团队", status: "active", minutes: "核对会话和审批链路。" },
      board: [{ id: "isolated-card", subject: "核对权限控制", description: "检查完全访问模式。", owner: "isolated-member", status: "pending", result: "", blockedBy: [] }],
      mailbox: Array.from({ length: 8 }, (_, index) => ({ id: `isolated-letter-${index}`, from: "session-2", to: "isolated-member", text: index === 0 ? "请核对 CLI 权限映射。" : `团队消息 ${index}。`.repeat(30), kind: "message", createdAt: index + 1, delivered: true, turn: "isolated-turn", error: "" })),
    }));
  });
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-team");
  await app.waitFor("id:team-graph");
  await app.waitFor("id:team-minutes");
  await app.waitFor("id:team-message-isolated-letter-0");
  expect(app.shows("id:team-refresh")).toBe(true);
  expect(app.shows("id:team-replay")).toBe(true);
  await app.scroll("id:team-messages", 500);
  expect(app.layout("id:team-graph")!.y).toBeLessThan(0);
  expect(app.shows("id:team-message-composer")).toBe(false);
  expect(app.shows("id:team-board")).toBe(false);
  expect(app.shows("id:team-member-list")).toBe(false);
  expect(app.shows("id:team-tab-messages")).toBe(false);
  expect(app.texts()).toContain("核对会话和审批链路。");
  expect(app.texts()).toContain("请核对 CLI 权限映射。");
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
  expect(app.texts()).toContain("执行中");
  expect(app.accessibility("id:session-status-agent-isolated-child")?.label).toBe("verifier · Pi · 等待审批");
  await app.press("id:session-status-agent-isolated-child");
  await app.waitFor("id:agent-messages");
  expect(app.shows("id:session-status-panel")).toBe(false);
  expect(app.shows("id:agents-refresh")).toBe(false);
  expect(app.shows("id:agent-open-session")).toBe(false);
  expect(app.shows("id:agent-read-isolated-task")).toBe(false);
  expect(app.shows("id:agent-cancel-task")).toBe(false);
  expect(app.accessibility("id:agents-back")?.label).toContain("返回");
  await app.press("id:agents-back");
  await app.waitFor("id:agent-row-isolated-child");
  expect(app.shows("id:agent-messages")).toBe(false);
  await app.press("id:session-status");
  await app.waitFor("id:session-status-agent-isolated-child");
  await app.press("id:session-status-agent-isolated-child");
  await app.waitFor("id:agent-messages");
  expect(app.shows("id:agents-back")).toBe(true);
  expect(model.preferences.get("selectedSession")).toBe("session-2");
});

test("collaboration UI: isolated session status exposes errors without fabricating agent or Git state", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  model.gitError = "隔离测试：无法读取 Git 状态";
  model.collaborationError = "隔离测试：无法读取协作状态";
  await app.press("id:session-status");
  await app.waitFor("id:session-status-git-error");
  await app.waitFor("id:session-status-group-error");
  expect(app.texts()).toContain("就绪");
  expect(app.texts().some((content) => content.includes("隔离测试：无法读取 Git 状态"))).toBe(true);
  expect(app.texts().some((content) => content.includes("隔离测试：无法读取协作状态"))).toBe(true);
  expect(app.shows("id:session-status-all-agents")).toBe(false);
  expect(app.shows("id:session-status-branch")).toBe(false);
  expect(app.enabled("id:session-status-diff")).toBe(true);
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
  changed();
  await app.waitFor("text:协作快照更新后。");
  await app.waitUntil(() => model.messageRequests.filter((request) => request.sessionId === "isolated-child").length > messagesBeforeRefresh);
  expect(app.shows("id:message-stable-agent-message-1")).toBe(true);
  expect(Math.abs(readingPosition() - readingAnchor)).toBeLessThan(1);
  expect(app.accessibility("id:agent-task-stable-agent-task")?.expanded).toBe(true);
  const messagesBeforeSend = model.messageRequests.filter((request) => request.sessionId === "isolated-child").length;
  model.collaborations.set("session-2", isolatedState({ agents: [isolatedAgent({ status: "running" })], tasks: [{ ...task, status: "running", result: "主会话发送后快照。" }] }));
  await app.type("id:message-input", "继续主会话，不移动子代理阅读位置。");
  expect(app.shows("id:message-stable-agent-message-1")).toBe(true);
  await app.press("id:send-message");
  await app.waitFor("text:fixture: 继续主会话，不移动子代理阅读位置。");
  await app.waitFor("text:主会话发送后快照。");
  await app.waitUntil(() => model.messageRequests.filter((request) => request.sessionId === "isolated-child").length > messagesBeforeSend);
  expect(app.shows("id:message-stable-agent-message-1")).toBe(true);
  expect(Math.abs(readingPosition() - readingAnchor)).toBeLessThan(1);
  expect(app.accessibility("id:agent-task-stable-agent-task")?.expanded).toBe(true);
  expect(model.messageRequests.filter((request) => request.sessionId === "isolated-child" && request.before != null)).toHaveLength(olderRequests);
  expect(app.shows("id:agent-older-messages")).toBe(false);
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
  changed();
  await app.waitUntil(() => app.viewStyle(managedDot)?.backgroundColor !== runningColor);
  const completedColor = app.viewStyle(managedDot)!.backgroundColor;
  expect(completedColor).toBeTruthy();
  expect(app.viewStyle(nativeDot)?.backgroundColor).toBe(completedColor);
  await app.press("id:agent-row-isolated-child");
  await app.waitFor("id:agent-messages");
  await app.press("id:agents-back");
  await app.waitFor(managedDot);
  expect(app.viewStyle(managedDot)?.backgroundColor).toBe(completedColor);
  await app.press("id:native-agent-row-native-status-child");
  await app.waitFor("id:native-agent-transcript");
  await app.press("id:agents-back");
  await app.waitFor(nativeDot);
  expect(app.viewStyle(nativeDot)?.backgroundColor).toBe(completedColor);
});
