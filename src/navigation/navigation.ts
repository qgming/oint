import type { Project, Session } from "../workbench";
import { locale, t } from "../i18n";

const ACTIVE_STATUSES = new Set(["running", "awaitingApproval", "waiting-approval", "queued", "waiting-child", "stopping"]);
const compareSessions = (first: Session, second: Session) => second.updatedAt - first.updatedAt || first.id.localeCompare(second.id);

export function isActive(status: string): boolean {
  return ACTIVE_STATUSES.has(status);
}

export function isPrimarySession(session: { collaborationRootId?: string | null; ownerKind?: string | null }): boolean {
  return !session.collaborationRootId && !session.ownerKind;
}

export function visibleSessions(
  sessions: readonly Session[],
  query = "",
  archived = false,
  projects: readonly Project[] = [],
  hiddenSessionIds?: ReadonlySet<string>,
): Session[] {
  const normalized = query.trim().toLocaleLowerCase();
  const matchedProjects = new Set(normalized ? projects
    .filter((project) => project.name.toLocaleLowerCase().includes(normalized))
    .map((project) => project.id) : []);
  return sessions
    .filter((session) => isPrimarySession(session)
      && !hiddenSessionIds?.has(session.id)
      && session.archived === archived && (!normalized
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
    { id: "today", label: t("navigation.history.today"), start: today.getTime() },
    { id: "yesterday", label: t("navigation.history.yesterday"), start: daysAgo(1) },
    { id: "week", label: t("navigation.history.week"), start: daysAgo(6) },
    { id: "month", label: t("navigation.history.month"), start: daysAgo(29) },
  ];
  const groups = new Map<string, HistoryGroup>();
  for (const session of sessions) {
    const boundary = boundaries.find((item) => session.updatedAt >= item.start);
    const date = boundary ? undefined : new Date(session.updatedAt);
    const id = boundary?.id ?? `${date!.getFullYear()}-${date!.getMonth() + 1}`;
    let group = groups.get(id);
    if (!group) {
      group = { id, label: boundary?.label ?? new Intl.DateTimeFormat(locale(), { year: "numeric", month: "long" }).format(date!), sessions: [] };
      groups.set(id, group);
    }
    group.sessions.push(session);
  }
  return [...groups.values()];
}

// Session status plus the current turn's terminal status from SessionPage.
export function sessionStatus(status: string | null | undefined): string {
  switch (status) {
    case "running": return t("navigation.status.running");
    case "awaitingApproval":
    case "waiting-approval": return t("navigation.status.awaitingApproval");
    case "queued": return t("navigation.status.queued");
    case "waiting-child": return t("navigation.status.waitingChild");
    case "stopping": return t("navigation.status.stopping");
    case "cancelled": return t("navigation.status.cancelled");
    case "completed": return t("navigation.status.completed");
    case "interrupted": return t("navigation.status.interrupted");
    case "failed": return t("navigation.status.failed");
    default: return t("navigation.status.ready");
  }
}
