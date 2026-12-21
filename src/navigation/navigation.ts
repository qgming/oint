import type { Project, Session } from "../workbench";

const ACTIVE_STATUSES = new Set(["running", "awaitingApproval", "waiting-approval", "queued", "waiting-child", "stopping"]);
const compareSessions = (first: Session, second: Session) => second.updatedAt - first.updatedAt || first.id.localeCompare(second.id);

export function isActive(status: string): boolean {
  return ACTIVE_STATUSES.has(status);
}

export function visibleSessions(
  sessions: readonly Session[],
  query = "",
  archived = false,
  projects: readonly Project[] = [],
): Session[] {
  const normalized = query.trim().toLocaleLowerCase();
  const matchedProjects = new Set(normalized ? projects
    .filter((project) => project.name.toLocaleLowerCase().includes(normalized))
    .map((project) => project.id) : []);
  return sessions
    .filter((session) => !session.collaborationRootId && session.archived === archived && (!normalized
      || session.title.toLocaleLowerCase().includes(normalized)
      || matchedProjects.has(session.projectId)))
    .sort(compareSessions);
}

export interface HistoryGroup {
  id: string;
  label: string;
  sessions: Session[];
}

// Use local calendar boundaries, not 24-hour subtraction (DST changes days).
export function groupHistory(sessions: readonly Session[], now = Date.now()): HistoryGroup[] {
  return groupSortedHistory([...sessions].sort(compareSessions), now);
}

export function groupSortedHistory(sessions: readonly Session[], now = Date.now()): HistoryGroup[] {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const daysAgo = (days: number) => {
    const date = new Date(today);
    date.setDate(date.getDate() - days);
    return date.getTime();
  };
  const boundaries = [
    { id: "today", label: "今天", start: today.getTime() },
    { id: "yesterday", label: "昨天", start: daysAgo(1) },
    { id: "week", label: "过去 7 天", start: daysAgo(6) },
    { id: "month", label: "过去 30 天", start: daysAgo(29) },
  ];
  const groups = new Map<string, HistoryGroup>();
  for (const session of sessions) {
    const boundary = boundaries.find((item) => session.updatedAt >= item.start);
    const date = boundary ? undefined : new Date(session.updatedAt);
    const id = boundary?.id ?? `${date!.getFullYear()}-${date!.getMonth() + 1}`;
    let group = groups.get(id);
    if (!group) {
      group = { id, label: boundary?.label ?? `${date!.getFullYear()}年${date!.getMonth() + 1}月`, sessions: [] };
      groups.set(id, group);
    }
    group.sessions.push(session);
  }
  return [...groups.values()];
}

// Session status plus the current turn's terminal status from SessionPage.
export function sessionStatus(status: string | null | undefined): string {
  switch (status) {
    case "running": return "执行中";
    case "awaitingApproval":
    case "waiting-approval": return "等待审批";
    case "queued": return "排队中";
    case "waiting-child": return "等待子智能体";
    case "stopping": return "正在停止";
    case "cancelled": return "已取消";
    case "completed": return "已完成";
    case "interrupted": return "已中断";
    case "failed": return "失败";
    default: return "就绪";
  }
}
