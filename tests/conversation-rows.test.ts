import { expect, test } from "nsh/test";
import type { Message } from "../src/workbench";
import { conversationRows } from "../src/conversation/conversation-rows";

function message(id: string, role: string, overrides: Partial<Message> = {}): Message {
  return {
    id, sequence: 0, role, createdAt: 0, turnId: "turn-1", turnStartedAt: 100, turnFinishedAt: 500,
    backend: "fixture", turnStatus: "completed", toolName: "", toolStatus: "", toolInput: "",
    toolInputBytes: 0, contentVersion: 0, text: id, textBytes: id.length, textTruncated: false, ...overrides,
  };
}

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
    agents: [{ id: "child", parent: "root", name: "reviewer", backend: "codex", model: "", member: false, stopped: false, cwd: "C:/repo", status: "idle" }],
    tasks: [], team: null, board: [], receipts: [],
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
    root: "root", agents: [{ id: "child", parent: "root", name: "reviewer", backend: "codex", model: "", member: false, stopped: false, cwd: "C:/repo", status: "idle" }],
    tasks: [], team: null, board: [], receipts: [],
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
    agents: [{ id: "child", parent: "root", name: "reviewer", backend: "codex", model: "", member: false, stopped: false, cwd: "C:/repo", status: "running" }],
    tasks: [{ taskId: "task-1", parent: "root", childSessionId: "child", requestId: "request-1", task: "Inspect changes", status: "running", result: "", turn: "child-turn", createdAt: 600, finishedAt: null, notify: false, prompt: "Inspect changes", fingerprint: "", freshContext: false, restart: false }],
    mailbox: [], team: null, board: [], receipts: [],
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
    agents: [{ id: "child", parent: "root", name: "reviewer", backend: "codex", model: "", member: false, stopped: false, cwd: "C:/repo", status: "running" }],
    tasks: [{ taskId: "task-1", parent: "root", childSessionId: "child", requestId: "request-1", task: "Inspect changes", status: "running", result: "", turn: "child-turn", createdAt: 200, finishedAt: null, notify: false, prompt: "Inspect changes", fingerprint: "", freshContext: false, restart: false }],
    mailbox: [], team: null, board: [], receipts: [],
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

test("keeps delegation in its parent turn and displays delivered receipt as an independent tool", () => {
  const collaboration = {
    root: "root",
    agents: [{ id: "child", parent: "root", name: "reviewer", backend: "codex", model: "", member: false, stopped: false, cwd: "C:/repo", status: "completed" }],
    tasks: [{ taskId: "task-1", parent: "root", childSessionId: "child", requestId: "request-1", task: "Inspect changes", status: "completed", result: "Found one issue.", turn: "child-turn", createdAt: 300, finishedAt: 800, notify: false, prompt: "Inspect changes", fingerprint: "", freshContext: false, restart: false }],
    mailbox: [{ id: "receipt-1", from: "child", to: "root", text: "[Oint 子代理结果 / internal completion]\n这不是用户消息。\n任务 task-1 · completed\nInspect changes\nFound one issue.", kind: "receipt", createdAt: 610, delivered: true, turn: "receipt-turn", error: "" }],
    team: null, board: [], receipts: [],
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
