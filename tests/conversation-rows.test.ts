import { expect, test } from "nsh/test";
import { setLocale } from "nsh/i18n";
import type { Message } from "../src/workbench";
import { conversationRows, createConversationRows, displayedSessionError } from "../src/conversation/conversation-rows";
import { conversationRunStatus } from "../src/conversation/timeline/run-status";
import { presentTool } from "../src/conversation/timeline/tool-presentation";
import type { CollaborationState } from "../src/collaboration/types";
import { mergeMessages } from "../src/conversation/message-window";

setLocale("zh-CN");

function message(id: string, role: string, overrides: Partial<Message> = {}): Message {
  return {
    id, sequence: 0, role, createdAt: 0, turnId: "turn-1", turnStartedAt: 100, turnFinishedAt: 500,
    backend: "fixture", turnStatus: "completed", toolName: "", toolStatus: "", toolInput: "",
    toolInputBytes: 0, contentVersion: 0, text: id, textBytes: id.length, textTruncated: false, ...overrides,
  };
}

test("streaming the latest answer reuses history without regrouping its turns", () => {
  let turnReads = 0;
  const history = Array.from({ length: 4_000 }, (_, index) => ({
    ...message("history-" + index, "assistant", { createdAt: index, sequence: index }),
    get turnId() { turnReads += 1; return "history-turn-" + index; },
  }));
  const answer = message("latest", "assistant", { createdAt: 4_001, sequence: 4_001, turnId: "active", turnStatus: "running", turnFinishedAt: null });
  const build = createConversationRows();
  const first = build([...history, answer], "active");
  turnReads = 0;
  const updated = { ...answer, text: "Latest streamed content", contentVersion: 2 };
  const next = build([...history, updated], "active");
  expect(next[0]).toBe(first[0]);
  expect(next.at(-1)!.message).toBe(updated);
  expect(first.at(-1)!.message).toBe(answer);
  expect(turnReads).toBe(0);
});

test("equal fresh tail records retain rows and keep the next streaming update incremental", () => {
  for (const role of ["assistant", "tool"]) {
    let turnReads = 0;
    const history = Array.from({ length: 200 }, (_, index) => ({
      ...message("history-" + index, "assistant", { createdAt: index, sequence: index }),
      get turnId() { turnReads += 1; return "history-turn-" + index; },
    }));
    const tail = message("tail", role, { turnId: "active", createdAt: 201, sequence: 201 });
    const build = createConversationRows();
    const previous = build([...history, tail], "active");
    expect(build([...history, { ...tail }], "active")).toBe(previous);
    turnReads = 0;
    const updated = { ...tail, text: "streamed", contentVersion: 1 };
    const next = build([...history, updated], "active");
    const regroupedHistory = turnReads;
    expect(next).toEqual(conversationRows([...history, updated], "active"));
    expect(next[0]).toBe(previous[0]);
    expect(previous.at(-1)!.message.text).toBe(role === "tool" ? "" : "tail");
    expect(regroupedHistory).toBe(0);
  }
});

test("unchanged fresh message copies retain rows and the next tail update does not regroup history", () => {
  let turnReads = 0;
  const initial = Array.from({ length: 200 }, (_, index) => ({
    ...message("message-" + index, "assistant", { turnId: "turn-" + index, createdAt: index, sequence: index }),
    get turnId() { turnReads += 1; return "turn-" + index; },
  }));
  const build = createConversationRows();
  const previous = build(initial);
  const unchanged = [...initial];
  expect(build(unchanged)).toBe(previous);
  const incoming = [...unchanged];
  incoming[199] = { ...unchanged[199]!, text: "streamed" };
  turnReads = 0;
  const next = build(incoming);
  const groupingReads = turnReads;
  expect(next).toEqual(conversationRows(incoming));
  expect(next[0]).toBe(previous[0]);
  expect(next.at(-1)!.message).toBe(incoming[199]);
  expect(groupingReads < 5).toBe(true);
});

test("updating an unordered tool tail preserves a later user's synthesized response metadata", () => {
  const build = createConversationRows();
  const user = message("user", "user", { createdAt: 300, sequence: 3, backend: "user-backend" });
  const tool = message("tool", "tool", { createdAt: 100, sequence: 1, backend: "tool-backend" });
  const previous = build([user, tool], "turn-1");
  const updated = { ...tool, text: "updated", contentVersion: 1 };
  const next = build([user, updated], "turn-1");
  expect(next).toEqual(conversationRows([user, updated], "turn-1"));
  expect(next[1]!.message).toBe(previous[1]!.message);
  expect(next[1]!.process[0]).toBe(updated);
});

test("same-turn appends respect later user messages as well as the latest activity boundary", () => {
  for (const role of ["assistant", "tool"]) {
    const build = createConversationRows();
    const initial = [
      message("user", "user", { createdAt: 300, sequence: 3, backend: "user-backend" }),
      message("activity", role, { createdAt: 100, sequence: 1, backend: "activity-backend" }),
    ];
    const previous = build(initial, "turn-1");
    const messages = [...initial, message("middle", "tool", { createdAt: 200, sequence: 2, backend: "middle-backend" })];
    const next = build(messages, "turn-1");
    expect(next).toEqual(conversationRows(messages, "turn-1"));
    expect(next[0]).toBe(previous[0]);
    expect(next[1]!.message.backend).toBe("user-backend");
  }
});

test("incremental turn appends match full grouping and preserve earlier rows", () => {
  const build = createConversationRows();
  const history = message("history", "assistant", { turnId: "history", createdAt: 0 });
  const ongoing = { turnId: "active", turnStatus: "running", turnFinishedAt: null };
  let messages = [history, message("user", "user", { ...ongoing, createdAt: 1 })];
  let rows = build(messages, "active");
  const first = rows[0];
  for (const [index, role] of ["reasoning", "assistant", "tool", "assistant", "error"].entries()) {
    messages = [...messages, message("step-" + index, role, { ...ongoing, createdAt: index + 2, sequence: index + 2 })];
    rows = build(messages, "active");
    expect(rows).toEqual(conversationRows(messages, "active"));
    expect(rows[0]).toBe(first);
  }
});

test("batched mixed activity matches full grouping without changing old snapshots", () => {
  const ongoing = { turnId: "active", turnStatus: "running", turnFinishedAt: null };
  for (const tailRole of ["assistant", "tool"]) {
    const build = createConversationRows();
    const initial = [
      message("history", "assistant", { turnId: "history", createdAt: 0 }),
      message("user", "user", { ...ongoing, createdAt: 1, sequence: 1 }),
      message("tail", tailRole, { ...ongoing, createdAt: 2, sequence: 2 }),
    ];
    const previous = build(initial, "active");
    const snapshot = JSON.stringify(previous);
    Object.freeze(initial);
    for (const row of previous) { Object.freeze(row.process); Object.freeze(row); }
    Object.freeze(previous);
    const appended = ["reasoning", "assistant", "tool", "error", "tool", "assistant"].map((role, index) => (
      message("batch-" + index, role, { ...ongoing, createdAt: index + 3, sequence: index + 3 })
    ));
    const messages = [...initial, ...appended];
    const next = build(messages, "active");
    expect(next).toEqual(conversationRows(messages, "active"));
    expect(next[0]).toBe(previous[0]);
    expect(next.at(-1)!.timeline).toBe(next.at(-1)!.process);
    expect(JSON.stringify(previous)).toBe(snapshot);
  }
});

test("batch appends compare with the sorted turn boundary rather than an unordered input tail", () => {
  const build = createConversationRows();
  const ongoing = { turnStatus: "running", turnFinishedAt: null };
  const initial = [
    message("latest", "assistant", { ...ongoing, createdAt: 300, sequence: 3 }),
    message("earlier", "tool", { ...ongoing, createdAt: 100, sequence: 1 }),
  ];
  build(initial, "turn-1");
  const messages = [...initial, message("middle", "assistant", { ...ongoing, createdAt: 200, sequence: 2 })];
  const next = build(messages, "turn-1");
  expect(next).toEqual(conversationRows(messages, "turn-1"));
  expect(next[0]!.message.id).toBe("latest");
});

test("same-turn batch appends copy the existing process once, not once per appended message", () => {
  const build = createConversationRows();
  const initial = Array.from({ length: 200 }, (_, index) => message("tool-" + index, "tool", { createdAt: index, sequence: index }));
  const previous = build(initial, "turn-1");
  let processReads = 0;
  const process = new Proxy(previous[0]!.process, {
    get: (target, field, receiver) => {
      if (typeof field === "string" && /^\d+$/.test(field)) processReads += 1;
      return Reflect.get(target, field, receiver);
    },
  });
  previous[0]!.process = process;
  previous[0]!.timeline = process;
  let synthesized = 0;
  const appended = Array.from({ length: 80 }, (_, index) => ({
    ...message("batch-" + index, index % 2 ? "assistant" : "tool", { createdAt: index + 200, sequence: index + 200 }),
    get backend() { synthesized += 1; return "fixture"; },
  }));
  const messages = [...initial, ...appended];
  // Frozen HEAD's per-appended-message loop, retained only as a local algorithm
  // work reference on this exact fixture; not a timing/end-to-end benchmark.
  let response = previous[0]!;
  let baselineCopies = 0;
  for (const message of appended) {
    // A first-array Proxy alone would miss all later intermediate copies.
    baselineCopies += response.process.length;
    const process = response.message.id === "activity-" + message.turnId ? [...response.process] : [...response.process, response.message];
    const answer = message.role === "assistant" || message.role === "error";
    if (!answer) process.push(message);
    response = { ...response, process, timeline: process, message: answer ? message : { ...message, id: "activity-" + message.turnId, role: "assistant", text: "", textBytes: 0, textTruncated: false } };
  }
  const baselineSynthesized = synthesized;
  processReads = 0;
  synthesized = 0;
  const next = build(messages, "turn-1");
  const copied = processReads;
  const candidateSynthesized = synthesized;
  expect(next).toEqual(conversationRows(messages, "turn-1"));
  expect(next).toEqual([response]);
  expect(baselineCopies).toBe(19_121);
  expect(copied).toBe(initial.length + 1); // One boundary read, then one process copy.
  expect(baselineSynthesized).toBe(40);
  expect(candidateSynthesized).toBe(0);
  expect(previous[0]!.process).toHaveLength(initial.length);
});

test("merged tail updates pass their actual change boundary to grouping without rescanning history", () => {
  let reads = 0;
  const history = Array.from({ length: 4_000 }, (_, index) => message("history-" + index, "assistant", { turnId: "turn-" + index, createdAt: index, sequence: index }));
  const current = new Proxy(history, {
    get: (target, field, receiver) => {
      if (typeof field === "string" && /^\d+$/.test(field)) reads += 1;
      return Reflect.get(target, field, receiver);
    },
  });
  const build = createConversationRows();
  const previous = build(current);
  const messages = mergeMessages(current, [{ ...history.at(-1)!, text: "streamed tail" }]);
  // The immutable message-array copy is intentionally excluded here, not hidden:
  // this counter checks that grouping does not walk that prefix a second time.
  reads = 0;
  const next = build(messages);
  const groupingReads = reads;
  expect(next).toEqual(conversationRows(messages));
  expect(next[0]).toBe(previous[0]);
  expect(next.at(-1)!.message.text).toBe("streamed tail");
  expect(groupingReads < 10).toBe(true);
});

test("merged message changes retain full grouping semantics across turns and late history updates", () => {
  const build = createConversationRows();
  let messages: Message[] = [];
  const batches = [
    [message("u1", "user", { sequence: 1, createdAt: 1 }), message("a1", "assistant", { sequence: 2, createdAt: 2 })],
    [message("u2", "user", { turnId: "turn-2", sequence: 3, createdAt: 3 }), message("t2", "tool", { turnId: "turn-2", sequence: 4, createdAt: 4 })],
    [message("a2", "assistant", { turnId: "turn-2", sequence: 5, createdAt: 5 })],
    [message("a1", "assistant", { sequence: 2, createdAt: 2, text: "late update" })],
    [message("a2", "assistant", { turnId: "turn-2", sequence: 5, createdAt: 5, text: " " })],
    [message("late-tool", "tool", { sequence: 6, createdAt: 2 })],
    [message("a2", "error", { turnId: "turn-2", sequence: 5, createdAt: 5, text: "failed" })],
  ];
  for (const batch of batches) {
    const before = JSON.stringify(messages);
    const previous = messages;
    messages = mergeMessages(messages, batch);
    expect(build(messages, "turn-2")).toEqual(conversationRows(messages, "turn-2"));
    expect(JSON.stringify(previous)).toBe(before);
  }
});

test("mutable message arrays fall back to saved structure rather than trusting repeated references", () => {
  const build = createConversationRows();
  const messages = [message("user", "user"), message("answer", "assistant")];
  const first = build(messages);
  messages[1] = { ...messages[1]!, text: "updated in caller array" };
  expect(build(messages)).toEqual(conversationRows(messages));
  expect(first[1]!.message.text).toBe("answer");
  messages.unshift(message("earlier", "assistant", { turnId: "earlier", createdAt: -1 }));
  expect(build(messages)).toEqual(conversationRows(messages));
  messages.splice(1, 1);
  expect(build(messages)).toEqual(conversationRows(messages));
});

test("unchanged immutable messages still rebuild for active turn collaboration session and locale changes", () => {
  const build = createConversationRows();
  const messages = [message("user", "user", { createdAt: 1 }), message("answer", "assistant", { createdAt: 2 })];
  const state: CollaborationState = {
    root: "root", agents: [], tasks: [], posts: [], nextSeq: 0, board: [], receipts: [],
    mailbox: [{ id: "mail", from: "child", to: "root", text: "Finding", kind: "text", createdAt: 3, delivered: true, turn: "", error: "" }],
  };
  const contexts: [string | null, CollaborationState, string][] = [
    [null, state, "root"], ["turn-1", state, "root"],
    ["turn-1", { ...state, mailbox: [{ ...state.mailbox[0]!, text: "Updated finding" }] }, "root"],
    ["turn-1", state, "other"], ["turn-1", state, "root"],
  ];
  for (const [active, collaboration, session] of contexts) {
    expect(build(messages, active, collaboration, session)).toEqual(conversationRows(messages, active, collaboration, session));
  }
  setLocale("en");
  try { expect(build(messages, "turn-1", state, "root")).toEqual(conversationRows(messages, "turn-1", state, "root")); }
  finally { setLocale("zh-CN"); }
});

test("streaming tools update the existing timeline while out of order appends use full grouping", () => {
  const build = createConversationRows();
  const tool = message("tool", "tool", { turnStatus: "running", turnFinishedAt: null, toolStatus: "running", createdAt: 200 });
  const first = build([tool], "turn-1");
  const updated = { ...tool, text: "New tool output", contentVersion: 2 };
  const next = build([updated], "turn-1");
  expect(next[0]!.key).toBe(first[0]!.key);
  expect(next[0]!.process[0]).toBe(updated);
  expect(next[0]!.timeline).toBe(next[0]!.process);
  const outOfOrder = message("earlier", "assistant", { createdAt: 100 });
  expect(build([updated, outOfOrder], "turn-1")).toEqual(conversationRows([updated, outOfOrder], "turn-1"));
});

test("incremental assistant blocks keep only the latest answer outside the process", () => {
  const build = createConversationRows();
  const ongoing = { turnStatus: "running", turnFinishedAt: null };
  let messages = [
    message("user", "user", { ...ongoing, createdAt: 1, sequence: 1 }),
    message("progress", "assistant", { ...ongoing, text: "Progress output", createdAt: 2, sequence: 2 }),
  ];
  build(messages, "turn-1");
  messages = [...messages, message("answer", "assistant", { ...ongoing, text: "Final", createdAt: 3, sequence: 3 })];
  let rows = build(messages, "turn-1");
  expect(rows).toEqual(conversationRows(messages, "turn-1"));
  expect(rows[1].message.id).toBe("answer");
  expect(rows[1].process.map((entry) => entry.id)).toEqual(["progress"]);
  messages = [...messages.slice(0, -1), { ...messages.at(-1)!, text: "Final answer", contentVersion: 2 }];
  rows = build(messages, "turn-1");
  expect(rows).toEqual(conversationRows(messages, "turn-1"));
  expect(rows[1].message.text).toBe("Final answer");
  expect(rows[1].timeline.some((entry) => entry.id === "answer")).toBe(false);
  messages = messages.map((entry) => ({ ...entry, turnStatus: "completed", turnFinishedAt: 500 }));
  rows = build(messages, null);
  expect(rows).toEqual(conversationRows(messages, null));
  expect(rows[1].active).toBe(false);
  expect(rows[1].message.id).toBe("answer");
  expect(rows[1].timeline.map((entry) => entry.id)).toEqual(["progress"]);
});

test("groups turn activity under the final response without duplicating answer text", () => {
  const rows = conversationRows([
    message("user", "user"),
    message("reason", "reasoning"),
    message("read", "tool"),
    message("answer", "assistant"),
  ]);
  expect(rows).toHaveLength(2);
  expect(rows[0].message.role).toBe("user");
  expect(rows[1].message.id).toBe("answer");
  expect(rows[1].process.map((entry) => entry.id)).toEqual(["reason", "read"]);
});

test("ignores complete whitespace assistant blocks between tools", () => {
  const rows = conversationRows([
    message("user", "user"),
    message("read", "tool"),
    message("blank", "assistant", { text: " ", textBytes: 1 }),
    message("edit", "tool"),
    message("answer", "assistant"),
  ]);
  expect(rows).toHaveLength(2);
  expect(rows[1]!.process.map((entry) => entry.id)).toEqual(["read", "edit"]);
});

test("rebuilds cached rows when a whitespace assistant arrives incrementally", () => {
  const build = createConversationRows();
  const user = message("user", "user", { turnStatus: "running", turnFinishedAt: null });
  const read = message("read", "tool", { toolName: "read_file", turnStatus: "running", turnFinishedAt: null });
  const blank = message("blank", "assistant", { text: " ", textBytes: 1, turnStatus: "running", turnFinishedAt: null });
  const initial = [user, read];
  build(initial, "turn-1");
  const rows = build([...initial, blank], "turn-1");
  expect(rows[1]!.process.map((entry) => entry.id)).toEqual(["read"]);
  expect(rows[1]!.message.id).toBe("activity-turn-1");
});

test("keeps a streaming tool turn together and adds an activity row before the first assistant token", () => {
  const rows = conversationRows([
    message("user", "user", { turnStatus: "running", turnFinishedAt: null }),
    message("tool", "tool", { turnStatus: "running", turnFinishedAt: null }),
  ], "turn-1");
  expect(rows).toHaveLength(2);
  expect(rows[1].message).toMatchObject({ id: "activity-turn-1", role: "assistant", text: "" });
  expect(rows[1].active).toBe(true);
  expect(rows[1].process.map((entry) => entry.id)).toEqual(["tool"]);
});

test("renders active turns as live replies and switches to the completed response", () => {
  const active = conversationRows([
    message("user", "user", { turnStatus: "running", turnFinishedAt: null }),
    message("answer", "assistant", { text: "Partial response", turnStatus: "running", turnFinishedAt: null }),
  ], "turn-1");
  expect(active).toHaveLength(2);
  expect(active[1]?.active).toBe(true);
  expect(active[1]?.message).toMatchObject({ id: "answer", role: "assistant", text: "Partial response", turnStatus: "running" });

  const completed = conversationRows([
    message("user", "user"),
    message("answer", "assistant", { text: "Final response", turnStatus: "completed", turnFinishedAt: 900 }),
  ], null);
  expect(completed[1]?.active).toBe(false);
  expect(completed[1]?.message).toMatchObject({ id: "answer", text: "Final response", turnStatus: "completed" });
});

test("preserves earlier assistant and error blocks alongside their tool activity", () => {
  const rows = conversationRows([
    message("user", "user", { turnStatus: "running", turnFinishedAt: null }),
    message("progress", "assistant", { text: "First partial answer", turnStatus: "running", turnFinishedAt: null }),
    message("read", "tool", { text: "Read completed", toolName: "Read", toolStatus: "completed", turnStatus: "running", turnFinishedAt: null }),
    message("error", "error", { text: "A recoverable issue", turnStatus: "running", turnFinishedAt: null }),
    message("answer", "assistant", { text: "Final answer", turnStatus: "running", turnFinishedAt: null }),
  ], "turn-1");
  expect(rows).toHaveLength(2);
  expect(rows[1]?.message.id).toBe("answer");
  expect(rows[1]?.process.map((item) => item.id)).toEqual(["progress", "read", "error"]);
  expect(rows[1]?.process.map((item) => item.text)).toEqual(["First partial answer", "Read completed", "A recoverable issue"]);
});

test("session error suppression requires a matching row in the latest turn", () => {
  const error = "Connection dropped";
  const failure = message("failure", "error", { turnStatus: "failed", text: error });
  const lateTool = message("late-tool", "tool", { createdAt: 900, sequence: 3, turnId: "older", turnStartedAt: 50 });
  const items = [failure, lateTool];
  expect(displayedSessionError({ error, items }, conversationRows(items))).toBe(error);

  const nextPrompt = message("next-prompt", "user", { createdAt: 600, sequence: 2, turnId: "next", turnStartedAt: 600 });
  const history = [failure, nextPrompt, lateTool];
  expect(displayedSessionError({ error, items: history }, conversationRows(history))).toBe("");

  const hidden = [failure, message("reply", "assistant", { createdAt: 1, sequence: 1, turnStatus: "failed" })];
  expect(displayedSessionError({ error, items: hidden }, conversationRows(hidden))).toBe("");
});

test("keeps earlier assistant text at its actual position while a later tool runs", () => {
  const ongoing = { turnStatus: "running", turnFinishedAt: null };
  const rows = conversationRows([
    message("user", "user", ongoing),
    message("progress", "assistant", { ...ongoing, text: "先查看最新文档。" }),
    message("search", "tool", { ...ongoing, toolName: "web_search", toolStatus: "running", toolInput: '{"query":"NSH"}', text: "", textBytes: 0 }),
  ], "turn-1");
  const response = rows[1]!;
  expect(response.message).toMatchObject({ id: "activity-turn-1", text: "", textBytes: 0 });
  expect(response.timeline.map((item) => item.id)).toEqual(["progress", "search"]);
  expect(response.timeline.filter((item) => item.text === "先查看最新文档。")).toHaveLength(1);
  expect(conversationRunStatus(response).label).toBe("搜索中…");
});

test("returns the latest real assistant block to the response without duplicating earlier text", () => {
  const ongoing = { turnStatus: "running", turnFinishedAt: null };
  const rows = conversationRows([
    message("user", "user", ongoing),
    message("progress", "assistant", { ...ongoing, text: "阶段性回复。" }),
    message("search", "tool", { ...ongoing, toolName: "web_search", toolStatus: "completed" }),
    message("answer", "assistant", { ...ongoing, text: "新的正文。" }),
  ], "turn-1");
  const response = rows[1]!;
  expect(response.message).toMatchObject({ id: "answer", text: "新的正文。" });
  expect(response.timeline.map((item) => item.id)).toEqual(["progress", "search"]);
  expect(conversationRunStatus(response).label).toBe("正在回复…");
});

test("run status follows the current tool operation and editing target", () => {
  for (const [toolName, toolInput, label] of [
    ["web_search", '{"query":"NSH"}', "搜索中…"],
    ["Edit", '{"file_path":"src/App.tsx","old_string":"before","new_string":"after"}', "正在编辑 App.tsx…"],
    ["Edit", JSON.stringify({ file_path: "C:\\repo\\src\\App.tsx", old_string: "before", new_string: "after" }), "正在编辑 App.tsx…"],
    ["Read", '{"path":"src/readme.md"}', "正在读取 readme.md…"],
    ["Write", '{"file_path":"src/new.ts","content":"export {}"}', "正在写入 new.ts…"],
    ["delete_file", '{"path":"src/old.ts"}', "正在删除 old.ts…"],
    ["shell", '{"command":"git status"}', "正在运行命令…"],
    ["context_compaction", "{}", "上下文压缩中…"],
  ]) {
    const row = conversationRows([
      message("tool", "tool", { toolName, toolInput, toolStatus: "running", text: "", textBytes: 0, turnStatus: "running", turnFinishedAt: null }),
    ], "turn-1")[0]!;
    expect(conversationRunStatus(row)).toMatchObject({ label, status: "running" });
  }
});

test("new reasoning and approval states do not reuse a previous tool activity label", () => {
  const ongoing = { turnStatus: "running", turnFinishedAt: null };
  const thinking = conversationRows([
    message("search", "tool", { ...ongoing, toolName: "web_search", toolStatus: "completed" }),
    message("reason", "reasoning", ongoing),
  ], "turn-1")[0]!;
  expect(conversationRunStatus(thinking).label).toBe("思考中…");
  const waiting = conversationRows([message("user", "user", { turnStatus: "awaitingApproval", turnFinishedAt: null })], "turn-1")[1]!;
  expect(conversationRunStatus(waiting)).toMatchObject({ label: "等待权限确认", status: "pending" });
});

test("run status shows the real retry attempt before partial replies and ignores failed retry history", () => {
  const ongoing = { turnStatus: "running", turnFinishedAt: null };
  const input = JSON.stringify({ attempt: 2, maxAttempts: 5, delaySeconds: 2 });
  const failed = message("retry-1", "tool", { ...ongoing, toolName: "connection_retry", toolStatus: "error", toolInput: JSON.stringify({ attempt: 1, maxAttempts: 5 }), text: "Temporary error." });
  const pending = message("retry-2", "tool", { ...ongoing, toolName: "connection_retry", toolStatus: "pending", toolInput: input, text: "Temporary error: upstream permission denied." });
  const row = {
    key: "retry-response", active: true, message: message("partial-reply", "assistant", { ...ongoing, text: "已完成部分工作。" }),
    process: [failed, pending], timeline: [failed, pending],
  };
  expect(conversationRunStatus(row)).toMatchObject({ label: "等待自动重试 · 第 2/5 次 · 重试间隔 2 秒", status: "pending" });
  const running = { ...pending, toolStatus: "running" };
  expect(conversationRunStatus({ ...row, process: [failed, running], timeline: [failed, running] })).toMatchObject({ label: "正在自动重试 · 第 2/5 次", status: "running" });
  const resumed = { ...pending, toolStatus: "completed" };
  expect(conversationRunStatus({ ...row, process: [failed, resumed], timeline: [failed, resumed] }).label).toBe("正在回复…");
});

test("synthetic delegation activity preserves the parent turn's approval state", () => {
  const collaboration: CollaborationState = {
    root: "root", agents: [], posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [],
    tasks: [{
      taskId: "task", parent: "root", childSessionId: "child", requestId: "request",
      task: "Inspect", status: "running", result: "", turn: "child-turn", createdAt: 200, finishedAt: null,
      notify: false, prompt: "Inspect", fingerprint: "", freshContext: false, restart: false,
    }],
  };
  const row = conversationRows([message("user", "user", { createdAt: 100, turnStartedAt: 100, turnStatus: "awaitingApproval", turnFinishedAt: null })], "turn-1", collaboration)[1]!;
  expect(row.message.turnStatus).toBe("awaitingApproval");
  expect(row.timeline.map((item) => item.id)).toEqual(["delegation-task"]);
  expect(conversationRunStatus(row).label).toBe("等待权限确认");
});

test("keeps completed and failed status blocks visible as final output", () => {
  const completed = conversationRows([message("user", "user"), message("reason", "reasoning")]);
  const failed = conversationRows([message("user", "user"), message("failure", "error")]);
  expect(completed[1].message).toMatchObject({ id: "activity-turn-1", role: "assistant", text: "" });
  expect(completed[1].process.map((entry) => entry.id)).toEqual(["reason"]);
  expect(failed[1].message.role).toBe("error");
});

test("projects delivered messages for the selected session and avoids replaying represented receipts", () => {
  const collaboration = {
    root: "root",
    agents: [{ id: "child", parent: "root", name: "reviewer", backend: "codex", model: "", member: false, stopped: false, cwd: "C:/repo", status: "idle", role: "worker", group: "", lastReadSeq: 0, lastWokenSeq: 0, lastActivityAt: 0 }],
    tasks: [], swarm: null, posts: [], nextSeq: 0, board: [], receipts: [],
    mailbox: [
      { id: "incoming", from: "child", to: "root", text: "Finding", kind: "text", createdAt: 300, delivered: true, turn: "child-turn", error: "" },
      { id: "pending", from: "child", to: "root", text: "Not delivered", kind: "text", createdAt: 350, delivered: false, turn: "", error: "" },
      { id: "other-session", from: "child", to: "other", text: "Not for root", kind: "text", createdAt: 360, delivered: true, turn: "other-turn", error: "" },
      { id: "already-in-timeline", from: "child", to: "root", text: "[Oint 子代理结果 / internal completion]\n这是内部回执", kind: "receipt", createdAt: 400, delivered: true, turn: "turn-1", error: "" },
    ],
  };
  const rows = conversationRows([message("user", "user", { createdAt: 100 }), message("answer", "assistant", { createdAt: 500 })], null, collaboration, "root");
  const projected = rows.flatMap((row) => row.process).filter((item) => item.id.startsWith("collaboration-"));
  expect(projected.map((item) => item.id)).toEqual(["collaboration-incoming"]);
  expect(rows.some((row) => row.message.id === "collaboration-incoming")).toBe(true);
});

test("renders internally delivered collaboration turns as a tool activity, not a user message", () => {
  const collaboration = {
    root: "root", agents: [{ id: "child", parent: "root", name: "reviewer", backend: "codex", model: "", member: false, stopped: false, cwd: "C:/repo", status: "idle", role: "worker", group: "", lastReadSeq: 0, lastWokenSeq: 0, lastActivityAt: 0 }],
    tasks: [], swarm: null, posts: [], nextSeq: 0, board: [], receipts: [],
    mailbox: [{ id: "mail-1", from: "child", to: "root", text: "[Oint team messages]\nFinding", kind: "text", createdAt: 300, delivered: true, turn: "child-turn", error: "" }],
  };
  const rows = conversationRows([message("internal-user", "user", { turnId: "child-turn", createdAt: 300 }), message("internal-answer", "assistant", { turnId: "child-turn", createdAt: 500 })], null, collaboration, "root");
  expect(rows).toHaveLength(1);
  expect(rows[0]?.message.id).toBe("internal-answer");
  expect(rows.some((row) => row.message.id === "internal-user")).toBe(false);
  expect(rows[0]?.process.map((item) => item.id)).toEqual(["collaboration-mail-1"]);
});

test("does not duplicate an Oint delegation already represented by the native tool trace", () => {
  const collaboration = {
    root: "root",
    agents: [{ id: "child", parent: "root", name: "reviewer", backend: "codex", model: "", member: false, stopped: false, cwd: "C:/repo", status: "running", role: "worker", group: "", lastReadSeq: 0, lastWokenSeq: 0, lastActivityAt: 0 }],
    tasks: [{ taskId: "task-1", parent: "root", childSessionId: "child", requestId: "request-1", task: "Inspect changes", status: "running", result: "", turn: "child-turn", createdAt: 600, finishedAt: null, notify: false, prompt: "Inspect changes", fingerprint: "", freshContext: false, restart: false }],
    mailbox: [], swarm: null, posts: [], nextSeq: 0, board: [], receipts: [],
  };
  const native = message("dispatch-tool", "tool", {
    createdAt: 200, toolName: "oint_delegate", toolStatus: "running", toolInput: JSON.stringify({ task: "Inspect changes" }),
    text: JSON.stringify({ childSessionId: "child", taskId: "task-1", status: "running" }),
  });
  const rows = conversationRows([message("user", "user", { createdAt: 100 }), native], "turn-1", collaboration, "root");
  expect(rows[1]?.process.map((item) => item.id)).toEqual(["dispatch-tool"]);
});

test("keeps synthetic delegation activity outside assistant turns and duration tracking", () => {
  const collaboration = {
    root: "root",
    agents: [{ id: "child", parent: "root", name: "reviewer", backend: "codex", model: "", member: false, stopped: false, cwd: "C:/repo", status: "running", role: "worker", group: "", lastReadSeq: 0, lastWokenSeq: 0, lastActivityAt: 0 }],
    tasks: [{ taskId: "task-1", parent: "root", childSessionId: "child", requestId: "request-1", task: "Inspect changes", status: "running", result: "", turn: "child-turn", createdAt: 200, finishedAt: null, notify: false, prompt: "Inspect changes", fingerprint: "", freshContext: false, restart: false }],
    mailbox: [], swarm: null, posts: [], nextSeq: 0, board: [], receipts: [],
  };
  const rows = conversationRows([
    message("user", "user", { createdAt: 100, turnStartedAt: 100, turnFinishedAt: 500 }),
    message("answer", "assistant", { createdAt: 500, turnStartedAt: 100, turnFinishedAt: 500 }),
  ], null, collaboration, "root");
  expect(rows).toHaveLength(2);
  expect(rows[1]?.message).toMatchObject({ id: "answer", role: "assistant" });
  expect(rows[1]?.process).toHaveLength(1);
  expect(rows[1]?.process[0]).toMatchObject({ id: "delegation-task-1", role: "tool", toolStatus: "running", turnStartedAt: null, turnFinishedAt: null });
  expect(rows[1]?.active).toBe(false);
});

test("synthetic delegation rows preserve terminal status and complete output", () => {
  const collaboration: CollaborationState = {
    root: "root", agents: [{ id: "child", parent: "root", name: "reviewer", backend: "codex", model: "", member: false, stopped: false, cwd: "C:/repo", status: "failed", role: "worker", group: "", lastReadSeq: 0, lastWokenSeq: 0, lastActivityAt: 0 }],
    tasks: [{ taskId: "task-limit", parent: "root", childSessionId: "child", requestId: "request-limit", task: "Inspect output", status: "failed", result: "Partial result\n[执行状态] Incomplete response returned, reason: max_output_tokens", turn: "child-turn", createdAt: 200, finishedAt: 300, notify: false, prompt: "Inspect output", fingerprint: "", freshContext: false, restart: false }],
    mailbox: [], swarm: null, posts: [], nextSeq: 0, board: [], receipts: [],
  };
  const rows = conversationRows([message("user", "user", { createdAt: 100 })], null, collaboration, "root");
  const task = rows.at(-1)?.process[0];
  expect(task).toMatchObject({ toolStatus: "failed", turnStatus: "failed", textTruncated: false });
  expect(task?.text).toContain("max_output_tokens");
});

test("keeps delegation in its parent turn and displays delivered receipt as an independent tool", () => {
  const collaboration = {
    root: "root",
    agents: [{ id: "child", parent: "root", name: "reviewer", backend: "codex", model: "", member: false, stopped: false, cwd: "C:/repo", status: "completed", role: "worker", group: "", lastReadSeq: 0, lastWokenSeq: 0, lastActivityAt: 0 }],
    tasks: [{ taskId: "task-1", parent: "root", childSessionId: "child", requestId: "request-1", task: "Inspect changes", status: "completed", result: "Found one issue.", turn: "child-turn", createdAt: 300, finishedAt: 800, notify: false, prompt: "Inspect changes", fingerprint: "", freshContext: false, restart: false }],
    mailbox: [{ id: "receipt-1", from: "child", to: "root", text: "[Oint 子代理结果 / internal completion]\n这不是用户消息。\n任务 task-1 · completed\nInspect changes\nFound one issue.", kind: "receipt", createdAt: 610, delivered: true, turn: "receipt-turn", error: "" }],
    swarm: null, posts: [], nextSeq: 0, board: [], receipts: [],
  };
  const messages = [
    message("user", "user", { createdAt: 100, turnStartedAt: 100, turnFinishedAt: 500 }),
    message("initial-answer", "assistant", { createdAt: 500, turnStartedAt: 100, turnFinishedAt: 500 }),
    message("internal-user", "user", { text: "[Oint 子代理结果 / internal completion]\n来自子代理的内部回执", createdAt: 600, turnId: "receipt-turn", turnStartedAt: 600, turnFinishedAt: 900 }),
    message("internal-tool", "tool", { createdAt: 700, turnId: "receipt-turn", turnStartedAt: 600, turnFinishedAt: 900, toolName: "read", toolStatus: "completed" }),
    message("followup-answer", "assistant", { createdAt: 900, turnId: "receipt-turn", turnStartedAt: 600, turnFinishedAt: 900 }),
  ];
  const rows = conversationRows(messages, null, collaboration, "root");
  expect(rows).toHaveLength(3);
  expect(rows[0]?.message.id).toBe("user");
  expect(rows[1]?.message.id).toBe("initial-answer");
  expect(rows[2]?.message).toMatchObject({ id: "collaboration-receipt-1", collaborationKind: "received", collaborationTitle: "消息来自@reviewer", toolName: "oint_delegate.received", turnId: "" });
  expect(rows.some((row) => row.message.id === "internal-user" || row.message.id === "internal-answer")).toBe(false);
  expect(rows[1]?.process.map((item) => item.id)).toEqual(["delegation-task-1"]);
  expect(rows[2]?.process.map((item) => item.id)).toEqual(["collaboration-receipt-1"]);
});

test("indexes mailbox turns once instead of scanning the transcript per letter", () => {
  let turnReads = 0;
  const messages = Array.from({ length: 4_000 }, (_, index) => ({
    ...message(String(index), "assistant", { createdAt: index, turnStartedAt: index, turnFinishedAt: index + 1 }),
    get turnId() { turnReads += 1; return "turn-" + index; },
  }));
  const collaboration: CollaborationState = {
    root: "root", agents: [], tasks: [], posts: [], nextSeq: 0, board: [], receipts: [],
    mailbox: Array.from({ length: 800 }, (_, index) => ({
      id: "letter-" + index, from: "child", to: "root", text: "Finding", kind: "text",
      createdAt: 3_999, delivered: true, turn: "turn-3999", error: "",
    })),
  };
  const rows = conversationRows(messages, null, collaboration);
  const response = rows.at(-1)!;
  expect(response.message).toMatchObject({ id: "activity-turn-3999", text: "", turnStatus: "completed" });
  expect(response.process[0]).toBe(messages.at(-1));
  expect(response.process.map((item) => item.id)).toEqual([
    "3999", ...collaboration.mailbox.map((letter) => "collaboration-" + letter.id),
  ]);
  expect(response.process.filter((item) => item.role === "tool")).toHaveLength(collaboration.mailbox.length);
  expect(turnReads < messages.length * 20 + collaboration.mailbox.length * 10).toBe(true);
});

test("associates synthetic tasks with the latest enclosing turn and respects closed intervals", () => {
  const collaboration: CollaborationState = {
    root: "root", agents: [], posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [],
    tasks: [200, 300, 600, 601].map((createdAt) => ({
      taskId: "task-" + createdAt, parent: "root", childSessionId: "child", requestId: "request-" + createdAt,
      task: "Inspect " + createdAt, status: "completed", result: "", turn: "child-turn", createdAt, finishedAt: 800,
      notify: false, prompt: "Inspect", fingerprint: "", freshContext: false, restart: false,
    })),
  };
  const rows = conversationRows([
    message("first", "assistant", { turnId: "first", createdAt: 100, turnStartedAt: 100, turnFinishedAt: 600 }),
    message("second", "assistant", { turnId: "second", createdAt: 200, turnStartedAt: 200, turnFinishedAt: 250 }),
  ], null, collaboration);
  const tasks = rows.flatMap((row) => row.process).filter((item) => item.id.startsWith("delegation-"));
  expect(tasks.find((item) => item.id === "delegation-task-200")!.turnId).toBe("second");
  expect(tasks.find((item) => item.id === "delegation-task-300")!.turnId).toBe("first");
  expect(tasks.find((item) => item.id === "delegation-task-600")!.turnId).toBe("first");
  expect(tasks.find((item) => item.id === "delegation-task-601")!.turnId).toBe("");
});

test("matches repeated child delegations by task or a later wildcard trace", () => {
  const collaboration: CollaborationState = {
    root: "root", agents: [], posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [],
    tasks: ["Another task", "Other child"].map((task, index) => ({
      taskId: "task-" + index, parent: "root", childSessionId: "child", requestId: "request-" + index,
      task, status: "running", result: "", turn: "child-turn", createdAt: 200, finishedAt: null,
      notify: false, prompt: task, fingerprint: "", freshContext: false, restart: false,
    })),
  };
  const traces = [
    message("first", "tool", { toolName: "spawn_agent", toolInput: JSON.stringify({ task: "Unrelated task" }), text: JSON.stringify({ childSessionId: "child", taskId: "unrelated" }) }),
    message("wildcard", "tool", { toolName: "spawn_agent", toolInput: "{}", text: JSON.stringify({ childSessionId: "child", taskId: "wildcard" }) }),
  ];
  const rows = conversationRows(traces, "turn-1", collaboration);
  expect(rows.flatMap((row) => row.process).map((item) => item.id)).toEqual(["first", "wildcard"]);
});

test("unrelated child tool traces do not move a synthetic task into the wrong turn", () => {
  const collaboration: CollaborationState = {
    root: "root", agents: [], posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [],
    tasks: [{
      taskId: "actual-task", parent: "root", childSessionId: "child", requestId: "actual-request",
      task: "Inspect", status: "running", result: "", turn: "child-turn", createdAt: 200, finishedAt: null,
      notify: false, prompt: "Inspect", fingerprint: "", freshContext: false, restart: false,
    }],
  };
  const rows = conversationRows([
    message("answer", "assistant", { turnId: "parent", createdAt: 500 }),
    message("unrelated", "tool", {
      turnId: "other", createdAt: 850, turnStartedAt: 800, turnFinishedAt: 900,
      toolName: "spawn_agent", toolInput: JSON.stringify({ task: "Other work" }),
      text: JSON.stringify({ childSessionId: "child", taskId: "unrelated-task" }),
    }),
  ], null, collaboration);
  expect(rows.flatMap((row) => row.process).find((item) => item.id === "delegation-actual-task")?.turnId).toBe("parent");
});

test("retains unchanged messages and rows while updating only the changed turn", () => {
  const messages = [
    message("first-tool", "tool", { turnId: "first" }),
    message("first-answer", "assistant", { turnId: "first" }),
    message("second-tool", "tool", { turnId: "second" }),
    message("second-answer", "assistant", { turnId: "second" }),
  ];
  const previous = conversationRows(messages);
  const incoming = messages.map((item) => ({ ...item }));
  expect(conversationRows(incoming, null, null, "", previous)).toBe(previous);
  incoming[2]!.text = "Updated output";
  const next = conversationRows(incoming, null, null, "", previous);
  expect(next[0]).toBe(previous[0]);
  expect(next[1]).not.toBe(previous[1]);
  expect(next[1]!.message).toBe(previous[1]!.message);
  expect(next[1]!.process[0]!.text).toBe("Updated output");
  expect(previous[1]!.process[0]!.text).toBe("second-tool");
  expect(next[1]!.timeline).toBe(next[1]!.process);
});

test("rebuilds cached collaboration titles when the language changes", () => {
  const collaboration = {
    root: "root",
    agents: [{ id: "child", parent: "root", name: "reviewer", backend: "codex", model: "", member: false, stopped: false, cwd: "C:/repo", status: "running", role: "worker", group: "", lastReadSeq: 0, lastWokenSeq: 0, lastActivityAt: 0 }],
    tasks: [{ taskId: "task-1", parent: "root", childSessionId: "child", requestId: "request-1", task: "Inspect changes", status: "running", result: "", turn: "child-turn", createdAt: 200, finishedAt: null, notify: false, prompt: "Inspect changes", fingerprint: "", freshContext: false, restart: false }],
    mailbox: [], posts: [], nextSeq: 0, board: [], receipts: [],
  };
  const messages = [message("user", "user", { createdAt: 100 })];
  const build = createConversationRows();
  const title = (rows: ReturnType<typeof build>) => (rows[1]?.process[0] as { collaborationTitle?: string } | undefined)?.collaborationTitle;
  expect(title(build(messages, null, collaboration, "root"))).toBe("派遣@reviewer");
  setLocale("en");
  try {
    expect(title(build(messages, null, collaboration, "root"))).toBe("Dispatch @reviewer");
  } finally {
    setLocale("zh-CN");
  }
});

test("reuses synthetic collaboration rows until their task or letter actually changes", () => {
  const collaboration: CollaborationState = {
    root: "root", agents: [], posts: [], nextSeq: 0, board: [], receipts: [],
    tasks: [{
      taskId: "task", parent: "root", childSessionId: "child", requestId: "request",
      task: "Inspect", status: "running", result: "", turn: "child-turn", createdAt: 200, finishedAt: null,
      notify: false, prompt: "Inspect", fingerprint: "", freshContext: false, restart: false,
    }],
    mailbox: ["first", "second"].map((id, index) => ({
      id, from: "child", to: "root", text: id, kind: "text", createdAt: 600 + index,
      delivered: true, turn: "", error: "",
    })),
  };
  const messages = [message("user", "user", { createdAt: 100 }), message("answer", "assistant", { createdAt: 500 })];
  const previous = conversationRows(messages, null, collaboration);
  expect(conversationRows(messages, null, collaboration, "root", previous)).toBe(previous);
  const incoming: CollaborationState = JSON.parse(JSON.stringify(collaboration));
  expect(conversationRows(messages, null, incoming, "root", previous)).toBe(previous);
  incoming.mailbox[1]!.text = "Updated finding";
  const next = conversationRows(messages, null, incoming, "root", previous);
  expect(next.slice(0, 3).every((row, index) => row === previous[index])).toBe(true);
  expect(next[3]).not.toBe(previous[3]);
  expect(next[3]!.process[0]!.text).toBe("Updated finding");
  incoming.tasks[0]!.status = "completed";
  const completed = conversationRows(messages, null, incoming, "root", next);
  expect(completed[0]).toBe(next[0]);
  expect(completed[1]).not.toBe(next[1]);
  expect(completed[1]!.message).toBe(next[1]!.message);
  expect(completed[1]!.process[0]!.toolStatus).toBe("completed");
  expect(completed[2]).toBe(next[2]);
  expect(completed[3]).toBe(next[3]);
});

test("non-dispatch agent tools with empty task never suppress synthetic delegation dispatches", () => {
  const collaboration: CollaborationState = {
    root: "root",
    agents: [{ id: "child", parent: "root", name: "reviewer", backend: "codex", model: "", member: false, stopped: false, cwd: "C:/repo", status: "running", role: "worker", group: "", lastReadSeq: 0, lastWokenSeq: 0, lastActivityAt: 0 }],
    tasks: [{
      taskId: "task-1", parent: "root", childSessionId: "child", requestId: "req-1",
      task: "Audit parser", status: "running", result: "", turn: "child-turn", createdAt: 200, finishedAt: null,
      notify: false, prompt: "Audit parser", fingerprint: "", freshContext: false, restart: false,
    }],
    mailbox: [], posts: [], nextSeq: 0, board: [], receipts: [],
  };
  const statusCheck = message("status-tool", "tool", {
    createdAt: 250, toolName: "oint_delegate", toolStatus: "completed",
    toolInput: JSON.stringify({ action: "status", taskId: "task-1" }),
    text: JSON.stringify({ childSessionId: "child", taskId: "task-1", status: "running" }),
  });
  const rows = conversationRows([message("user", "user", { createdAt: 100 }), statusCheck], "turn-1", collaboration, "root");
  expect(rows[1]?.process.map((item) => item.id)).toContain("delegation-task-1");
  expect(rows[1]?.process.map((item) => item.id)).toContain("status-tool");
});

test("hides internal receipt prefixed with persistent_clock and converts swarm wakeups into received tool rows", () => {
  const collaboration: CollaborationState = {
    root: "root",
    agents: [{ id: "child", parent: "root", name: "reviewer", backend: "codex", model: "", member: true, stopped: false, cwd: "C:/repo", status: "completed", role: "qa", group: "", lastReadSeq: 0, lastWokenSeq: 0, lastActivityAt: 0 }],
    tasks: [], posts: [], nextSeq: 2, board: [], receipts: [],
    mailbox: [{
      id: "receipt-clock", from: "child", to: "root",
      text: "<persistent_clock utc=\"2026-12-24T00:00:00Z\"/>\n\n[Oint 子代理结果 / internal completion]\n已完成审查",
      kind: "receipt", createdAt: 300, delivered: true, turn: "turn-receipt", error: "",
    }],
  };
  const rows = conversationRows([
    message("clock-receipt-user", "user", {
      turnId: "turn-receipt", createdAt: 300,
      text: "<persistent_clock utc=\"2026-12-24T00:00:00Z\"/>\n\n[Oint 子代理结果 / internal completion]\n已完成审查",
    }),
    message("receipt-answer", "assistant", { turnId: "turn-receipt", createdAt: 350, text: "已收到审查结果。" }),
    message("swarm-wake-user", "user", {
      turnId: "turn-wake", createdAt: 400,
      text: "<persistent_clock utc=\"2026-12-24T00:01:00Z\"/>\n\n[Oint 蜂群唤醒 / swarm wake]\n你的角色是 lead。\n\n--- 蜂群共享看板增量 ---\n#4 [#review][update] reviewer: [MENTIONED]\n发现一个竞态条件",
    }),
    message("wake-answer", "assistant", { turnId: "turn-wake", createdAt: 450, text: "收到，马上修复。" }),
  ], null, collaboration, "root");

  expect(rows.some((row) => row.message.id === "clock-receipt-user" || row.message.id === "swarm-wake-user")).toBe(false);
  const wakeRow = rows.find((row) => row.message.id === "wake-answer");
  expect(wakeRow).toBeDefined();
  const wakeTool = wakeRow?.process.find((item) => item.id === "swarm-wake-user");
  expect(wakeTool).toMatchObject({
    role: "tool",
    toolName: "oint_swarm.wake",
    collaborationKind: "received",
  });
  const wakePresentation = presentTool(wakeTool!);
  expect(wakePresentation.board).toMatchObject({ mode: "wake" });
  expect(wakePresentation.board?.posts).toHaveLength(1);
  expect(wakePresentation.board?.posts[0]).toMatchObject({ seq: 4, channel: "review", author: "reviewer", mentioned: true, text: "发现一个竞态条件" });
});

test("in-flight oint_delegate suppresses duplicate synthetic delegation before taskId arrives", () => {
  const collaboration: CollaborationState = {
    root: "root",
    agents: [{ id: "child", parent: "root", name: "reviewer", backend: "codex", model: "", member: false, stopped: false, cwd: "C:/repo", status: "running", role: "worker", group: "", lastReadSeq: 0, lastWokenSeq: 0, lastActivityAt: 0 }],
    tasks: [{
      taskId: "task-inflight", parent: "root", childSessionId: "child", requestId: "req-1",
      task: "Inspect streaming lock", status: "running", result: "", turn: "child-turn", createdAt: 200, finishedAt: null,
      notify: false, prompt: "Inspect streaming lock", fingerprint: "", freshContext: false, restart: false,
    }],
    mailbox: [], posts: [], nextSeq: 0, board: [], receipts: [],
  };
  const streamingDispatch = message("native-inflight", "tool", {
    createdAt: 190, toolName: "oint_delegate", toolStatus: "running",
    toolInput: JSON.stringify({ action: "delegate", backend: "codex", task: "Inspect streaming lock" }),
    text: "",
  });
  const rows = conversationRows([message("user", "user", { createdAt: 100 }), streamingDispatch], "turn-1", collaboration, "root");
  expect(rows[1]?.process.map((item) => item.id)).toEqual(["native-inflight"]);
});


