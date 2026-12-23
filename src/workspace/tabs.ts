export type WorkspaceTab =
  | { id: string; kind: "session"; sessionId: string }
  | { id: string; kind: "pending-session"; projectId: string }
  | { id: string; kind: "kanban-board"; boardId: string }
  | { id: string; kind: "agent-detail"; parentSessionId: string; agentId: string; name: string; backend: string; status?: string }
  | { id: string; kind: "native-agent"; ownerSessionId: string; backend: string; agentId: string; name: string; status?: string };

export const TAB_MAX_TITLE_CHARS = 10;

export function sessionTabId(sessionId: string): string {
  return `session:${sessionId}`;
}

export function pendingSessionTabId(projectId: string): string {
  return `pending:${projectId || "home"}`;
}

export function kanbanBoardTabId(boardId: string): string {
  return `kanban-board:${boardId}`;
}

export function agentDetailTabId(agentId: string): string {
  return `agent:${agentId}`;
}

export function nativeAgentTabId(ownerSessionId: string, backend: string, agentId: string): string {
  return `native-agent:${ownerSessionId}:${backend}:${agentId}`;
}

export function truncateTabTitle(title: string, maxChars = TAB_MAX_TITLE_CHARS): string {
  const trimmed = title.trim();
  const chars = Array.from(trimmed);
  if (chars.length <= maxChars) return trimmed;
  return `${chars.slice(0, maxChars - 1).join("")}…`;
}

export function serializeTabs(tabs: readonly WorkspaceTab[]): string {
  // Only persist durable tabs (sessions and expanded kanban boards).
  const durable = tabs.filter((tab) => tab.kind === "session" || tab.kind === "kanban-board");
  return JSON.stringify(durable);
}

export function parseTabs(raw: string | undefined | null): WorkspaceTab[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const result: WorkspaceTab[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      if (record.kind === "session" && typeof record.sessionId === "string" && record.sessionId) {
        const id = sessionTabId(record.sessionId);
        if (!seen.has(id)) {
          seen.add(id);
          result.push({ id, kind: "session", sessionId: record.sessionId });
        }
      } else if (record.kind === "kanban-board" && typeof record.boardId === "string" && record.boardId) {
        const id = kanbanBoardTabId(record.boardId);
        if (!seen.has(id)) {
          seen.add(id);
          result.push({ id, kind: "kanban-board", boardId: record.boardId });
        }
      }
    }
    return result;
  } catch {
    return [];
  }
}
