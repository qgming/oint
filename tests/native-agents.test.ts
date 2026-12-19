import { expect, open, test } from "nsh/test";
import { nativeTranscriptMessageId, type NativeAgent } from "../src/collaboration/native/types";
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
    model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], team: null, mailbox: [], board: [], receipts: [], nativeAgents: [nativeAgent({ truncated: true })] });
  });
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-agents");
  await app.waitFor("id:native-agent-row-native-worker");
  expect(app.texts()).not.toContain("Claude Code · 原生子代理");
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
  await app.waitFor("id:trace-step-" + toolId);
  expect(app.shows("id:trace-content-" + toolId)).toBe(false);
  expect(app.texts()).not.toContain("读取失败：文件不存在。");
  await app.press("label:思考过程");
  await app.waitFor("text:先读取实际协议内容。");
  await app.press("id:trace-step-" + toolId);
  await app.waitFor("text:读取失败：文件不存在。");
  expect(app.texts().some((content) => content.includes('\"path\": \"missing.rs\"'))).toBe(true);
  expect(model.messageRequests.some((request) => request.sessionId === "native-worker")).toBe(false);
  expect(model.collaborationRequests).toHaveLength(0);
  await app.press("id:agents-back");
  await app.waitFor("id:native-agent-row-native-worker");
});

test("native dispatch inspect arrow opens the matching native agent transcript directly", async () => {
  const { app, model } = await openApp((model) => {
    model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], team: null, mailbox: [], board: [], receipts: [], nativeAgents: [nativeAgent()] });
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
  await app.waitFor("label:查看执行: native-worker");
  await app.press("label:查看执行: native-worker");
  await app.waitFor("id:native-agent-transcript");
  expect(app.shows("id:agent-list")).toBe(false);
  expect(app.texts()).toContain("检查协议实现。");
});

test("native agent UI: isolated status selection reopens the original native transcript without creating a session", async () => {
  const { app, model } = await openApp((model) => {
    model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], team: null, mailbox: [], board: [], receipts: [], nativeAgents: [nativeAgent({ status: "running" })] });
  });
  await createProjectAndSession(app);
  await app.press("id:session-status");
  await app.waitFor("id:session-status-native-agent-native-worker");
  expect(app.accessibility("id:session-status-native-agent-native-worker")?.label).toBe("native reviewer · Claude Code · 原生子代理 · 执行中");
  await app.press("id:session-status-native-agent-native-worker");
  await app.waitFor("id:native-agent-transcript");
  expect(app.shows("id:session-status-panel")).toBe(false);
  expect(app.shows("id:agent-followup")).toBe(false);
  await app.press("id:agents-back");
  await app.waitFor("id:native-agent-row-native-worker");
  await app.press("id:session-status");
  await app.waitFor("id:session-status-native-agent-native-worker");
  await app.press("id:session-status-native-agent-native-worker");
  await app.waitFor("id:native-agent-transcript");
  expect(model.overview.sessions).toHaveLength(1);
  expect(model.preferences.get("selectedSession")).toBe("session-2");
  expect(model.collaborationRequests).toHaveLength(0);
});

test("native agent UI: older pages remain available and refresh does not revive a completed history cursor", async () => {
  const fake = fakeWorkbench();
  const agent = nativeAgent({ messages: Array.from({ length: 85 }, (_, index) => ({
    id: "native-message-" + (index + 1), source: "source-" + (index + 1), role: "assistant", createdAt: index + 100,
    text: "完整记录 " + (index + 1), toolName: "", toolStatus: "", toolInput: "", version: 1,
  })) });
  fake.model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], team: null, mailbox: [], board: [], receipts: [], nativeAgents: [agent] });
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
  fake.model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], team: null, mailbox: [], board: [], receipts: [], nativeAgents: [agent] });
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
  fake.model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], team: null, mailbox: [], board: [], receipts: [], nativeAgents: [nativeAgent({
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
  fake.model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], team: null, mailbox: [], board: [], receipts: [], nativeAgents: [agent] });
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
    model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], team: null, mailbox: [], board: [], receipts: [], nativeAgents: [nativeAgent({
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

test("native agent UI: grouped reasoning loads the complete earlier large body rather than only its preview", async () => {
  const { app, model } = await openApp((model) => {
    model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], team: null, mailbox: [], board: [], receipts: [], nativeAgents: [nativeAgent({ messages: [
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
  await app.press("label:思考过程");
  await app.waitFor("text:第一段思考完整结束");
  expect(app.texts()).toContain("第二段思考完整结束");
  expect(model.nativeTranscriptReads.some((request) => request.message === "first-thought" && !request.toolInput)).toBe(true);
});

test("native agent UI: an earlier reasoning-only turn does not keep thinking when a follow-up starts", async () => {
  const { app } = await openApp((model) => {
    model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], team: null, mailbox: [], board: [], receipts: [], nativeAgents: [nativeAgent({ status: "running", messages: [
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
  await app.press("label:思考过程");
  await app.waitFor("text:前一轮只有思考内容");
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
  fake.model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], team: null, mailbox: [], board: [], receipts: [], nativeAgents: [nativeAgent({ messages: [
    { id: "retry", source: "answer", role: "assistant", createdAt: 110, text: "字".repeat(7_000) + "\n\n重试后正文完整结束", toolName: "", toolStatus: "", toolInput: "", version: 1 },
  ] })] });
  const app = await open("../App.tsx", { width: 1180, height: 780, modules: fake.modules });
  await app.waitFor("id:empty-state");
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-agents");
  await app.waitFor("id:native-agent-row-native-worker");
  await app.press("id:native-agent-row-native-worker");
  await app.waitUntil(() => attempts > 0);
  await app.scroll("id:native-agent-messages", 50000);
  await app.waitFor("text:重试读取正文");
  expect(app.texts()).toContain("临时读取失败");
  await app.press("text:重试读取正文");
  await app.waitFor("text:重试后正文完整结束");
  expect(attempts).toBe(2);
  expect(app.texts()).not.toContain("临时读取失败");
});
