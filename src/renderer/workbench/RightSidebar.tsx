import {
  ArrowLeft,
  Bot,
  Check,
  ChevronRight,
  CircleAlert,
  CircleMinus,
  Files,
  LoaderCircle,
  Square,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Markdown } from "@/renderer/components/markdown";
import { Button } from "@/renderer/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/renderer/components/ui/tabs";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceLine,
  TraceTitle,
} from "@/renderer/components/ui/trace";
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
import { ProjectFiles } from "./ProjectFiles";
import { isActive, nativeAgentStatusLabel, statusLabel, type UIStrings } from "./strings";
import {
  descendantSessions,
  type InspectorSelection,
  inspectorSelectionId,
  nativeAgents,
  SubagentNavigationContext,
} from "./subagents";
import { ToolDetails } from "./ToolDetails";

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
  return (
    <section className="wb-native-tool" aria-label={tool.name}>
      <p className="wb-native-tool-name">{tool.name}</p>
      <ToolDetails
        toolName={tool.name}
        argsText={tool.input}
        result={tool.output}
        running={active && tool.status === "running"}
        loadImage={tool.status === "completed" ? loadImage : undefined}
        text={text}
      />
    </section>
  );
}

export function AgentStatusIcon({ status, active }: { status: string; active: boolean }) {
  if (
    active &&
    ["running", "queued", "waiting-child", "waiting-approval", "stopping", "pendingInit"].includes(
      status,
    )
  )
    return <LoaderCircle size={14} className="wb-spinning" />;
  if (status === "completed") return <Check size={14} />;
  if (["failed", "error", "errored"].includes(status)) return <CircleAlert size={14} />;
  return <CircleMinus size={14} />;
}

export function RightSidebar({
  open,
  tab,
  selection,
  opened,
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
  onSelect,
  reportError,
}: {
  open: boolean;
  tab: "files" | "agents";
  selection: InspectorSelection | null;
  opened: InspectorSelection[];
  drafts: Record<string, ConversationDraft>;
  onDraftChange: (id: string, draft: ConversationDraft, recover?: boolean) => void;
  session?: WorkbenchSession;
  project?: WorkbenchProject;
  snapshot: WorkbenchSnapshot;
  api: WorkbenchApi;
  text: UIStrings;
  onClose: () => void;
  onTabChange: (tab: "files" | "agents") => void;
  onInspect: (selection: InspectorSelection | null) => void;
  onCloseDetail: (selection: InspectorSelection) => void;
  onSelect: (id: string) => void;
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
      <aside
        id="workbench-inspector"
        className="wb-inspector"
        data-open={open}
        aria-label={text.inspector}
        aria-hidden={!open}
        inert={!open}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.defaultPrevented) {
            event.preventDefault();
            onClose();
          }
        }}
      >
        <Tabs
          value={tab}
          onValueChange={(value) => onTabChange(value === "agents" ? "agents" : "files")}
          className="wb-inspector-tabs"
        >
          <TabsList variant="line" className="wb-inspector-tab-list" aria-label={text.inspector}>
            <TabsTrigger value="files">
              <Files />
              {text.projectFiles}
            </TabsTrigger>
            <TabsTrigger value="agents">
              <Bot />
              {text.subagents}
              <span className="wb-inspector-count">{count}</span>
            </TabsTrigger>
          </TabsList>
          <TabsContent value="files" keepMounted className="wb-inspector-panel">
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
          </TabsContent>
          <TabsContent value="agents" keepMounted className="wb-inspector-panel">
            {opened.length > 0 && (
              <nav className="wb-agent-open-tabs" aria-label={text.openExecutions}>
                {opened.map((item) => {
                  const owner = snapshot.sessions.find((owner) => owner.id === item.sessionId);
                  const label =
                    item.kind === "child"
                      ? owner?.title
                      : owner &&
                        nativeAgents(owner).find((entry) => entry.id === item.toolId)?.title;
                  return (
                    <div
                      className="wb-agent-open-tab"
                      key={inspectorSelectionId(item)}
                      data-active={
                        selection && inspectorSelectionId(selection) === inspectorSelectionId(item)
                      }
                    >
                      <Button
                        variant="ghost"
                        size="sm"
                        title={label}
                        onClick={() => onInspect(item)}
                      >
                        {label ?? text.childAgent}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`${text.close}: ${label ?? text.childAgent}`}
                        onClick={() => onCloseDetail(item)}
                      >
                        <X />
                      </Button>
                    </div>
                  );
                })}
              </nav>
            )}
            {title && detailSession ? (
              <>
                <div className="wb-inspector-toolbar">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={text.backToAgents}
                    title={text.backToAgents}
                    onClick={() => onInspect(null)}
                  >
                    <ArrowLeft />
                  </Button>
                  <span className="wb-inspector-path" title={title}>
                    {title}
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
                  {child && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={text.openChild}
                      title={text.openChild}
                      onClick={() => onSelect(child.id)}
                    >
                      <ChevronRight />
                    </Button>
                  )}
                </div>
                <div className="wb-inspector-meta">
                  <AgentIcon backend={detailSession.backend} size={15} />
                  <span>{BACKEND_LABELS[detailSession.backend]}</span>
                  {detailSession.model && (
                    <span title={detailSession.model}>{detailSession.model}</span>
                  )}
                  <span>
                    {child
                      ? statusLabel(childTask?.status ?? child.status, snapshot.settings.language)
                      : nativeEntry?.status === "unconfirmed"
                        ? text.toolUnconfirmed
                        : nativeAgentStatusLabel(nativeEntry?.status ?? "", text)}
                  </span>
                </div>
              </>
            ) : (
              <nav className="wb-agent-list" aria-label={text.subagents}>
                {children.map((item, index) => {
                  const task = tasks
                    .filter((task) => task.childSessionId === item.id)
                    .sort((a, b) => b.createdAt - a.createdAt)[0];
                  const status = isActive(item.status)
                    ? item.status
                    : (task?.status ?? item.status);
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
                        onClick={() => onInspect({ kind: "child", sessionId: item.id })}
                      >
                        <AgentIcon backend={item.backend} size={18} />
                        <span className="wb-agent-entry-copy">
                          <strong>{item.title}</strong>
                          <span>
                            {BACKEND_LABELS[item.backend]}
                            {item.model ? ` · ${item.model}` : ""} ·{" "}
                            {statusLabel(status, snapshot.settings.language)}
                            {item.parentSessionId !== session?.id
                              ? ` · ↳ ${snapshot.sessions.find((owner) => owner.id === item.parentSessionId)?.title ?? ""}`
                              : ""}
                          </span>
                        </span>
                        <AgentStatusIcon status={status} active={isActive(item.status)} />
                      </Button>
                    </div>
                  );
                })}
                {native.map((item) => (
                  <Button
                    key={`${item.sessionId}:${item.id}`}
                    variant="ghost"
                    size="sm"
                    className="wb-agent-entry"
                    onClick={() =>
                      onInspect({ kind: "native", sessionId: item.sessionId, toolId: item.id })
                    }
                  >
                    <Bot size={18} />
                    <span className="wb-agent-entry-copy">
                      <strong>{item.title}</strong>
                      <span>
                        {text.nativeAgent} ·{" "}
                        {item.status === "unconfirmed"
                          ? text.toolUnconfirmed
                          : nativeAgentStatusLabel(item.status, text)}
                        {item.sessionId !== session?.id
                          ? ` · ↳ ${children.find((owner) => owner.id === item.sessionId)?.title ?? ""}`
                          : ""}
                      </span>
                    </span>
                    <AgentStatusIcon status={item.status} active={item.active} />
                  </Button>
                ))}
                {!count && (
                  <div className="wb-inspector-empty">
                    <Bot size={25} />
                    <p>{text.noSubagents}</p>
                    <p>{text.delegationExample}</p>
                  </div>
                )}
              </nav>
            )}
            {opened
              .filter((item) => item.kind === "native")
              .map((item) => {
                const owner = snapshot.sessions.find(
                  (candidate) => candidate.id === item.sessionId,
                );
                const nativeEntry =
                  owner && nativeAgents(owner).find((entry) => entry.id === item.toolId);
                if (!nativeEntry) return null;
                const active =
                  selection && inspectorSelectionId(selection) === inspectorSelectionId(item);
                return (
                  <div
                    className="wb-native-execution wb-agent-pane"
                    key={inspectorSelectionId(item)}
                    hidden={!active}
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
                  </div>
                );
              })}
            {opened
              .filter((item) => item.kind === "child")
              .map((item) => {
                const target = children.find((candidate) => candidate.id === item.sessionId);
                if (!target) return null;
                const active = selection?.kind === "child" && selection.sessionId === target.id;
                const history = tasks.filter((task) => task.childSessionId === target.id);
                return (
                  <div className="wb-agent-pane" key={target.id} hidden={!active}>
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
                  </div>
                );
              })}
          </TabsContent>
        </Tabs>
      </aside>
    </>
  );
}
