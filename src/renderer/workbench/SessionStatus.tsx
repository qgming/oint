import { Popover } from "@base-ui/react/popover";
import { FileDiff, GitBranch, MoreHorizontal, SquareMenu, UsersRound } from "lucide-react";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/renderer/components/ui/button";
import {
  BACKEND_LABELS,
  type BackgroundTask,
  type ProjectDiff,
  type SessionStatus as SessionStatusValue,
  type TaskStatus,
  type WorkbenchApi,
  type WorkbenchSession,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import { AgentIcon } from "./AgentIcon";
import { nativeAgentStatusLabel, statusLabel, type UIStrings } from "./strings";
import {
  type InspectorSelection,
  inspectorSelectionId,
  type SessionAgentEntry,
  sessionAgents,
} from "./subagents";
import { sessionTeam, teamStatusLabel } from "./team-state";
import { WorkspaceOpener } from "./WorkspaceOpener";

const STATUS_PANEL_GAP = 12;
const DIFF_REFRESH_INTERVAL = 2_000;

function stateColor(status: string) {
  if (["error", "failed", "errored", "notFound"].includes(status)) return "error";
  if (status === "waiting-approval") return "attention";
  if (["running", "queued", "waiting-child", "stopping", "pendingInit"].includes(status))
    return "running";
  if (status === "completed") return "completed";
  return "idle";
}

function elapsed(entry: SessionAgentEntry, now: number) {
  const end = entry.active ? now : entry.completedAt;
  if (entry.startedAt === undefined || end === undefined || end < entry.startedAt) return;
  const seconds = Math.floor((end - entry.startedAt) / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

export function SessionStatus({
  anchorRef,
  session,
  api,
  snapshot,
  text,
  onOpen,
  reportError,
  onInspect,
  onOpenDiff,
  onOpenGit,
  onOpenTeam,
}: {
  anchorRef: RefObject<HTMLElement | null>;
  session: WorkbenchSession;
  api: WorkbenchApi;
  snapshot: WorkbenchSnapshot;
  text: UIStrings;
  onOpen?(): void;
  reportError(error: unknown): void;
  onInspect(selection: InspectorSelection | null): void;
  onOpenDiff(): void;
  onOpenGit(): void;
  onOpenTeam(): void;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [diff, setDiff] = useState<ProjectDiff | null>(null);
  const [background, setBackground] = useState<BackgroundTask[] | null>(null);
  const [backgroundError, setBackgroundError] = useState(false);
  const backgroundRequest = useRef<{
    api: WorkbenchApi;
    sessionId: string;
    promise: Promise<BackgroundTask[]>;
  } | null>(null);
  useEffect(() => {
    if (!open) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setBackground(null);
    setBackgroundError(false);
    const refresh = () => {
      let request = backgroundRequest.current;
      if (!request || request.api !== api || request.sessionId !== session.id) {
        request = { api, sessionId: session.id, promise: api.backgroundTasks(session.id) };
        backgroundRequest.current = request;
      }
      const current = request;
      void current.promise
        .then(
          (tasks) => {
            if (active) {
              setBackground(tasks);
              setBackgroundError(false);
            }
          },
          () => {
            if (active) setBackgroundError(true);
          },
        )
        .finally(() => {
          if (backgroundRequest.current === current) backgroundRequest.current = null;
          if (active) timer = setTimeout(refresh, DIFF_REFRESH_INTERVAL);
        });
    };
    refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, open, session.id]);
  const diffRequest = useRef<{
    api: WorkbenchApi;
    sessionId: string;
    promise: Promise<ProjectDiff>;
  } | null>(null);
  useEffect(() => {
    if (!open) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setDiff(null);
    function refresh() {
      // A stream snapshot can arrive every few milliseconds. Poll only while
      // open, and reuse a pending scan when the panel is closed and reopened.
      let request = diffRequest.current;
      if (!request || request.api !== api || request.sessionId !== session.id) {
        request = { api, sessionId: session.id, promise: api.projectDiff(session.id) };
        diffRequest.current = request;
      }
      const current = request;
      void current.promise
        .then(
          (next) => {
            if (active) setDiff(next);
          },
          () => {},
        )
        .finally(() => {
          if (diffRequest.current === current) diffRequest.current = null;
          if (active) timer = setTimeout(refresh, DIFF_REFRESH_INTERVAL);
        });
    }
    refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, open, session.id]);
  const entries = useMemo(
    () => sessionAgents(session, snapshot.sessions, snapshot.tasks),
    [session, snapshot.sessions, snapshot.tasks],
  );
  const running = entries.filter((entry) => entry.active).length;
  const ticking = entries.some((entry) => entry.active && entry.startedAt !== undefined);
  useEffect(() => {
    if (!open || !ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [open, ticking]);
  const status = statusLabel(session.status, snapshot.settings.language);
  const team = useMemo(() => sessionTeam(session, snapshot.teams), [session, snapshot.teams]);
  const gitState = diff?.git ? diff.gitState : undefined;
  const branchName = gitState?.branch ?? gitState?.head ?? "";
  const sync = gitState
    ? [
        gitState.ahead > 0 ? `↑${gitState.ahead}` : "",
        gitState.behind > 0 ? `↓${gitState.behind}` : "",
      ]
        .filter(Boolean)
        .join(" ")
    : "";
  const gitDetail = [gitState?.upstream ?? "", sync].filter(Boolean).join(" ");
  const branchTitle = [
    gitState?.branch ? "" : text.detachedHead,
    branchName,
    gitState?.upstream ?? "",
    sync,
    gitState && gitState.staged > 0
      ? text.stagedCount.replace("{count}", String(gitState.staged))
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
  function inspect(selection: InspectorSelection | null) {
    setOpen(false);
    onInspect(selection);
  }

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (next) onOpen?.();
        setOpen(next);
      }}
    >
      <Popover.Trigger
        render={
          <Button
            ref={triggerRef}
            variant="unstyled"
            size="unstyled"
            className="wb-icon-button wb-status-trigger"
            aria-label={text.sessionStatus}
            title={text.sessionStatus}
          />
        }
      >
        <SquareMenu size={16} />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          anchor={anchorRef}
          side="bottom"
          align="end"
          alignOffset={STATUS_PANEL_GAP}
          sideOffset={() => {
            // The header anchor ends at the inspector divider when the sidebar is open.
            const headerBottom = anchorRef.current?.getBoundingClientRect().bottom ?? 0;
            const buttonBottom = triggerRef.current?.getBoundingClientRect().bottom ?? headerBottom;
            return STATUS_PANEL_GAP + buttonBottom - headerBottom;
          }}
          collisionPadding={STATUS_PANEL_GAP}
          collisionAvoidance={{ side: "none", align: "shift", fallbackAxisSide: "none" }}
          className="wb-status-positioner"
        >
          <Popover.Popup className="wb-status-panel" aria-label={text.sessionStatus}>
            <div className="wb-status-section">
              <div className="wb-status-row">
                <AgentIcon backend={session.backend} size={16} />
                <span className="wb-status-name">{BACKEND_LABELS[session.backend]}</span>
                <span className="wb-status-value wb-status-current">
                  <span className="wb-status-dot" data-state={stateColor(session.status)} />
                  {status}
                </span>
              </div>
              {team && (
                <Button
                  variant="unstyled"
                  size="unstyled"
                  className="wb-status-row wb-status-action wb-status-team"
                  aria-label={`${text.teamPanelTitle}: ${teamStatusLabel(team, text)}`}
                  title={team.name}
                  onClick={() => {
                    setOpen(false);
                    onOpenTeam();
                  }}
                >
                  <UsersRound size={16} />
                  <span className="wb-status-name">{text.teamPanelTitle}</span>
                  <span className="wb-status-value wb-team-status" data-status={team.status}>
                    {teamStatusLabel(team, text)}
                  </span>
                </Button>
              )}
            </div>
            <div className="wb-status-section">
              <WorkspaceOpener
                api={api}
                sessionId={session.id}
                text={text}
                reportError={reportError}
              />
            </div>
            {gitState && branchName && (
              <div className="wb-status-section">
                <Button
                  variant="unstyled"
                  size="unstyled"
                  className="wb-status-row wb-status-action"
                  aria-label={`${text.branch}: ${branchName}${sync ? ` · ${sync}` : ""}`}
                  title={branchTitle}
                  onClick={() => {
                    setOpen(false);
                    onOpenGit();
                  }}
                >
                  <GitBranch size={16} />
                  <span className="wb-status-name">{branchName}</span>
                  <span className="wb-status-value wb-status-git">{gitDetail}</span>
                </Button>
              </div>
            )}
            <section className="wb-status-section" aria-label={text.projectDiff}>
              <Button
                variant="unstyled"
                size="unstyled"
                className="wb-status-row wb-status-action"
                aria-label={
                  diff && !diff.git
                    ? text.notGitRepository
                    : `${text.projectDiff}: +${diff?.added ?? 0} −${diff?.removed ?? 0}`
                }
                title={
                  diff && !diff.git
                    ? text.notGitRepository
                    : `${text.projectDiff}: +${diff?.added ?? 0} −${diff?.removed ?? 0}`
                }
                onClick={() => {
                  setOpen(false);
                  onOpenDiff();
                }}
              >
                <FileDiff size={16} />
                <span className="wb-status-name">{text.projectDiff}</span>
                <span className="wb-status-value wb-status-diff" aria-busy={!diff}>
                  {diff ? (
                    diff.git ? (
                      <>
                        <span data-kind="added">+{diff.added}</span>
                        <span data-kind="removed">−{diff.removed}</span>
                      </>
                    ) : (
                      "—"
                    )
                  ) : (
                    "…"
                  )}
                </span>
              </Button>
            </section>
            {entries.length > 0 && (
              <section className="wb-status-section wb-status-agents" aria-label={text.subagents}>
                <div className="wb-status-agents-heading">
                  <h2>
                    {text.subagents}
                    <span>
                      {" · "}
                      {(running ? text.runningAgents : text.totalAgents).replace(
                        "{count}",
                        String(running || entries.length),
                      )}
                    </span>
                  </h2>
                  <Button
                    variant="unstyled"
                    size="unstyled"
                    className="wb-icon-button wb-status-icon-button"
                    aria-label={text.viewAllAgents}
                    title={text.viewAllAgents}
                    onClick={() => inspect(null)}
                  >
                    <MoreHorizontal size={14} />
                  </Button>
                </div>
                <div className="wb-status-agent-list">
                  {entries.map((entry) => {
                    const label = entry.native
                      ? entry.status === "unconfirmed"
                        ? text.toolUnconfirmed
                        : nativeAgentStatusLabel(entry.status, text)
                      : statusLabel(
                          entry.status as SessionStatusValue | TaskStatus,
                          snapshot.settings.language,
                        );
                    const detail = [
                      BACKEND_LABELS[entry.backend],
                      entry.native ? text.nativeAgent : "",
                      entry.parentTitle ? `↳ ${entry.parentTitle}` : "",
                      label,
                    ]
                      .filter(Boolean)
                      .join(" · ");
                    return (
                      <Button
                        key={inspectorSelectionId(entry.selection)}
                        variant="unstyled"
                        size="unstyled"
                        className="wb-status-row wb-status-action wb-status-agent"
                        aria-label={`${entry.title} · ${detail}`}
                        title={`${entry.title}\n${detail}`}
                        onClick={() => inspect(entry.selection)}
                      >
                        <span className="wb-status-avatar">
                          <AgentIcon backend={entry.backend} size={16} />
                          <span
                            className="wb-status-dot"
                            data-state={stateColor(entry.status)}
                            aria-hidden="true"
                          />
                        </span>
                        <span className="wb-status-name">{entry.title}</span>
                        <span className="wb-status-value" title={label}>
                          {elapsed(entry, now) ?? label}
                        </span>
                      </Button>
                    );
                  })}
                </div>
              </section>
            )}
            <section
              className="wb-status-section wb-status-agents"
              aria-label={text.backgroundTasks}
            >
              <div className="wb-status-agents-heading">
                <h2>{text.backgroundTasks}</h2>
              </div>
              <div className="wb-status-agent-list">
                {backgroundError ? (
                  <div className="wb-status-row">{text.backgroundTasksUnavailable}</div>
                ) : background === null ? (
                  <div className="wb-status-row" aria-busy="true">
                    …
                  </div>
                ) : !background.length ? (
                  <div className="wb-status-row">{text.noBackgroundTasks}</div>
                ) : (
                  background.map((task) => (
                    <div
                      key={task.id}
                      className="wb-status-row"
                      title={`${BACKEND_LABELS[task.backend]} · PID ${task.pid}`}
                    >
                      <AgentIcon backend={task.backend} size={16} />
                      <span className="wb-status-name">
                        {task.name} · {task.pid}
                      </span>
                      <span className="wb-status-value wb-status-current">
                        <span
                          className="wb-status-dot"
                          data-state={task.status === "running" ? "running" : "idle"}
                        />
                        {task.status === "running" ? text.backgroundRunning : text.backgroundExited}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </section>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
