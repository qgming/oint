import { expect, test } from "nsh/test";
import type { CollaborationAgent, CollaborationState } from "../src/collaboration/types";
import type { Message, ModelCatalog } from "../src/workbench";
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

const isolatedModels: ModelCatalog = {
  models: [
    { id: "isolated-model", label: "隔离测试模型", description: "Isolated UI test catalog", aliases: [], reasoningEfforts: ["low", "high"], defaultReasoningEffort: "low" },
    { id: "isolated-explicit-model", label: "显式选择模型", description: "Isolated UI test catalog", aliases: [], reasoningEfforts: ["low", "high"], defaultReasoningEffort: "low" },
  ],
  defaultModel: "isolated-model", defaultReasoningEffort: "low",
};

test("collaboration UI: isolated empty snapshots open Agents and Team without invented participants", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  expect(app.enabled("id:inspector-choose-agents")).toBe(true);
  expect(app.enabled("id:inspector-choose-team")).toBe(true);
  await app.press("id:inspector-choose-agents");
  await app.waitFor("text:当前会话还没有子代理。");
  expect(app.shows("id:agent-messages")).toBe(false);
  expect(app.shows("id:agents-list-refresh")).toBe(true);
  expect(app.shows("id:agents-refresh")).toBe(false);
  expect(app.enabled("id:agents-delegate")).toBe(true);
  await app.press("id:inspector-close-agents");
  expect(app.shows("id:inspector-panel")).toBe(false);
  await app.press("id:toggle-inspector");
  await app.press("id:inspector-choose-team");
  await app.waitFor("text:还没有团队。在对话中让 Agent 创建成员，这个会话会成为 Lead。");
  expect(app.shows("id:team-messages")).toBe(false);
  expect(app.enabled("id:team-empty-create")).toBe(true);
  expect(model.collaborationRequests).toHaveLength(0);
});

test("collaboration UI: isolated delegation submits discovered model effort and worktree to the native action", async () => {
  const { app, model } = await openApp((model) => { model.modelCatalogs.set("pi", isolatedModels); });
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-agents");
  await app.press("id:agents-delegate");
  await app.waitFor("id:delegate-form");
  expect(app.enabled("id:collaboration-spawn-submit")).toBe(false);
  await app.waitUntil(() => app.enabled("id:collaboration-model"));
  await app.press("id:collaboration-model");
  await app.press("text:显式选择模型");
  await app.press("id:collaboration-effort");
  await app.press("text:high");
  await app.press("id:collaboration-workspace");
  await app.press("text:隔离 Git worktree");
  await app.type("id:collaboration-task", "  核对模型配置和权限审批的实现。  ");
  await app.press("id:collaboration-spawn-submit");
  await app.waitUntil(() => model.collaborationRequests.length === 1);
  await app.waitUntil(() => !app.shows("id:delegate-form"));
  expect(model.modelRequests.some((request) => request.projectId === "project-1" && request.backend === "pi")).toBe(true);
  const request = model.collaborationRequests[0];
  expect(request).toMatchObject({ sessionId: "session-2", tool: "oint_delegate", input: { action: "delegate", backend: "pi", model: "isolated-explicit-model", reasoningEffort: "high", task: "核对模型配置和权限审批的实现。", workspace: "worktree" } });
  expect(String(request.input.requestId).startsWith("ui-")).toBe(true);
  expect(request.input.permissionMode).toBeUndefined();
  expect(model.overview.sessions).toHaveLength(1);
});

test("collaboration UI: isolated unavailable CLI cannot dispatch a child", async () => {
  const { app, model } = await openApp((model) => {
    for (const backend of model.catalog.backends) Object.assign(backend, { available: false, executablePath: "", status: "unavailable" });
  });
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-agents");
  await app.press("id:agents-delegate");
  await app.waitFor("text:没有可用的 CLI，请先在设置中检测 Agent CLI。");
  await app.type("id:collaboration-task", "审查当前改动。");
  expect(app.enabled("id:collaboration-spawn-submit")).toBe(false);
  expect(model.collaborationRequests).toHaveLength(0);
  expect(model.modelRequests).toHaveLength(0);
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
  expect(app.shows("id:agent-open-session")).toBe(true);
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

test("collaboration UI: isolated child timeline expands supplied reasoning and completed tool input output", async () => {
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
  expect(app.shows("text:先核对工作区，再检查当前改动。")).toBe(false);
  await app.press("label:思考过程");
  await app.waitFor("text:先核对工作区，再检查当前改动。");
  expect(app.accessibility("label:思考过程")?.expanded).toBe(true);
  await app.press("label:git diff --check");
  await app.waitFor("id:tool-command-isolated-tool");
  await app.waitFor("text:工作区检查通过。");
  expect(app.accessibility("label:git diff --check")?.expanded).toBe(true);
  expect(app.texts()).not.toContain("执行中…");
});
