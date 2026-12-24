import { expect, test } from "nsh/test";
import { readNativeToolContent, selectNativeToolMessage, type NativeToolContentSource, type NativeToolMessage } from "../src/collaboration/native/tool-content";
import { nativeTranscriptMessageId, type NativeAgent } from "../src/collaboration/native/types";

function message(id: string, role: string, sequence: number, createdAt: number, text: string, source = id): NativeToolMessage {
  return { id, role, sequence, createdAt, text, source, textBytes: new TextEncoder().encode(text).length, textTruncated: false };
}

function event(createdAt: number, id = "activity", input: Record<string, unknown> = {}) {
  return { id, createdAt, toolInput: JSON.stringify(input), text: JSON.stringify({ type: "subAgentActivity" }) };
}

function nativeAgent(): NativeAgent {
  return {
    id: "native-worker", owner: "session-owner", backend: "codex", model: "", parentId: "", parentToolId: "",
    name: "reviewer", instruction: "", status: "completed", startedAt: 100, updatedAt: 300, truncated: false,
  };
}

function preview(id: string, sequence: number, text: string, source = id): NativeToolMessage {
  return { ...message(id, "assistant", sequence, 180, text.slice(0, 1_024), source), textBytes: new TextEncoder().encode(text).length, textTruncated: true };
}

function transcriptSource(agent: NativeAgent, pages: { items: NativeToolMessage[]; nextBefore: number | null }[], bodies: Record<string, string> = {}) {
  const requests: (number | undefined)[] = [];
  const reads: { message: string; offset: number }[] = [];
  const fullBodies = new Map(Object.entries(bodies).map(([id, body]) => [nativeTranscriptMessageId(agent, id), body]));
  const source: NativeToolContentSource = {
    page: async (_owner, _backend, _agent, before) => {
      requests.push(before);
      const page = pages[requests.length - 1];
      if (!page) throw new Error("Unexpected transcript page");
      return page;
    },
    text: async (id, offset) => {
      reads.push({ message: id, offset });
      const body = fullBodies.get(id);
      if (body == null) throw new Error("Unexpected transcript body");
      return new TextDecoder().decode(new TextEncoder().encode(body).slice(offset, offset + 128 * 1_024), { stream: true });
    },
  };
  return { source, requests, reads };
}

test("native dispatch selects the task prompt at the event instead of a later follow-up", () => {
  const initial = message("initial", "user", 1, 100, "检查项目头像保存链路。", "spawn-call");
  const followup = message("followup", "user", 3, 300, "继续验证其他边界。", "send-call");
  expect(selectNativeToolMessage([initial, followup], "dispatch", event(150))).toBe(initial);
  expect(selectNativeToolMessage([initial, followup], "dispatch", event(300, "activity", { id: "spawn-call" }))).toBe(initial);
});

test("native received activity selects the last assistant body before its completion", () => {
  const first = message("first", "assistant", 2, 120, "第一轮检查完成。");
  const last = message("last", "assistant", 4, 180, "已找到图片读取上限问题。");
  const future = message("future", "assistant", 6, 300, "后续任务的最终回复。");
  expect(selectNativeToolMessage([first, last, future], "received", event(200))).toBe(last);
  expect(selectNativeToolMessage([future], "received", event(200))).toBeUndefined();
});

test("native sent activity resolves its own user source even when timestamps are equal", () => {
  const first = message("first", "user", 1, 100, "初始任务", "spawn-call");
  const sent = message("sent", "user", 3, 150, "请检查错误分支。", "message-call");
  const another = message("another", "user", 4, 150, "另一条消息", "other-call");
  expect(selectNativeToolMessage([first, sent, another], "sent", event(150, "activity", { id: "message-call" }))).toBe(sent);
  expect(selectNativeToolMessage([first, another], "sent", event(150, "activity", { id: "message-call" }))).toBeUndefined();
});

test("native legacy sent activity uses the latest earlier user message when no source identity exists", () => {
  const first = message("first", "user", 1, 100, "初始任务");
  const sent = message("sent", "user", 3, 150, "请检查错误分支。");
  const future = message("future", "user", 4, 300, "以后的消息");
  expect(selectNativeToolMessage([first, sent, future], "sent", event(200))).toBe(sent);
});

test("native dispatch source-only lookup defers chronology fallback while searching older pages", () => {
  const dispatch = event(300, "activity", { id: "spawn-call" });
  const newerUser = message("newer", "user", 80, 250, "较新但不属于派遣事件的任务", "followup-call");
  const initial = message("initial", "user", 1, 100, "原始派遣任务", "spawn-call");
  expect(selectNativeToolMessage([newerUser], "dispatch", dispatch, true)).toBeUndefined();
  expect(selectNativeToolMessage([newerUser], "dispatch", dispatch)).toBe(newerUser);
  expect(selectNativeToolMessage([initial], "dispatch", dispatch, true)).toBe(initial);
});

test("native sent source-only lookup never returns another page's unrelated task", () => {
  const sent = event(300, "activity", { id: "message-call" });
  const unrelated = message("unrelated", "user", 80, 250, "无关任务", "other-call");
  const matching = message("matching", "user", 1, 100, "这次发送的消息", "message-call");
  expect(selectNativeToolMessage([unrelated], "sent", sent, true)).toBeUndefined();
  expect(selectNativeToolMessage([unrelated], "sent", sent)).toBeUndefined();
  expect(selectNativeToolMessage([matching], "sent", sent, true)).toBe(matching);
});

test("native activity metadata and non-body roles never become displayed result prose", () => {
  const metadata = message("metadata", "assistant", 4, 180, JSON.stringify({ type: "subAgentActivity", kind: "completed" }));
  const reasoning = message("reasoning", "reasoning", 5, 190, "正在检查");
  const tool = message("tool", "tool", 6, 195, "工具返回数据");
  const body = message("body", "assistant", 2, 120, "{\"result\":\"有效的真实回复\"}");
  expect(selectNativeToolMessage([body, metadata, reasoning, tool], "received", event(200))).toBe(body);
  expect(selectNativeToolMessage([metadata, reasoning, tool], "received", event(200))).toBeUndefined();
});

test("native received selection handles result source aliases and retains full-body metadata", () => {
  const matching = { ...message("matching", "assistant", 2, 150, "正文预览", "completion-call:result"), textBytes: 200_000, textTruncated: true };
  const unrelated = message("unrelated", "assistant", 3, 150, "不属于这个完成事件的正文");
  expect(selectNativeToolMessage([matching, unrelated], "received", event(200, "activity", { id: "completion-call" }))).toBe(matching);
});

test("native received selection trusts explicit completion source when tool timestamps predate child output", () => {
  const matching = message("matching", "assistant", 2, 250, "完成事件指定的真实正文。", "completion-call:result");
  const unrelated = message("unrelated", "assistant", 8, 300, "后续任务回复。", "later-call:result");
  expect(selectNativeToolMessage([matching, unrelated], "received", event(200, "activity", { id: "completion-call" }))).toBe(matching);
});

test("native received selection keeps chronology fallback when there is no explicit source", () => {
  const earlier = message("earlier", "assistant", 2, 150, "更早的回复。");
  const later = message("later", "assistant", 3, 180, "最后一条较早回复。");
  const future = message("future", "assistant", 4, 300, "未来的回复。");
  expect(selectNativeToolMessage([earlier, later, future], "received", event(200))).toBe(later);
});

test("native started dispatch recovers the initial prompt recorded after its activity with an independent source", () => {
  const dispatch = event(100, "activity", { type: "subAgentActivity", kind: "started", id: "spawn-call" });
  const initial = message("initial", "user", 1, 120, "这是真实的初始任务。", "user-item");
  const followup = message("followup", "user", 3, 300, "这不是派遣时的任务。", "send-call");
  expect(selectNativeToolMessage([followup, initial], "dispatch", dispatch)).toBe(initial);
  expect(selectNativeToolMessage([initial, followup], "dispatch", dispatch, true)).toBeUndefined();
});

test("native started dispatch defers unrelated newer-page prompts until the earliest task is available", () => {
  const dispatch = { ...event(100), text: JSON.stringify({ type: "subAgentActivity", kind: "started" }) };
  const followup = message("followup", "user", 80, 300, "分页中的后续消息。");
  const initial = message("initial", "user", 1, 120, "最早页的原始任务。");
  expect(selectNativeToolMessage([followup], "dispatch", dispatch, true)).toBeUndefined();
  expect(selectNativeToolMessage([initial], "dispatch", dispatch, true)).toBeUndefined();
  expect(selectNativeToolMessage([followup, initial], "dispatch", dispatch)).toBe(initial);
});

test("native received source-only lookup waits for the exact completion body on an older page", () => {
  const received = event(200, "activity", { id: "completion-call" });
  const newer = message("newer", "assistant", 80, 180, "另一项任务的回复。", "other-call:result");
  const matching = message("matching", "assistant", 2, 120, "本次完成事件的最终回复。", "completion-call:notification");
  expect(selectNativeToolMessage([newer], "received", received, true)).toBeUndefined();
  expect(selectNativeToolMessage([newer], "received", received)).toBe(newer);
  expect(selectNativeToolMessage([matching], "received", received, true)).toBe(matching);
});

test("native received chronology uses the completion timestamp while excluding later responses", () => {
  const received = { ...event(100), text: JSON.stringify({ type: "subAgentActivity", kind: "completed", completedAtMs: 250 }) };
  const earlier = message("earlier", "assistant", 2, 80, "先前回复。");
  const completed = message("completed", "assistant", 4, 240, "当前任务的最终正文。");
  const future = message("future", "assistant", 6, 300, "之后的任务回复。");
  expect(selectNativeToolMessage([earlier, completed, future], "received", received)).toBe(completed);
  expect(selectNativeToolMessage([earlier, completed, future], "received", event(100, "activity", { completedAtMs: 250 }))).toBe(completed);
  expect(selectNativeToolMessage([earlier, completed, future], "received", { ...received, createdAt: 400 })).toBe(completed);
  expect(selectNativeToolMessage([earlier, completed, future], "received", event(400, "activity", { completedAtMs: 250 }))).toBe(completed);
});

test("native delayed completion reads the matching earlier page instead of a later task reply", async () => {
  const agent = nativeAgent();
  const received = event(400, "activity", { type: "subAgentActivity", kind: "completed", id: "completion-call", completedAtMs: 250 });
  const completed = message("completed", "assistant", 4, 240, "完成时间范围内的真实正文。");
  const future = message("future", "assistant", 6, 300, "后续任务的回复不能用于迟到的完成通知。");
  const transcript = transcriptSource(agent, [{ items: [future], nextBefore: 6 }, { items: [completed], nextBefore: null }]);
  expect(await readNativeToolContent(agent, "received", received, transcript.source)).toBe(completed.text);
  expect(transcript.requests).toHaveLength(2);
});

test("native completed activities without a completion timestamp never fall back to an old independent response", () => {
  const received = event(100, "activity", { type: "subAgentActivity", kind: "completed", id: "completion-call" });
  const old = message("old", "assistant", 2, 80, "上次任务的旧答复。");
  const later = message("later", "assistant", 4, 150, "独立来源的新答复，无法确定所属完成事件。");
  expect(selectNativeToolMessage([old, later], "received", received)).toBeUndefined();
  expect(selectNativeToolMessage([old], "received", { ...event(100), text: JSON.stringify({ type: "subAgentActivity", kind: "completed" }) })).toBeUndefined();
  for (const completedAtMs of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "150"]) {
    expect(selectNativeToolMessage([old, later], "received", event(100, "activity", { type: "subAgentActivity", kind: "completed", completedAtMs }))).toBeUndefined();
  }
});

test("native completed activities without a completion timestamp still trust an exact result source", () => {
  const received = event(100, "activity", { type: "subAgentActivity", kind: "completed", id: "completion-call" });
  const old = message("old", "assistant", 2, 80, "上次任务的旧答复。");
  const matching = message("matching", "assistant", 4, 150, "来源匹配的真实最终正文。", "completion-call:result");
  expect(selectNativeToolMessage([old, matching], "received", received)).toBe(matching);
});

test("native completed output can use a valid completion boundary supplied by tool input", () => {
  const received = { ...event(100, "activity", { completedAtMs: 200 }), text: JSON.stringify({ type: "subAgentActivity", kind: "completed" }) };
  const old = message("old", "assistant", 2, 80, "上次任务的旧答复。");
  const completed = message("completed", "assistant", 4, 180, "接收时间边界内的最终正文。");
  const future = message("future", "assistant", 6, 250, "以后任务的正文。");
  expect(selectNativeToolMessage([old, completed, future], "received", received)).toBe(completed);
});

test("native received selection filters complete collaboration-call metadata", () => {
  const metadata = message("metadata", "assistant", 4, 180, JSON.stringify({ type: "collabAgentToolCall", tool: "wait", agentsStates: { child: { status: "completed", message: "activity summary" } } }));
  const body = message("body", "assistant", 2, 120, "真正的最终正文。");
  expect(selectNativeToolMessage([metadata, body], "received", event(200))).toBe(body);
  expect(selectNativeToolMessage([metadata], "received", event(200))).toBeUndefined();
});

test("native received selection filters safely recognizable long activity previews", () => {
  const activity = preview("activity", 4, JSON.stringify({ type: "subAgentActivity", kind: "completed", details: "字".repeat(20_000) }));
  const collaboration = preview("collaboration", 5, JSON.stringify({ type: "collabAgentToolCall", name: '"quoted\\name"', agentsStates: { child: { message: "字".repeat(20_000) } } }));
  const body = message("body", "assistant", 2, 120, "真正的最终正文。");
  expect(selectNativeToolMessage([activity, collaboration, body], "received", event(200))).toBe(body);
  expect(selectNativeToolMessage([activity, collaboration], "received", event(200))).toBeUndefined();
});

test("native received selection preserves truncated JSON prose containing nested or quoted activity types", () => {
  const nested = preview("nested", 4, JSON.stringify({ wrapper: { type: "subAgentActivity" }, answer: "字".repeat(20_000) }));
  const quoted = preview("quoted", 5, JSON.stringify({ example: '"type":"collabAgentToolCall"', answer: "字".repeat(20_000) }));
  expect(selectNativeToolMessage([nested], "received", event(200))).toBe(nested);
  expect(selectNativeToolMessage([quoted], "received", event(200))).toBe(quoted);
});

test("native content continues to another matching body after hydrating a hidden long activity", async () => {
  const agent = nativeAgent();
  const full = JSON.stringify({ details: "字".repeat(20_000), type: "subAgentActivity", kind: "completed" });
  const metadata = preview("metadata", 4, full, "completion-call:result");
  const body = message("body", "assistant", 2, 120, "同页的真实最终正文。", "completion-call:result");
  const transcript = transcriptSource(agent, [{ items: [body, metadata], nextBefore: null }], { metadata: full });
  expect(await readNativeToolContent(agent, "received", event(200, "activity", { id: "completion-call" }), transcript.source)).toBe(body.text);
  expect(transcript.reads).toHaveLength(1);
});

test("native content continues to an older page after rejecting a hydrated exact-source activity", async () => {
  const agent = nativeAgent();
  const full = JSON.stringify({ details: "字".repeat(20_000), type: "subAgentActivity", kind: "completed" });
  const metadata = preview("metadata", 4, full, "completion-call:result");
  const body = message("body", "assistant", 2, 120, "更早页的真实最终正文。", "completion-call:result");
  const transcript = transcriptSource(agent, [{ items: [metadata], nextBefore: 4 }, { items: [body], nextBefore: null }], { metadata: full });
  expect(await readNativeToolContent(agent, "received", event(200, "activity", { id: "completion-call" }), transcript.source)).toBe(body.text);
  expect(transcript.requests).toHaveLength(2);
  expect(transcript.requests[1]).toBe(4);
  expect(transcript.reads).toHaveLength(1);
});

test("native chronology fallback keeps searching the same page after hydrating collaboration metadata", async () => {
  const agent = nativeAgent();
  const full = JSON.stringify({ details: "字".repeat(20_000), type: "collabAgentToolCall", tool: "wait" });
  const metadata = preview("metadata", 4, full);
  const body = message("body", "assistant", 2, 120, "完成边界内的真实正文。");
  const transcript = transcriptSource(agent, [{ items: [body, metadata], nextBefore: null }], { metadata: full });
  const received = event(100, "activity", { type: "subAgentActivity", kind: "completed", id: "completion-call", completedAtMs: 200 });
  expect(await readNativeToolContent(agent, "received", received, transcript.source)).toBe(body.text);
  expect(transcript.reads).toHaveLength(1);
});

test("native chronology fallback keeps searching older pages after hydrating collaboration metadata", async () => {
  const agent = nativeAgent();
  const full = JSON.stringify({ details: "字".repeat(20_000), type: "collabAgentToolCall", tool: "wait" });
  const metadata = preview("metadata", 4, full);
  const body = message("body", "assistant", 2, 120, "更早页在完成边界内的真实正文。");
  const transcript = transcriptSource(agent, [{ items: [metadata], nextBefore: 4 }, { items: [body], nextBefore: null }], { metadata: full });
  const received = event(100, "activity", { type: "subAgentActivity", kind: "completed", id: "completion-call", completedAtMs: 200 });
  expect(await readNativeToolContent(agent, "received", received, transcript.source)).toBe(body.text);
  expect(transcript.requests).toHaveLength(2);
  expect(transcript.reads).toHaveLength(1);
});

test("native tool selection leverages persisted toolCallId, toolMeta, and toolCompletedAt", () => {
  const matching = message("matching", "assistant", 4, 240, "精确来源回复。", "claude-call-9:result");
  const earlier = message("earlier", "assistant", 2, 120, "旧回复。");
  const byCallId = { ...event(100), toolCallId: "claude-call-9" };
  expect(selectNativeToolMessage([earlier, matching], "received", byCallId)).toBe(matching);

  const byMeta = {
    ...event(100),
    toolMeta: JSON.stringify({ kind: "agent", action: "received", callId: "claude-call-9", childSessionId: "child" }),
  };
  expect(selectNativeToolMessage([earlier, matching], "received", byMeta)).toBe(matching);

  // Persisted toolCompletedAt supplies the completion boundary for delayed responses
  const delayedReply = message("delayed", "assistant", 5, 220, "后台异步完成的真实正文。");
  const future = message("future", "assistant", 6, 350, "后续任务正文。");
  const completedEvent = {
    ...event(100, "activity", { type: "subAgentActivity", kind: "completed" }),
    toolCompletedAt: 260,
  };
  expect(selectNativeToolMessage([earlier, delayedReply, future], "received", completedEvent)).toBe(delayedReply);
});

