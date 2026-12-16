import { expect, test } from "nsh/test";
import type { NativeAgent } from "../src/collaboration/native/types";
import { createProjectAndSession, openApp } from "./workbench";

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
  await app.waitFor("id:message-native-answer");
  expect(app.texts()).toContain("检查协议实现。");
  expect(app.texts()).toContain("目标文件不存在，未完成核对。");
  expect(app.texts()).toContain("部分较早或过大的原生输出未包含在此记录中。");
  expect(app.shows("id:native-agent-readonly")).toBe(false);
  expect(app.shows("id:agent-followup")).toBe(false);
  expect(app.shows("id:agent-open-session")).toBe(false);
  await app.press("label:思考过程");
  await app.waitFor("text:先读取实际协议内容。");
  await app.waitFor("text:读取失败：文件不存在。");
  expect(app.texts().some((content) => content.includes('\"path\": \"missing.rs\"'))).toBe(true);
  expect(model.messageRequests.some((request) => request.sessionId === "native-worker")).toBe(false);
  expect(model.collaborationRequests).toHaveLength(0);
  await app.press("id:agents-back");
  await app.waitFor("id:native-agent-row-native-worker");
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
