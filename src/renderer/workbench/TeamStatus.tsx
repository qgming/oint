import { Popover } from "@base-ui/react/popover";
import {
  ArrowRight,
  ChevronDown,
  Play,
  ScrollText,
  Square,
  UserRound,
  UsersRound,
} from "lucide-react";
import { type RefObject, useEffect, useId, useMemo, useRef, useState } from "react";
import { Markdown } from "@/renderer/components/markdown";
import { Button } from "@/renderer/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/renderer/components/ui/tooltip";
import {
  BACKEND_LABELS,
  builtinToolEnabled,
  type Team,
  type TeamDetail,
  type TeamMemberStatus,
  type WorkbenchApi,
  type WorkbenchSession,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import { AgentIcon } from "./AgentIcon";
import type { UIStrings } from "./strings";
import { TEAM_GRAPH_RADIUS, TEAM_GRAPH_SIZE, teamGraph } from "./team-graph";

const TEAM_PANEL_GAP = 12;
const NO_MESSAGES: TeamDetail["messages"] = [];

interface TeamReplay {
  teamId: string;
  graph: ReturnType<typeof teamGraph>;
  index: number;
  duration: number;
}

interface TeamReading {
  teamId: string;
  messageId?: string;
  view: "message" | "minutes" | null;
}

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

function teamStatusLabel(team: Team, text: UIStrings): string {
  if (team.status === "closed") return text.teamClosed;
  if (team.status === "paused") return text.teamPaused;
  return text.teamActive;
}

/** The same communication map is available from every member's conversation. */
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
  const graphId = useId();
  const readingId = useId();
  const team = useMemo(() => {
    if (session.teamId) return snapshot.teams.find((item) => item.id === session.teamId);
    return snapshot.teams.find(
      (item) => item.leadSessionId === session.id && item.status !== "closed",
    );
  }, [session.teamId, session.id, snapshot.teams]);
  const teamId = team?.id;
  const updatedAt = team?.updatedAt;
  const visible =
    Boolean(team) ||
    (builtinToolEnabled(snapshot.settings.tools, "teams") && !session.parentSessionId);
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState<{ teamId: string; detail: TeamDetail }>();
  const [failedTeamId, setFailedTeamId] = useState<string>();
  const [retry, setRetry] = useState(0);
  const [replay, setReplay] = useState<TeamReplay | null>(null);
  const [reading, setReading] = useState<TeamReading | null>(null);

  useEffect(() => {
    if (!replay) return;
    if (!open || replay.teamId !== teamId) {
      setReplay(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setReplay((current) => {
        if (current !== replay) return current;
        return current.index + 1 < current.graph.edges.length
          ? { ...current, index: current.index + 1 }
          : null;
      });
    }, replay.duration);
    return () => window.clearTimeout(timer);
  }, [open, teamId, replay]);

  // Team metadata revisions announce mailbox changes. Ignore reads from a closed
  // panel or a previous team so they cannot overwrite a newer graph.
  // biome-ignore lint/correctness/useExhaustiveDependencies: revisions and retry re-read the on-demand mailbox.
  useEffect(() => {
    if (!open || !teamId) return;
    let ignore = false;
    setFailedTeamId(undefined);
    void api.teamDetail(teamId).then(
      (detail) => {
        if (!ignore) setLoaded({ teamId, detail });
      },
      (error) => {
        if (ignore) return;
        setFailedTeamId(teamId);
        reportError(error);
      },
    );
    return () => {
      ignore = true;
    };
  }, [api, open, teamId, updatedAt, retry, reportError]);

  const detail = loaded?.teamId === teamId ? loaded?.detail : undefined;
  const messages = detail?.messages ?? NO_MESSAGES;
  const graph = useMemo(() => teamGraph(team?.members ?? [], messages), [team?.members, messages]);
  // Hold the timeline and geometry steady while new mail arrives in the background.
  const activeReplay = open && replay?.teamId === teamId ? replay : null;
  const displayedGraph = activeReplay?.graph ?? graph;
  const displayedEdges = activeReplay
    ? displayedGraph.edges.slice(0, activeReplay.index + 1)
    : displayedGraph.edges;
  const drawingEdge = activeReplay ? displayedGraph.edges[activeReplay.index] : undefined;
  const replayLabel = activeReplay ? text.teamStopReplay : text.teamReplay;
  const minutes = team?.minutes ?? detail?.minutes;
  const currentReading = reading?.teamId === teamId ? reading : null;
  const selectedMessage = messages.find((message) => message.id === currentReading?.messageId);
  const readingMessage = currentReading?.view === "message" ? selectedMessage : undefined;
  const readingMinutes = currentReading?.view === "minutes" && Boolean(minutes);
  const senderName = (name: string) => (name === "user" ? text.you : name);
  const messageTime = (createdAt: number) =>
    new Date(createdAt).toLocaleString(snapshot.settings.language, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  const failed = Boolean(teamId && failedTeamId === teamId);
  const loading = Boolean(team && !detail && !failed);

  if (!visible) return null;

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setReading(null);
      }}
    >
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
        <UsersRound size={16} aria-hidden="true" />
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
            initialFocus={(interaction) => interaction === "keyboard"}
          >
            <div className="wb-team-panel-head">
              <span className="wb-team-title">
                <UsersRound size={16} aria-hidden="true" />
                {text.teamPanelTitle}
              </span>
              {team && (
                <div className="wb-team-panel-actions">
                  <span className="wb-team-status" data-status={team.status}>
                    {teamStatusLabel(team, text)}
                  </span>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          variant="unstyled"
                          size="unstyled"
                          className="wb-icon-button wb-status-icon-button"
                          aria-label={replayLabel}
                          aria-pressed={Boolean(activeReplay)}
                          disabled={
                            !activeReplay && (loading || failed || graph.edges.length === 0)
                          }
                          onClick={() => {
                            if (activeReplay) setReplay(null);
                            else {
                              setReading(null);
                              setReplay({
                                teamId: team.id,
                                graph,
                                index: 0,
                                duration: Math.max(120, Math.min(600, 30_000 / graph.edges.length)),
                              });
                            }
                          }}
                        />
                      }
                    >
                      {activeReplay ? <Square size={14} /> : <Play size={14} />}
                    </TooltipTrigger>
                    <TooltipContent>{replayLabel}</TooltipContent>
                  </Tooltip>
                </div>
              )}
            </div>
            {!team ? (
              <p className="wb-team-empty">{text.teamAskLead}</p>
            ) : (
              <div className="wb-team-body">
                <div className="wb-team-graph-frame">
                  <fieldset
                    className="wb-team-graph"
                    aria-label={text.teamGraph}
                    aria-busy={loading}
                  >
                    {/* biome-ignore lint/a11y/useSemanticElements: SVG groups expose interactive paths without hiding them behind an image role. */}
                    <svg
                      key={activeReplay ? "replay" : "live"}
                      viewBox={`0 0 ${TEAM_GRAPH_SIZE} ${TEAM_GRAPH_SIZE}`}
                      className="wb-team-edges"
                      role="group"
                      aria-label={text.teamActivity}
                    >
                      <title>{text.teamActivity}</title>
                      <defs>
                        {displayedGraph.nodes.map((node, index) => (
                          <marker
                            key={node.id}
                            id={`${graphId}-arrow-${index}`}
                            viewBox="0 0 8 8"
                            refX="7"
                            refY="4"
                            markerWidth="6"
                            markerHeight="6"
                            orient="auto-start-reverse"
                            markerUnits="userSpaceOnUse"
                          >
                            <path d="M 1 1 L 7 4 L 1 7 Z" fill={node.color} />
                          </marker>
                        ))}
                        {drawingEdge && activeReplay && (
                          <mask
                            id={`${graphId}-replay`}
                            maskUnits="userSpaceOnUse"
                            x="0"
                            y="0"
                            width={TEAM_GRAPH_SIZE}
                            height={TEAM_GRAPH_SIZE}
                          >
                            <path
                              key={drawingEdge.message.id}
                              d={drawingEdge.path}
                              pathLength={1}
                              className="wb-team-edge-reveal"
                              style={{ animationDuration: `${activeReplay.duration}ms` }}
                            />
                          </mask>
                        )}
                      </defs>
                      <circle
                        cx={TEAM_GRAPH_SIZE / 2}
                        cy={TEAM_GRAPH_SIZE / 2}
                        r={TEAM_GRAPH_RADIUS}
                        className="wb-team-orbit"
                      />
                      {displayedEdges.map((edge) => {
                        const selected = readingMessage?.id === edge.message.id;
                        const select = () => {
                          setReplay(null);
                          setReading({
                            teamId: team.id,
                            messageId: edge.message.id,
                            view: "message",
                          });
                        };
                        return (
                          // biome-ignore lint/a11y/useSemanticElements: An SVG path group needs button semantics and keyboard handling; HTML buttons cannot contain these paths.
                          <g
                            key={edge.message.id}
                            className="wb-team-edge"
                            role="button"
                            tabIndex={0}
                            aria-label={`${text.teamViewMessage}: ${senderName(edge.message.from)} → ${senderName(edge.message.to)} · ${messageTime(edge.message.createdAt)}`}
                            aria-expanded={selected}
                            aria-controls={selected ? readingId : undefined}
                            data-selected={selected}
                            onClick={select}
                            onKeyDown={(event) => {
                              if (event.key !== "Enter" && event.key !== " ") return;
                              event.preventDefault();
                              select();
                            }}
                          >
                            <path
                              d={edge.path}
                              className="wb-team-edge-line"
                              data-message-id={edge.message.id}
                              data-from={edge.message.from}
                              data-to={edge.message.to}
                              data-pending={edge.message.deliveredAt === undefined}
                              data-drawing={edge === drawingEdge}
                              style={{ color: edge.from.color }}
                              mask={edge === drawingEdge ? `url(#${graphId}-replay)` : undefined}
                              markerEnd={`url(#${graphId}-arrow-${displayedGraph.nodes.indexOf(edge.from)})`}
                            />
                            <path
                              d={edge.path}
                              className="wb-team-edge-hit"
                              vectorEffect="non-scaling-stroke"
                            />
                          </g>
                        );
                      })}
                    </svg>
                    {displayedGraph.nodes.map((node) => {
                      const member = node.member;
                      const status = member
                        ? memberStatusLabel(member.status, text)
                        : text.teamFormerMember;
                      const name = member
                        ? member.name
                        : node.name === "user"
                          ? text.you
                          : node.name;
                      const label = member
                        ? `${member.name} · ${BACKEND_LABELS[member.backend]} · ${status}`
                        : `${name} · ${status}`;
                      return (
                        <Tooltip key={node.id}>
                          <TooltipTrigger
                            render={
                              <Button
                                variant="unstyled"
                                size="unstyled"
                                className="wb-team-node"
                                style={{
                                  left: `${(node.x / TEAM_GRAPH_SIZE) * 100}%`,
                                  top: `${(node.y / TEAM_GRAPH_SIZE) * 100}%`,
                                  borderColor: node.color,
                                }}
                                data-current={member?.sessionId === session.id}
                                data-external={!member}
                                aria-label={
                                  member ? `${text.teamOpenConversation}: ${label}` : name
                                }
                                aria-current={member?.sessionId === session.id ? "page" : undefined}
                                aria-disabled={!member}
                                onClick={() => {
                                  if (!member) return;
                                  setOpen(false);
                                  setReading(null);
                                  onSelect(member.sessionId);
                                }}
                              />
                            }
                          >
                            {member ? (
                              <AgentIcon backend={member.backend} size={22} />
                            ) : (
                              <UserRound size={20} aria-hidden="true" />
                            )}
                            {member && (
                              <span
                                className="wb-team-node-dot"
                                data-status={member.status}
                                aria-hidden="true"
                              />
                            )}
                          </TooltipTrigger>
                          <TooltipContent role="tooltip" className="flex-col items-start gap-1">
                            <strong className="break-words">{name}</strong>
                            <span className="opacity-75">
                              {member?.role === "lead"
                                ? `${text.teamLead} · ${status}`
                                : !member && node.name === "user"
                                  ? ""
                                  : status}
                            </span>
                            {member && (
                              <span className="break-words opacity-75">
                                {BACKEND_LABELS[member.backend]}
                                {member.model ? ` · ${member.model}` : ""}
                              </span>
                            )}
                          </TooltipContent>
                        </Tooltip>
                      );
                    })}
                  </fieldset>
                </div>
                {failed && (
                  <div className="wb-team-load-error" role="alert">
                    <span>{text.teamLoadFailed}</span>
                    <button type="button" onClick={() => setRetry((value) => value + 1)}>
                      {text.retry}
                    </button>
                  </div>
                )}
                {!loading && !failed && messages.length === 0 && (
                  <p className="wb-team-empty">
                    {team.members.length === 1 ? text.teamOnlyLead : text.teamNoMessages}
                  </p>
                )}
                {(minutes || selectedMessage) && (
                  <div className="wb-team-reading">
                    <div className="wb-team-reading-controls">
                      {selectedMessage && (
                        <button
                          type="button"
                          className="wb-team-reading-toggle wb-team-message-toggle"
                          aria-label={`${text.teamViewMessage}: ${senderName(selectedMessage.from)} → ${senderName(selectedMessage.to)}`}
                          aria-expanded={Boolean(readingMessage)}
                          aria-controls={readingId}
                          onClick={() =>
                            setReading({
                              teamId: team.id,
                              messageId: selectedMessage.id,
                              view: readingMessage ? null : "message",
                            })
                          }
                        >
                          <span>{senderName(selectedMessage.from)}</span>
                          <ArrowRight size={13} aria-hidden="true" />
                          <span>{senderName(selectedMessage.to)}</span>
                          <ChevronDown
                            className="wb-team-reading-chevron"
                            size={13}
                            aria-hidden="true"
                          />
                        </button>
                      )}
                      {minutes && (
                        <button
                          type="button"
                          className="wb-team-reading-toggle wb-team-minutes-toggle"
                          aria-expanded={readingMinutes}
                          aria-controls={readingId}
                          onClick={() =>
                            setReading({
                              teamId: team.id,
                              messageId: selectedMessage?.id,
                              view: readingMinutes ? null : "minutes",
                            })
                          }
                        >
                          <ScrollText size={14} aria-hidden="true" />
                          <span>{text.teamMinutes}</span>
                          <ChevronDown
                            className="wb-team-reading-chevron"
                            size={13}
                            aria-hidden="true"
                          />
                        </button>
                      )}
                    </div>
                    {(readingMessage || readingMinutes) && (
                      <section
                        key={readingMessage?.id ?? "minutes"}
                        id={readingId}
                        className="wb-team-reading-content"
                        aria-label={readingMessage ? text.teamActivity : text.teamMinutes}
                        // biome-ignore lint/a11y/noNoninteractiveTabindex: The bounded reading pane must support keyboard scrolling.
                        tabIndex={0}
                      >
                        {readingMessage && (
                          <time
                            className="wb-team-message-time"
                            dateTime={new Date(readingMessage.createdAt).toISOString()}
                          >
                            {messageTime(readingMessage.createdAt)}
                          </time>
                        )}
                        <div className="wb-team-markdown">
                          <Markdown mode="static" isAnimating={false}>
                            {readingMessage?.text ?? minutes ?? ""}
                          </Markdown>
                        </div>
                      </section>
                    )}
                  </div>
                )}
              </div>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
