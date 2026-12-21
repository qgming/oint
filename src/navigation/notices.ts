import { statusTone } from "../design/status-dot";
import { t } from "../i18n";
import { isActive } from "./navigation";

export type SessionNotice = "completed" | "attention" | "failed";
export type SessionNotices = Readonly<Record<string, SessionNotice>>;
type ObservedSession = { id: string; status: string; archived?: boolean; collaborationRootId?: string | null };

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

export function createNavNoticeRegistry() {
  let initialized = false;
  let previous = new Map<string, string>();
  let notices: SessionNotices = {};
  const acknowledge = (id: string): SessionNotices => {
    if (!(id in notices)) return notices;
    const next = { ...notices };
    delete next[id];
    notices = next;
    return notices;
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
        current.set(session.id, session.status);
        if (session.id === selectedSessionId || session.archived || session.collaborationRootId) {
          setNotice(session.id);
          continue;
        }
        const tone = statusTone(session.status);
        if (!initialized) {
          if (tone === "attention") setNotice(session.id, "attention");
          else if (tone === "failed") setNotice(session.id, "failed");
          continue;
        }
        if (previous.get(session.id) === session.status) continue;
        if (tone === "attention") setNotice(session.id, "attention");
        else if (tone === "failed") setNotice(session.id, "failed");
        else if (["completed", "complete", "succeeded", "success"].includes(session.status)) setNotice(session.id, "completed");
        else if (tone === "running") setNotice(session.id);
        else if (["idle", "active"].includes(session.status) && isActive(previous.get(session.id) ?? "")) setNotice(session.id, "completed");
        else if (["cancelled", "stopped", "closed"].includes(session.status)) setNotice(session.id);
      }
      for (const id of Object.keys(next)) if (!current.has(id)) setNotice(id);
      previous = current;
      initialized = initialized || sessions.length > 0;
      notices = next;
      return notices;
    },
    acknowledge,
    reset() { initialized = false; previous = new Map(); notices = {}; },
  };
}
