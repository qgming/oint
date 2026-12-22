import type { CollaborationAgentView, CollaborationBoardPostView, CollaborationCardView, CollaborationDelegationView, CollaborationLetterView, CollaborationReceiptView, CollaborationStateView, CollaborationSwarmView } from "oint-workbench";
import { isNativeAgent, type NativeAgent } from "./native/types";
import { t } from "../i18n";

export type CollaborationAgent = CollaborationAgentView;
export type Delegation = CollaborationDelegationView;
export type CollaborationSwarm = CollaborationSwarmView;
export type BoardPost = CollaborationBoardPostView;
export type TeamLetter = CollaborationLetterView;
export type TeamCard = CollaborationCardView;
export type ActionReceipt = CollaborationReceiptView;

export interface CollaborationState extends Omit<CollaborationStateView, "nativeAgents"> {
  nativeAgents?: NativeAgent[];
}

export type CollaborationTool = "oint_delegate" | "oint_swarm" | "oint_board_post" | "oint_board_read";
export type CollaborationInput = Record<string, unknown>;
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
    || value.swarm != null && !fields(value.swarm, ["id", "name", "status", "minutes"], ["coordinatorMode"], ["coordinatorReadSeq", "coordinatorWokenSeq"])
    || !Array.isArray(value.posts) || !value.posts.every((post) => fields(post, ["id", "author", "authorName", "channel", "kind", "text"], [], ["seq", "createdAt"])
      && Array.isArray(post.mentions) && post.mentions.every((item: unknown) => typeof item === "string")
      && Array.isArray(post.mentionNames) && post.mentionNames.every((item: unknown) => typeof item === "string")
      && Array.isArray(post.fyi) && post.fyi.every((item: unknown) => typeof item === "string"))
    || typeof value.nextSeq !== "number" || !Number.isFinite(value.nextSeq)
    || !Array.isArray(value.mailbox) || !value.mailbox.every((letter) => fields(letter, ["id", "from", "to", "text", "kind", "turn", "error"], ["delivered"], ["createdAt"]))
    || !Array.isArray(value.board) || !value.board.every((card) => fields(card, ["id", "subject", "description", "owner", "status", "result"]) && Array.isArray(card.blockedBy) && card.blockedBy.every((id: unknown) => typeof id === "string"))
    || !Array.isArray(value.receipts) || !value.receipts.every((receipt) => fields(receipt, ["caller", "request", "fingerprint", "result"]))) {
    throw new Error(t("conversation.collaboration.stateInvalid"));
  }
  return value as unknown as CollaborationState;
}

export function parseCollaborationResult(raw: string): CollaborationResult {
  const value: unknown = JSON.parse(raw);
  if (!record(value)) throw new Error(t("conversation.collaboration.operationInvalid"));
  return value;
}

type CollaborationStateLike = CollaborationState | CollaborationStateView;

function sameValue(first: unknown, second: unknown): boolean {
  if (Object.is(first, second)) return true;
  if (!first || !second || typeof first !== "object" || typeof second !== "object") return false;
  if (Array.isArray(first) || Array.isArray(second)) {
    if (!Array.isArray(first) || !Array.isArray(second) || first.length !== second.length) return false;
    for (let index = 0; index < first.length; index += 1) if (!sameValue(first[index], second[index])) return false;
    return true;
  }
  const left = first as Record<string, unknown>;
  const right = second as Record<string, unknown>;
  let leftFields = 0;
  for (const field in left) {
    if (!Object.prototype.hasOwnProperty.call(left, field)) continue;
    leftFields += 1;
    if (!Object.prototype.hasOwnProperty.call(right, field) || !sameValue(left[field], right[field])) return false;
  }
  let rightFields = 0;
  for (const field in right) if (Object.prototype.hasOwnProperty.call(right, field)) rightFields += 1;
  return leftFields === rightFields;
}

function sameStrings(previous: readonly string[], incoming: readonly string[]): boolean {
  if (previous === incoming) return true;
  if (previous.length !== incoming.length) return false;
  for (let index = 0; index < previous.length; index += 1) if (previous[index] !== incoming[index]) return false;
  return true;
}

function sameWorkspace(previous: CollaborationAgent["workspace"], incoming: CollaborationAgent["workspace"]): boolean {
  if (previous === incoming) return true;
  if (!previous || !incoming) return !previous && !incoming;
  return previous.mode === incoming.mode && previous.branch === incoming.branch
    && previous.baseCommit === incoming.baseCommit && previous.gitRoot === incoming.gitRoot;
}

// Fresh bridge snapshots are structurally identical; field-by-field comparison
// avoids the generic recursive walk for the hot collaboration rows.
function sameAgent(previous: CollaborationAgent, incoming: CollaborationAgent): boolean {
  return previous === incoming || previous.id === incoming.id && previous.parent === incoming.parent
    && previous.name === incoming.name && previous.backend === incoming.backend
    && previous.model === incoming.model && previous.member === incoming.member
    && previous.stopped === incoming.stopped && previous.cwd === incoming.cwd
    && previous.status === incoming.status && previous.role === incoming.role
    && previous.group === incoming.group && previous.lastReadSeq === incoming.lastReadSeq
    && previous.lastWokenSeq === incoming.lastWokenSeq && previous.lastActivityAt === incoming.lastActivityAt
    && sameWorkspace(previous.workspace, incoming.workspace);
}

function sameNativeAgent(previous: NativeAgent, incoming: NativeAgent): boolean {
  return previous === incoming || previous.id === incoming.id && previous.owner === incoming.owner
    && previous.backend === incoming.backend && previous.model === incoming.model
    && previous.parentId === incoming.parentId && previous.parentToolId === incoming.parentToolId
    && previous.name === incoming.name && previous.instruction === incoming.instruction
    && previous.status === incoming.status && previous.startedAt === incoming.startedAt
    && previous.updatedAt === incoming.updatedAt && previous.truncated === incoming.truncated
    && (previous.messages === incoming.messages
      || !!previous.messages && !!incoming.messages && sameValue(previous.messages, incoming.messages));
}

function sameTask(previous: Delegation, incoming: Delegation): boolean {
  return previous === incoming || previous.taskId === incoming.taskId && previous.parent === incoming.parent
    && previous.childSessionId === incoming.childSessionId && previous.requestId === incoming.requestId
    && previous.task === incoming.task && previous.status === incoming.status
    && previous.result === incoming.result && previous.turn === incoming.turn
    && previous.createdAt === incoming.createdAt && (previous.finishedAt ?? null) === (incoming.finishedAt ?? null)
    && previous.notify === incoming.notify && previous.prompt === incoming.prompt
    && previous.fingerprint === incoming.fingerprint && previous.freshContext === incoming.freshContext
    && previous.restart === incoming.restart;
}

function sameLetter(previous: TeamLetter, incoming: TeamLetter): boolean {
  return previous === incoming || previous.id === incoming.id && previous.from === incoming.from
    && previous.to === incoming.to && previous.text === incoming.text
    && previous.kind === incoming.kind && previous.createdAt === incoming.createdAt
    && previous.delivered === incoming.delivered && previous.turn === incoming.turn
    && previous.error === incoming.error;
}

function sameCard(previous: TeamCard, incoming: TeamCard): boolean {
  return previous === incoming || previous.id === incoming.id && previous.subject === incoming.subject
    && previous.description === incoming.description && previous.owner === incoming.owner
    && previous.status === incoming.status && previous.result === incoming.result
    && sameStrings(previous.blockedBy, incoming.blockedBy);
}

function sameReceipt(previous: ActionReceipt, incoming: ActionReceipt): boolean {
  return previous === incoming || previous.caller === incoming.caller && previous.request === incoming.request
    && previous.fingerprint === incoming.fingerprint && previous.result === incoming.result;
}

function sameSwarm(previous: CollaborationState["swarm"], incoming: CollaborationState["swarm"]): boolean {
  if (previous === incoming) return true;
  if (!previous || !incoming) return !previous && !incoming;
  return previous.id === incoming.id && previous.name === incoming.name
    && previous.status === incoming.status && previous.minutes === incoming.minutes
    && previous.coordinatorMode === incoming.coordinatorMode
    && previous.coordinatorReadSeq === incoming.coordinatorReadSeq
    && previous.coordinatorWokenSeq === incoming.coordinatorWokenSeq;
}

function samePost(previous: BoardPost, incoming: BoardPost): boolean {
  return previous === incoming || previous.seq === incoming.seq && previous.id === incoming.id
    && previous.author === incoming.author && previous.authorName === incoming.authorName
    && previous.channel === incoming.channel && previous.kind === incoming.kind
    && previous.text === incoming.text && previous.createdAt === incoming.createdAt
    && sameStrings(previous.mentions, incoming.mentions)
    && sameStrings(previous.mentionNames, incoming.mentionNames)
    && sameStrings(previous.fyi, incoming.fyi);
}

function reuseStateRows<Row extends object>(
  previous: readonly Row[] | undefined,
  incoming: readonly Row[] | undefined,
  key: (row: Row) => string,
  same: (saved: Row, row: Row) => boolean,
): readonly Row[] | undefined {
  if (previous === incoming) return previous;
  if (!previous || !incoming || previous.length === 0 || incoming.length === 0) {
    return previous && incoming && previous.length === 0 && incoming.length === 0 ? previous : incoming;
  }
  const length = previous.length;
  let index: Map<string, Row> | undefined;
  const rows: Row[] = new Array(incoming.length);
  let changed = length !== incoming.length;
  for (let position = 0; position < incoming.length; position += 1) {
    const row = incoming[position]!;
    let saved = position < length ? previous[position]! : undefined;
    if (!saved || key(saved) !== key(row)) {
      if (!index) {
        index = new Map<string, Row>();
        for (const item of previous) index.set(key(item), item);
      }
      saved = index.get(key(row));
    }
    const retained = saved && (saved === row || same(saved, row)) ? saved : row;
    rows[position] = retained;
    if (!changed && retained !== previous[position]) changed = true;
  }
  return changed ? rows : previous;
}

/**
 * Keeps the previous state object (and unchanged rows) when a fresh bridge snapshot has the same content.
 * Conversation rows, list sources and surface components key their incremental paths on this identity.
 */
export function reconcileCollaborationState<State extends CollaborationStateLike | null | undefined>(previous: State, incoming: State): State {
  if (Object.is(previous, incoming)) return previous;
  if (!previous || !incoming) return incoming;
  const agents = reuseStateRows(previous.agents, incoming.agents, (agent) => agent.id, sameAgent);
  const nativeAgents = reuseStateRows(
    previous.nativeAgents as readonly NativeAgent[] | undefined,
    incoming.nativeAgents as readonly NativeAgent[] | undefined,
    (agent) => agent.id,
    sameNativeAgent,
  );
  const tasks = reuseStateRows(previous.tasks, incoming.tasks, (task) => task.taskId, sameTask);
  const posts = reuseStateRows(previous.posts, incoming.posts, (post) => post.id, samePost);
  const mailbox = reuseStateRows(previous.mailbox, incoming.mailbox, (letter) => letter.id, sameLetter);
  const board = reuseStateRows(previous.board, incoming.board, (card) => card.id, sameCard);
  const receipts = reuseStateRows(previous.receipts, incoming.receipts, (receipt) => receipt.caller + "\u0000" + receipt.request, sameReceipt);
  const swarm = sameSwarm(previous.swarm, incoming.swarm) ? previous.swarm : incoming.swarm;
  if (previous.root === incoming.root && previous.nextSeq === incoming.nextSeq
    && agents === previous.agents && nativeAgents === previous.nativeAgents
    && tasks === previous.tasks && posts === previous.posts && mailbox === previous.mailbox && board === previous.board
    && receipts === previous.receipts && swarm === previous.swarm) return previous;
  const next = { ...incoming } as Record<string, unknown>;
  if (agents !== incoming.agents) next.agents = agents;
  if (nativeAgents !== incoming.nativeAgents) next.nativeAgents = nativeAgents;
  if (tasks !== incoming.tasks) next.tasks = tasks;
  if (posts !== incoming.posts) next.posts = posts;
  if (mailbox !== incoming.mailbox) next.mailbox = mailbox;
  if (board !== incoming.board) next.board = board;
  if (receipts !== incoming.receipts) next.receipts = receipts;
  if (swarm !== incoming.swarm) next.swarm = swarm;
  return next as State;
}

export function participantName(state: CollaborationState, id: string): string {
  if (id === state.root || id === "coordinator" || id === "lead") return "coordinator";
  if (id === "user") return "user";
  if (id === "system") return "system";
  return state.agents.find((agent) => agent.id === id)?.name ?? id;
}

export function activeDelegation(status: string): boolean {
  return ["queued", "dispatching", "running", "waiting"].includes(status);
}

export function descendantOwners(state: CollaborationState | null | undefined, sessionId: string): Set<string> {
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
