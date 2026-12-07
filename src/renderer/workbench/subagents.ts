import { createContext } from "react";
import type {
  BackendId,
  DelegationTask,
  NativeAgentMessage,
  ToolActivity,
  WorkbenchSession,
} from "@/shared/workbench";
import { currentAssistant } from "./conversation-runtime";
import { isActive } from "./strings";
import { parseToolValue, type ToolNativeTask, toolNativeTask, toolSubagent } from "./tool-details";

export type InspectorSelection =
  | { kind: "child"; sessionId: string }
  | { kind: "native"; sessionId: string; toolId: string };

export function inspectorSelectionId(selection: InspectorSelection): string {
  return selection.kind === "child"
    ? `child:${selection.sessionId}`
    : `native:${selection.sessionId}:${selection.toolId}`;
}

export const SubagentNavigationContext = createContext<
  ((selection: InspectorSelection) => void) | undefined
>(undefined);

export const DelegationTasksContext = createContext<DelegationTask[]>([]);

/** Resolve Oint tool records by structured IDs, never by matching task prose. */
export function delegatedToolTasks(tool: ToolActivity, tasks: DelegationTask[]): DelegationTask[] {
  if (!/^(?:mcp__oint__|oint[./_]|oint \/ )?oint_delegate$/.test(tool.name)) return [];
  const args = object(parseToolValue(tool.input));
  const result = parseToolValue(tool.output);
  const envelope = object(result);
  const blocks = Array.isArray(result) ? result : (envelope.content ?? envelope.contentItems);
  const replies = Array.isArray(blocks)
    ? blocks.map((block) => object(parseToolValue(object(block).text)))
    : [envelope];
  const taskId = replies.find((item) => item.taskId)?.taskId || args.taskId;
  if (taskId) return tasks.filter((task) => task.id === taskId);
  const childId =
    replies.find((item) => item.childSessionId)?.childSessionId || args.childSessionId;
  if (childId) {
    const latest = [...tasks].reverse().find((task) => task.childSessionId === childId);
    return latest ? [latest] : [];
  }
  return tasks.filter((task) => task.requestId === tool.id);
}

export function descendantSessions(sessions: WorkbenchSession[], rootId: string) {
  const ids = new Set([rootId]);
  for (const parentId of ids)
    for (const session of sessions) if (session.parentSessionId === parentId) ids.add(session.id);
  return sessions.filter((session) => session.id !== rootId && ids.has(session.id));
}

export interface SessionAgentEntry {
  selection: InspectorSelection;
  title: string;
  backend: BackendId;
  status: string;
  active: boolean;
  native: boolean;
  parentTitle?: string;
  startedAt?: number;
  completedAt?: number;
}

/** The status panel includes every descendant and native child, scoped to its conversation. */
export function sessionAgents(
  session: WorkbenchSession,
  sessions: WorkbenchSession[],
  tasks: DelegationTask[],
): SessionAgentEntry[] {
  const children = descendantSessions(sessions, session.id);
  const owners = new Map([session, ...children].map((owner) => [owner.id, owner]));
  const latestTasks = new Map<string, DelegationTask>();
  for (const task of tasks) {
    const previous = latestTasks.get(task.childSessionId);
    if (!previous || task.createdAt >= previous.createdAt)
      latestTasks.set(task.childSessionId, task);
  }
  const entries: SessionAgentEntry[] = children.map((child) => {
    const task = latestTasks.get(child.id);
    const turn = child.activeTurnId
      ? child.turns?.find((item) => item.id === child.activeTurnId)
      : child.turns?.at(-1);
    const activity = turn && (!task || turn.createdAt >= task.createdAt) ? turn : task;
    const status = child.status === "idle" ? (activity?.status ?? child.status) : child.status;
    const active = isActive(child.status);
    const completedAt =
      activity && !active && !isActive(activity.status)
        ? "updatedAt" in activity
          ? activity.updatedAt
          : activity.completedAt
        : undefined;
    return {
      selection: { kind: "child", sessionId: child.id },
      title: child.title,
      backend: child.backend,
      status,
      active,
      native: false,
      parentTitle:
        child.parentSessionId && child.parentSessionId !== session.id
          ? owners.get(child.parentSessionId)?.title
          : undefined,
      startedAt: activity?.createdAt,
      completedAt,
    };
  });
  for (const owner of owners.values()) {
    for (const entry of nativeAgents(owner))
      entries.push({
        selection: { kind: "native", sessionId: owner.id, toolId: entry.id },
        title: entry.title,
        backend: owner.backend,
        status: entry.status,
        active: entry.active && ["running", "pendingInit"].includes(entry.status),
        native: true,
        parentTitle: owner.id !== session.id ? owner.title : undefined,
      });
  }
  return entries.sort((a, b) => Number(b.active) - Number(a.active));
}

export interface NativeAgentEntry {
  id: string;
  sessionId: string;
  title: string;
  instruction: string;
  status: string;
  tools: ToolActivity[];
  messages: NativeAgentMessage[];
  active: boolean;
}

/** Background shells, workflows, MCP calls and a backgrounded main session are tools, not subagents. */
function isAgentTask(task: ToolNativeTask | null): boolean {
  return Boolean(task && task.taskType === "local_agent" && task.subagentType !== "main-session");
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Group native operations by real child identity, not one row per wait/tool call. */
const nativeAgentIndexes = new WeakMap<WorkbenchSession, NativeAgentEntry[]>();

export function nativeAgents(session: WorkbenchSession): NativeAgentEntry[] {
  // IPC snapshots are immutable renderer values. Every answer, the status
  // panel and the inspector share one index until the next snapshot arrives.
  const cached = nativeAgentIndexes.get(session);
  if (cached) return cached;
  const entries = new Map<string, NativeAgentEntry>();
  const current = currentAssistant(session);
  const tools = session.messages.flatMap((message) =>
    (message.tools ?? []).map((tool) => ({
      tool,
      active: message.id === current?.id && !message.outcome && isActive(session.status),
    })),
  );
  function add(
    id: string,
    title: string,
    status: string,
    tool: ToolActivity,
    active: boolean,
    instruction = "",
  ) {
    let entry = entries.get(id);
    if (!entry) {
      entry = {
        id,
        sessionId: session.id,
        title: title || id,
        instruction,
        status: "",
        tools: [],
        messages: [],
        active: false,
      };
      entries.set(id, entry);
    }
    if (title && entry.title === id) entry.title = title;
    if (instruction && !entry.instruction) entry.instruction = instruction;
    if (status) entry.status = status;
    entry.active ||= active;
    if (!entry.tools.some((item) => item.id === tool.id)) entry.tools.push(tool);
  }
  for (const { tool, active } of tools) {
    if (tool.nativeAgent) continue;
    const args = parseToolValue(tool.input);
    const output = parseToolValue(tool.output);
    const agent = toolSubagent(tool.name, args, output);
    const task = toolNativeTask(output);
    if (!agent && !isAgentTask(task)) continue;
    const title = task?.description || agent?.description || agent?.prompt || "";
    const fields = object(args);
    if (fields.type === "collabAgentToolCall") {
      const receivers = Array.isArray(fields.receiverThreadIds)
        ? fields.receiverThreadIds.filter((id): id is string => typeof id === "string")
        : [];
      const ids = new Set([...receivers, ...(agent?.agents.map((item) => item.id) ?? [])]);
      if (!ids.size) ids.add(tool.id);
      for (const id of ids)
        add(
          id,
          title,
          agent?.agents.find((item) => item.id === id)?.status || "",
          tool,
          active,
          agent?.prompt,
        );
    } else {
      add(
        tool.id,
        title || task?.id || tool.name,
        task?.status ||
          (tool.status === "completed" ? "completed" : tool.status === "error" ? "failed" : ""),
        tool,
        active,
        agent?.prompt,
      );
    }
  }
  for (const { tool, active } of tools) {
    if (!tool.nativeAgent) continue;
    const { id, parentToolId, title } = tool.nativeAgent;
    add(parentToolId || id, title || "", "", tool, active);
  }
  for (const message of session.messages) {
    for (const native of message.nativeMessages ?? []) {
      const id = native.parentToolId || native.agentId;
      let entry = entries.get(id);
      if (!entry) {
        entry = {
          id,
          sessionId: session.id,
          title: native.title || id,
          instruction: "",
          status: "",
          tools: [],
          messages: [],
          active: false,
        };
        entries.set(id, entry);
      }
      if (native.title && entry.title === id) entry.title = native.title;
      entry.messages.push(native);
      entry.active ||= message.id === current?.id && !message.outcome && isActive(session.status);
    }
  }
  const result = [...entries.values()].map((entry) => ({
    ...entry,
    // A completed native tool is not proof that its child has completed.
    status:
      !entry.active && ["running", "pendingInit"].includes(entry.status)
        ? "unconfirmed"
        : entry.status || (entry.active ? "running" : "unconfirmed"),
  }));
  nativeAgentIndexes.set(session, result);
  return result;
}
