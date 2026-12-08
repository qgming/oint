import { memo, useEffect, useMemo, useState } from "react";
import type { WorkbenchProject, WorkbenchSession } from "@/shared/workbench";
import { type SessionActions, SessionRow } from "./SessionRow";
import { groupSessionsByDate } from "./sessionGroups";
import { isActive } from "./strings";

function useLocalDay() {
  const [today, setToday] = useState(() => new Date().setHours(0, 0, 0, 0));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      clearTimeout(timer);
      const now = new Date();
      setToday(new Date(now).setHours(0, 0, 0, 0));
      const tomorrow = new Date(now);
      tomorrow.setHours(24, 0, 0, 0);
      timer = setTimeout(refresh, tomorrow.getTime() - now.getTime());
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return today;
}

export const SessionHistory = memo(function SessionHistory({
  sessions,
  projects,
  query,
  selectedId,
  unread,
  menu,
  ...actions
}: SessionActions & {
  sessions: WorkbenchSession[];
  projects: WorkbenchProject[];
  query: string;
  selectedId: string | null;
  unread: ReadonlySet<string>;
  menu: string | null;
}) {
  const today = useLocalDay();
  const groups = useMemo(
    () => groupSessionsByDate(sessions, query, today),
    [sessions, query, today],
  );
  const working = useMemo(
    () => groups.flatMap((group) => group.sessions).filter((session) => isActive(session.status)),
    [groups],
  );
  const projectNames = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects],
  );
  const monthFormat = useMemo(
    () => new Intl.DateTimeFormat(actions.language, { year: "numeric", month: "long" }),
    [actions.language],
  );
  function row(session: WorkbenchSession, section: "working" | "history") {
    const menuKey = `${section}-session:${session.id}`;
    return (
      <SessionRow
        key={session.id}
        session={session}
        projectName={projectNames.get(session.projectId)}
        selected={session.id === selectedId}
        menuKey={menuKey}
        menuOpen={menu === menuKey}
        unread={unread.has(session.id)}
        {...actions}
      />
    );
  }
  return (
    <>
      {working.length > 0 && (
        <section className="wb-working-sessions" aria-label={actions.text.workingSessions}>
          <h2 className="wb-sidebar-section-title">{actions.text.workingSessions}</h2>
          <div className="wb-history-sessions">
            {working.map((session) => row(session, "working"))}
          </div>
        </section>
      )}
      <section className="wb-session-history" aria-label={actions.text.sessionsByTime}>
        {groups.map((group) => (
          <section className="wb-history-group" key={group.id} data-session-period={group.id}>
            <h2 className="wb-sidebar-section-title">
              {group.period === "month"
                ? monthFormat.format(group.timestamp)
                : actions.text[group.period]}
            </h2>
            <div className="wb-history-sessions">
              {group.sessions.map((session) => row(session, "history"))}
            </div>
          </section>
        ))}
        {groups.length === 0 && (
          <p className="wb-history-empty">
            {query ? actions.text.noMatches : actions.text.noSessions}
          </p>
        )}
      </section>
    </>
  );
});
