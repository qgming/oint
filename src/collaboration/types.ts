import { isNativeAgent, type NativeAgent } from "./native/types";

export interface CollaborationAgent {
  id: string;
  parent: string;
  name: string;
  backend: string;
  model: string;
  member: boolean;
  stopped: boolean;
  cwd: string;
  workspace?: { mode: "worktree"; branch: string; baseCommit: string; gitRoot: string } | null;
  status: string;
}

export interface Delegation {
  taskId: string;
  parent: string;
  childSessionId: string;
  requestId: string;
  task: string;
  status: string;
  result: string;
  turn: string;
  createdAt: number;
  finishedAt?: number | null;
  notify: boolean;
  prompt: string;
  fingerprint: string;
  freshContext: boolean;
  restart: boolean;
}

export interface CollaborationTeam {
  id: string;
  name: string;
  status: string;
  minutes: string;
}

export interface TeamLetter {
  id: string;
  from: string;
  to: string;
  text: string;
  kind: string;
  createdAt: number;
  delivered: boolean;
  turn: string;
  error: string;
}

export interface TeamCard {
  id: string;
  subject: string;
  description: string;
  owner: string;
  status: string;
  result: string;
  blockedBy: string[];
}

export interface ActionReceipt {
  caller: string;
  request: string;
  fingerprint: string;
  result: string;
}

export interface CollaborationState {
  root: string;
  agents: CollaborationAgent[];
  nativeAgents?: NativeAgent[];
  tasks: Delegation[];
  team?: CollaborationTeam | null;
  mailbox: TeamLetter[];
  board: TeamCard[];
  receipts: ActionReceipt[];
}

export type CollaborationTool = "oint_delegate" | "oint_team";
export type CollaborationInput = { action: string } & Record<string, unknown>;
export type CollaborationResult = Record<string, unknown>;
export type CollaborationLanguage = "zh" | "en";

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fields(value: unknown, strings: string[], booleans: string[] = [], numbers: string[] = []): boolean {
  return record(value) && strings.every((key) => typeof value[key] === "string")
    && booleans.every((key) => typeof value[key] === "boolean")
    && numbers.every((key) => typeof value[key] === "number" && Number.isFinite(value[key]));
}

export function parseCollaborationState(raw: string): CollaborationState {
  const value: unknown = JSON.parse(raw);
  if (!record(value) || typeof value.root !== "string" || !value.root
    || value.nativeAgents != null && (!Array.isArray(value.nativeAgents) || !value.nativeAgents.every(isNativeAgent))
    || !Array.isArray(value.agents) || !value.agents.every((agent) => fields(agent, ["id", "parent", "name", "backend", "model", "cwd", "status"], ["member", "stopped"])
      && (agent.workspace == null || fields(agent.workspace, ["mode", "branch", "baseCommit", "gitRoot"]) && agent.workspace.mode === "worktree"
        && !!agent.workspace.branch && !!agent.workspace.baseCommit && !!agent.workspace.gitRoot))
    || !Array.isArray(value.tasks) || !value.tasks.every((task) => fields(task, ["taskId", "parent", "childSessionId", "requestId", "task", "status", "result", "turn", "prompt", "fingerprint"], ["notify", "freshContext", "restart"], ["createdAt"]) && (task.finishedAt == null || typeof task.finishedAt === "number" && Number.isFinite(task.finishedAt)))
    || value.team != null && !fields(value.team, ["id", "name", "status", "minutes"])
    || !Array.isArray(value.mailbox) || !value.mailbox.every((letter) => fields(letter, ["id", "from", "to", "text", "kind", "turn", "error"], ["delivered"], ["createdAt"]))
    || !Array.isArray(value.board) || !value.board.every((card) => fields(card, ["id", "subject", "description", "owner", "status", "result"]) && Array.isArray(card.blockedBy) && card.blockedBy.every((id: unknown) => typeof id === "string"))
    || !Array.isArray(value.receipts) || !value.receipts.every((receipt) => fields(receipt, ["caller", "request", "fingerprint", "result"]))) {
    throw new Error("协作状态格式无效，请重新加载。");
  }
  return value as unknown as CollaborationState;
}

export function parseCollaborationResult(raw: string): CollaborationResult {
  const value: unknown = JSON.parse(raw);
  if (!record(value)) throw new Error("协作操作返回了无效结果。");
  return value;
}

export function participantName(state: CollaborationState, id: string): string {
  if (id === state.root || id === "lead") return "lead";
  if (id === "user") return "user";
  return state.agents.find((agent) => agent.id === id)?.name ?? id;
}

export function activeDelegation(status: string): boolean {
  return ["queued", "dispatching", "running", "waiting"].includes(status);
}

function descendantOwners(state: CollaborationState | null | undefined, sessionId: string): Set<string> {
  const children = new Map<string, string[]>();
  for (const agent of state?.agents ?? []) {
    const parent = agent.parent;
    const siblings = children.get(parent);
    if (siblings) siblings.push(agent.id);
    else children.set(parent, [agent.id]);
  }
  const owners = new Set([sessionId]);
  for (const owner of owners) for (const child of children.get(owner) ?? []) owners.add(child);
  return owners;
}

export function descendantAgents(state: CollaborationState | null | undefined, sessionId: string): CollaborationAgent[] {
  if (!state) return [];
  const owners = descendantOwners(state, sessionId);
  return state.agents.filter((agent) => agent.id !== sessionId && owners.has(agent.id));
}
export function descendantNativeAgents(state: CollaborationState | null | undefined, sessionId: string): NativeAgent[] {
  const owners = descendantOwners(state, sessionId);
  return (state?.nativeAgents ?? []).filter((agent) => owners.has(agent.owner));
}
