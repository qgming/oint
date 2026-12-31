import { statusTone } from "../design/status-dot";
import { t } from "../i18n";
import type { Overview, Session } from "../workbench";
import { isActive, isPrimarySession } from "./navigation";

export type SessionNotice = "completed" | "attention" | "failed";
export type SessionNotices = Readonly<Record<string, SessionNotice>>;
type ObservedSession = { id: string; status: string; archived?: boolean; notice?: string | null } & Parameters<typeof isPrimarySession>[0];

export function navigationActivity(sessions: readonly Session[]) {
  const projectIds = new Set<string>();
  const sessionIds = new Set<string>();
  for (const session of sessions) {
    if (!isActive(session.status)) continue;
    projectIds.add(session.projectId);
    if (session.collaborationRootId) sessionIds.add(session.collaborationRootId);
    else if (session.ownerKind === "side" && session.ownerId) sessionIds.add(session.ownerId);
    else if (isPrimarySession(session)) sessionIds.add(session.id);
  }
  return { projectIds, sessionIds };
}

export function sessionNoticeLabel(notice: SessionNotice): string {
  switch (notice) {
    case "completed": return t("navigation.notice.completed");
    case "attention": return t("navigation.notice.attention");
    case "failed": return t("navigation.notice.failed");
  }
}

export function sessionIndicator(status: string, notice?: SessionNotice, viewed = false): SessionNotice | "loading" | undefined {
  if (viewed) return isActive(status) && statusTone(status) !== "attention" ? "loading" : undefined;
  if (notice) return notice;
  return isActive(status) && statusTone(status) !== "attention" ? "loading" : undefined;
}

type VisibleOwnedTargets = { sideSessionId?: string; boardSessionId?: string; boardProjectId?: string; taskId?: string };
type OwnedNotices = {
  side: SessionNotices;
  boardChat?: SessionNotice;
  board?: { tone: SessionNotice; projectId: string; taskId?: string; sessionId?: string };
};

const ownedPriorities = new Map<string, { tone: SessionNotice; priority: number }>([
  ["awaitingApproval", { tone: "attention", priority: 4 }],
  ["mergeConflict", { tone: "failed", priority: 3 }],
  ["failed", { tone: "failed", priority: 3 }],
  ["interrupted", { tone: "failed", priority: 3 }],
  ["waitingMerge", { tone: "attention", priority: 2 }],
  ["delivered", { tone: "completed", priority: 1 }],
]);

export function createOwnedNoticeRegistry() {
  type Receipt = { updatedAt?: number; archived: boolean };
  let acknowledged = new Map<string, Receipt>();
  return {
    update(overview: Overview, visible: VisibleOwnedTargets): OwnedNotices {
      const projects = new Set(overview.projects.map((project) => project.id));
      const sessions = new Map(overview.sessions.map((session) => [session.id, session]));
      const tasks = new Map<string, Session>();
      const next = new Map<string, Receipt>();
      const side: Record<string, SessionNotice> = {};
      const result: OwnedNotices = { side };
      let priority = 0;

      const consider = (notice: string, projectId: string, taskId?: string, session?: Session, archived = false) => {
        const rank = ownedPriorities.get(notice);
        if (!rank) return;
        const parentId = session?.ownerKind === "side" ? session.ownerId : undefined;
        const viewed = session
          ? session.id === (parentId ? visible.sideSessionId : visible.boardSessionId)
          : !visible.boardSessionId && projectId === visible.boardProjectId && taskId === visible.taskId;
        const key = JSON.stringify([overview.runtimeId, projectId, taskId, parentId, session?.id, notice]);
        const receipt = acknowledged.get(key);
        if ((viewed && !archived) || (receipt && (archived || receipt.archived || receipt.updatedAt === session?.updatedAt))) {
          next.set(key, { updatedAt: session?.updatedAt, archived });
        } else if (archived) {
          return;
        } else if (parentId) {
          side[parentId] = rank.tone;
        } else {
          // The current board's chat can be unread even when another task takes priority in navigation.
          if (!taskId && projectId === visible.boardProjectId) result.boardChat = rank.tone;
          if (rank.priority > priority) {
            priority = rank.priority;
            result.board = { tone: rank.tone, projectId, ...(taskId && { taskId }), ...(session && { sessionId: session.id }) };
          }
        }
      };

      for (const session of overview.sessions) {
        const { ownerKind, ownerId, projectId, notice } = session;
        if (!ownerId || session.collaborationRootId || (projectId && !projects.has(projectId))) continue;
        if (ownerKind === "side") {
          const parent = sessions.get(ownerId);
          if (notice && parent && isPrimarySession(parent) && parent.projectId === projectId) {
            consider(notice, projectId, undefined, session, session.archived || parent.archived);
          }
          continue;
        }
        if (session.archived) continue;
        if (projectId && ownerKind === "board" && ownerId === projectId && notice) {
          consider(notice, projectId, undefined, session);
        } else if (projectId && ownerKind === "task") {
          tasks.set(JSON.stringify([projectId, ownerId]), session);
        }
      }
      for (const { projectId, taskId, sessionId, notice } of overview.boardNotices ?? []) {
        if (!taskId || !projects.has(projectId)) continue;
        const key = JSON.stringify([projectId, taskId]);
        const session = tasks.get(key);
        if (sessionId && session?.id !== sessionId) continue;
        if (notice === "waitingMerge" || notice === "mergeConflict") {
          if (session?.notice !== "awaitingApproval") tasks.delete(key);
          consider(notice, projectId, taskId);
        } else {
          consider(notice, projectId, taskId, session);
        }
      }
      for (const session of tasks.values()) {
        if (session.notice) consider(session.notice, session.projectId, session.ownerId!, session);
      }
      acknowledged = next;
      return result;
    },
  };
}

export function createNavNoticeRegistry(turns?: {
  readLastStatus(id: string): Promise<string | null | undefined>;
  onChange(): void;
}) {
  let initialized = false;
  let previous = new Map<string, string>();
  let notices: SessionNotices = {};
  const pending = new Map<string, Promise<string | null | undefined>>();
  const acknowledge = (id: string): SessionNotices => {
    pending.delete(id);
    if (!(id in notices)) return notices;
    const next = { ...notices };
    delete next[id];
    notices = next;
    return notices;
  };
  const resolveIdle = async (id: string) => {
    if (!turns) return;
    const request = turns.readLastStatus(id);
    pending.set(id, request);
    const status = await request.catch(() => undefined);
    if (pending.get(id) !== request) return;
    pending.delete(id);
    const tone = statusTone(status ?? "");
    if (tone !== "failed" && tone !== "completed") return;
    notices = { ...notices, [id]: tone };
    turns.onChange();
  };
  return {
    update(sessions: readonly ObservedSession[], selectedSessionId?: string | null): SessionNotices {
      const current = new Map<string, string>();
      let next = notices;
      const setNotice = (id: string, notice?: SessionNotice) => {
        if (next[id] === notice) return;
        if (next === notices) next = { ...notices };
        if (notice) (next as Record<string, SessionNotice>)[id] = notice;
        else delete (next as Record<string, SessionNotice>)[id];
      };
      for (const session of sessions) {
        if (!isPrimarySession(session)) continue;
        const status = session.status === "idle" && session.notice ? session.notice : session.status;
        current.set(session.id, status);
        if (session.id === selectedSessionId || session.archived) {
          pending.delete(session.id);
          setNotice(session.id);
          continue;
        }
        const tone = statusTone(status);
        if (!initialized) {
          if (tone === "attention") setNotice(session.id, "attention");
          else if (tone === "failed") setNotice(session.id, "failed");
          continue;
        }
        const before = previous.get(session.id);
        if (before === status) continue;
        pending.delete(session.id);
        if (tone === "attention") setNotice(session.id, "attention");
        else if (tone === "failed") setNotice(session.id, "failed");
        else if (["completed", "complete", "succeeded", "success", "delivered"].includes(status)) setNotice(session.id, "completed");
        else if (tone === "running") setNotice(session.id);
        else if (["idle", "active"].includes(status) && isActive(before ?? "")) {
          if (status === "idle" && turns) {
            setNotice(session.id);
            void resolveIdle(session.id);
          } else setNotice(session.id, "completed");
        } else if (["cancelled", "stopped", "closed"].includes(status)) setNotice(session.id);
      }
      for (const id of pending.keys()) if (!current.has(id)) pending.delete(id);
      for (const id of Object.keys(next)) if (!current.has(id)) setNotice(id);
      previous = current;
      initialized = initialized || current.size > 0;
      notices = next;
      return notices;
    },
    acknowledge,
    reset() { initialized = false; previous.clear(); pending.clear(); notices = {}; },
  };
}
