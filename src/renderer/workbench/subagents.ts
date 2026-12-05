import { createContext } from "react";
import type { NativeAgentMessage, ToolActivity, WorkbenchSession } from "@/shared/workbench";
import { currentAssistant } from "./conversation-runtime";
import { isActive } from "./strings";
import { parseToolValue, toolNativeTask, toolSubagent } from "./tool-details";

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

export function descendantSessions(sessions: WorkbenchSession[], rootId: string) {
  const ids = new Set([rootId]);
  for (const parentId of ids)
    for (const session of sessions) if (session.parentSessionId === parentId) ids.add(session.id);
  return sessions.filter((session) => session.id !== rootId && ids.has(session.id));
}

export interface NativeAgentEntry {
  id: string;
  sessionId: string;
  title: string;
  status: string;
  tools: ToolActivity[];
  messages: NativeAgentMessage[];
  active: boolean;
}

export function isSubagentTool(tool: ToolActivity): boolean {
  const args = parseToolValue(tool.input);
  const result = parseToolValue(tool.output);
  return Boolean(
    tool.nativeAgent || toolSubagent(tool.name, args, result) || toolNativeTask(result),
  );
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Group native operations by real child identity, not one row per wait/tool call. */
export function nativeAgents(session: WorkbenchSession): NativeAgentEntry[] {
  const entries = new Map<string, NativeAgentEntry>();
  const current = currentAssistant(session);
  const tools = session.messages.flatMap((message) =>
    (message.tools ?? []).map((tool) => ({
      tool,
      active: message.id === current?.id && !message.outcome && isActive(session.status),
    })),
  );
  function add(id: string, title: string, status: string, tool: ToolActivity, active: boolean) {
    let entry = entries.get(id);
    if (!entry) {
      entry = {
        id,
        sessionId: session.id,
        title: title || id,
        status: "",
        tools: [],
        messages: [],
        active: false,
      };
      entries.set(id, entry);
    }
    if (title && entry.title === id) entry.title = title;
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
    if (!agent && !task) continue;
    const title = task?.description || agent?.description || agent?.prompt || "";
    const fields = object(args);
    if (fields.type === "collabAgentToolCall") {
      const receivers = Array.isArray(fields.receiverThreadIds)
        ? fields.receiverThreadIds.filter((id): id is string => typeof id === "string")
        : [];
      const ids = new Set([...receivers, ...(agent?.agents.map((item) => item.id) ?? [])]);
      if (!ids.size) ids.add(tool.id);
      for (const id of ids)
        add(id, title, agent?.agents.find((item) => item.id === id)?.status || "", tool, active);
    } else {
      add(
        tool.id,
        title || task?.id || tool.name,
        task?.status ||
          (tool.status === "completed" ? "completed" : tool.status === "error" ? "failed" : ""),
        tool,
        active,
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
  return [...entries.values()].map((entry) => ({
    ...entry,
    // A completed native tool is not proof that its child has completed.
    status:
      !entry.active && ["running", "pendingInit"].includes(entry.status)
        ? "unconfirmed"
        : entry.status || (entry.active ? "running" : "unconfirmed"),
  }));
}
