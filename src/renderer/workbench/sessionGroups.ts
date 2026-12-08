import type { WorkbenchSession } from "@/shared/workbench";
import { isActive } from "./strings";

export type ProjectSessions = { visible: WorkbenchSession[]; active: boolean };
export const emptyProjectSessions: ProjectSessions = { visible: [], active: false };

export function isSidebarSession(session: WorkbenchSession, query = "") {
  return (
    session.archivedAt === undefined &&
    !session.parentSessionId &&
    !session.teamLeadSessionId &&
    session.teamRole !== "teammate" &&
    (!query || session.title.toLocaleLowerCase().includes(query))
  );
}

// Hidden team members and delegated children still count as active for removal.
export function indexProjectSessions(sessions: WorkbenchSession[], query: string) {
  const result = new Map<string, ProjectSessions>();
  for (const session of sessions) {
    let group = result.get(session.projectId);
    if (!group) {
      group = { visible: [], active: false };
      result.set(session.projectId, group);
    }
    if (isSidebarSession(session, query)) group.visible.push(session);
    if (isActive(session.status)) group.active = true;
  }
  for (const group of result.values()) group.visible.sort((a, b) => b.updatedAt - a.updatedAt);
  return result;
}

export type SessionDateGroup = {
  id: string;
  period: "today" | "yesterday" | "last7Days" | "last30Days" | "month";
  timestamp: number;
  sessions: WorkbenchSession[];
};

export function groupSessionsByDate(sessions: WorkbenchSession[], query: string, now: number) {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const daysAgo = (days: number) => {
    const date = new Date(today);
    date.setDate(date.getDate() - days);
    return date.getTime();
  };
  // Calendar days, including today, keep the ranges stable across DST changes.
  const boundaries = [
    ["today", today.getTime()],
    ["yesterday", daysAgo(1)],
    ["last7Days", daysAgo(6)],
    ["last30Days", daysAgo(29)],
  ] as const;
  const groups = new Map<string, SessionDateGroup>();
  const visible = sessions
    .filter((session) => isSidebarSession(session, query))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  for (const session of visible) {
    const date = new Date(session.updatedAt);
    const period = boundaries.find(([, start]) => session.updatedAt >= start)?.[0] ?? "month";
    const id =
      period === "month"
        ? `month:${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`
        : period;
    const group = groups.get(id);
    if (group) group.sessions.push(session);
    else groups.set(id, { id, period, timestamp: session.updatedAt, sessions: [session] });
  }
  return [...groups.values()];
}
