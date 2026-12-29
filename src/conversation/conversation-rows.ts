import type { CollaborationState, TeamLetter } from "../collaboration/types";
import type { Message, SessionPage } from "../workbench";
import { presentTool } from "./timeline/tool-presentation";
import { reuseRows, sameItems, sameRecord } from "../records";
import { utf8Bytes } from "../utf8";
import { locale, t } from "../i18n";

export interface ConversationRow {
  key: string;
  message: ConversationMessage;
  process: Message[];
  timeline: Message[];
  active: boolean;
}

export type ConversationMessage = Message & { collaborationTitle?: string; collaborationKind?: "delegation" | "received" | "message"; collaborationAgentId?: string };

export function displayedSessionError(page: Pick<SessionPage, "error" | "items">, rows: readonly ConversationRow[]): string {
  const error = page.error?.trim();
  if (!error) return "";

  // A late tool message can belong to an earlier turn. Match only the latest turn's visible response.
  let latest: Message | undefined;
  for (const message of page.items) {
    if (!latest || (message.turnStartedAt ?? message.createdAt) >= (latest.turnStartedAt ?? latest.createdAt)) {
      latest = message;
    }
  }
  if (!latest) return "";
  const { id, turnId } = latest;
  const displayed = rows.some(({ message }) => message.role === "error"
    && (turnId ? message.turnId === turnId : message.id === id)
    && message.text.trim() === error);
  return displayed ? error : "";
}

interface TurnRows { id: string; user?: Message; activity: Message[]; last: Message }
type CollaborationTask = CollaborationState["tasks"][number];
type TurnRange = { startedAt: number; finishedAt: number | null };
interface MessageIndexes {
  turns: Set<string>;
  internalTurns: Set<string>;
  turnRanges: [string, TurnRange][];
  nativeTaskIds: Set<string>;
  nativeRequestIds: Set<string>;
  nativeChildTasks: Map<string, Set<string>>;
  nativeInFlightTasks: Set<string>;
}

const INTERNAL_MESSAGE = /(?:^|\n)\[Oint (?:子智能体结果|子代理结果|团队消息|team messages|蜂群|Swarm)/;
const SWARM_WAKE_MESSAGE = /(?:^|\n)\[Oint (?:蜂群唤醒 \/ swarm wake|蜂群成员入职 \/ swarm member onboarding)\]/;

function isBlankAssistant(message: Message): boolean {
  return message.role === "assistant" && !message.textTruncated && message.text.trim() === "";
}

function collaborationTurnStatus(status: string): string {
  if (status === "completed" || status === "done") return "completed";
  if (["failed", "error", "errored"].includes(status)) return "failed";
  if (["cancelled", "canceled"].includes(status)) return "cancelled";
  if (["interrupted", "stopped"].includes(status)) return "interrupted";
  return ["queued", "dispatching", "running", "waiting"].includes(status) ? "running" : status;
}

function parseSwarmWakeMessage(message: Message): ConversationMessage {
  const onboarding = message.text.includes("[Oint 蜂群成员入职 / swarm member onboarding]");
  const boardSplit = message.text.split(/---\s*蜂群共享看板增量\s*---/);
  const boardSection = (boardSplit[1] ?? "").trim();
  const posts: { seq?: number; channel: string; kind: string; author: string; mentioned: boolean; text: string }[] = [];
  if (boardSection) {
    const blocks = boardSection.split(/\n(?=#\d+\s+\[#)/);
    for (const block of blocks) {
      const lines = block.trim().split("\n");
      const header = lines[0] ?? "";
      const match = /^#(\d+)\s+\[#([^\]]+)\](?:\[([^\]]+)\])?\s+([^:\n]+?):(?:\s*(\[MENTIONED\]))?\s*$/.exec(header);
      if (match) {
        posts.push({
          seq: Number(match[1]),
          channel: match[2]!.trim(),
          kind: (match[3] ?? "update").trim(),
          author: match[4]!.trim(),
          mentioned: Boolean(match[5]),
          text: lines.slice(1).join("\n").trim(),
        });
      }
    }
  }
  const latestPost = posts.at(-1);
  const title = latestPost
    ? `${t("timeline.tool.swarmWake")} · #${latestPost.channel} @${latestPost.author}`
    : t("timeline.tool.swarmWake");
  const body = boardSection || message.text.replace(/<persistent_clock[^>]*\/>\s*/g, "").trim();
  const input = JSON.stringify({
    kind: onboarding ? "onboarding" : "wake",
    posts,
  });
  return {
    ...message,
    role: "tool",
    toolName: "oint_swarm.wake",
    toolStatus: "completed",
    toolInput: input,
    toolInputBytes: utf8Bytes(input),
    text: body,
    textBytes: utf8Bytes(body),
    collaborationTitle: title,
    collaborationKind: "received",
  };
}

function indexMessages(messages: Message[], includeDelegations: boolean): MessageIndexes {
  const turns = new Set<string>();
  const internalTurns = new Set<string>();
  const turnRanges = new Map<string, TurnRange>();
  const nativeTaskIds = new Set<string>();
  const nativeRequestIds = new Set<string>();
  const nativeChildTasks = new Map<string, Set<string>>();
  const nativeInFlightTasks = new Set<string>();

  for (const message of messages) {
    turns.add(message.turnId);
    if (message.role === "user" && INTERNAL_MESSAGE.test(message.text)) internalTurns.add(message.turnId);
    if (includeDelegations && message.turnId) {
      const range = turnRanges.get(message.turnId) ?? { startedAt: message.turnStartedAt ?? message.createdAt, finishedAt: message.turnFinishedAt ?? null };
      range.startedAt = Math.min(range.startedAt, message.turnStartedAt ?? message.createdAt);
      if (message.turnFinishedAt != null) range.finishedAt = Math.max(range.finishedAt ?? message.turnFinishedAt, message.turnFinishedAt);
      turnRanges.set(message.turnId, range);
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
    } else if (!agent.taskId && agent.task.trim()) {
      nativeInFlightTasks.add(agent.task.trim());
    }
  }

  return { turns, internalTurns, turnRanges: [...turnRanges].sort((first, second) => second[1].startedAt - first[1].startedAt), nativeTaskIds, nativeRequestIds, nativeChildTasks, nativeInFlightTasks };
}

function taskTurnId(task: CollaborationTask, indexes: MessageIndexes): string {
  let low = 0;
  let high = indexes.turnRanges.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (indexes.turnRanges[middle]![1].startedAt > task.createdAt) low = middle + 1;
    else high = middle;
  }
  for (let index = low; index < indexes.turnRanges.length; index += 1) {
    const [turnId, range] = indexes.turnRanges[index]!;
    if (task.createdAt >= range.startedAt && (range.finishedAt == null || task.createdAt <= range.finishedAt)) return turnId;
  }
  return "";
}

function hasNativeDelegation(task: CollaborationTask, indexes: MessageIndexes): boolean {
  const childTasks = task.childSessionId ? indexes.nativeChildTasks.get(task.childSessionId) : undefined;
  return (!!task.taskId && indexes.nativeTaskIds.has(task.taskId))
    || (!!task.requestId && indexes.nativeRequestIds.has(task.requestId))
    || (!!childTasks && (childTasks.has("") || (!!task.task && childTasks.has(task.task))))
    || (!!task.task.trim() && indexes.nativeInFlightTasks.has(task.task.trim()));
}

function collaborationMessages(state: CollaborationState | null, sessionId: string, messages: Message[], sequence: number, indexes: MessageIndexes): ConversationMessage[] {
  if (!state) return [];
  const agents = new Map(state.agents.map((agent) => [agent.id, agent]));
  const tasks = state.tasks.filter((task) => task.parent === sessionId);
  const sessionStart = tasks.reduce((oldest, task) => Math.min(oldest, task.createdAt), Number.POSITIVE_INFINITY);
  const firstVisibleAt = messages.reduce((oldest, message) => Math.min(oldest, message.createdAt), sessionStart);
  const visible = (createdAt: number) => !Number.isFinite(firstVisibleAt) || createdAt >= firstVisibleAt;
  const replies = state.mailbox
    .filter((letter: TeamLetter) => letter.to === sessionId && (letter.delivered || !!letter.error || letter.turn === "dispatching") && (visible(letter.createdAt) || !!letter.error || letter.turn === "dispatching")
      && !(letter.kind === "receipt" && letter.delivered && letter.turn !== "dispatching" && indexes.turns.has(letter.turn) && !indexes.internalTurns.has(letter.turn)))
    .map((letter) => {
      const input = JSON.stringify({ task: letter.kind === "receipt" ? "子智能体任务完成" : "蜂群消息", childSessionId: letter.from });
      const marker = letter.kind === "receipt" ? "[Oint 子智能体结果 / internal completion]" : "[Oint 蜂群 / Swarm]";
      const markerAt = letter.text.indexOf(marker);
      const body = markerAt >= 0 ? letter.text.slice(markerAt).split("\n").slice(letter.kind === "receipt" ? 3 : 2).join("\n") : letter.text;
      const text = body;
      const agent = agents.get(letter.from);
      const internal = letter.kind !== "receipt" && letter.delivered && letter.turn !== "dispatching" && indexes.turns.has(letter.turn);
      return {
        id: `collaboration-${letter.id}`, sequence: sequence + 1, role: "tool", createdAt: letter.createdAt,
        turnId: internal ? letter.turn : "",
        turnStartedAt: null, turnFinishedAt: null,
        backend: agent?.backend || "", turnStatus: letter.error ? "failed" : letter.delivered ? "completed" : "running",
        toolName: letter.kind === "receipt" ? "oint_delegate.received" : "oint_swarm",
        toolStatus: letter.error ? "error" : letter.delivered ? "completed" : letter.turn === "dispatching" ? "running" : "queued", toolInput: input,
        toolInputBytes: utf8Bytes(input), contentVersion: 0, text,
        textBytes: utf8Bytes(text), textTruncated: body.length > text.length,
        collaborationTitle: t("timeline.agent.received", { name: agent?.name || letter.from }),
        collaborationKind: letter.kind === "receipt" ? "received" : "message",
        collaborationAgentId: letter.from,
      } as ConversationMessage;
    });
  const dispatches = tasks.filter((task) => (visible(task.createdAt) || ["queued", "dispatching", "running", "waiting"].includes(task.status) || task.finishedAt != null && visible(task.finishedAt)))
    .filter((task) => !hasNativeDelegation(task, indexes)).map((task) => {
    const agent = agents.get(task.childSessionId);
    const text = task.result || "";
    const input = JSON.stringify({ task: task.task, description: agent?.name || task.childSessionId, childSessionId: task.childSessionId, taskId: task.taskId, requestId: task.requestId });
    return {
      id: `delegation-${task.taskId}`, sequence: sequence + 1, role: "tool", createdAt: task.createdAt,
      turnId: taskTurnId(task, indexes), turnStartedAt: null, turnFinishedAt: null,
      backend: agent?.backend || "", turnStatus: collaborationTurnStatus(task.status),
      toolName: "spawn_agent", toolStatus: task.status, toolInput: input, toolInputBytes: utf8Bytes(input),
      contentVersion: 0, text, textBytes: utf8Bytes(text), textTruncated: false,
      collaborationTitle: t("timeline.agent.dispatch", { name: agent?.name || task.childSessionId }), collaborationKind: "delegation",
      collaborationAgentId: task.childSessionId,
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
  const internalTurns = new Set<string>();
  const standaloneReceiptTurns = new Set<string>();
  if (indexes) for (const letter of collaboration!.mailbox) {
    if (letter.to !== sessionId || !letter.delivered || letter.turn === "dispatching") continue;
    if (letter.kind !== "receipt" && indexes.turns.has(letter.turn)) internalTurns.add(letter.turn);
    if (letter.kind === "receipt" && indexes.internalTurns.has(letter.turn)) standaloneReceiptTurns.add(letter.turn);
  }
  const filtered = (standaloneReceiptTurns.size || internalTurns.size
    ? messages.filter((message) => !standaloneReceiptTurns.has(message.turnId) && !(message.role === "user" && message.turnId && internalTurns.has(message.turnId)))
    : messages).filter((message) => !isBlankAssistant(message));
  const hasSwarmWake = filtered.some((message) => message.role === "user" && SWARM_WAKE_MESSAGE.test(message.text));
  const visibleMessages: ConversationMessage[] = hasSwarmWake
    ? filtered.map((message) => (message.role === "user" && SWARM_WAKE_MESSAGE.test(message.text) ? parseSwarmWakeMessage(message) : message))
    : filtered;
  const combined = collaborationRows.length ? [...visibleMessages, ...collaborationRows] : visibleMessages;
  const compare = (left: Message, right: Message) => left.createdAt - right.createdAt || left.sequence - right.sequence;
  const timeline: ConversationMessage[] = combined.every((message, index) => index === 0 || compare(combined[index - 1]!, message) <= 0)
    ? combined : [...combined].sort(compare);

  for (const message of timeline) {
    if (!message.turnId) { order.push({ kind: "message", message }); continue; }
    let turn = turns.get(message.turnId);
    if (!turn) {
      turn = { id: message.turnId, activity: [], last: message };
      turns.set(message.turnId, turn);
      order.push({ kind: "turn", id: message.turnId });
    }
    if (!message.collaborationKind) turn.last = message;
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
    const lastActivity = turn.activity.at(-1);
    const answerIndex = lastActivity && ["assistant", "error"].includes(lastActivity.role) ? turn.activity.length - 1 : -1;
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
    if (!saved) return row;
    const message = sameRecord(saved.message, row.message) ? saved.message : row.message;
    const process = reuseRows(saved.process, row.process, (item) => item.id);
    const timeline = row.timeline === row.process ? process : reuseRows(saved.timeline, row.timeline, (item) => item.id);
    return saved.active === row.active && saved.message === message && saved.process === process && saved.timeline === timeline
      ? saved : { ...row, message, process, timeline };
  });
  return sameItems(previous, retained) ? previous : retained;
}

export function createConversationRows() {
  let savedMessages: Message[] = [];
  let savedRows: ConversationRow[] = [];
  let savedTurn: string | null | undefined;
  let savedCollaboration: CollaborationState | null | undefined;
  let savedSession = "";
  let savedLocale = locale();
  return (messages: Message[], activeTurnId?: string | null, collaboration?: CollaborationState | null, sessionId = collaboration?.root ?? ""): ConversationRow[] => {
    let next: ConversationRow[] | undefined;
    const displayLocale = locale();
    const languageChanged = displayLocale !== savedLocale;
    if (!languageChanged && savedTurn === activeTurnId && savedCollaboration === collaboration && savedSession === sessionId) {
      let changedAt = 0;
      while (changedAt < savedMessages.length && changedAt < messages.length && savedMessages[changedAt] === messages[changedAt]) changedAt += 1;
      if (changedAt === savedMessages.length && changedAt === messages.length) next = savedRows;
      else if (savedMessages.length === messages.length && changedAt === messages.length - 1) {
        const previous = savedMessages.at(-1);
        const incoming = messages.at(-1);
        const row = savedRows.at(-1);
        const stableTail = previous && incoming && previous.role !== "user" && previous.id === incoming.id
          && previous.role === incoming.role && previous.turnId === incoming.turnId && previous.sequence === incoming.sequence
          && previous.createdAt === incoming.createdAt && previous.turnStartedAt === incoming.turnStartedAt && previous.turnFinishedAt === incoming.turnFinishedAt
          && !isBlankAssistant(incoming);
        const safeCollaboration = !!incoming && ["assistant", "error"].includes(incoming.role) || !collaboration?.tasks.length && !collaboration?.mailbox.length;
        if (stableTail && safeCollaboration && row) {
          if (row.message === previous) next = [...savedRows.slice(0, -1), { ...row, message: incoming! }];
          else if (row.message.id === `activity-${incoming!.turnId}` && row.process.at(-1) === previous && row.timeline === row.process) {
            const process = [...row.process.slice(0, -1), incoming!];
            const message: ConversationMessage = { ...incoming!, id: row.message.id, role: "assistant", text: "", textBytes: 0, textTruncated: false };
            next = [...savedRows.slice(0, -1), { ...row, message, process, timeline: process }];
          }
        }
      } else if (changedAt === savedMessages.length && messages.length > savedMessages.length && !collaboration?.tasks.length && !collaboration?.mailbox.length) {
        const previous = savedMessages.at(-1);
        const row = savedRows.at(-1);
        const appended = messages.slice(changedAt);
        const sameTurn = previous?.turnId && row?.key === "response-" + previous.turnId
          && appended.every((message, index) => {
            const before = index ? appended[index - 1]! : previous;
            return !isBlankAssistant(message) && message.turnId === previous.turnId && message.role !== "user"
              && (message.createdAt > before.createdAt || message.createdAt === before.createdAt && message.sequence >= before.sequence);
          });
        if (sameTurn && row) {
          let response = row;
          for (const message of appended) {
            const process = response.message.id === "activity-" + message.turnId ? [...response.process] : [...response.process, response.message];
            const answer = message.role === "assistant" || message.role === "error";
            if (!answer) process.push(message);
            response = { ...response, process, timeline: process, message: answer ? message : { ...message, id: "activity-" + message.turnId, role: "assistant", text: "", textBytes: 0, textTruncated: false } };
          }
          next = [...savedRows.slice(0, -1), response];
        }
      }
    }
    savedRows = next ?? conversationRows(messages, activeTurnId, collaboration, sessionId, savedRows);
    savedMessages = messages;
    savedTurn = activeTurnId;
    savedCollaboration = collaboration;
    savedSession = sessionId;
    savedLocale = displayLocale;
    return savedRows;
  };
}
