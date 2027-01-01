import type { CollaborationState, TeamLetter } from "../collaboration/types";
import type { Message, SessionPage } from "../workbench";
import { presentTool } from "./timeline/tool-presentation";
import { reuseRows, sameItems, sameRecord } from "../records";
import { utf8Bytes } from "../utf8";
import { messageChangeSpan } from "./message-window";
import { locale, t } from "../i18n";

export interface ConversationRow { key: string; message: ConversationMessage; process: Message[]; timeline: Message[]; active: boolean }

export type ConversationMessage = Message & { collaborationTitle?: string; collaborationKind?: "delegation" | "received" | "message"; collaborationAgentId?: string };

export function displayedSessionError(page: Pick<SessionPage, "error" | "items">, rows: readonly ConversationRow[]): string {
  const error = page.error?.trim();
  if (!error) return "";
  // A late tool message can belong to an earlier turn. Match only the latest turn's visible response.
  let latest: Message | undefined;
  for (const message of page.items) if (!latest || (message.turnStartedAt ?? message.createdAt) >= (latest.turnStartedAt ?? latest.createdAt)) latest = message;
  if (!latest) return "";
  const { id, turnId } = latest;
  const displayed = rows.some(({ message }) => message.role === "error" && (turnId ? message.turnId === turnId : message.id === id) && message.text.trim() === error);
  return displayed ? error : "";
}

interface TurnRows { id: string; user?: Message; activity: Message[]; last: Message }
type CollaborationTask = CollaborationState["tasks"][number];
type TurnRange = { startedAt: number; finishedAt: number | null };
interface MessageIndexes {
  turns: Set<string>; internalTurns: Set<string>; turnRanges: [string, TurnRange][];
  nativeTaskIds: Set<string>; nativeRequestIds: Set<string>; nativeChildTasks: Map<string, Set<string>>; nativeInFlightTasks: Set<string>;
}

const INTERNAL_MESSAGE = /(?:^|\n)\[Oint (?:子智能体结果|子代理结果|团队消息|team messages|蜂群|Swarm)/;
const SWARM_WAKE_MESSAGE = /(?:^|\n)\[Oint (?:蜂群唤醒 \/ swarm wake|蜂群成员入职 \/ swarm member onboarding)\]/;

function isBlankAssistant(message: Message): boolean { return message.role === "assistant" && !message.textTruncated && message.text.trim() === ""; }
function compareMessages(left: Message, right: Message): number { return left.createdAt - right.createdAt || left.sequence - right.sequence; }

function collaborationTurnStatus(status: string): string {
  if (status === "completed" || status === "done") return "completed";
  if (["failed", "error", "errored"].includes(status)) return "failed";
  if (["cancelled", "canceled"].includes(status)) return "cancelled";
  if (["interrupted", "stopped"].includes(status)) return "interrupted";
  return ["queued", "dispatching", "running", "waiting"].includes(status) ? "running" : status;
}

function parseSwarmWakeMessage(message: Message): ConversationMessage {
  const onboarding = message.text.includes("[Oint 蜂群成员入职 / swarm member onboarding]");
  const boardSection = (message.text.split(/---\s*蜂群共享看板增量\s*---/)[1] ?? "").trim();
  const posts: { seq?: number; channel: string; kind: string; author: string; mentioned: boolean; text: string }[] = [];
  if (boardSection) for (const block of boardSection.split(/\n(?=#\d+\s+\[#)/)) {
    const lines = block.trim().split("\n");
    const match = /^#(\d+)\s+\[#([^\]]+)\](?:\[([^\]]+)\])?\s+([^:\n]+?):(?:\s*(\[MENTIONED\]))?\s*$/.exec(lines[0] ?? "");
    if (match) posts.push({ seq: Number(match[1]), channel: match[2]!.trim(), kind: (match[3] ?? "update").trim(), author: match[4]!.trim(), mentioned: Boolean(match[5]), text: lines.slice(1).join("\n").trim() });
  }
  const latestPost = posts.at(-1);
  const title = latestPost ? `${t("timeline.tool.swarmWake")} · #${latestPost.channel} @${latestPost.author}` : t("timeline.tool.swarmWake");
  const body = boardSection || message.text.replace(/<persistent_clock[^>]*\/>\s*/g, "").trim();
  const input = JSON.stringify({ kind: onboarding ? "onboarding" : "wake", posts });
  return { ...message, role: "tool", toolName: "oint_swarm.wake", toolStatus: "completed", collaborationTitle: title, collaborationKind: "received",
    toolInput: input, toolInputBytes: utf8Bytes(input), text: body, textBytes: utf8Bytes(body) };
}

function indexMessages(messages: Message[], includeDelegations: boolean): MessageIndexes {
  const turns = new Set<string>(), internalTurns = new Set<string>(), ranges = new Map<string, TurnRange>();
  const nativeTaskIds = new Set<string>(), nativeRequestIds = new Set<string>();
  const nativeChildTasks = new Map<string, Set<string>>(), nativeInFlightTasks = new Set<string>();
  for (const message of messages) {
    turns.add(message.turnId);
    if (message.role === "user" && INTERNAL_MESSAGE.test(message.text)) internalTurns.add(message.turnId);
    if (includeDelegations && message.turnId) {
      let range = ranges.get(message.turnId);
      if (!range) { range = { startedAt: message.turnStartedAt ?? message.createdAt, finishedAt: message.turnFinishedAt ?? null }; ranges.set(message.turnId, range); }
      range.startedAt = Math.min(range.startedAt, message.turnStartedAt ?? message.createdAt);
      if (message.turnFinishedAt != null) range.finishedAt = Math.max(range.finishedAt ?? message.turnFinishedAt, message.turnFinishedAt);
    }
    if (!includeDelegations || message.role !== "tool") continue;
    const agent = presentTool(message).agent;
    if (!agent || agent.action !== "dispatch") continue;
    if (agent.taskId) nativeTaskIds.add(agent.taskId);
    if (agent.requestId) nativeRequestIds.add(agent.requestId);
    if (agent.childSessionId) {
      let childTasks = nativeChildTasks.get(agent.childSessionId);
      if (!childTasks) { childTasks = new Set(); nativeChildTasks.set(agent.childSessionId, childTasks); }
      childTasks.add(agent.task);
    } else if (!agent.taskId && agent.task.trim()) nativeInFlightTasks.add(agent.task.trim());
  }
  return { turns, internalTurns, turnRanges: [...ranges].sort((first, second) => second[1].startedAt - first[1].startedAt), nativeTaskIds, nativeRequestIds, nativeChildTasks, nativeInFlightTasks };
}

function taskTurnId(task: CollaborationTask, indexes: MessageIndexes): string {
  let low = 0, high = indexes.turnRanges.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (indexes.turnRanges[middle]![1].startedAt > task.createdAt) low = middle + 1; else high = middle;
  }
  for (let index = low; index < indexes.turnRanges.length; index += 1) {
    const [turnId, range] = indexes.turnRanges[index]!;
    if (task.createdAt >= range.startedAt && (range.finishedAt == null || task.createdAt <= range.finishedAt)) return turnId;
  }
  return "";
}

function hasNativeDelegation(task: CollaborationTask, indexes: MessageIndexes): boolean {
  const childTasks = task.childSessionId ? indexes.nativeChildTasks.get(task.childSessionId) : undefined;
  return (!!task.taskId && indexes.nativeTaskIds.has(task.taskId)) || (!!task.requestId && indexes.nativeRequestIds.has(task.requestId))
    || (!!childTasks && (childTasks.has("") || (!!task.task && childTasks.has(task.task)))) || (!!task.task.trim() && indexes.nativeInFlightTasks.has(task.task.trim()));
}

function collaborationMessages(state: CollaborationState | null, sessionId: string, messages: Message[], sequence: number, indexes: MessageIndexes): ConversationMessage[] {
  if (!state) return [];
  const agents = new Map(state.agents.map((agent) => [agent.id, agent]));
  const tasks = state.tasks.filter((task) => task.parent === sessionId);
  const sessionStart = tasks.reduce((oldest, task) => Math.min(oldest, task.createdAt), Number.POSITIVE_INFINITY);
  const firstVisibleAt = messages.reduce((oldest, message) => Math.min(oldest, message.createdAt), sessionStart), visible = (createdAt: number) => !Number.isFinite(firstVisibleAt) || createdAt >= firstVisibleAt;
  const replies = state.mailbox
    .filter((letter: TeamLetter) => letter.to === sessionId && (letter.delivered || !!letter.error || letter.turn === "dispatching") && (visible(letter.createdAt) || !!letter.error || letter.turn === "dispatching")
      && !(letter.kind === "receipt" && letter.delivered && letter.turn !== "dispatching" && indexes.turns.has(letter.turn) && !indexes.internalTurns.has(letter.turn)))
    .map((letter) => {
      const input = JSON.stringify({ task: letter.kind === "receipt" ? "子智能体任务完成" : "蜂群消息", childSessionId: letter.from });
      const markerAt = letter.text.indexOf(letter.kind === "receipt" ? "[Oint 子智能体结果 / internal completion]" : "[Oint 蜂群 / Swarm]");
      const text = markerAt >= 0 ? letter.text.slice(markerAt).split("\n").slice(letter.kind === "receipt" ? 3 : 2).join("\n") : letter.text;
      const agent = agents.get(letter.from);
      const internal = letter.kind !== "receipt" && letter.delivered && letter.turn !== "dispatching" && indexes.turns.has(letter.turn);
      return {
        id: `collaboration-${letter.id}`, sequence: sequence + 1, role: "tool", createdAt: letter.createdAt, turnId: internal ? letter.turn : "",
        turnStartedAt: null, turnFinishedAt: null, backend: agent?.backend || "", turnStatus: letter.error ? "failed" : letter.delivered ? "completed" : "running",
        toolName: letter.kind === "receipt" ? "oint_delegate.received" : "oint_swarm", toolInput: input, toolInputBytes: utf8Bytes(input),
        toolStatus: letter.error ? "error" : letter.delivered ? "completed" : letter.turn === "dispatching" ? "running" : "queued",
        contentVersion: 0, text, textBytes: utf8Bytes(text), textTruncated: false, collaborationAgentId: letter.from,
        collaborationTitle: t("timeline.agent.received", { name: agent?.name || letter.from }), collaborationKind: letter.kind === "receipt" ? "received" : "message",
      } as ConversationMessage;
    });
  const dispatches = tasks.filter((task) => (visible(task.createdAt) || ["queued", "dispatching", "running", "waiting"].includes(task.status) || task.finishedAt != null && visible(task.finishedAt)) && !hasNativeDelegation(task, indexes))
    .map((task) => {
      const agent = agents.get(task.childSessionId);
      const text = task.result || "";
      const input = JSON.stringify({ task: task.task, description: agent?.name || task.childSessionId, childSessionId: task.childSessionId, taskId: task.taskId, requestId: task.requestId });
      return {
        id: `delegation-${task.taskId}`, sequence: sequence + 1, role: "tool", createdAt: task.createdAt, turnId: taskTurnId(task, indexes),
        turnStartedAt: null, turnFinishedAt: null, backend: agent?.backend || "", turnStatus: collaborationTurnStatus(task.status),
        toolName: "spawn_agent", toolStatus: task.status, toolInput: input, toolInputBytes: utf8Bytes(input), contentVersion: 0, text, textBytes: utf8Bytes(text), textTruncated: false,
        collaborationTitle: t("timeline.agent.dispatch", { name: agent?.name || task.childSessionId }), collaborationKind: "delegation", collaborationAgentId: task.childSessionId,
      } as ConversationMessage;
    });
  return [...dispatches, ...replies];
}

export function conversationRows(messages: Message[], activeTurnId?: string | null, collaboration?: CollaborationState | null, sessionId = collaboration?.root ?? "", previous?: ConversationRow[]): ConversationRow[] {
  const turns = new Map<string, TurnRows>();
  const order: ({ kind: "turn"; id: string } | { kind: "message"; message: Message })[] = [];
  const hasTasks = collaboration?.tasks.some((task) => task.parent === sessionId) ?? false;
  const indexes = collaboration && (hasTasks || collaboration.mailbox.some((letter) => letter.to === sessionId)) ? indexMessages(messages, hasTasks) : null;
  const collaborationRows = indexes ? collaborationMessages(collaboration!, sessionId, messages, messages.at(-1)?.sequence ?? 0, indexes) : [];
  const internalTurns = new Set<string>(), standaloneReceiptTurns = new Set<string>();
  if (indexes) for (const letter of collaboration!.mailbox) {
    if (letter.to !== sessionId || !letter.delivered || letter.turn === "dispatching") continue;
    if (letter.kind !== "receipt" && indexes.turns.has(letter.turn)) internalTurns.add(letter.turn);
    if (letter.kind === "receipt" && indexes.internalTurns.has(letter.turn)) standaloneReceiptTurns.add(letter.turn);
  }
  const filtered = (standaloneReceiptTurns.size || internalTurns.size
    ? messages.filter((message) => !standaloneReceiptTurns.has(message.turnId) && !(message.role === "user" && message.turnId && internalTurns.has(message.turnId)))
    : messages).filter((message) => !isBlankAssistant(message));
  const visibleMessages: ConversationMessage[] = filtered.some((message) => message.role === "user" && SWARM_WAKE_MESSAGE.test(message.text))
    ? filtered.map((message) => (message.role === "user" && SWARM_WAKE_MESSAGE.test(message.text) ? parseSwarmWakeMessage(message) : message)) : filtered;
  const combined = collaborationRows.length ? [...visibleMessages, ...collaborationRows] : visibleMessages;
  const timeline: ConversationMessage[] = combined.every((message, index) => index === 0 || compareMessages(combined[index - 1]!, message) <= 0) ? combined : [...combined].sort(compareMessages);
  for (const message of timeline) {
    if (!message.turnId) { order.push({ kind: "message", message }); continue; }
    let turn = turns.get(message.turnId);
    if (!turn) { turn = { id: message.turnId, activity: [], last: message }; turns.set(message.turnId, turn); order.push({ kind: "turn", id: message.turnId }); }
    if (!message.collaborationKind) turn.last = message;
    if (message.role === "user") turn.user = message; else turn.activity.push(message);
  }
  const rows: ConversationRow[] = [];
  for (const entry of order) {
    if (entry.kind === "message") {
      const task = entry.message as ConversationMessage;
      if (task.role === "tool" && task.collaborationKind) rows.push({ key: task.id, message: { ...task, role: "assistant", text: "", toolStatus: "", turnStatus: "completed", turnStartedAt: null, turnFinishedAt: null }, process: [task], timeline: [task], active: false });
      else rows.push({ key: entry.message.id, message: entry.message, process: [], timeline: [], active: false });
      continue;
    }
    const turn = turns.get(entry.id);
    if (!turn) continue;
    const active = turn.id === (activeTurnId ?? "");
    if (turn.user) rows.push({ key: turn.user.id, message: turn.user, process: [], timeline: [], active: false });
    const lastActivity = turn.activity.at(-1);
    const answerIndex = lastActivity && ["assistant", "error"].includes(lastActivity.role) ? turn.activity.length - 1 : -1;
    const answer = answerIndex >= 0 ? turn.activity[answerIndex] : undefined;
    const process = turn.activity.filter((_message, index) => index !== answerIndex);
    if (answer || active || process.length) {
      const message: ConversationMessage = answer ?? { ...turn.last, id: `activity-${turn.id}`, role: "assistant", text: "", textBytes: 0, textTruncated: false };
      rows.push({ key: `response-${turn.id}`, message, process, timeline: process, active });
    }
  }
  if (!previous) return rows;
  const savedRows = new Map(previous.map((row) => [row.key, row]));
  const retained = rows.map((row) => {
    const saved = savedRows.get(row.key);
    if (!saved) return row;
    const message = sameRecord(saved.message, row.message) ? saved.message : row.message;
    const process = reuseRows(saved.process, row.process, (item) => item.id), timeline = row.timeline === row.process ? process : reuseRows(saved.timeline, row.timeline, (item) => item.id);
    return saved.active === row.active && saved.message === message && saved.process === process && saved.timeline === timeline ? saved : { ...row, message, process, timeline };
  });
  return sameItems(previous, retained) ? previous : retained;
}

// Element-reference span (fallback for arrays without merge provenance).
function messageSpan(previous: readonly Message[], incoming: readonly Message[]): readonly [number, number, number] {
  const max = Math.min(previous.length, incoming.length);
  let start = 0;
  while (start < max && previous[start] === incoming[start]) start += 1;
  if (start === previous.length && start === incoming.length) return [start, 0, 0];
  let previousEnd = previous.length;
  let incomingEnd = incoming.length;
  while (previousEnd > start && incomingEnd > start && previous[previousEnd - 1] === incoming[incomingEnd - 1]) { previousEnd -= 1; incomingEnd -= 1; }
  return [start, previousEnd - start, incomingEnd - start];
}

export function createConversationRows() {
  let savedMessages: readonly Message[] = [], savedRows: ConversationRow[] = [];
  let savedTurn: string | null | undefined, savedCollaboration: CollaborationState | null | undefined;
  let savedSession = "", savedLocale = locale();
  return (messages: Message[], activeTurnId?: string | null, collaboration?: CollaborationState | null, sessionId = collaboration?.root ?? ""): ConversationRow[] => {
    const displayLocale = locale();
    let next: ConversationRow[] | undefined;
    if (displayLocale === savedLocale && savedTurn === activeTurnId && savedCollaboration === collaboration && savedSession === sessionId) {
      const [changedAt, removed, inserted] = savedMessages === messages
        ? ([messages.length, 0, 0] as const)
        : messageChangeSpan(savedMessages, messages) ?? messageSpan(savedMessages, messages);
      if (removed === 0 && inserted === 0) next = savedRows;
      else if (savedMessages.length === messages.length && changedAt === messages.length - 1) {
        const previous = savedMessages.at(-1), incoming = messages.at(-1), row = savedRows.at(-1);
        const stableTail = previous && incoming && previous.role !== "user" && previous.id === incoming.id && previous.role === incoming.role
          && previous.turnId === incoming.turnId && previous.sequence === incoming.sequence && previous.createdAt === incoming.createdAt
          && previous.turnStartedAt === incoming.turnStartedAt && previous.turnFinishedAt === incoming.turnFinishedAt && !isBlankAssistant(incoming);
        const safeCollaboration = !!incoming && ["assistant", "error"].includes(incoming.role) || !collaboration?.tasks.length && !collaboration?.mailbox.length;
        if (stableTail && safeCollaboration && row) {
          if (sameRecord(row.message, previous)) {
            next = sameRecord(row.message, incoming) ? savedRows : [...savedRows.slice(0, -1), { ...row, message: incoming }];
          } else if (row.message.id === `activity-${incoming.turnId}` && row.timeline === row.process) {
            const tail = row.process.at(-1), user = savedRows.at(-2)?.message;
            // An unordered page can end with a tool even though a later user supplies turn.last.
            const laterUser = user?.role === "user" && user.turnId === previous.turnId && compareMessages(user, previous) > 0;
            if (tail && sameRecord(tail, previous) && !laterUser && !(incoming as ConversationMessage).collaborationKind) {
              if (sameRecord(tail, incoming)) next = savedRows;
              else {
                const process = [...row.process.slice(0, -1), incoming], message: ConversationMessage = { ...incoming, id: row.message.id, role: "assistant", text: "", textBytes: 0, textTruncated: false };
                next = [...savedRows.slice(0, -1), { ...row, message, process, timeline: process }];
              }
            }
          }
        }
      } else if (changedAt === savedMessages.length && messages.length > savedMessages.length && !collaboration?.tasks.length && !collaboration?.mailbox.length) {
        const previous = savedMessages.at(-1), row = savedRows.at(-1), appended = messages.slice(changedAt);
        const activity = row?.message.id === "activity-" + previous?.turnId ? row.process.at(-1) ?? row.message : row?.message;
        const user = savedRows.at(-2)?.message, boundary = user?.role === "user" && user.turnId === previous?.turnId && activity && compareMessages(user, activity) > 0 ? user : activity;
        const sameTurn = previous?.turnId && row?.key === "response-" + previous.turnId
          && appended.every((message, index) => !isBlankAssistant(message) && message.turnId === previous.turnId && message.role !== "user"
            && !(message as ConversationMessage).collaborationKind && compareMessages(index ? appended[index - 1]! : boundary!, message) <= 0);
        if (sameTurn && row) {
          const last = appended.at(-1)!, answer = last.role === "assistant" || last.role === "error", process = [...row.process];
          if (row.message.id !== "activity-" + previous!.turnId) process.push(row.message);
          const processEnd = appended.length - (answer ? 1 : 0);
          for (let index = 0; index < processEnd; index += 1) process.push(appended[index]!);
          const message = answer ? last : { ...last, id: "activity-" + last.turnId, role: "assistant", text: "", textBytes: 0, textTruncated: false };
          next = [...savedRows.slice(0, -1), { ...row, process, timeline: process, message }];
        }
      }
    }
    savedRows = next ?? conversationRows(messages, activeTurnId, collaboration, sessionId, savedRows);
    savedMessages = Object.isFrozen(messages) ? messages : messages.slice();
    savedTurn = activeTurnId;
    savedCollaboration = collaboration;
    savedSession = sessionId;
    savedLocale = displayLocale;
    return savedRows;
  };
}
