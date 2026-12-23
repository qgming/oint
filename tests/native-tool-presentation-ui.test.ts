import { expect, test } from "nsh/test";
import type { Message } from "../src/workbench";
import type { NativeAgent } from "../src/collaboration/native/types";
import { createProjectAndSession, openApp } from "./workbench";

function nativeAgent(): NativeAgent {
  return {
    id: "native-worker", owner: "session-2", backend: "codex", model: "", parentId: "", parentToolId: "dispatch-event",
    name: "reviewer", instruction: "", status: "completed", startedAt: 100, updatedAt: 300, truncated: false,
    messages: [
      { id: "task-user", source: "native-user-item", role: "user", createdAt: 120, text: "实际派遣任务提示词", toolName: "", toolStatus: "", toolInput: "", version: 1 },
      { id: "completion", source: "completion-event:result", role: "assistant", createdAt: 250, text: "子智能体最后返回的完整正文", toolName: "", toolStatus: "", toolInput: "", version: 1 },
      { id: "later-user", source: "later-call", role: "user", createdAt: 280, text: "未来的新任务", toolName: "", toolStatus: "", toolInput: "", version: 1 },
      { id: "later-answer", source: "later-call:result", role: "assistant", createdAt: 290, text: "未来任务的回复不能用于当前通知", toolName: "", toolStatus: "", toolInput: "", version: 1 },
    ],
  };
}

function message(id: string, sequence: number, role: string, createdAt: number, turnId: string, text: string, toolName = "", toolInput = ""): Message {
  return {
    id, sequence, role, createdAt, turnId, turnStartedAt: createdAt - 1, turnFinishedAt: createdAt + 2, backend: "codex", turnStatus: "completed",
    toolName, toolStatus: role === "tool" ? "completed" : "", toolInput, toolInputBytes: new TextEncoder().encode(toolInput).length, contentVersion: 1,
    text, textBytes: new TextEncoder().encode(text).length, textTruncated: false,
  };
}

test("native agent activity rows show transcript prompts and final replies instead of metadata", async () => {
  const activity = (kind: string, id: string) => JSON.stringify({
    type: "subAgentActivity", kind, agentThreadId: "native-worker", agentPath: "/root/reviewer", id, startedAtMs: 100,
    ...(kind === "completed" ? { completedAtMs: 260 } : {}),
  });
  const { app, model } = await openApp((model) => {
    model.collaborations.set("session-2", {
      root: "session-2", agents: [], tasks: [], swarm: null, posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [], nativeAgents: [nativeAgent()],
    });
  });
  await createProjectAndSession(app);
  model.messages.set("session-2", [
    message("dispatch-user", 1, "user", 100, "dispatch-turn", "请启动子代理"),
    message("dispatch-event", 2, "tool", 101, "dispatch-turn", activity("started", "dispatch-event"), "spawn_agent", activity("started", "dispatch-event")),
    message("dispatch-answer", 3, "assistant", 150, "dispatch-turn", "已派遣"),
    message("receive-user", 4, "user", 200, "receive-turn", "等待子代理完成"),
    message("receive-event", 5, "tool", 201, "receive-turn", activity("completed", "completion-event"), "subagent_result", activity("completed", "completion-event")),
    message("receive-answer", 6, "assistant", 270, "receive-turn", "已收到"),
  ]);
  await app.press("id:navigation-project-session-session-2");
  await app.waitFor("id:process-dispatch-turn");
  await app.press("id:process-dispatch-turn");
  await app.waitFor("id:trace-step-dispatch-event");
  await app.press("id:trace-step-dispatch-event");
  await app.waitFor("text:实际派遣任务提示词");
  expect(app.texts()).not.toContain(activity("started", "dispatch-event"));
  await app.press("id:process-receive-turn");
  await app.waitFor("id:trace-step-receive-event");
  await app.press("id:trace-step-receive-event");
  await app.waitFor("text:子智能体最后返回的完整正文");
  expect(app.texts()).not.toContain(activity("completed", "completion-event"));
  expect(app.texts()).not.toContain("未来的新任务");
  expect(app.texts()).not.toContain("未来任务的回复不能用于当前通知");
  expect(model.nativeTranscriptRequests.length).toBeGreaterThan(0);
  expect(model.nativeTranscriptRequests.every((request) => request.owner === "session-2" && request.backend === "codex" && request.agent === "native-worker")).toBe(true);
});

test("native dispatch scans older pages and inspects the correct owner and backend", async () => {
  const agent = nativeAgent();
  agent.name = "正确代理";
  agent.instruction = "后续任务不能替代初始提示词";
  agent.messages = [
    { ...agent.messages![0]!, source: "paged-dispatch-call", text: "分页中保存的原始任务" },
    ...Array.from({ length: 82 }, (_, index) => ({ ...agent.messages![1]!, id: "history-" + index, source: "history-" + index, createdAt: 130 + index, text: "已保存历史记录 " + index })),
    { ...agent.messages![2]!, createdAt: 400, text: "后续任务不能替代初始提示词" },
    { ...agent.messages![3]!, createdAt: 410, text: "正确代理的最新正文" },
  ];
  const wrongOwner = { ...nativeAgent(), owner: "other-session", name: "其他会话代理" };
  const wrongBackend = { ...nativeAgent(), backend: "claude", name: "其他后端代理" };
  const { app, model } = await openApp((model) => {
    model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], swarm: null, posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [], nativeAgents: [wrongOwner, wrongBackend, agent] });
  });
  await createProjectAndSession(app);
  const activity = JSON.stringify({ type: "subAgentActivity", kind: "started", id: "paged-dispatch-call", agentThreadId: agent.id, agentPath: "/root/reviewer" });
  model.messages.set("session-2", [
    message("paged-user", 1, "user", 100, "paged-turn", "核对分页任务"),
    message("paged-tool", 2, "tool", 101, "paged-turn", activity, "spawn_agent", "{}"),
    message("paged-answer", 3, "assistant", 110, "paged-turn", "已启动分页核对"),
  ]);
  await app.press("id:navigation-project-session-session-2");
  await app.waitFor("id:process-paged-turn");
  await app.press("id:process-paged-turn");
  await app.waitFor("id:trace-step-paged-tool");
  await app.press("id:trace-step-paged-tool");
  await app.waitFor("text:分页中保存的原始任务");
  expect(app.texts()).not.toContain("后续任务不能替代初始提示词");
  expect(model.nativeTranscriptRequests.some((request) => request.before != null)).toBe(true);
  expect(model.nativeTranscriptRequests.every((request) => request.owner === "session-2" && request.backend === "codex")).toBe(true);
  await app.press("label:查看执行: 正确代理");
  await app.waitFor("id:native-agent-transcript");
  await app.waitFor("text:已保存历史记录 81");
  await app.waitFor("id:native-agent-older-messages");
  await app.press("id:native-agent-older-messages");
  await app.waitFor("text:正确代理的最新正文");
  expect(app.shows("id:native-agent-detail-tab")).toBe(true);
});

test("native received rows prefer an explicit final result over a persisted notification", async () => {
  const agent = nativeAgent();
  agent.messages = [agent.messages![0]!, { ...agent.messages![1]!, text: "不应替代完整结果的已保存通知" }];
  const { app, model } = await openApp((model) => {
    model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], swarm: null, posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [], nativeAgents: [agent] });
  });
  await createProjectAndSession(app);
  const activity = JSON.stringify({ type: "subAgentActivity", kind: "completed", id: "completion-event", agentThreadId: agent.id, completedAtMs: 260, result: "明确返回的真实完整正文", summary: "简短摘要不能替代正文" });
  model.messages.set("session-2", [
    message("result-user", 1, "user", 200, "result-turn", "显示完整结果"),
    message("result-tool", 2, "tool", 201, "result-turn", activity, "subagent_result", activity),
    message("result-answer", 3, "assistant", 270, "result-turn", "结果已返回"),
  ]);
  await app.press("id:navigation-project-session-session-2");
  await app.waitFor("id:process-result-turn");
  await app.press("id:process-result-turn");
  await app.waitFor("id:trace-step-result-tool");
  await app.press("id:trace-step-result-tool");
  await app.waitFor("text:明确返回的真实完整正文");
  expect(app.texts()).not.toContain("不应替代完整结果的已保存通知");
  expect(app.texts()).not.toContain("简短摘要不能替代正文");
  expect(app.texts()).not.toContain(activity);
  expect(model.nativeTranscriptRequests).toHaveLength(0);
});

test("native received rows read the complete Unicode result across pages and chunks", async () => {
  const body = "字".repeat(25_000) + "\n\n真实返回正文末尾";
  const agent = nativeAgent();
  agent.messages = [
    agent.messages![0]!,
    { ...agent.messages![1]!, source: "paged-completion-call:result", text: body },
    ...Array.from({ length: 82 }, (_, index) => ({ ...agent.messages![3]!, id: "future-" + index, source: "future-" + index, createdAt: 300 + index, text: "不能显示的后续回复 " + index })),
  ];
  const { app, model } = await openApp((model) => {
    model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], swarm: null, posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [], nativeAgents: [agent] });
  });
  await createProjectAndSession(app);
  const activity = JSON.stringify({ type: "subAgentActivity", kind: "completed", id: "paged-completion-call", agentThreadId: agent.id, completedAtMs: 260 });
  model.messages.set("session-2", [
    message("long-user", 1, "user", 200, "long-turn", "读取最终结果"),
    message("long-tool", 2, "tool", 201, "long-turn", activity, "subagent_result", "{}"),
    message("long-answer", 3, "assistant", 270, "long-turn", "结果已保存"),
  ]);
  await app.press("id:navigation-project-session-session-2");
  await app.waitFor("id:process-long-turn");
  await app.press("id:process-long-turn");
  await app.waitFor("id:trace-step-long-tool");
  await app.press("id:trace-step-long-tool");
  await app.waitFor("text:真实返回正文末尾");
  expect(app.texts().some((text) => text.includes("不能显示的后续回复"))).toBe(false);
  expect(app.texts()).not.toContain(activity);
  expect(model.nativeTranscriptRequests.some((request) => request.before != null)).toBe(true);
  expect(model.nativeTranscriptReads.some((request) => request.message === "completion" && request.offset > 16_380 && !request.toolInput)).toBe(true);
});

test("Codex send_input rows show the transmitted prompt instead of an earlier agent reply", async () => {
  const input = { type: "collabAgentToolCall", tool: "send_input", receiverThreadIds: ["native-worker"], prompt: "中途发送的实际提示词" };
  const output = { ...input, agentsStates: { "native-worker": { status: "running", message: "之前的子代理回复不能替代发送正文" } } };
  const { app, model } = await openApp((model) => {
    model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], swarm: null, posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [], nativeAgents: [nativeAgent()] });
  });
  await createProjectAndSession(app);
  model.messages.set("session-2", [
    message("sent-user", 1, "user", 200, "sent-turn", "继续向子代理传递任务"),
    message("sent-tool", 2, "tool", 201, "sent-turn", JSON.stringify(output), "send_input", JSON.stringify(input)),
    message("sent-answer", 3, "assistant", 220, "sent-turn", "已发送补充任务"),
  ]);
  await app.press("id:navigation-project-session-session-2");
  await app.waitFor("id:process-sent-turn");
  await app.press("id:process-sent-turn");
  await app.waitFor("id:trace-step-sent-tool");
  expect(app.accessibility("id:trace-step-sent-tool")?.label).toBe("发送给@reviewer");
  await app.press("id:trace-step-sent-tool");
  await app.waitFor("text:中途发送的实际提示词");
  expect(app.texts()).not.toContain("之前的子代理回复不能替代发送正文");
  expect(app.texts()).not.toContain("尚未收到子智能体消息正文。");
  expect(app.texts()).not.toContain("尚未读取到发送的消息正文。");
  expect(app.texts()).not.toContain(JSON.stringify(output));
  expect(model.nativeTranscriptRequests).toHaveLength(0);
});

test("Codex interacted rows retrieve the sent prompt for the exact event", async () => {
  const agent = nativeAgent();
  agent.messages = [
    agent.messages![0]!,
    { ...agent.messages![0]!, id: "interacted-user", source: "interacted-call", createdAt: 210, text: "原生记录中保存的中途发送提示词" },
    ...agent.messages!.slice(1),
  ];
  const { app, model } = await openApp((model) => {
    model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], swarm: null, posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [], nativeAgents: [agent] });
  });
  await createProjectAndSession(app);
  const activity = JSON.stringify({ type: "subAgentActivity", kind: "interacted", id: "interacted-call", agentThreadId: agent.id, agentPath: "/root/reviewer" });
  model.messages.set("session-2", [
    message("interacted-main-user", 1, "user", 200, "interacted-turn", "检查中途任务的原生记录"),
    message("interacted-tool", 2, "tool", 201, "interacted-turn", activity, "send_input", "{}"),
    message("interacted-answer", 3, "assistant", 220, "interacted-turn", "已传递新要求"),
  ]);
  await app.press("id:navigation-project-session-session-2");
  await app.waitFor("id:process-interacted-turn");
  await app.press("id:process-interacted-turn");
  await app.waitFor("id:trace-step-interacted-tool");
  expect(app.accessibility("id:trace-step-interacted-tool")?.label).toBe("发送给@reviewer");
  await app.press("id:trace-step-interacted-tool");
  await app.waitFor("text:原生记录中保存的中途发送提示词");
  expect(app.texts()).not.toContain("实际派遣任务提示词");
  expect(app.texts()).not.toContain("子智能体最后返回的完整正文");
  expect(app.texts()).not.toContain("未来的新任务");
  expect(app.texts()).not.toContain("尚未收到子智能体消息正文。");
  expect(app.texts()).not.toContain("尚未读取到发送的消息正文。");
  expect(model.nativeTranscriptRequests.length).toBeGreaterThan(0);
  expect(model.nativeTranscriptRequests.every((request) => request.owner === "session-2" && request.backend === "codex" && request.agent === agent.id)).toBe(true);
});
