import type { CollaborationState, TeamLetter } from "../collaboration/types";
import type { Message } from "../workbench";
import { presentTool } from "./timeline/tool-presentation";
import { sameItems, sameRecord } from "../records";

export interface ConversationRow {
  key: string;
  message: ConversationMessage;
  process: Message[];
  timeline: Message[];
  active: boolean;
}

export type ConversationMessage = Message & { collaborationTitle?: string; collaborationKind?: "delegation" | "received" | "message"; collaborationAgentId?: string };

interface TurnRows { id: string; user?: Message; activity: Message[]; last: Message }
type CollaborationTask = CollaborationState["tasks"][number];

function taskTurnId(task: CollaborationTask, messages: Message[]): string {
  const trace = messages.find((message) => {
    if (message.role !== "tool") return false;
    const agent = presentTool(message).agent;
    return !!agent && (agent.taskId === task.taskId || !!task.requestId && agent.requestId === task.requestId || agent.childSessionId === task.childSessionId && (!agent.task || agent.task === task.task));
  });
  if (trace?.turnId) return trace.turnId;
  const ranges = new Map<string, { startedAt: number; finishedAt: number | null }>();
  for (const message of messages) {
    if (!message.turnId) continue;
    const range = ranges.get(message.turnId) ?? { startedAt: message.turnStartedAt ?? message.createdAt, finishedAt: message.turnFinishedAt ?? null };
    range.startedAt = Math.min(range.startedAt, message.turnStartedAt ?? message.createdAt);
    if (message.turnFinishedAt != null) range.finishedAt = Math.max(range.finishedAt ?? message.turnFinishedAt, message.turnFinishedAt);
    ranges.set(message.turnId, range);
  }
  return [...ranges].filter(([, range]) => task.createdAt >= range.startedAt && (range.finishedAt == null || task.createdAt <= range.finishedAt))
    .sort((left, right) => right[1].startedAt - left[1].startedAt)[0]?.[0] ?? "";
}

function isInternalTurn(turnId: string, messages: Message[]): boolean {
  return messages.some((message) => message.turnId === turnId && message.role === "user" && /^\[Oint (?:子代理结果|团队消息|team messages)/.test(message.text));
}

function collaborationMessages(state: CollaborationState | null, sessionId: string, messages: Message[], sequence: number): ConversationMessage[] {
  if (!state) return [];
  const agents = new Map(state.agents.map((agent) => [agent.id, agent]));
  const tasks = state.tasks.filter((task) => task.parent === sessionId);
  const sessionStart = state.tasks.filter((task) => task.parent === sessionId).reduce((oldest, task) => Math.min(oldest, task.createdAt), Number.POSITIVE_INFINITY);
  const firstVisibleAt = messages.reduce((oldest, message) => Math.min(oldest, message.createdAt), sessionStart);
  const visible = (createdAt: number) => !Number.isFinite(firstVisibleAt) || createdAt >= firstVisibleAt;
  const nativeDelegations = messages.filter((message) => message.role === "tool").map((message) => presentTool(message)).filter((tool) => tool.kind === "agent");
  const replies = state.mailbox
    .filter((letter: TeamLetter) => letter.to === sessionId && (letter.delivered || !!letter.error || letter.turn === "dispatching") && (visible(letter.createdAt) || !!letter.error || letter.turn === "dispatching")
      && !(letter.kind === "receipt" && letter.delivered && letter.turn !== "dispatching" && messages.some((message) => message.turnId === letter.turn) && !isInternalTurn(letter.turn, messages)))
    .map((letter) => {
      const input = JSON.stringify({ task: letter.kind === "receipt" ? "子代理任务完成" : "团队消息", childSessionId: letter.from });
      const marker = letter.kind === "receipt" ? "[Oint 子代理结果 / internal completion]" : "[Oint 团队消息 / team messages]";
      const body = letter.text.startsWith(marker) ? letter.text.split("\n").slice(letter.kind === "receipt" ? 3 : 2).join("\n") : letter.text;
      const text = body.slice(0, 24_000);
      const agent = agents.get(letter.from);
      const internal = letter.kind !== "receipt" && letter.delivered && letter.turn !== "dispatching" && messages.some((message) => message.turnId === letter.turn);
      return {
        id: `collaboration-${letter.id}`, sequence: sequence + 1, role: "tool", createdAt: letter.createdAt,
        turnId: internal ? letter.turn : "",
        turnStartedAt: null, turnFinishedAt: null,
        backend: agent?.backend || "", turnStatus: letter.error ? "failed" : letter.delivered ? "completed" : "running",
        toolName: letter.kind === "receipt" ? "oint_delegate.received" : "oint_team",
        toolStatus: letter.error ? "error" : letter.delivered ? "completed" : letter.turn === "dispatching" ? "running" : "queued", toolInput: input,
        toolInputBytes: new TextEncoder().encode(input).length, contentVersion: 0, text,
        textBytes: new TextEncoder().encode(text).length, textTruncated: body.length > text.length,
        collaborationTitle: `消息来自@${agent?.name || letter.from}`,
        collaborationKind: letter.kind === "receipt" ? "received" : "message",
        collaborationAgentId: letter.from,
      } as ConversationMessage;
    });
  const dispatches = tasks.filter((task) => (visible(task.createdAt) || ["queued", "dispatching", "running", "waiting"].includes(task.status) || task.finishedAt != null && visible(task.finishedAt))).filter((task) => !nativeDelegations.some((tool) =>
    tool.agent?.taskId === task.taskId || !!task.requestId && tool.agent?.requestId === task.requestId || tool.agent?.childSessionId === task.childSessionId && (!tool.agent?.task || tool.agent.task === task.task)
  )).map((task) => {
    const agent = agents.get(task.childSessionId);
    const text = task.result || "";
    const input = JSON.stringify({ task: task.task, description: agent?.name || task.childSessionId, childSessionId: task.childSessionId, taskId: task.taskId, requestId: task.requestId });
    return {
      id: `delegation-${task.taskId}`, sequence: sequence + 1, role: "tool", createdAt: task.createdAt,
      turnId: taskTurnId(task, messages), turnStartedAt: null, turnFinishedAt: null,
      backend: agent?.backend || "", turnStatus: "completed",
      toolName: "spawn_agent", toolStatus: task.status, toolInput: input, toolInputBytes: new TextEncoder().encode(input).length,
      contentVersion: 0, text, textBytes: new TextEncoder().encode(text).length, textTruncated: false,
      collaborationTitle: `派遣@${agent?.name || task.childSessionId}`, collaborationKind: "delegation",
      collaborationAgentId: task.childSessionId,
    } as ConversationMessage;
  });
  return [...dispatches, ...replies];
}

export function conversationRows(messages: Message[], activeTurnId?: string | null, collaboration?: CollaborationState | null, sessionId = collaboration?.root ?? "", previous?: ConversationRow[]): ConversationRow[] {
  const turns = new Map<string, TurnRows>();
  const order: ({ kind: "turn"; id: string } | { kind: "message"; message: Message })[] = [];
  const collaborationRows = collaborationMessages(collaboration ?? null, sessionId, messages, messages.at(-1)?.sequence ?? 0);
  const internalTurns = new Set((collaboration?.mailbox ?? []).filter((letter) => letter.to === sessionId && letter.kind !== "receipt" && letter.delivered && letter.turn !== "dispatching" && messages.some((message) => message.turnId === letter.turn)).map((letter) => letter.turn));
  const standaloneReceiptTurns = new Set((collaboration?.mailbox ?? []).filter((letter) => letter.to === sessionId && letter.kind === "receipt" && letter.delivered && letter.turn !== "dispatching" && isInternalTurn(letter.turn, messages)).map((letter) => letter.turn));
  const visibleMessages = messages.filter((message) => !standaloneReceiptTurns.has(message.turnId) && !(message.role === "user" && message.turnId && internalTurns.has(message.turnId)));
  const timeline: ConversationMessage[] = [...visibleMessages, ...collaborationRows]
    .sort((left, right) => left.createdAt - right.createdAt || left.sequence - right.sequence);

  for (const message of timeline) {
    if (!message.turnId) { order.push({ kind: "message", message }); continue; }
    let turn = turns.get(message.turnId);
    if (!turn) {
      turn = { id: message.turnId, activity: [], last: message };
      turns.set(message.turnId, turn);
      order.push({ kind: "turn", id: message.turnId });
    }
    turn.last = message;
    if (message.role === "user") turn.user = message;
    else turn.activity.push(message);
  }

  const rows: ConversationRow[] = [];
  for (const entry of order) {
    if (entry.kind === "message") {
      if (entry.message.role === "tool" && (entry.message as ConversationMessage).collaborationKind) {
        const task = entry.message as ConversationMessage;
        rows.push({ key: task.id, message: { ...task, role: "assistant", text: "", toolStatus: "", turnStatus: "completed", turnStartedAt: null, turnFinishedAt: null }, process: [task], timeline: [task], active: false });
      } else {
        rows.push({ key: entry.message.id, message: entry.message, process: [], timeline: [], active: false });
      }
      continue;
    }
    const turn = turns.get(entry.id);
    if (!turn) continue;
    const active = turn.id === (activeTurnId ?? "");
    if (turn.user) rows.push({ key: turn.user.id, message: turn.user, process: [], timeline: [], active: false });
    let answerIndex = -1;
    for (let index = turn.activity.length - 1; index >= 0; index -= 1) {
      if (["assistant", "error"].includes(turn.activity[index]!.role)) { answerIndex = index; break; }
    }
    const answer = answerIndex >= 0 ? turn.activity[answerIndex] : undefined;
    const process = turn.activity.filter((message, index) => index !== answerIndex);
    if (answer || active || process.length) {
      const source = answer ?? turn.last;
      const message: ConversationMessage = answer ?? { ...source, id: `activity-${turn.id}`, role: "assistant", text: "", textBytes: 0, textTruncated: false };
      rows.push({ key: `response-${turn.id}`, message, process, timeline: process, active });
    }
  }
  if (!previous) return rows;
  const savedRows = new Map(previous.map((row) => [row.key, row]));
  const retained = rows.map((row) => {
    const saved = savedRows.get(row.key);
    return saved && saved.active === row.active && sameRecord(saved.message, row.message)
      && sameItems(saved.process, row.process) && sameItems(saved.timeline, row.timeline) ? saved : row;
  });
  return sameItems(previous, retained) ? previous : retained;
}
