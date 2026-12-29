import { expect, test } from "nsh/test";
import { presentTool } from "../src/conversation/timeline/tool-presentation";
import { agentDetailMessages } from "../src/inspector/agents-surface";
import type { CollaborationState } from "../src/collaboration/types";
import type { Message } from "../src/workbench";
import { createProjectAndSession, openApp } from "./workbench";

function message(toolName: string, input: unknown, output: unknown, backend = "pi"): Message {
  const text = JSON.stringify(output);
  const toolInput = JSON.stringify(input);
  return {
    id: "managed-tool", sequence: 2, role: "tool", createdAt: 110, turnId: "managed-turn",
    turnStartedAt: 100, turnFinishedAt: 140, backend, turnStatus: "completed", toolName,
    toolStatus: "completed", toolInput, toolInputBytes: new TextEncoder().encode(toolInput).length,
    contentVersion: 1, text, textBytes: new TextEncoder().encode(text).length, textTruncated: false,
  };
}

function introduction(prompt: string) {
  return `[Oint 团队 / independent teammate]\n你是团队成员 reviewer，lead 的名称是 lead。你是独立 CLI 会话，可用 oint_delegate 派遣子智能体；用 oint_team 给成员发消息、创建/认领/更新任务。不能创建成员或关闭团队。先看 task_list，再认领未阻塞任务。\n\n${prompt}`;
}

function state(backend = "pi"): CollaborationState {
  return { root: "session-2", agents: [{ id: "managed-child", parent: "session-2", name: "reviewer", backend, model: "", member: true, stopped: false, cwd: "C:/fixture/project", status: "completed", role: "reviewer", group: "qa", lastReadSeq: 0, lastWokenSeq: 0, lastActivityAt: 0 }], tasks: [], swarm: { id: "swarm", name: "Swarm", status: "active", minutes: "", coordinatorMode: true, coordinatorReadSeq: 0, coordinatorWokenSeq: 0 }, posts: [], nextSeq: 0, board: [], receipts: [], mailbox: [
    { id: "initial", from: "session-2", to: "managed-child", text: introduction("实际团队任务提示词"), kind: "task", createdAt: 100, delivered: true, turn: "child-turn", error: "" },
    { id: "followup", from: "session-2", to: "managed-child", text: "中途传递的真实要求", kind: "text", createdAt: 150, delivered: true, turn: "followup-turn", error: "" },
  ] };
}

test("Oint delegate and swarm tool presentations work across every CLI result transport", () => {
  for (const backend of ["codex", "claude", "opencode", "antigravity", "pi"]) {
    const wrap = (value: unknown) => backend === "codex" ? value : backend === "claude"
      ? [{ type: "text", text: JSON.stringify(value) }] : { content: [{ type: "text", text: JSON.stringify(value) }], isError: false };
    const prefix = backend === "claude" ? "mcp__oint__" : backend === "opencode" || backend === "antigravity" ? "oint / " : "";
    const delegated = presentTool(message(prefix + "oint_delegate", { action: "delegate", task: "真实派遣提示词" }, wrap({ taskId: "task", childSessionId: "managed-child", status: "running", result: "" }), backend));
    expect(delegated).toMatchObject({ kind: "agent", outputText: "真实派遣提示词", agent: { action: "dispatch", task: "真实派遣提示词", childSessionId: "managed-child" } });
    const spawned = presentTool(message(prefix + "oint_swarm", { action: "spawn", brief: "真实蜂群简报", name: "reviewer", role: "reviewer" }, wrap({ member: state(backend).agents[0], text: "已创建成员，不是任务正文" }), backend));
    expect(spawned).toMatchObject({ kind: "agent", outputText: "真实蜂群简报", agent: { action: "dispatch", task: "真实蜂群简报", name: "reviewer", childSessionId: "managed-child" } });
    const posted = presentTool(message(prefix + "oint_board_post", { channel: "review", text: "@reviewer 真实追加消息" }, wrap({ seq: 3, channel: "review", mentions: ["managed-child"] }), backend));
    expect(posted).toMatchObject({ kind: "message", title: "#review · @reviewer 真实追加消息", outputText: "@reviewer 真实追加消息" });
    for (const action of ["read", "status", "wait"]) {
      const received = presentTool(message(prefix + "oint_delegate", { action, taskId: "task" }, wrap({ taskId: "task", childSessionId: "managed-child", status: "completed", task: "不应代替回复的任务", result: "真实最后正文" }), backend));
      expect(received).toMatchObject({ kind: "agent", outputText: "真实最后正文", agent: { action: "received", result: "真实最后正文", childSessionId: "managed-child" } });
    }
  }
});

test("native ACP think tasks expose actual prompts and child identity", () => {
  const tool = presentTool(message("think", { agent: "reviewer", prompt: "检查原生任务。" }, { metadata: { sessionID: "native-child" }, content: [{ type: "text", text: "完成检查。" }] }, "opencode"));
  expect(tool).toMatchObject({ kind: "agent", agent: { action: "dispatch", task: "检查原生任务。", name: "reviewer", childSessionId: "native-child" } });
  expect(presentTool(message("think", { prompt: "普通思考工具。" }, {})).kind).toBe("tool");
});

test("Oint team detail normalizes only exact persisted initial wrappers for all CLI backends", () => {
  for (const backend of ["codex", "claude", "opencode", "antigravity", "pi"]) {
    const collaboration = state(backend);
    const base = message("", {}, {}, backend);
    const messages: Message[] = [
      { ...base, id: "initial-user", sequence: 1, role: "user", createdAt: 100, turnId: "child-turn", text: collaboration.mailbox[0]!.text },
      { ...base, id: "answer", sequence: 2, role: "assistant", createdAt: 130, turnId: "child-turn", text: "第一轮回复" },
      { ...base, id: "followup-user", sequence: 3, role: "user", createdAt: 150, turnId: "followup-turn", text: "[Oint 团队消息 / team messages]\n来自 lead\n中途传递的真实要求" },
      { ...base, id: "followup-answer", sequence: 4, role: "assistant", createdAt: 160, turnId: "followup-turn", text: "最后真实回复" },
    ];
    expect(agentDetailMessages(messages, "managed-child", collaboration, true).map((item) => item.text)).toEqual(["实际团队任务提示词", "第一轮回复", "中途传递的真实要求", "最后真实回复"]);
    const normalized = { ...messages[0]!, text: "实际团队任务提示词" };
    expect(agentDetailMessages([normalized, ...messages.slice(1)], "managed-child", collaboration, true).filter((item) => item.text === normalized.text)).toHaveLength(1);
    const synthetic = agentDetailMessages(messages.slice(1), "managed-child", collaboration, true);
    expect(synthetic[0]).toMatchObject({ role: "user", text: "实际团队任务提示词", createdAt: 100 });
    const quoted = "[Oint 团队 / independent teammate]\n你是团队成员 reviewer，这只是用户引用的文字。\n\n不要删除。";
    const quotedState = { ...collaboration, mailbox: [{ ...collaboration.mailbox[0]!, text: quoted }] };
    expect(agentDetailMessages([{ ...messages[0]!, text: quoted }], "managed-child", quotedState, true)[0]!.text).toBe(quoted);
    const regularState = { ...collaboration, mailbox: [{ ...collaboration.mailbox[0]!, kind: "text" }] };
    expect(agentDetailMessages([messages[0]!], "managed-child", regularState, true)[0]!.text).toBe(collaboration.mailbox[0]!.text);
  }
});

test("Pi Oint swarm activity renders task text and opens member detail with incoming user messages", async () => {
  const { app, model, changed } = await openApp((model) => { model.collaborations.set("session-2", state()); });
  await createProjectAndSession(app);
  const tool = message("oint_swarm", { action: "spawn", brief: "实际团队任务提示词", name: "reviewer" }, { member: state().agents[0], text: "不应显示的创建回执" });
  model.messages.set("session-2", [
    { ...tool, id: "request", role: "user", sequence: 1, createdAt: 100, text: "创建团队成员。", toolName: "", toolInput: "" },
    tool,
    { ...tool, id: "answer", role: "assistant", sequence: 3, createdAt: 140, text: "已派遣。", toolName: "", toolInput: "" },
  ]);
  model.messages.set("managed-child", [{ ...tool, id: "child-answer", role: "assistant", sequence: 1, createdAt: 180, turnId: "followup-turn", text: "最后真实回复", toolName: "", toolInput: "" }]);
  await app.press("id:navigation-project-session-session-2");
  await app.waitFor("id:process-managed-turn");
  await app.press("id:process-managed-turn");
  await app.waitFor("id:trace-step-managed-tool");
  await app.press("id:trace-step-managed-tool");
  await app.waitFor("text:实际团队任务提示词");
  expect(app.texts()).not.toContain("不应显示的创建回执");
  await app.press("label:查看执行: reviewer");
  await app.waitFor("id:agent-messages");
  await app.waitFor("text:最后真实回复");
  await app.waitFor("text:实际团队任务提示词");
  await app.waitFor("text:中途传递的真实要求");

  const detail = "子智能体运行失败。";
  model.turns.set("managed-child", { activeTurnId: null, lastStatus: "failed", error: detail });
  model.messages.get("managed-child")!.push({
    ...tool, id: "child-error", role: "error", sequence: 2, createdAt: 200, turnId: "failed-turn",
    turnStartedAt: 190, turnFinishedAt: 200, turnStatus: "failed", text: detail, textBytes: new TextEncoder().encode(detail).length,
  });
  changed("workspace", "managed-child");
  await app.waitFor("id:message-child-error");
  expect(app.texts("id:composer-input-surface").join("")).not.toContain(detail);
});
