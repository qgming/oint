import { Tabs } from "@base-ui/react/tabs";
import {
  ArrowLeft,
  Bot,
  ChevronRight,
  FileDiff,
  Files,
  GitBranch,
  Images,
  Plus,
  Square,
  TerminalSquare,
  UsersRound,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Markdown } from "@/renderer/components/markdown";
import { Button } from "@/renderer/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/renderer/components/ui/dropdown-menu";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/renderer/components/ui/trace";
import { truncateLabel } from "@/renderer/lib/utils";
import {
  BACKEND_LABELS,
  type ToolActivity,
  type WorkbenchApi,
  type WorkbenchProject,
  type WorkbenchSession,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import { AgentIcon } from "./AgentIcon";
import { Conversation, type ConversationDraft } from "./Conversation";
import { ProjectDiff } from "./ProjectDiff";
import { ProjectFiles } from "./ProjectFiles";
import { ProjectGit } from "./ProjectGit";
import { ResizableInspector } from "./ResizableInspector";
import { SubagentStatusDot } from "./SubagentAvatar";
import { isActive, nativeAgentStatusLabel, statusLabel, type UIStrings } from "./strings";
import {
  descendantSessions,
  type InspectorSelection,
  inspectorSelectionId,
  nativeAgents,
  SubagentNavigationContext,
} from "./subagents";
import { TeamPanel } from "./TeamPanel";
import { TerminalPane } from "./TerminalPane";
import { ToolDetails } from "./ToolDetails";
import { isImageTool } from "./tool-details";

export type InspectorSurface = "files" | "diff" | "git" | "agents" | "team";
export type InspectorTab = InspectorSurface | "menu";

function NativeExecutionTool({
  api,
  sessionId,
  tool,
  active,
  text,
}: {
  api: WorkbenchApi;
  sessionId: string;
  tool: ToolActivity;
  active: boolean;
  text: UIStrings;
}) {
  const loadImage = useCallback(
    () => api.toolImagePreview(sessionId, tool.id),
    [api, sessionId, tool.id],
  );
  const image = useMemo(
    () => isImageTool(tool.name, tool.input, tool.output),
    [tool.name, tool.input, tool.output],
  );
  const [expanded, setExpanded] = useState<boolean>();
  const details = (
    <ToolDetails
      toolName={tool.name}
      argsText={tool.input}
      result={tool.output}
      running={active && tool.status === "running"}
      loadImage={tool.status === "completed" ? loadImage : undefined}
      text={text}
    />
  );
  if (image && tool.status === "completed")
    return (
      <Trace className="wb-native-tool" aria-label={tool.name}>
        <TraceCollapsible open={expanded ?? true} onOpenChange={setExpanded}>
          <TraceCollapsibleTrigger>
            <TraceLine>
              <TraceIcon>
                <Images />
              </TraceIcon>
              <TraceTitle>
                {tool.name === "imageGeneration" ? text.imageGenerated : text.imageViewed}
              </TraceTitle>
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent>{details}</TraceCollapsibleContent>
        </TraceCollapsible>
      </Trace>
    );
  return (
    <section className="wb-native-tool" aria-label={tool.name}>
      <p className="wb-native-tool-name">{tool.name}</p>
      {details}
    </section>
  );
}

export function RightSidebar({
  open,
  tab,
  selection,
  opened,
  surfaces,
  drafts,
  onDraftChange,
  session,
  project,
  snapshot,
  api,
  text,
  onClose,
  onTabChange,
  onInspect,
  onCloseDetail,
  onCloseSurface,
  onSelect,
  onSelectTeamMember,
  reportError,
}: {
  open: boolean;
  tab: InspectorTab;
  selection: InspectorSelection | null;
  opened: InspectorSelection[];
  surfaces: InspectorSurface[];
  drafts: Record<string, ConversationDraft>;
  onDraftChange: (id: string, draft: ConversationDraft, recover?: boolean) => void;
  session?: WorkbenchSession;
  project?: WorkbenchProject;
  snapshot: WorkbenchSnapshot;
  api: WorkbenchApi;
  text: UIStrings;
  onClose: () => void;
  onTabChange: (tab: InspectorTab) => void;
  onInspect: (selection: InspectorSelection | null) => void;
  onCloseDetail: (selection: InspectorSelection) => void;
  onCloseSurface: (surface: InspectorSurface) => void;
  onSelect: (id: string) => void;
  onSelectTeamMember: (id: string) => void;
  reportError: (error: unknown) => void;
}) {
  const children = useMemo(
    () =>
      (session ? descendantSessions(snapshot.sessions, session.id) : []).sort(
        (a, b) =>
          Number(isActive(b.status)) - Number(isActive(a.status)) || b.updatedAt - a.updatedAt,
      ),
    [snapshot.sessions, session],
  );
  const native = useMemo(
    () => (session ? [session, ...children].flatMap(nativeAgents) : []),
    [session, children],
  );
  const child =
    selection?.kind === "child"
      ? children.find((item) => item.id === selection.sessionId)
      : undefined;
  const nativeOwner =
    selection?.kind === "native"
      ? snapshot.sessions.find((item) => item.id === selection.sessionId)
      : undefined;
  const nativeEntry =
    nativeOwner && selection?.kind === "native"
      ? nativeAgents(nativeOwner).find(
          (item) =>
            item.id === selection.toolId || item.tools.some((tool) => tool.id === selection.toolId),
        )
      : undefined;
  const descendants = new Set(children.map((item) => item.id));
  const tasks = snapshot.tasks.filter((task) => descendants.has(task.childSessionId));
  const childTask = child
    ? tasks
        .filter((task) => task.childSessionId === child.id)
        .sort((a, b) => b.createdAt - a.createdAt)[0]
    : undefined;
  const count = children.length + native.length;
  const title = child?.title || nativeEntry?.title;
  const detailSession = child ?? nativeOwner;
  const detailStatus = child
    ? isActive(child.status)
      ? child.status
      : (childTask?.status ?? child.status)
    : (nativeEntry?.status ?? "unconfirmed");
  const detailStatusLabel = child
    ? statusLabel(
        isActive(child.status) ? child.status : (childTask?.status ?? child.status),
        snapshot.settings.language,
      )
    : detailStatus === "unconfirmed"
      ? text.toolUnconfirmed
      : nativeAgentStatusLabel(detailStatus, text);
  const [terminals, setTerminals] = useState<{ id: string; index: number }[]>([]);
  const [activeTerminal, setActiveTerminal] = useState<string | null>(null);
  const terminalSequence = useRef(0);
  const terminalTab = activeTerminal ? `terminal:${activeTerminal}` : null;
  const activeTab =
    terminalTab ??
    (tab === "menu" ? null : tab === "agents" && selection ? inspectorSelectionId(selection) : tab);
  const viewingTerminal = terminalTab !== null;
  const selectionId = selection ? inspectorSelectionId(selection) : "";
  // External navigation (status panel, inspection) takes over from a terminal tab.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Selection identity is represented by `selectionId`.
  useEffect(() => setActiveTerminal(null), [tab, selectionId]);
  const addButton = useRef<HTMLButtonElement>(null);
  const [surfaceMenuOpen, setSurfaceMenuOpen] = useState(false);
  const header = useRef<HTMLElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Reveal the selected tab after programmatic navigation as well as keyboard input.
  useEffect(() => {
    if (open)
      header.current
        ?.querySelector('[aria-selected="true"]')
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTab, open]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Close transient UI when its workspace or visibility changes.
  useEffect(() => setSurfaceMenuOpen(false), [open, session?.id]);
  function chooseSurface(surface: InspectorSurface) {
    setActiveTerminal(null);
    onTabChange(surface);
    requestAnimationFrame(() =>
      header.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus(),
    );
  }
  const fileOwner = child ?? nativeOwner ?? session;
  const baseProject = snapshot.projects.find((item) => item.id === fileOwner?.projectId) ?? project;
  const fileProject =
    baseProject && fileOwner
      ? { ...baseProject, id: fileOwner.id, path: fileOwner.cwd ?? baseProject.path }
      : baseProject;
  const [fileRoots, setFileRoots] = useState<Record<string, WorkbenchProject>>({});
  useEffect(() => {
    if (fileProject && open && tab === "files")
      setFileRoots((previous) =>
        previous[fileProject.id]?.path === fileProject.path
          ? previous
          : { ...previous, [fileProject.id]: fileProject },
      );
  }, [fileProject, open, tab]);
  function createTerminal() {
    setSurfaceMenuOpen(false);
    const cwd = fileOwner?.cwd ?? project?.path;
    void api
      .createTerminal({ ...(cwd ? { cwd } : {}), cols: 80, rows: 24 })
      .then((info) => {
        terminalSequence.current += 1;
        setTerminals((current) => [...current, { id: info.id, index: terminalSequence.current }]);
        setActiveTerminal(info.id);
        requestAnimationFrame(() =>
          header.current
            ?.querySelector('[aria-selected="true"]')
            ?.scrollIntoView({ block: "nearest", inline: "nearest" }),
        );
      })
      .catch(reportError);
  }
  function closeTerminal(id: string) {
    const index = terminals.findIndex((item) => item.id === id);
    const next = terminals.filter((item) => item.id !== id);
    setTerminals(next);
    if (activeTerminal === id)
      setActiveTerminal(
        next[Math.min(Math.max(index, 0), Math.max(next.length - 1, 0))]?.id ?? null,
      );
    void api.closeTerminal(id).catch(reportError);
  }
  return (
    <>
      <Button
        variant="unstyled"
        size="unstyled"
        className="wb-inspector-scrim"
        hidden={!open}
        aria-label={text.hideInspector}
        onClick={onClose}
      />
      <ResizableInspector open={open} text={text}>
        <aside
          id="workbench-inspector"
          className="wb-inspector"
          data-open={open}
          aria-label={text.inspector}
          aria-hidden={!open}
          inert={!open}
          onKeyDown={(event) => {
            // Escape belongs to the shell while focus is inside a terminal.
            if (
              event.key === "Escape" &&
              !event.defaultPrevented &&
              !(event.target instanceof Element && event.target.closest(".wb-terminal"))
            ) {
              event.preventDefault();
              onClose();
            }
          }}
        >
          <Tabs.Root
            value={activeTab}
            onValueChange={(value) => {
              if (typeof value === "string" && value.startsWith("terminal:")) {
                setActiveTerminal(value.slice("terminal:".length));
                return;
              }
              setActiveTerminal(null);
              if (
                value === "files" ||
                value === "diff" ||
                value === "git" ||
                value === "agents" ||
                value === "team"
              )
                onTabChange(value);
              else {
                const target = opened.find((item) => inspectorSelectionId(item) === value);
                if (target) onInspect(target);
              }
            }}
            className="wb-inspector-tabs"
          >
            <header className="wb-inspector-header" ref={header}>
              <Tabs.List className="wb-surface-tabs" aria-label={text.openSurfaces}>
                {surfaces.map((surface) => {
                  const label =
                    surface === "files"
                      ? text.projectFiles
                      : surface === "diff"
                        ? text.projectDiff
                        : surface === "git"
                          ? text.git
                          : surface === "team"
                            ? text.teamPanelTitle
                            : text.subagents;
                  return (
                    <div
                      className="wb-surface-tab"
                      key={surface}
                      data-active={activeTab === surface}
                    >
                      <Tabs.Tab value={surface} className="wb-surface-tab-trigger" title={label}>
                        <span className="wb-surface-tab-icon" aria-hidden="true">
                          {surface === "files" ? (
                            <Files size={14} />
                          ) : surface === "diff" ? (
                            <FileDiff size={14} />
                          ) : surface === "git" ? (
                            <GitBranch size={14} />
                          ) : surface === "team" ? (
                            <UsersRound size={14} />
                          ) : (
                            <Bot size={14} />
                          )}
                        </span>
                        <span>{label}</span>
                      </Tabs.Tab>
                      <Button
                        variant="unstyled"
                        size="unstyled"
                        className="wb-surface-tab-close"
                        aria-label={`${text.close}: ${label}`}
                        title={`${text.close}: ${label}`}
                        onClick={() => {
                          addButton.current?.focus();
                          onCloseSurface(surface);
                        }}
                      >
                        <X size={12} />
                      </Button>
                    </div>
                  );
                })}
                {terminals.map((item) => {
                  const id = `terminal:${item.id}`;
                  const label = `${text.terminal} ${item.index}`;
                  return (
                    <div className="wb-surface-tab" key={id} data-active={activeTab === id}>
                      <Tabs.Tab
                        value={id}
                        className="wb-surface-tab-trigger"
                        title={label}
                        aria-label={label}
                      >
                        <span className="wb-surface-tab-icon" aria-hidden="true">
                          <TerminalSquare size={14} />
                        </span>
                        <span>{label}</span>
                      </Tabs.Tab>
                      <Button
                        variant="unstyled"
                        size="unstyled"
                        className="wb-surface-tab-close"
                        aria-label={`${text.close}: ${label}`}
                        title={`${text.close}: ${label}`}
                        onClick={() => {
                          addButton.current?.focus();
                          closeTerminal(item.id);
                        }}
                      >
                        <X size={12} />
                      </Button>
                    </div>
                  );
                })}
                {opened.map((item) => {
                  const owner = snapshot.sessions.find((owner) => owner.id === item.sessionId);
                  const label =
                    (item.kind === "child"
                      ? owner?.title
                      : owner &&
                        nativeAgents(owner).find((entry) => entry.id === item.toolId)?.title) ??
                    text.childAgent;
                  const id = inspectorSelectionId(item);
                  return (
                    <div className="wb-surface-tab" key={id} data-active={activeTab === id}>
                      <Tabs.Tab
                        value={id}
                        className="wb-surface-tab-trigger"
                        title={label}
                        aria-label={label}
                      >
                        <span className="wb-surface-tab-icon" aria-hidden="true">
                          {owner ? (
                            <AgentIcon backend={owner.backend} size={14} />
                          ) : (
                            <Bot size={14} />
                          )}
                        </span>
                        <span>{truncateLabel(label, 4)}</span>
                      </Tabs.Tab>
                      <Button
                        variant="unstyled"
                        size="unstyled"
                        className="wb-surface-tab-close"
                        aria-label={`${text.close}: ${label}`}
                        title={`${text.close}: ${label}`}
                        onClick={() => {
                          addButton.current?.focus();
                          onCloseDetail(item);
                        }}
                      >
                        <X size={12} />
                      </Button>
                    </div>
                  );
                })}
              </Tabs.List>
              <DropdownMenu open={surfaceMenuOpen} onOpenChange={setSurfaceMenuOpen}>
                <DropdownMenuTrigger
                  render={
                    <Button
                      variant="unstyled"
                      size="unstyled"
                      className="wb-icon-button wb-surface-add"
                      ref={addButton}
                      aria-label={text.addSurface}
                      title={text.addSurface}
                    />
                  }
                >
                  <Plus size={16} />
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  className="wb-menu-content wb-surface-dropdown"
                  align="start"
                  sideOffset={8}
                >
                  <DropdownMenuItem onClick={() => chooseSurface("files")}>
                    <Files size={16} />
                    {text.projectFiles}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => chooseSurface("diff")}>
                    <FileDiff size={16} />
                    {text.projectDiff}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => chooseSurface("git")}>
                    <GitBranch size={16} />
                    {text.git}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => chooseSurface("agents")}>
                    <Bot size={16} />
                    {text.subagents}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => chooseSurface("team")}>
                    <UsersRound size={16} />
                    {text.teamPanelTitle}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={createTerminal}>
                    <TerminalSquare size={16} />
                    {text.terminal}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </header>
            <nav
              className="wb-surface-menu"
              hidden={viewingTerminal || tab !== "menu"}
              aria-label={text.openSurface}
            >
              <div className="wb-surface-menu-content">
                <h2>{text.openSurface}</h2>
                <Button
                  variant="unstyled"
                  size="unstyled"
                  className="wb-surface-choice"
                  onClick={() => chooseSurface("files")}
                >
                  <Files size={18} />
                  <span>{text.projectFiles}</span>
                  <ChevronRight size={14} />
                </Button>
                <Button
                  variant="unstyled"
                  size="unstyled"
                  className="wb-surface-choice"
                  onClick={() => chooseSurface("diff")}
                >
                  <FileDiff size={18} />
                  <span>{text.projectDiff}</span>
                  <ChevronRight size={14} />
                </Button>
                <Button
                  variant="unstyled"
                  size="unstyled"
                  className="wb-surface-choice"
                  onClick={() => chooseSurface("git")}
                >
                  <GitBranch size={18} />
                  <span>{text.git}</span>
                  <ChevronRight size={14} />
                </Button>
                <Button
                  variant="unstyled"
                  size="unstyled"
                  className="wb-surface-choice"
                  onClick={() => chooseSurface("agents")}
                >
                  <Bot size={18} />
                  <span>{text.subagents}</span>
                  <span className="wb-inspector-count">{count}</span>
                  <ChevronRight size={14} />
                </Button>
                <Button
                  variant="unstyled"
                  size="unstyled"
                  className="wb-surface-choice"
                  onClick={() => chooseSurface("team")}
                >
                  <UsersRound size={18} />
                  <span>{text.teamPanelTitle}</span>
                  <ChevronRight size={14} />
                </Button>
                <Button
                  variant="unstyled"
                  size="unstyled"
                  className="wb-surface-choice"
                  onClick={createTerminal}
                >
                  <TerminalSquare size={18} />
                  <span>{text.terminal}</span>
                  <ChevronRight size={14} />
                </Button>
              </div>
            </nav>
            <Tabs.Panel value="team" keepMounted className="wb-inspector-panel">
              <TeamPanel
                visible={open && activeTab === "team"}
                session={session}
                snapshot={snapshot}
                api={api}
                text={text}
                onSelect={onSelectTeamMember}
                reportError={reportError}
              />
            </Tabs.Panel>
            <Tabs.Panel value="files" keepMounted className="wb-inspector-panel">
              {Object.values(fileRoots).map((root) => (
                <div
                  className="wb-agent-pane"
                  key={`${root.id}:${root.path}`}
                  hidden={root.id !== fileProject?.id}
                >
                  <ProjectFiles
                    api={api}
                    project={root}
                    text={text}
                    visible={open && tab === "files" && root.id === fileProject?.id}
                  />
                </div>
              ))}
              {!fileProject && <p className="wb-inspector-notice">{text.selectProjectFiles}</p>}
            </Tabs.Panel>
            <Tabs.Panel value="diff" keepMounted className="wb-inspector-panel">
              {fileProject ? (
                <ProjectDiff
                  key={`${fileProject.id}:${fileProject.path}`}
                  api={api}
                  project={fileProject}
                  text={text}
                  visible={open && tab === "diff"}
                />
              ) : (
                <p className="wb-inspector-notice">{text.selectProjectFiles}</p>
              )}
            </Tabs.Panel>
            <Tabs.Panel value="git" keepMounted className="wb-inspector-panel">
              {fileProject ? (
                <ProjectGit
                  key={`${fileProject.id}:${fileProject.path}`}
                  api={api}
                  project={fileProject}
                  text={text}
                  language={snapshot.settings.language}
                  visible={open && tab === "git"}
                  reportError={reportError}
                />
              ) : (
                <p className="wb-inspector-notice">{text.selectProjectFiles}</p>
              )}
            </Tabs.Panel>
            {terminals.map((item) => (
              <Tabs.Panel
                key={`terminal:${item.id}`}
                value={`terminal:${item.id}`}
                keepMounted
                className="wb-inspector-panel wb-terminal-panel"
              >
                <TerminalPane
                  api={api}
                  id={item.id}
                  visible={open && activeTerminal === item.id}
                  text={text}
                />
              </Tabs.Panel>
            ))}
            {!viewingTerminal && tab === "agents" && title && detailSession && (
              <div className="wb-inspector-toolbar">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={text.backToAgents}
                  title={text.backToAgents}
                  onClick={() => {
                    if (selection) onCloseDetail(selection);
                    chooseSurface("agents");
                  }}
                >
                  <ArrowLeft />
                </Button>
                <span className="wb-inspector-path" title={title}>
                  {truncateLabel(title, 10)}
                </span>
                {child && isActive(child.status) && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={text.stopChild}
                    title={text.stopChild}
                    disabled={child.status === "stopping"}
                    onClick={() => void api.stop(child.id).catch(reportError)}
                  >
                    <Square />
                  </Button>
                )}
                <span
                  className="wb-subagent-avatar wb-inspector-avatar"
                  role="img"
                  aria-label={`${BACKEND_LABELS[detailSession.backend]} · ${detailStatusLabel}`}
                  title={[
                    BACKEND_LABELS[detailSession.backend],
                    detailSession.model,
                    detailStatusLabel,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                >
                  <AgentIcon backend={detailSession.backend} size={17} />
                  <SubagentStatusDot status={detailStatus} />
                </span>
              </div>
            )}
            <Tabs.Panel value="agents" keepMounted className="wb-inspector-panel">
              <nav className="wb-agent-list" aria-label={text.subagents}>
                {children.map((item, index) => {
                  const task = tasks
                    .filter((task) => task.childSessionId === item.id)
                    .sort((a, b) => b.createdAt - a.createdAt)[0];
                  const status = isActive(item.status)
                    ? item.status
                    : (task?.status ?? item.status);
                  const description = [
                    item.title,
                    BACKEND_LABELS[item.backend],
                    item.model,
                    statusLabel(status, snapshot.settings.language),
                    item.parentSessionId !== session?.id
                      ? snapshot.sessions.find((owner) => owner.id === item.parentSessionId)?.title
                      : undefined,
                  ]
                    .filter(Boolean)
                    .join(" · ");
                  return (
                    <div key={item.id}>
                      {(index === 0 ||
                        isActive(children[index - 1]?.status ?? "idle") !==
                          isActive(item.status)) && (
                        <p className="wb-agent-group-label">
                          {isActive(item.status) ? text.currentAgents : text.previousAgents}
                        </p>
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        className="wb-agent-entry"
                        aria-label={description}
                        title={description}
                        onClick={() => onInspect({ kind: "child", sessionId: item.id })}
                      >
                        <span
                          className="wb-subagent-avatar wb-agent-entry-avatar"
                          aria-hidden="true"
                        >
                          <AgentIcon backend={item.backend} size={16} />
                          <SubagentStatusDot status={status} />
                        </span>
                        <span className="wb-agent-entry-name">{item.title}</span>
                      </Button>
                    </div>
                  );
                })}
                {native.map((item) => {
                  const owner = snapshot.sessions.find((owner) => owner.id === item.sessionId);
                  const description = [
                    item.title,
                    text.nativeAgent,
                    item.status === "unconfirmed"
                      ? text.toolUnconfirmed
                      : nativeAgentStatusLabel(item.status, text),
                    item.sessionId !== session?.id ? owner?.title : undefined,
                  ]
                    .filter(Boolean)
                    .join(" · ");
                  return (
                    <Button
                      key={`${item.sessionId}:${item.id}`}
                      variant="ghost"
                      size="sm"
                      className="wb-agent-entry"
                      aria-label={description}
                      title={description}
                      onClick={() =>
                        onInspect({ kind: "native", sessionId: item.sessionId, toolId: item.id })
                      }
                    >
                      <span className="wb-subagent-avatar wb-agent-entry-avatar" aria-hidden="true">
                        {owner ? (
                          <AgentIcon backend={owner.backend} size={16} />
                        ) : (
                          <Bot size={16} />
                        )}
                        <SubagentStatusDot status={item.status} />
                      </span>
                      <span className="wb-agent-entry-name">{item.title}</span>
                    </Button>
                  );
                })}
                {!count && (
                  <div className="wb-inspector-empty">
                    <Bot size={25} />
                    <p>{text.noSubagents}</p>
                    <p>{text.delegationExample}</p>
                  </div>
                )}
              </nav>
            </Tabs.Panel>
            {opened
              .filter((item) => item.kind === "native")
              .map((item) => {
                const owner = snapshot.sessions.find(
                  (candidate) => candidate.id === item.sessionId,
                );
                const nativeEntry =
                  owner && nativeAgents(owner).find((entry) => entry.id === item.toolId);
                if (!nativeEntry) return null;
                return (
                  <Tabs.Panel
                    value={inspectorSelectionId(item)}
                    keepMounted
                    className="wb-inspector-panel wb-native-execution"
                    key={inspectorSelectionId(item)}
                  >
                    <p className="wb-inspector-notice">{text.nativeAgentDetails}</p>
                    {nativeEntry.messages.map((message) =>
                      message.kind === "reasoning" ? (
                        <Trace key={message.id}>
                          <TraceCollapsible>
                            <TraceCollapsibleTrigger>
                              <TraceLine>
                                <TraceTitle>{text.reasoning}</TraceTitle>
                              </TraceLine>
                            </TraceCollapsibleTrigger>
                            <TraceCollapsibleContent>
                              <Markdown isAnimating={nativeEntry.active}>{message.text}</Markdown>
                            </TraceCollapsibleContent>
                          </TraceCollapsible>
                        </Trace>
                      ) : (
                        <div className="wb-native-message" key={message.id}>
                          <Markdown isAnimating={nativeEntry.active}>{message.text}</Markdown>
                        </div>
                      ),
                    )}
                    <SubagentNavigationContext value={undefined}>
                      {nativeEntry.tools.map((tool) => (
                        <NativeExecutionTool
                          key={tool.id}
                          api={api}
                          sessionId={nativeEntry.sessionId}
                          tool={tool}
                          active={nativeEntry.active}
                          text={text}
                        />
                      ))}
                    </SubagentNavigationContext>
                  </Tabs.Panel>
                );
              })}
            {opened
              .filter((item) => item.kind === "child")
              .map((item) => {
                const target = children.find((candidate) => candidate.id === item.sessionId);
                if (!target) return null;
                const history = tasks.filter((task) => task.childSessionId === target.id);
                return (
                  <Tabs.Panel
                    value={inspectorSelectionId(item)}
                    keepMounted
                    className="wb-inspector-panel"
                    key={target.id}
                  >
                    {history.length > 0 && (
                      <details className="wb-agent-task-history">
                        <summary>
                          {text.taskHistory} · {history.length}
                        </summary>
                        {history.map((task) => (
                          <p key={task.id} title={task.id}>
                            <span>{statusLabel(task.status, snapshot.settings.language)}</span>{" "}
                            {task.task}
                            <small>{task.result}</small>
                          </p>
                        ))}
                      </details>
                    )}
                    <Conversation
                      session={target}
                      snapshot={snapshot}
                      api={api}
                      text={text}
                      onSelect={onSelect}
                      reportError={reportError}
                      initialDraft={drafts[target.id]}
                      onDraftChange={onDraftChange}
                      embedded
                    />
                  </Tabs.Panel>
                );
              })}
          </Tabs.Root>
        </aside>
      </ResizableInspector>
    </>
  );
}
