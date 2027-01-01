import { expect, test } from "nsh/test";
import { Workbench, type BoardAction } from "oint-workbench";

function boardAction(input: unknown, projectId = "project") {
  return Workbench.projectBoardAction(projectId, input as BoardAction);
}

test("typed board bridge decodes every action before the unchanged runtime initialization guard", async () => {
  for (const input of [
    { action: "get_board" },
    { action: "get_task", taskId: "task" },
    { action: "list_tasks", query: "查找", statusId: "backlog", priority: "high", agent: "pi" },
    { action: "create_task", title: "中文\n\"quoted\"", agent: "", tags: [] },
    { action: "create_task", title: "Omitted", description: undefined, agent: undefined, tags: undefined },
    { action: "create_task", title: "Valid � 🐱", tags: ["�", "🐱"] },
    { action: "update_task", taskId: "task", description: "", agent: null, tags: ["中文"] },
    { action: "move_task", taskId: "task", statusId: "todo", beforeTaskId: null },
    { action: "delete_task", taskId: "task", confirmed: false },
    { action: "add_status", title: "Custom", color: "#123456", autoStart: true },
    { action: "update_status", statusId: "custom", hidden: false, autoStart: false, position: 0 },
    { action: "delete_status", statusId: "custom", moveToStatusId: "backlog", confirmed: true },
    { action: "run_task", taskId: "task" },
    { action: "stop_task", taskId: "task" },
    { action: "complete_task", taskId: "task" },
    { action: "report_progress", taskId: "task", message: "Progress" },
  ] satisfies BoardAction[]) {
    await expect(boardAction(input)).rejects.toThrow("工作台尚未初始化");
  }
});

test("typed board bridge rejects malformed, cross-action and cross-scope fields without coercing", async () => {
  for (const [input, message] of [
    [null, "an object"],
    [[], "an object"],
    [JSON.stringify({ action: "get_board" }), "an object"],
    [{ action: "createTask", title: "Wrong tag" }, "action"],
    [{ action: "get_board", projectId: "other" }, "unknown field `projectId`"],
    [{ action: "create_task", title: "Scoped", sessionId: "other" }, "unknown field `sessionId`"],
    [{ action: "create_task", title: "Fields", taskId: "other" }, "unknown field `taskId`"],
    [{ action: "stop_task", taskId: "task", confirmed: true }, "unknown field `confirmed`"],
    [{ action: "get_task", task_id: "task" }, "unknown field `task_id`"],
    [{ action: "get_board", unknown: undefined }, "unknown field `unknown`"],
    [{ action: "create_task" }, "title"],
    [{ action: "create_task", title: null }, "title"],
    [{ action: "create_task", title: 42 }, "a string"],
    [{ action: "update_task", taskId: true }, "a string"],
    [{ action: "create_task", title: "Tags", tags: ["ok", 42] }, "a string"],
    [{ action: "create_task", title: "Tags", tags: [["nested"]] }, "a string"],
    [{ action: "create_task", title: "Array budget", tags: new Array((1 << 20) + 1) }, "entries"],
    [{ action: "create_task", title: "\uD800" }, "Unicode"],
    [{ action: "create_task", title: "Tags", tags: ["\uDC00"] }, "Unicode"],
    [{ action: "move_task", taskId: "task" }, "statusId"],
    [{ action: "delete_task", taskId: "task", confirmed: "true" }, "a boolean"],
    [{ action: "update_status", statusId: "custom", hidden: 0 }, "a boolean"],
    ...[-1, 1.5, Infinity, NaN, 1e30].map((position) => [
      { action: "update_status", statusId: "custom", position }, "an integer",
    ]),
  ] as [unknown, string][]) {
    await expect(boardAction(input)).rejects.toThrow("看板请求格式无效：");
    await expect(boardAction(input)).rejects.toThrow(message);
  }
});

test("typed board bridge preserves the project ID and aggregate escaped UTF-8 byte limits", async () => {
  const input: BoardAction = { action: "create_task", title: "大小\n\"\\\u0000", description: "" };
  await expect(boardAction(input, "")).rejects.toThrow("项目 ID为空或超过长度限制");
  await expect(boardAction({ action: "unknown" }, "")).rejects.toThrow("项目 ID为空或超过长度限制");
  await expect(boardAction(input, "项".repeat(86))).rejects.toThrow("项目 ID为空或超过长度限制");
  const limit = 10 * 1024 * 1024;
  const overhead = new TextEncoder().encode(JSON.stringify(input)).length;
  input.description = "x".repeat(limit - overhead);
  await expect(boardAction(input)).rejects.toThrow("工作台尚未初始化");
  input.description += "x";
  await expect(boardAction(input)).rejects.toThrow("看板操作为空或超过长度限制");
  input.agent = null;
  input.tags = null;
  input.description = "";
  const nullOverhead = new TextEncoder().encode(JSON.stringify(input)).length;
  input.description = "x".repeat(limit - nullOverhead);
  await expect(boardAction(input)).rejects.toThrow("工作台尚未初始化");
  input.description += "x";
  await expect(boardAction(input)).rejects.toThrow("看板操作为空或超过长度限制");
});

test("messageText and toolInput decode nsh-native envelopes in Rust with native bounds and guards", async () => {
  expect(Workbench.apiVersion()).toBe(11);
  const encode = (parts: unknown) => "nsh-native:" + encodeURIComponent(JSON.stringify(parts));
  const valid = encode(["owner", "claude", "agent", "native-msg"]);
  await expect(Workbench.messageText(valid, 0)).rejects.toThrow("工作台尚未初始化");
  await expect(Workbench.toolInput(valid, 0)).rejects.toThrow("工作台尚未初始化");

  const emptyOwner = encode(["", "claude", "agent", "native-msg"]);
  await expect(Workbench.messageText(emptyOwner, 0)).rejects.toThrow("主会话 ID为空或超过长度限制");
  await expect(Workbench.toolInput(emptyOwner, 0)).rejects.toThrow("主会话 ID为空或超过长度限制");

  for (const id of [
    "nsh-native:",
    "nsh-native:%",
    "nsh-native:%FF",
    "nsh-native:not-json",
    encode({ owner: "o" }),
    encode(["owner", "claude", "agent"]),
    encode(["owner", "claude", "agent", 42]),
  ]) {
    await expect(Workbench.messageText(id, 0)).rejects.toThrow("原生消息标识无效");
    await expect(Workbench.toolInput(id, 0)).rejects.toThrow("原生消息标识无效");
  }
  await expect(Workbench.messageText("x".repeat(257), 0)).rejects.toThrow("消息 ID为空或超过长度限制");
});
