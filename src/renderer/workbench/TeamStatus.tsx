import { Popover } from "@base-ui/react/popover";
import { MessageSquare, Users, UsersRound } from "lucide-react";
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/renderer/components/ui/button";
import type {
  Team,
  TeamDetail,
  TeamMemberStatus,
  WorkbenchApi,
  WorkbenchSession,
  WorkbenchSnapshot,
} from "@/shared/workbench";
import { builtinToolEnabled } from "@/shared/workbench";
import { AgentIcon } from "./AgentIcon";
import type { UIStrings } from "./strings";

const TEAM_PANEL_GAP = 12;

type TeamTab = "members" | "messages";

function memberStatusLabel(status: TeamMemberStatus, text: UIStrings): string {
  switch (status) {
    case "starting":
      return text.teamStarting;
    case "running":
      return text.teamRunning;
    case "waiting":
      return text.teamWaiting;
    case "offline":
      return text.teamOffline;
    case "failed":
      return text.teamFailed;
    case "stopped":
      return text.teamStopped;
    default:
      return text.teamIdle;
  }
}

function memberDotState(status: TeamMemberStatus): "running" | "attention" | "error" | undefined {
  if (status === "running" || status === "starting") return "running";
  if (status === "waiting") return "attention";
  if (status === "failed") return "error";
  return undefined;
}

function teamStatusLabel(team: Team, text: UIStrings): string {
  if (team.status === "closed") return text.teamClosed;
  if (team.status === "paused") return text.teamPaused;
  return text.teamActive;
}

/**
 * Header trigger and read-only popover for the lead's team.
 * Creating members, managing tasks and sending mail happen in the lead conversation.
 */
export function TeamStatus({
  anchorRef,
  session,
  snapshot,
  text,
  api,
  onSelect,
  reportError,
}: {
  anchorRef: RefObject<HTMLElement | null>;
  session: WorkbenchSession;
  snapshot: WorkbenchSnapshot;
  text: UIStrings;
  api: WorkbenchApi;
  onSelect(id: string): void;
  reportError(error: unknown): void;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const team = useMemo(() => {
    if (session.teamId) return snapshot.teams.find((item) => item.id === session.teamId);
    return snapshot.teams.find(
      (item) => item.leadSessionId === session.id && item.status !== "closed",
    );
  }, [session.teamId, session.id, snapshot.teams]);
  const teamId = team?.id;
  const visible =
    Boolean(team) ||
    (builtinToolEnabled(snapshot.settings.tools, "teams") && !session.parentSessionId);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<TeamTab>("members");
  const [detail, setDetail] = useState<TeamDetail>();

  const refresh = useCallback(async () => {
    if (!teamId) {
      setDetail(undefined);
      return;
    }
    try {
      setDetail(await api.teamDetail(teamId));
    } catch (error) {
      reportError(error);
    }
  }, [api, reportError, teamId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: opening or a team metadata revision re-reads the on-demand board.
  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh, team?.updatedAt]);

  if (!visible) return null;

  const teammates = team?.members.filter((member) => member.role === "teammate") ?? [];
  const messages = detail?.messages ?? [];
  const minutes = team?.minutes ?? detail?.minutes;

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        render={
          <Button
            ref={triggerRef}
            variant="unstyled"
            size="unstyled"
            className="wb-icon-button wb-status-trigger wb-team-trigger"
            aria-label={text.teamPanelTitle}
            title={text.teamPanelTitle}
          />
        }
      >
        <UsersRound size={16} />
        {team && (
          <span className="wb-team-trigger-count" data-status={team.status}>
            {team.status === "closed" ? "·" : Math.max(0, teammates.length)}
          </span>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          anchor={anchorRef}
          side="bottom"
          align="end"
          alignOffset={44}
          sideOffset={() => {
            const headerBottom = anchorRef.current?.getBoundingClientRect().bottom ?? 0;
            const buttonBottom = triggerRef.current?.getBoundingClientRect().bottom ?? headerBottom;
            return TEAM_PANEL_GAP + buttonBottom - headerBottom;
          }}
          collisionPadding={TEAM_PANEL_GAP}
          collisionAvoidance={{ side: "none", align: "shift", fallbackAxisSide: "none" }}
          className="wb-status-positioner"
        >
          <Popover.Popup
            className="wb-status-panel wb-team-popover"
            aria-label={text.teamPanelTitle}
          >
            {!team ? (
              <div className="wb-team-start">
                <div className="wb-team-panel-head">
                  <span className="wb-team-title">
                    <Users aria-hidden="true" />
                    <span className="wb-team-title-text">{text.teamPanelTitle}</span>
                  </span>
                </div>
                <p className="wb-team-hint">{text.teamAskLead}</p>
              </div>
            ) : (
              <>
                <div className="wb-team-panel-head">
                  <span className="wb-team-title">
                    <Users aria-hidden="true" />
                    <span className="wb-team-title-text">{text.teamPanelTitle}</span>
                    <span className="wb-team-status" data-status={team.status}>
                      {teamStatusLabel(team, text)}
                    </span>
                  </span>
                  <span className="wb-team-count">
                    {team.members.length} {text.teamMemberCount}
                  </span>
                </div>

                <div className="wb-team-tabs" role="tablist">
                  {(
                    [
                      ["members", text.teamMembers, Users],
                      ["messages", text.teamActivity, MessageSquare],
                    ] as const
                  ).map(([value, label, Icon]) => (
                    <button
                      type="button"
                      role="tab"
                      key={value}
                      aria-selected={tab === value}
                      data-active={tab === value}
                      onClick={() => setTab(value)}
                    >
                      <Icon aria-hidden="true" />
                      {label}
                    </button>
                  ))}
                </div>

                <div className="wb-team-body">
                  {tab === "members" && (
                    <div className="wb-team-section">
                      <div className="wb-status-agents-heading">
                        <h2>
                          {text.teamMembers}
                          <span>{` · ${team.members.length}`}</span>
                        </h2>
                      </div>
                      <div className="wb-status-agent-list wb-team-agent-list">
                        {team.members.map((member) => {
                          const status = memberStatusLabel(member.status, text);
                          const detailText = [member.backend, member.model, status]
                            .filter(Boolean)
                            .join(" · ");
                          return (
                            <Button
                              key={member.id}
                              variant="unstyled"
                              size="unstyled"
                              className="wb-status-row wb-status-action wb-status-agent wb-team-agent"
                              data-current={member.sessionId === session.id}
                              aria-label={`${member.name} · ${detailText}`}
                              title={`${member.name}\n${detailText}`}
                              onClick={() => {
                                setOpen(false);
                                onSelect(member.sessionId);
                              }}
                            >
                              <span className="wb-status-avatar">
                                <AgentIcon backend={member.backend} size={16} />
                                <span
                                  className="wb-status-dot"
                                  data-state={memberDotState(member.status)}
                                  aria-hidden="true"
                                />
                              </span>
                              <span className="wb-status-name">
                                {member.name}
                                {member.role === "lead" && (
                                  <em className="wb-team-lead-badge">{text.teamLead}</em>
                                )}
                              </span>
                              <span className="wb-status-value" title={status}>
                                {status}
                              </span>
                            </Button>
                          );
                        })}
                      </div>
                      {teammates.length === 0 && (
                        <p className="wb-team-empty">{text.teamOnlyLead}</p>
                      )}
                    </div>
                  )}

                  {tab === "messages" && (
                    <div className="wb-team-section">
                      <div className="wb-status-agents-heading">
                        <h2>
                          {text.teamActivity}
                          <span>{` · ${messages.length}`}</span>
                        </h2>
                      </div>
                      {!messages.length ? (
                        <p className="wb-team-empty">{text.teamNoMessages}</p>
                      ) : (
                        <ul className="wb-team-messages">
                          {messages.map((item) => (
                            <li key={item.id}>
                              <span className="wb-team-message-meta">
                                {item.from} → {item.to} ·{" "}
                                {new Date(item.createdAt).toLocaleTimeString()}
                              </span>
                              <p>{item.text}</p>
                            </li>
                          ))}
                        </ul>
                      )}
                      {minutes && (
                        <section className="wb-team-minutes">
                          <h3 className="wb-team-section-title">{text.teamMinutes}</h3>
                          <pre>{minutes}</pre>
                        </section>
                      )}
                    </div>
                  )}
                </div>
              </>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
