import { expect, open, test } from "nsh/test";
import { nativeInstructionMessages, nativeMessages, nativeSelection, nativeTranscriptMessageId, type NativeAgent } from "../src/collaboration/native/types";
import { agentDetailMessages } from "../src/inspector/agents-surface";
import { conversationRows } from "../src/conversation/conversation-rows";
import type { CollaborationState } from "../src/collaboration/types";
import type { Message } from "../src/workbench";
import { createProjectAndSession, fakeWorkbench, openApp } from "./workbench";

function nativeAgent(overrides: Partial<NativeAgent> = {}): NativeAgent {
  return {
    id: "native-worker", owner: "session-2", backend: "claude", model: "", parentId: "", parentToolId: "agent-tool",
    name: "native reviewer", instruction: "检查协议实现。", status: "completed", startedAt: 100, updatedAt: 200, truncated: false,
    messages: [
      { id: "thought", source: "thought", role: "reasoning", createdAt: 110, text: "先读取实际协议内容。", toolName: "", toolStatus: "", toolInput: "", version: 1 },
      { id: "tool", source: "read", role: "tool", createdAt: 120, text: "读取失败：文件不存在。", toolName: "Read", toolStatus: "error", toolInput: '{"path":"missing.rs"}', version: 2 },
      { id: "answer", source: "answer", role: "assistant", createdAt: 130, text: "目标文件不存在，未完成核对。", toolName: "", toolStatus: "", toolInput: "", version: 1 },
    ], ...overrides,
  };
}

test("native agent UI: isolated persisted transcript exposes reasoning tool failures and read-only ownership", async () => {
  const { app, model } = await openApp((model) => {
    model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], swarm: null, posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [], nativeAgents: [nativeAgent({ truncated: true })] });
  });
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-agents");
  await app.waitFor("id:native-agent-row-native-worker");
  expect(app.texts()).not.toContain("Claude Code · 原生子智能体");
  await app.press("id:native-agent-row-native-worker");
  await app.waitFor("id:native-agent-transcript");
  expect(app.texts()).not.toContain("Claude Code");
  await app.waitFor("id:message-" + nativeTranscriptMessageId(nativeAgent(), "answer"));
  expect(app.texts()).toContain("检查协议实现。");
  expect(app.texts()).toContain("目标文件不存在，未完成核对。");
  expect(app.texts()).toContain("部分旧版记录或代理信息可能不完整；已保存的会话正文可继续读取。");
  expect(app.shows("id:native-agent-readonly")).toBe(false);
  expect(app.shows("id:agent-followup")).toBe(false);
  expect(app.shows("id:agent-open-session")).toBe(false);
  const toolId = nativeTranscriptMessageId(nativeAgent(), "tool");
  const process = "id:process-" + nativeSelection(nativeAgent());
  await app.waitFor(process);
  expect(app.accessibility(process)?.expanded).toBe(false);
  expect(app.shows("id:trace-step-" + toolId)).toBe(false);
  await app.press(process);
  await app.waitFor("id:trace-step-" + toolId);
  expect(app.shows("id:trace-content-" + toolId)).toBe(false);
  expect(app.texts()).not.toContain("读取失败：文件不存在。");
  expect(app.shows("text:先读取实际协议内容。")).toBe(false);
  expect(app.accessibility("label:思考过程")?.expanded).toBe(false);
  await app.press("label:思考过程");
  await app.waitFor("text:先读取实际协议内容。");
  expect(app.shows("text:先读取实际协议内容。")).toBe(true);
  await app.press("id:trace-step-" + toolId);
  await app.waitFor("text:读取失败：文件不存在。");
  expect(app.shows("id:tool-read-" + toolId)).toBe(true);
  expect(app.texts()).toContain("missing.rs");
  expect(model.messageRequests.some((request) => request.sessionId === "native-worker")).toBe(false);
  expect(model.collaborationRequests).toHaveLength(0);
  expect(app.shows("id:agents-back")).toBe(false);
  expect(app.shows("id:workspace-tab-status-native-agent:session-2:claude:native-worker")).toBe(true);
  await app.press("id:workspace-tab-close-native-agent:session-2:claude:native-worker");
  await app.waitFor("id:native-agent-row-native-worker");
});

test("stopped native agents fold their intermediate output while retaining the last reply", async () => {
  const agent = nativeAgent({ status: "stopped", messages: [
    { id: "progress", source: "progress", role: "assistant", createdAt: 110, text: "停止前的阶段性输出。", toolName: "", toolStatus: "", toolInput: "", version: 1 },
    { id: "answer", source: "answer", role: "assistant", createdAt: 130, text: "代理已停止。", toolName: "", toolStatus: "", toolInput: "", version: 1 },
  ] });
  const { app } = await openApp((model) => {
    model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], swarm: null, posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [], nativeAgents: [agent] });
  });
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-agents");
  await app.waitFor("id:native-agent-row-native-worker");
  await app.press("id:native-agent-row-native-worker");
  await app.waitFor("text:代理已停止。");
  const process = "id:process-" + nativeSelection(agent);
  await app.waitFor(process);
  expect(app.accessibility(process)?.expanded).toBe(false);
  expect(app.texts()).not.toContain("停止前的阶段性输出。");
  await app.press(process);
  await app.waitFor("text:停止前的阶段性输出。");
  expect(app.texts().filter((text) => text === "代理已停止。")).toHaveLength(1);
});

test("native dispatch inspect arrow opens the matching native agent transcript directly", async () => {
  const { app, model } = await openApp((model) => {
    model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], swarm: null, posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [], nativeAgents: [nativeAgent()] });
  });
  await createProjectAndSession(app);
  const input = JSON.stringify({ task: "检查原生子代理详情。", childSessionId: "native-worker" });
  const now = Date.now();
  model.messages.set("session-2", [
    { id: "native-dispatch-user", sequence: 1, role: "user", createdAt: now, turnId: "native-dispatch-turn", turnStartedAt: now, turnFinishedAt: now + 2, backend: "claude", turnStatus: "completed", toolName: "", toolStatus: "", toolInput: "", toolInputBytes: 0, contentVersion: 1, text: "检查原生子代理", textBytes: 20, textTruncated: false },
    { id: "native-dispatch-tool", sequence: 2, role: "tool", createdAt: now + 1, turnId: "native-dispatch-turn", turnStartedAt: now, turnFinishedAt: now + 2, backend: "claude", turnStatus: "completed", toolName: "spawn_agent", toolStatus: "completed", toolInput: input, toolInputBytes: input.length, contentVersion: 1, text: "", textBytes: 0, textTruncated: false },
    { id: "native-dispatch-answer", sequence: 3, role: "assistant", createdAt: now + 2, turnId: "native-dispatch-turn", turnStartedAt: now, turnFinishedAt: now + 2, backend: "claude", turnStatus: "completed", toolName: "", toolStatus: "", toolInput: "", toolInputBytes: 0, contentVersion: 1, text: "已完成。", textBytes: 12, textTruncated: false },
  ]);
  await app.press("id:navigation-project-session-session-2");
  await app.waitFor("id:process-native-dispatch-turn");
  await app.press("id:process-native-dispatch-turn");
  await app.waitFor("id:trace-step-native-dispatch-tool");
  await app.waitFor("label:查看执行: native reviewer");
  await app.press("label:查看执行: native reviewer");
  await app.waitFor("id:native-agent-transcript");
  expect(app.shows("id:native-agent-detail-tab")).toBe(true);
  expect(app.texts()).toContain("检查协议实现。");
});

test("native agent UI: isolated status selection reopens the original native transcript without creating a session", async () => {
  const { app, model } = await openApp((model) => {
    model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], swarm: null, posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [], nativeAgents: [nativeAgent({ status: "running" })] });
  });
  await createProjectAndSession(app);
  await app.press("id:session-status");
  await app.waitFor("id:session-status-native-agent-native-worker");
  expect(app.accessibility("id:session-status-native-agent-native-worker")?.label).toBe("native reviewer · Claude Code · 原生子智能体 · 执行中");
  await app.press("id:session-status-native-agent-native-worker");
  await app.waitFor("id:native-agent-transcript");
  expect(app.shows("id:session-status-panel")).toBe(false);
  expect(app.shows("id:agent-followup")).toBe(false);
  expect(app.shows("id:agents-back")).toBe(false);
  await app.press("id:workspace-tab-close-native-agent:session-2:claude:native-worker");
  await app.waitFor("id:message-input");
  expect(app.shows("id:native-agent-transcript")).toBe(false);
  await app.press("id:session-status");
  await app.waitFor("id:session-status-native-agent-native-worker");
  await app.press("id:session-status-native-agent-native-worker");
  await app.waitFor("id:native-agent-transcript");
  expect(model.overview.sessions).toHaveLength(1);
  expect(model.uiPreferences.get("selectedSession")).toBe("session-2");
  expect(model.collaborationRequests).toHaveLength(0);
});

test("native agent UI: older pages remain available and refresh does not revive a completed history cursor", async () => {
  const fake = fakeWorkbench();
  const agent = nativeAgent({ messages: Array.from({ length: 85 }, (_, index) => ({
    id: "native-message-" + (index + 1), source: "source-" + (index + 1), role: "assistant", createdAt: index + 100,
    text: "完整记录 " + (index + 1), toolName: "", toolStatus: "", toolInput: "", version: 1,
  })) });
  fake.model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], swarm: null, posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [], nativeAgents: [agent] });
  const app = await open("./fixtures/native-transcript.tsx", { modules: fake.modules });
  await app.waitFor("text:46");
  await app.press("id:native-older");
  await app.waitFor("text:6");
  await app.press("id:native-older");
  await app.waitFor("text:complete");
  expect(app.texts()).toContain(Array.from({ length: 85 }, (_, index) => index + 1).join(","));
  await app.press("id:native-refresh");
  await app.wait(80);
  expect(fake.model.nativeTranscriptRequests.filter((request) => request.before == null)).toHaveLength(2);
  expect(app.texts()).toContain("complete");
  expect(app.enabled("id:native-older")).toBe(false);
});

test("native agent UI: refresh fills bursts spanning more than one transcript page", async () => {
  const fake = fakeWorkbench();
  const messages = Array.from({ length: 120 }, (_, index) => ({
    id: "native-message-" + (index + 1), source: "source-" + (index + 1), role: "assistant", createdAt: index + 100,
    text: "记录 " + (index + 1), toolName: "", toolStatus: "", toolInput: "", version: 1,
  }));
  const agent = nativeAgent({ messages: messages.slice(0, 40) });
  fake.model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], swarm: null, posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [], nativeAgents: [agent] });
  const app = await open("./fixtures/native-transcript.tsx", { modules: fake.modules });
  await app.waitFor("text:40");
  agent.messages = messages;
  await app.press("id:native-refresh");
  await app.waitFor("text:120");
  expect(fake.model.nativeTranscriptRequests.some((request) => request.before === 81)).toBe(true);
  expect(app.texts()).toContain(messages.map((_, index) => index + 1).join(","));
  expect(app.texts()).toContain("complete");
});

test("native agent UI: full Unicode bodies and tool inputs over 64 KiB load automatically across UTF-8 chunks", async () => {
  const fake = fakeWorkbench();
  const body = "字".repeat(70_000) + "\n正文完整结束";
  const input = JSON.stringify({ path: "字".repeat(70_000) + "输入完整结束" });
  fake.model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], swarm: null, posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [], nativeAgents: [nativeAgent({
    messages: [{ id: "large", source: "read", role: "tool", createdAt: 110, text: body, toolName: "Read", toolStatus: "completed", toolInput: input, version: 1 }],
  })] });
  const app = await open("./fixtures/native-transcript.tsx", { modules: fake.modules });
  await app.waitFor("text:" + new TextEncoder().encode(body).length);
  await app.waitFor("text:" + new TextEncoder().encode(input).length);
  expect(app.texts()).toContain(body.slice(-20));
  expect(app.texts()).toContain(input.slice(-20));
  expect(fake.model.nativeTranscriptReads.filter((request) => !request.toolInput)).toHaveLength(2);
  expect(fake.model.nativeTranscriptReads.filter((request) => request.toolInput)).toHaveLength(2);
  expect(fake.model.nativeTranscriptReads.every((request) => request.offset > 16_380)).toBe(true);
});

test("native agent UI: a cached running tool outside the latest page refreshes after a single completion notice", async () => {
  const fake = fakeWorkbench();
  const messages = Array.from({ length: 80 }, (_, index) => ({
    id: "native-message-" + (index + 1), source: "source-" + (index + 1), role: index === 0 ? "tool" : "assistant", createdAt: index + 100,
    text: index === 0 ? "正在读取" : "记录 " + (index + 1), toolName: index === 0 ? "Read" : "", toolStatus: index === 0 ? "running" : "", toolInput: "", version: 1,
  }));
  const agent = nativeAgent({ status: "running", messages: messages.slice(0, 40) });
  fake.model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], swarm: null, posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [], nativeAgents: [agent] });
  const app = await open("./fixtures/native-transcript.tsx", { modules: fake.modules });
  await app.waitFor("text:正在读取");
  await app.press("id:native-refresh");
  await app.wait(80);
  expect(fake.model.nativeTranscriptRequests.filter((request) => request.before == null)).toHaveLength(2);
  messages[0] = { ...messages[0]!, text: "工具输出完整结束", toolStatus: "completed", version: 2 };
  agent.messages = messages;
  await app.press("id:native-refresh");
  await app.waitFor("text:工具输出完整结束");
  expect(fake.model.nativeTranscriptRequests.some((request) => request.before === 2)).toBe(true);
  expect(app.texts()).toContain("80");
  expect(app.texts()).toContain("complete");
});

test("native agent UI: follow-up instructions preserve all earlier user prompts and answers", async () => {
  const { app } = await openApp((model) => {
    model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], swarm: null, posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [], nativeAgents: [nativeAgent({
      instruction: "后续任务", messages: [
        { id: "prompt-1", source: "instruction", role: "user", createdAt: 100, text: "第一条完整任务", toolName: "", toolStatus: "", toolInput: "", version: 1 },
        { id: "answer-1", source: "answer-1", role: "assistant", createdAt: 110, text: "第一轮完整回复", toolName: "", toolStatus: "", toolInput: "", version: 1 },
        { id: "prompt-2", source: "instruction", role: "user", createdAt: 120, text: "第二条完整任务", toolName: "", toolStatus: "", toolInput: "", version: 1 },
        { id: "answer-2", source: "answer-2", role: "assistant", createdAt: 130, text: "第二轮完整回复", toolName: "", toolStatus: "", toolInput: "", version: 1 },
      ],
    })] });
  });
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-agents");
  await app.waitFor("id:native-agent-row-native-worker");
  await app.press("id:native-agent-row-native-worker");
  await app.waitFor("text:第二轮完整回复");
  for (const text of ["第一条完整任务", "第一轮完整回复", "第二条完整任务", "第二轮完整回复"]) expect(app.texts()).toContain(text);
  expect(app.texts()).not.toContain("后续任务");
});

test("native agent UI: initial task and intermediate messages remain ordered user bubbles without duplicate metadata", async () => {
  const agent = nativeAgent({ instruction: "补充检查边界条件", messages: [
    { id: "initial-task", source: "spawn-request", role: "user", createdAt: 100, text: "检查保存与显示的完整链路", toolName: "", toolStatus: "", toolInput: "", version: 1 },
    { id: "initial-answer", source: "initial-answer", role: "assistant", createdAt: 110, text: "已定位保存入口", toolName: "", toolStatus: "", toolInput: "", version: 1 },
    { id: "incoming-message", source: "send-request", role: "user", createdAt: 120, text: "补充检查边界条件", toolName: "", toolStatus: "", toolInput: "", version: 1 },
    { id: "final-answer", source: "final-answer", role: "assistant", createdAt: 130, text: "边界条件也已验证", toolName: "", toolStatus: "", toolInput: "", version: 1 },
  ] });
  const { app } = await openApp((model) => {
    model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], swarm: null, posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [], nativeAgents: [agent] });
  });
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-agents");
  await app.waitFor("id:native-agent-row-native-worker");
  await app.press("id:native-agent-row-native-worker");
  await app.waitFor("text:边界条件也已验证");
  const initial = app.layout("id:message-" + nativeTranscriptMessageId(agent, "initial-task"))!;
  const answer = app.layout("id:message-" + nativeTranscriptMessageId(agent, "initial-answer"))!;
  const incoming = app.layout("id:message-" + nativeTranscriptMessageId(agent, "incoming-message"))!;
  const final = app.layout("id:message-" + nativeTranscriptMessageId(agent, "final-answer"))!;
  expect(initial.y).toBeLessThan(answer.y);
  expect(answer.y).toBeLessThan(incoming.y);
  expect(incoming.y).toBeLessThan(final.y);
  expect(app.texts().filter((text) => text === "检查保存与显示的完整链路")).toHaveLength(1);
  expect(app.texts().filter((text) => text === "补充检查边界条件")).toHaveLength(1);
  expect(nativeMessages(agent).filter((message) => message.role === "user")).toHaveLength(2);
});

test("native agent detail: later transcript pages do not prepend the latest instruction as the initial task", () => {
  const agent = nativeAgent({ instruction: "不应误显示为初始任务", messages: Array.from({ length: 45 }, (_, index) => ({
    id: "paged-answer-" + (index + 1), source: "answer-" + (index + 1), role: "assistant", createdAt: index + 110,
    text: "分页正文 " + (index + 1), toolName: "", toolStatus: "", toolInput: "", version: 1,
  })) });
  const latest = nativeMessages(agent).slice(-40);
  expect(nativeInstructionMessages(agent, latest, false)).toHaveLength(0);
  const persisted = nativeMessages(nativeAgent({ instruction: "后续消息", messages: [
    { id: "initial", source: "spawn", role: "user", createdAt: 100, text: "真实初始任务", toolName: "", toolStatus: "", toolInput: "", version: 1 },
    { id: "followup", source: "send", role: "user", createdAt: 120, text: "后续消息", toolName: "", toolStatus: "", toolInput: "", version: 1 },
  ] }));
  expect(nativeInstructionMessages(agent, persisted, true)).toHaveLength(0);
  expect(persisted.map((message) => message.text)).toEqual(["真实初始任务", "后续消息"]);
});

test("agent detail messages show initial task and incoming mailbox bodies as user turns only once", () => {
  const state: CollaborationState = { root: "parent", agents: [{ id: "child", parent: "parent", name: "reviewer", backend: "codex", model: "", member: false, stopped: false, cwd: "C:/repo", status: "completed", role: "worker", group: "", lastReadSeq: 0, lastWokenSeq: 0, lastActivityAt: 0 }], tasks: [
    { taskId: "initial-task", parent: "parent", childSessionId: "child", requestId: "spawn", task: "最初的任务提示词", status: "completed", result: "", turn: "first-turn", createdAt: 100, finishedAt: 115, notify: false, prompt: "[Oint 子代理 / independent child]\n工作说明\n\n最初的任务提示词", fingerprint: "", freshContext: false, restart: false },
  ], mailbox: [{ id: "incoming", from: "parent", to: "child", text: "中途收到的新要求", kind: "message", createdAt: 120, delivered: true, turn: "second-turn", error: "" }], board: [], receipts: [], swarm: null, posts: [], nextSeq: 0 };
  const makeMessage = (id: string, sequence: number, role: string, text: string, turnId: string): Message => ({
    id, sequence, role, text, createdAt: sequence, turnId, turnStartedAt: null, turnFinishedAt: null, backend: "codex", turnStatus: "completed",
    toolName: "", toolStatus: "", toolInput: "", toolInputBytes: 0, contentVersion: 1, textBytes: new TextEncoder().encode(text).length, textTruncated: false,
  });
  const messages = [
    makeMessage("initial-user", 100, "user", state.tasks[0]!.prompt, "first-turn"),
    makeMessage("initial-answer", 110, "assistant", "第一轮回复", "first-turn"),
    makeMessage("incoming-user", 120, "user", "[Oint 团队消息 / team messages]\n来自 parent\n中途收到的新要求", "second-turn"),
    makeMessage("followup-answer", 130, "assistant", "后续回复", "second-turn"),
  ];
  const normalized = agentDetailMessages(messages, "child", state, true);
  expect(normalized.map((message) => message.text)).toEqual(["最初的任务提示词", "第一轮回复", "中途收到的新要求", "后续回复"]);
  const rows = conversationRows(normalized, null, { ...state, mailbox: [] }, "child");
  expect(rows.map((row) => row.message.role)).toEqual(["user", "assistant", "user", "assistant"]);
  expect(rows.filter((row) => row.message.role === "user")).toHaveLength(2);
  const withoutInitial = agentDetailMessages(messages.slice(1), "child", state, true);
  expect(withoutInitial[0]).toMatchObject({ role: "user", text: "最初的任务提示词", turnId: "first-turn" });
  expect(withoutInitial.filter((message) => message.text === "最初的任务提示词")).toHaveLength(1);
  const withoutIncoming = agentDetailMessages(messages.filter((message) => message.id !== "incoming-user"), "child", state, true);
  expect(withoutIncoming.map((message) => message.text)).toEqual(["最初的任务提示词", "第一轮回复", "中途收到的新要求", "后续回复"]);
  expect(withoutIncoming.filter((message) => message.text === "中途收到的新要求")).toHaveLength(1);
  expect(agentDetailMessages(messages.slice(1), "child", state, false).some((message) => message.id.startsWith("agent-task-prompt-"))).toBe(false);
});

test("agent detail messages split batched shared-turn mail without retaining wrappers or synthesizing duplicates", () => {
  const state: CollaborationState = { root: "parent", agents: [], tasks: [], mailbox: [
    { id: "first-letter", from: "parent", to: "child", text: "核对保存链路\n保留完整提示词", kind: "message", createdAt: 120, delivered: true, turn: "shared-turn", error: "" },
    { id: "second-letter", from: "reviewer", to: "child", text: "补充检查边界条件", kind: "message", createdAt: 121, delivered: true, turn: "shared-turn", error: "" },
    { id: "missing-letter", from: "parent", to: "child", text: "最后核对回归结果", kind: "message", createdAt: 140, delivered: true, turn: "shared-turn", error: "" },
  ], board: [], receipts: [], swarm: null, posts: [], nextSeq: 0 };
  const makeMessage = (id: string, sequence: number, role: string, text: string): Message => ({
    id, sequence, role, text, createdAt: sequence, turnId: "shared-turn", turnStartedAt: null, turnFinishedAt: null, backend: "codex", turnStatus: "completed",
    toolName: "", toolStatus: "", toolInput: "", toolInputBytes: 0, contentVersion: 1, textBytes: new TextEncoder().encode(text).length, textTruncated: false,
  });
  const manual = makeMessage("manual-user", 100, "user", "这是用户的追加要求，引用补充检查边界条件，但不属于内部来信。");
  const messages = [
    manual,
    makeMessage("batch-user", 122, "user", "[Oint 团队消息 / team messages]\n来自 parent\n核对保存链路\n保留完整提示词\n\n来自 reviewer\n补充检查边界条件"),
    makeMessage("duplicate-user", 125, "user", "[Oint 团队消息 / team messages]\n来自 parent\n核对保存链路\n保留完整提示词"),
    makeMessage("answer", 130, "assistant", "已完成核对。"),
  ];
  const partial = agentDetailMessages(messages, "child", state, false);
  expect(partial.map((message) => message.text)).toEqual([manual.text, state.mailbox[0]!.text, state.mailbox[1]!.text, "已完成核对。"]);
  expect(partial[0]).toBe(manual);
  expect(partial.filter((message) => message.id === "duplicate-user")).toHaveLength(0);
  expect(partial.filter((message) => message.role === "user" && message.id !== manual.id).every((message) => !message.turnId)).toBe(true);
  const complete = agentDetailMessages(messages, "child", state, true);
  expect(complete.map((message) => message.text)).toEqual([...partial.map((message) => message.text), state.mailbox[2]!.text]);
  expect(complete.filter((message) => message.id.startsWith("agent-incoming-message-"))).toHaveLength(1);
  const rows = conversationRows(complete, null, { ...state, mailbox: [] }, "child");
  expect(rows.filter((row) => row.message.role === "user").map((row) => row.message.text)).toEqual([manual.text, ...state.mailbox.map((letter) => letter.text)]);
  expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
});

test("agent detail messages preserve real user prompts while matching separate shared-turn incoming wrappers", () => {
  const state: CollaborationState = { root: "parent", agents: [], tasks: [
    { taskId: "initial-task", parent: "parent", childSessionId: "child", requestId: "spawn", task: "真实初始任务", status: "completed", result: "", turn: "first-turn", createdAt: 90, finishedAt: 115, notify: false, prompt: "[Oint 子代理 / independent child]\n工作说明\n\n真实初始任务", fingerprint: "", freshContext: false, restart: false },
  ], mailbox: [
    { id: "first-letter", from: "parent", to: "child", text: "第一条补充要求", kind: "message", createdAt: 120, delivered: true, turn: "shared-turn", error: "" },
    { id: "second-letter", from: "reviewer", to: "child", text: "第二条补充要求", kind: "message", createdAt: 121, delivered: true, turn: "shared-turn", error: "" },
  ], board: [], receipts: [], swarm: null, posts: [], nextSeq: 0 };
  const makeMessage = (id: string, sequence: number, text: string, turnId: string): Message => ({
    id, sequence, role: "user", text, createdAt: sequence, turnId, turnStartedAt: null, turnFinishedAt: null, backend: "codex", turnStatus: "completed",
    toolName: "", toolStatus: "", toolInput: "", toolInputBytes: 0, contentVersion: 1, textBytes: new TextEncoder().encode(text).length, textTruncated: false,
  });
  const quotedTask = makeMessage("quoted-task", 100, "[Oint 子代理 / independent child]\n这是用户引用的示例，不是已保存的派遣提示词。", "first-turn");
  const manual = makeMessage("manual-user", 125, "这是普通用户补充，第二条补充要求只是引用的文字。", "shared-turn");
  const messages = [
    quotedTask,
    makeMessage("first-incoming", 120, "[Oint 团队消息 / team messages]\n来自 parent\n第一条补充要求", "shared-turn"),
    makeMessage("second-incoming", 121, "[Oint team messages]\n第二条补充要求", "shared-turn"),
    manual,
  ];
  const normalized = agentDetailMessages(messages, "child", state, true);
  expect(normalized.find((message) => message.id === quotedTask.id)).toBe(quotedTask);
  expect(normalized.find((message) => message.id === manual.id)).toBe(manual);
  expect(normalized.map((message) => message.text)).toEqual([state.tasks[0]!.task, quotedTask.text, state.mailbox[0]!.text, state.mailbox[1]!.text, manual.text]);
  expect(normalized.filter((message) => message.id.startsWith("agent-incoming-message-"))).toHaveLength(0);
  const rows = conversationRows(normalized, null, { ...state, mailbox: [] }, "child");
  expect(rows.map((row) => row.message.text)).toEqual(normalized.map((message) => message.text));
});

test("native agent UI: grouped reasoning loads the complete earlier large body rather than only its preview", async () => {
  const { app, model } = await openApp((model) => {
    model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], swarm: null, posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [], nativeAgents: [nativeAgent({ messages: [
      { id: "first-thought", source: "first", role: "reasoning", createdAt: 110, text: "字".repeat(22_000) + "\n\n第一段思考完整结束", toolName: "", toolStatus: "", toolInput: "", version: 1 },
      { id: "second-thought", source: "second", role: "reasoning", createdAt: 120, text: "第二段思考完整结束", toolName: "", toolStatus: "", toolInput: "", version: 1 },
      { id: "answer", source: "answer", role: "assistant", createdAt: 130, text: "思考已完成", toolName: "", toolStatus: "", toolInput: "", version: 1 },
    ] })] });
  });
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-agents");
  await app.waitFor("id:native-agent-row-native-worker");
  await app.press("id:native-agent-row-native-worker");
  await app.waitFor("text:思考已完成");
  await app.press("id:process-" + nativeSelection(nativeAgent()));
  const thoughtStep = "id:trace-step-" + nativeTranscriptMessageId(nativeAgent(), "first-thought");
  await app.press(thoughtStep);
  await app.waitFor("text:第一段思考完整结束");
  expect(app.texts()).toContain("第二段思考完整结束");
  expect(model.nativeTranscriptReads.some((request) => request.message === "first-thought" && !request.toolInput)).toBe(true);
});

test("native agent UI: an earlier reasoning-only turn does not keep thinking when a follow-up starts", async () => {
  const { app } = await openApp((model) => {
    model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], swarm: null, posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [], nativeAgents: [nativeAgent({ status: "running", messages: [
      { id: "prompt-1", source: "instruction", role: "user", createdAt: 100, text: "前一轮任务", toolName: "", toolStatus: "", toolInput: "", version: 1 },
      { id: "thought-1", source: "thought", role: "reasoning", createdAt: 110, text: "前一轮只有思考内容", toolName: "", toolStatus: "", toolInput: "", version: 1 },
      { id: "prompt-2", source: "instruction", role: "user", createdAt: 120, text: "正在处理的后续任务", toolName: "", toolStatus: "", toolInput: "", version: 1 },
    ] })] });
  });
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-agents");
  await app.waitFor("id:native-agent-row-native-worker");
  await app.press("id:native-agent-row-native-worker");
  await app.waitFor("text:正在处理的后续任务");
  expect(app.texts().filter((text) => text === "思考中…")).toHaveLength(1);
  const previousProcess = "id:process-" + nativeSelection(nativeAgent()) + ":instruction:1";
  await app.waitFor(previousProcess);
  expect(app.accessibility(previousProcess)?.expanded).toBe(false);
  await app.press(previousProcess);
  const previousThought = "id:trace-step-" + nativeTranscriptMessageId(nativeAgent(), "thought-1");
  await app.waitFor(previousThought);
  expect(app.accessibility(previousThought)?.expanded).toBe(false);
  expect(app.texts().filter((text) => text === "思考中…")).toHaveLength(1);
});

test("native agent UI: a failed automatic body read remains retryable", async () => {
  const fake = fakeWorkbench();
  const read = fake.modules["oint-workbench"]["Workbench.nativeTranscriptText"];
  let attempts = 0;
  fake.modules["oint-workbench"]["Workbench.nativeTranscriptText"] = async (...args) => {
    attempts += 1;
    if (attempts === 1) throw new Error("临时读取失败");
    return read(...args);
  };
  fake.model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], swarm: null, posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [], nativeAgents: [nativeAgent({ messages: [
    { id: "retry", source: "answer", role: "assistant", createdAt: 110, text: "字".repeat(7_000) + "\n\n重试后正文完整结束", toolName: "", toolStatus: "", toolInput: "", version: 1 },
  ] })] });
  const app = await open("../App.tsx", { width: 1180, height: 780, modules: fake.modules });
  await app.waitFor("id:empty-state");
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-agents");
  await app.waitFor("id:native-agent-row-native-worker");
  await app.press("id:native-agent-row-native-worker");
  await app.waitUntil(() => attempts > 0);
  if (!app.shows("text:重试读取正文")) {
    await app.scroll("id:native-agent-messages", 50000);
  }
  await app.waitFor("text:重试读取正文");
  expect(app.texts()).toContain("临时读取失败");
  await app.press("text:重试读取正文");
  await app.waitFor("text:重试后正文完整结束");
  expect(attempts).toBe(2);
  expect(app.texts()).not.toContain("临时读取失败");
});
