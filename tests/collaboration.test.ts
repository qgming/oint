import { expect, test } from "nsh/test";
import { collaborationCopy, collaborationStatus } from "../src/collaboration/copy";
import { activeDelegation, descendantAgents, descendantNativeAgents, parseCollaborationState, reconcileCollaborationState, type CollaborationAgent } from "../src/collaboration/types";
import { teamGraph } from "../src/inspector/team/graph";
import { nativeMessages, nativeSelection } from "../src/collaboration/native/types";

const empty = { root: "root", agents: [], tasks: [], team: null, mailbox: [], board: [], receipts: [] };

test("collaboration agents are scoped to the selected conversation and its descendants", () => {
  const agent = (id: string, parent: string, member = false): CollaborationAgent => ({
    id, parent, name: id, backend: "codex", model: "", member, stopped: false, cwd: "D:/work", status: "idle",
  });
  const state = { ...empty, agents: [agent("nested", "child"), agent("sibling", "root"), agent("child", "root"), agent("member", "root", true)] };
  expect(descendantAgents(state, "root").map((item) => item.id)).toEqual(["nested", "sibling", "child", "member"]);
  expect(descendantAgents(state, "child").map((item) => item.id)).toEqual(["nested"]);
  expect(descendantAgents(state, "nested")).toEqual([]);
  expect(descendantAgents(null, "root")).toEqual([]);
});

test("deep collaboration chains traverse each parent once and tolerate cycles", () => {
  let parentReads = 0;
  const agents: CollaborationAgent[] = Array.from({ length: 4_000 }, (_, index) => ({
    id: "child-" + index,
    get parent() { parentReads += 1; return index === 0 ? "root" : "child-" + (index - 1); },
    name: "child", backend: "codex", model: "", member: false, stopped: false, cwd: "D:/work", status: "idle",
  })).reverse();
  const state = { ...empty, agents };
  const descendants = descendantAgents(state, "root");
  expect(parentReads).toBe(agents.length);
  expect(descendants.map((agent) => agent.id)).toEqual(agents.map((agent) => agent.id));
  expect(descendantAgents({ ...empty, agents: [{ ...agents[0]!, id: "root", parent: "child" }, { ...agents[0]!, id: "child", parent: "root" }] }, "root").map((agent) => agent.id)).toEqual(["child"]);
});

test("collaboration state validates real workspace and execution metadata", () => {
  const parsed = parseCollaborationState(JSON.stringify({
    ...empty,
    agents: [{ id: "child", parent: "root", name: "reviewer", backend: "codex", model: "gpt", member: false, stopped: false, cwd: "D:/work/.oint/worktrees/abc", status: "idle", workspace: { mode: "worktree", branch: "oint/abc", baseCommit: "deadbeef", gitRoot: "D:/work" } }],
    tasks: [{ taskId: "task", parent: "root", childSessionId: "child", requestId: "request", task: "Inspect changes", status: "waiting", result: "", turn: "turn", createdAt: 1, finishedAt: null, notify: false, prompt: "Inspect changes", fingerprint: "fingerprint", freshContext: true, restart: false }],
  }));
  expect(parsed.agents[0]?.workspace?.branch).toBe("oint/abc");
  expect(parsed.tasks[0]?.freshContext).toBe(true);
  expect(activeDelegation(parsed.tasks[0]!.status)).toBe(true);
  expect(activeDelegation("interrupted")).toBe(false);
});

test("collaboration state rejects malformed workspace identity and timestamps", () => {
  expect(() => parseCollaborationState(JSON.stringify({
    ...empty, agents: [{ id: "child", parent: "root", name: "reviewer", backend: "codex", model: "", member: false, stopped: false, cwd: "D:/work", status: "idle", workspace: { mode: "shared" } }],
  }))).toThrow();
  expect(() => parseCollaborationState(JSON.stringify({
    ...empty, tasks: [{ taskId: "task", parent: "root", childSessionId: "child", requestId: "request", task: "Inspect", status: "queued", result: "", turn: "", createdAt: Number.NaN, notify: false, prompt: "Inspect", fingerprint: "fingerprint", freshContext: false, restart: false }],
  }))).toThrow();
});

test("team graph draws real mail and retains former participants", () => {
  const graph = teamGraph({
    ...empty,
    agents: [{ id: "member", parent: "root", name: "reviewer", backend: "claude", model: "sonnet", member: true, stopped: false, cwd: "D:/work", status: "idle" }],
    mailbox: [{ id: "mail-1", from: "root", to: "member", text: "Review the patch", kind: "task", createdAt: 1, delivered: true, turn: "turn-1", error: "" },
      { id: "mail-2", from: "member", to: "former-member", text: "Finding", kind: "text", createdAt: 2, delivered: false, turn: "", error: "" }],
  });
  expect(graph.nodes.map((node) => node.id)).toEqual(["root", "member", "former-member"]);
  expect(graph.edges.map((edge) => edge.message.id)).toEqual(["mail-1", "mail-2"]);
  expect(graph.edges[0]?.path.startsWith("M " )).toBe(true);
});

test("shared collaboration status copy matches workbench wording", () => {
  const zh = collaborationCopy("zh");
  const en = collaborationCopy("en");
  expect(collaborationStatus("idle", zh)).toBe("就绪");
  expect(collaborationStatus("running", zh)).toBe("执行中");
  expect(collaborationStatus("waiting-approval", zh)).toBe("等待审批");
  expect(collaborationStatus("interrupted", zh)).toBe("已中断");
  expect(collaborationStatus("failed", zh)).toBe("失败");
  expect(collaborationStatus("idle", en)).toBe("Ready");
});

test("native CLI child sessions remain distinct from Oint delegation and expose a read-only transcript", () => {
  const native = {
    id: "native-child", owner: "root", backend: "claude", model: "sonnet", parentId: "", parentToolId: "dispatch",
    name: "reviewer", instruction: "Review the parser", status: "running", startedAt: 100, updatedAt: 200, truncated: false,
    messages: [
      { id: "thought", source: "thought:0", role: "reasoning", createdAt: 110, text: "Read the protocol", toolName: "", toolStatus: "", toolInput: "", version: 1 },
      { id: "read", source: "read-call", role: "tool", createdAt: 120, text: "File output", toolName: "Read", toolStatus: "completed", toolInput: '{"path":"main.rs"}', version: 2 },
      { id: "answer", source: "answer", role: "assistant", createdAt: 130, text: "Parser is sound", toolName: "", toolStatus: "", toolInput: "", version: 1 },
    ],
  };
  const state = parseCollaborationState(JSON.stringify({
    ...empty, agents: [{ id: "oint-child", parent: "root", name: "delegated", backend: "pi", model: "", member: false, stopped: false, cwd: "C:/work", status: "idle" }],
    nativeAgents: [native],
  }));
  expect(descendantAgents(state, "root").map((agent) => agent.id)).toEqual(["oint-child"]);
  expect(descendantNativeAgents(state, "root")).toEqual([native]);
  expect(descendantNativeAgents(state, "other")).toEqual([]);
  expect(nativeMessages(native).map((message) => message.role)).toEqual(["user", "reasoning", "tool", "assistant"]);
  expect(nativeMessages(native)[2]).toMatchObject({ toolName: "Read", toolStatus: "completed", toolInput: '{"path":"main.rs"}' });
  expect(nativeSelection(native)).toBe(JSON.stringify(["native", "root", "claude", "native-child"]));
  expect(() => parseCollaborationState(JSON.stringify({ ...empty, nativeAgents: [{ ...native, messages: [{ id: "bad" }] }] }))).toThrow();
});

test("collaboration reconciliation keeps previous identities for equal fresh snapshots", () => {
  const agent = { id: "child", parent: "root", name: "reviewer", backend: "codex", model: "", member: false, stopped: false, cwd: "D:/work", status: "idle" };
  const previous = { ...empty, nativeAgents: [], team: { id: "team-1", name: "Review", status: "active", minutes: "" }, agents: [agent] };
  const equalSnapshot = {
    ...previous,
    nativeAgents: [] as typeof previous.nativeAgents,
    board: [] as typeof previous.board,
    receipts: [] as typeof previous.receipts,
    agents: [{ ...agent }],
  };
  expect(reconcileCollaborationState(previous, equalSnapshot)).toBe(previous);

  const nextAgent = { ...agent, status: "running" };
  const changed = { ...equalSnapshot, agents: [nextAgent, { ...agent, id: "second" }] };
  const reconciled = reconcileCollaborationState(previous, changed);
  expect(reconciled).not.toBe(previous);
  expect(reconciled.agents[0]).toBe(nextAgent);
  expect(reconciled.nativeAgents).toBe(previous.nativeAgents);
  expect(reconciled.team).toBe(previous.team);
  expect(reconcileCollaborationState<null | typeof previous>(null, null)).toBe(null);
});
