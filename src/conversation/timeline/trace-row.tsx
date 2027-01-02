import { cleanup, computed, effect, signal, Text, untracked, View } from "nsh";
import { Button, TextView } from "nsh/base";
import { QUIET_BUTTON } from "../../design/controls";
import { spinnerClass, motionClass } from "../../design/motion";
import { AgentIcon, Icon, type IconName } from "../../design/icons";
import type { CollaborationState } from "../../collaboration/types";
import type { Message } from "../../workbench";
import { reuseRows, sameItems } from "../../records";
import type { ConversationMessage, ConversationRow } from "../conversation-rows";
import { FULL_BODY_AUTO_BYTES, useMessageBody } from "./message-body";
import { CopyButton } from "./code-block";
import { MarkdownView } from "./markdown-view";
import { ToolDetails } from "./tool-details";
import { presentTool, toolWithBody } from "./tool-presentation";
import { SubagentStepBody } from "./tools/subagent-cards";
import { BoardReadCard, SwarmSpawnBody } from "./tools/swarm-cards";
import { agentDisplayName } from "../../collaboration/agent-name";
import { readNativeToolContent } from "../../collaboration/native/tool-content";
import { nativeSelection } from "../../collaboration/native/types";
import { conversationRunStatus } from "./run-status";
import { AttachmentCards } from "../attachment-cards";
import { t } from "../../i18n";
import {
  SubagentTrace,
  Trace,
  TraceCollapsible,
  TraceDescription,
  TraceDiffCounts,
  TraceIcon,
  TraceLine,
  TraceTitle,
  type TraceLineStatus,
} from "./trace";

type TraceStatus = "running" | "pending" | "error" | "stopped" | "completed";
const expandedRows = new Map<string, ReturnType<typeof signal<boolean | null>>>();
const activeNativeStatuses = new Set([
  "starting",
  "running",
  "busy",
  "waiting",
  "waiting-approval",
  "waiting-child",
  "waiting_child",
  "awaitingApproval",
  "paused",
  "pending",
  "queued",
  "dispatching",
  "pendingInit",
  "in_progress",
]);

function rowExpansion(id: string) {
  let state = expandedRows.get(id);
  if (!state) { state = signal<boolean | null>(null); expandedRows.set(id, state); }
  return state;
}

function nativeStatusPhase(status?: string) {
  if (!status) return "active";
  return activeNativeStatuses.has(status) ? "active" : "settled";
}

function toolStatus(message: Message, streaming: boolean): { label: string; status: TraceStatus } {
  const presented = presentTool(message);
  if (presented.kind === "connection") return { label: presented.statusLabel, status: presented.status };
  const raw = `${message.toolStatus} ${message.text}`.toLowerCase();
  if (message.role === "error" || /approval.*denied|permission.*denied|\bdenied\b/.test(raw)) return { label: t("timeline.status.rejected"), status: "error" };
  if (["error", "failed", "errored"].includes(message.toolStatus) || message.role === "tool" && /\b(error|failed|failure)\b/.test(raw)) return { label: t("timeline.status.failed"), status: "error" };
  if (["cancelled", "canceled", "interrupted", "stopped"].includes(message.toolStatus) || /\b(interrupted|cancelled)\b/.test(message.turnStatus.toLowerCase())) return { label: t("timeline.status.stopped"), status: "stopped" };
  if (/approval.*(requested|pending)|awaitingapproval/.test(raw) || message.turnStatus === "awaitingApproval") return { label: t("timeline.status.awaitingPermission"), status: "pending" };
  if (["running", "input-available", "pending", "queued", "dispatching"].includes(message.toolStatus)) return streaming ? { label: t("timeline.status.running"), status: "running" } : { label: t("timeline.status.processing"), status: "pending" };
  if (["completed", "output-available", "success"].includes(message.toolStatus)) return { label: t("timeline.status.completed"), status: "completed" };
  if (message.role === "tool") return { label: t("timeline.status.completed"), status: "completed" };
  return streaming ? { label: t("timeline.status.running"), status: "running" } : { label: t("timeline.status.completed"), status: "completed" };
}

function traceLineStatus(status: TraceStatus): TraceLineStatus | undefined {
  if (status === "running") return "running";
  if (status === "error") return "error";
  if (status === "pending") return "pending";
  return undefined;
}

function statusBadgeIcon(status: TraceStatus): IconName | undefined {
  if (status === "running") return "loader";
  if (status === "stopped") return "interrupted";
  if (status === "error") return "circleAlert";
  if (status === "pending") return "circleDot";
  return undefined;
}

function ReasoningBody(props: { message: Message; streaming: boolean }) {
  const body = useMessageBody(() => props.message, false, () => true, true, FULL_BODY_AUTO_BYTES);
  return (
    <View class="min-w-0 gap-2">
      <If when={!!body.text()}><MarkdownView markdown={body.text()} streaming={props.streaming || body.remaining()} muted /></If>
      {body.remaining() && (!!body.error() || body.exceedsAutoLimit()) && (
        <Button class={QUIET_BUTTON + " self-start text-primary"} disabled={body.reading()} onPress={() => { void body.loadMore(); }}>
          {body.reading() ? t("timeline.reading") : body.error() ? t("timeline.retryBody") : t("timeline.expandMore")}
        </Button>
      )}
      {!!body.error() && <Text class="text-xs text-destructive">{body.error()}</Text>}
    </View>
  );
}

function ReasoningStep(props: { messages: Message[]; streaming: boolean; turnActive: boolean; collapseAfterContent: boolean }) {
  const first = () => props.messages[0]!;
  const expanded = rowExpansion(`trace-step-${first().id}`);
  // While thinking, the step stays open. Once the next step (tool call, answer
  // or any later content) starts, the step collapses unless the user pinned it open.
  const open = () => expanded() ?? (props.streaming || (props.turnActive && !props.collapseAfterContent));
  const title = () => props.streaming ? t("timeline.thinkingNow") : t("timeline.thinking");

  return (
    <TraceCollapsible
      testID={`trace-step-${first().id}`}
      contentTestID={`trace-content-${first().id}`}
      open={open()}
      onToggle={() => expanded.set(!open())}
      accessibilityLabel={title()}
      status={props.streaming ? "running" : undefined}
      trigger={
        <>
          <TraceIcon><Icon name="brain" size={16} /></TraceIcon>
          <TraceTitle running={props.streaming}>{title()}</TraceTitle>
        </>
      }
    >
      <View class="gap-2">
        <Each of={props.messages} key={(message) => message.id}>{(message, index) => <ReasoningBody message={message()} streaming={props.streaming && index() === props.messages.length - 1} />}</Each>
      </View>
    </TraceCollapsible>
  );
}

function ToolStep(props: {
  message: ConversationMessage;
  streaming: boolean;
  sessionId?: string;
  projectId?: string;
  projectPath?: string;
  collaboration?: CollaborationState | null;
  onInspectAgent?(id: string): void;
}) {
  const input = useMessageBody(() => props.message, true, () => false, false);
  const output = useMessageBody(() => props.message, false, () => false, false);
  const toolMessage = computed(() => toolWithBody(props.message, input.text(), output.text(), output.remaining()));
  const details = computed(() => presentTool(toolMessage()));
  const baseStatus = () => details().statusLabel ? { label: details().statusLabel, status: details().status } : toolStatus(props.message, props.streaming);
  const agentId = () => props.message.collaborationAgentId || details().agent?.childSessionId;
  const selected = () => props.collaboration?.agents.find((agent) => agent.id === agentId());
  const selectedNative = computed(() => props.collaboration?.nativeAgents?.find((agent) => agent.id === agentId() && (!props.message.backend || agent.backend === props.message.backend) && (!props.sessionId || agent.owner === props.sessionId)));
  const inspectId = () => selectedNative() ? nativeSelection(selectedNative()!) : agentId();
  const delegation = () => {
    const agent = details().agent;
    const tasks = props.collaboration?.tasks;
    return agent?.taskId ? tasks?.find((task) => task.taskId === agent.taskId)
      : agent?.requestId ? tasks?.find((task) => task.requestId === agent.requestId)
        : tasks?.filter((task) => task.childSessionId === agentId()).at(-1);
  };
  const traceStatus = (): { label: string; status: TraceStatus } => {
    if (props.message.collaborationKind && props.message.toolStatus) {
      const raw = props.message.toolStatus.toLowerCase();
      if (["error", "failed", "errored"].includes(raw)) return { label: t("timeline.status.failed"), status: "error" };
      if (["cancelled", "canceled", "interrupted", "stopped"].includes(raw)) return { label: t("timeline.status.stopped"), status: "stopped" };
      if (["running", "dispatching"].includes(raw)) return { label: t("timeline.status.running"), status: "running" };
      if (["queued", "waiting", "pending"].includes(raw)) return { label: t("timeline.status.processing"), status: "pending" };
      return { label: t("timeline.status.completed"), status: "completed" };
    }
    if (props.message.collaborationKind === "delegation") {
      const raw = delegation()?.status || props.message.toolStatus;
      if (["error", "failed", "errored"].includes(raw)) return { label: t("timeline.status.failed"), status: "error" };
      if (["cancelled", "canceled", "interrupted", "stopped"].includes(raw)) return { label: t("timeline.status.stopped"), status: "stopped" };
      if (["running", "dispatching", "queued", "waiting"].includes(raw)) {
        return { label: raw === "running" ? t("timeline.status.running") : t("timeline.status.processing"), status: raw === "running" ? "running" : "pending" };
      }
      return { label: t("timeline.status.completed"), status: "completed" };
    }
    if (details().agent?.action === "dispatch" && selectedNative()) {
      const raw = selectedNative()!.status;
      if (["failed", "error", "errored"].includes(raw)) return { label: t("timeline.status.failed"), status: "error" };
      if (["cancelled", "canceled", "interrupted", "stopped"].includes(raw)) return { label: t("timeline.status.stopped"), status: "stopped" };
      if (raw === "running") return { label: t("timeline.status.running"), status: "running" };
      if (["starting", "waiting", "paused", "awaitingApproval"].includes(raw)) return { label: t("timeline.status.processing"), status: "pending" };
      return { label: t("timeline.status.completed"), status: "completed" };
    }
    return baseStatus();
  };

  const expanded = rowExpansion(`trace-step-${props.message.id}`);
  const isCollaboration = () => Boolean(
    props.message.collaborationKind
    || (details().kind === "agent" && !details().delegateList)
  );

  const kind = () => props.message.collaborationKind;
  const backendLabel = (id: string) => {
    const names: Record<string, string> = { claude: "Claude", codex: "Codex", pi: "Pi", antigravity: "Antigravity", opencode: "OpenCode", omp: "Oh My Pi" };
    return names[id.toLowerCase()] ?? id;
  };
  const targetName = () => {
    const selectedName = selected()?.name || selectedNative()?.name || "";
    const nativeName = details().agent?.name || details().agent?.childSessionId || props.message.collaborationAgentId || "";
    return agentDisplayName(selectedName || nativeName) || (details().agent?.backend ? backendLabel(details().agent!.backend!) : "") || t("timeline.agent.fallback");
  };
  const collaborationTitle = () => {
    if (props.message.collaborationTitle) return props.message.collaborationTitle;
    if (kind() === "received" || details().agent?.action === "received") return t("timeline.agent.received", { name: targetName() });
    if (kind() === "message" || details().agent?.action === "sent") return t("timeline.agent.sent", { name: targetName() });
    if (kind() === "delegation" || details().agent?.action === "dispatch") return t("timeline.agent.dispatch", { name: targetName() });
    const swarmAction = details().agent?.swarmAction;
    if (swarmAction) {
      const target = details().agent?.name ? ` · @${details().agent!.name}` : "";
      return `${t("timeline.agent.swarmControl", { action: swarmAction })}${target}`;
    }
    if (details().kind === "agent") return t("timeline.agent.dispatch", { name: targetName() });
    return targetName();
  };
  const backend = () => selected()?.backend || selectedNative()?.backend || details().agent?.backend || (details().kind === "agent" ? props.message.backend : "");
  const collaborationOpen = () => expanded() ?? false;
  const parentPending = () => !props.message.collaborationKind && (input.remaining() || output.remaining());
  const parentLoading = () => !props.message.collaborationKind && (input.reading() || output.reading());
  const parentError = () => props.message.collaborationKind ? "" : [input.error(), output.error()].filter(Boolean).join("\n");
  effect(() => {
    if (props.message.collaborationKind || !isCollaboration() || !collaborationOpen()) return;
    const needInput = input.remaining() && !input.reading() && !input.error();
    const needOutput = output.remaining() && !output.reading() && !output.error();
    if (!needInput && !needOutput) return;
    queueMicrotask(() => {
      if (needInput) void input.loadMore();
      if (needOutput) void output.loadMore();
    });
  });
  const nativeContent = signal("");
  const nativeLoading = signal(false);
  const nativeError = signal("");
  const nativeRetry = signal(0);
  let nativeRequest = 0;
  let nativeObservedKey = "";
  let nativeReadKey = "";
  let nativeContentKey = "";
  cleanup(() => { nativeRequest += 1; });
  effect(() => {
    const native = selectedNative();
    const agent = details().agent;
    const open = collaborationOpen();
    const message = toolMessage();
    const pending = parentPending();
    const retry = nativeRetry();
    const action = agent?.action;
    const inline = (
      agent?.action === "dispatch" && !!agent.task
      || agent?.action === "received" && !!agent.result
      || agent?.action === "sent" && !!(agent.content || agent.task)
    );
    const key = JSON.stringify([
      native?.owner,
      native?.backend,
      native?.id,
      message.id,
      message.createdAt,
      props.message.collaborationKind,
      action,
      inline,
      open,
      nativeStatusPhase(native?.status),
      retry,
    ]);
    if (key === nativeReadKey) return;
    const contentKey = JSON.stringify([native?.owner, native?.backend, native?.id, message.id, action]);
    const shouldClearContent = key !== nativeObservedKey && contentKey !== nativeContentKey;
    const keyChanged = key !== nativeObservedKey;
    if (keyChanged) {
      nativeRequest += 1;
      nativeObservedKey = key;
      nativeContentKey = contentKey;
    }
    const skipLoad = props.message.collaborationKind || !native || !open || !action || action === "other" || inline;
    if (skipLoad) {
      nativeReadKey = key;
      if (keyChanged) {
        const req = nativeRequest;
        queueMicrotask(() => {
          if (req !== nativeRequest) return;
          if (shouldClearContent) nativeContent.set("");
          nativeError.set("");
          nativeLoading.set(false);
        });
      }
      return;
    }
    if (pending) {
      if (keyChanged) {
        const req = nativeRequest;
        queueMicrotask(() => {
          if (req !== nativeRequest) return;
          if (shouldClearContent) nativeContent.set("");
          nativeError.set("");
          nativeLoading.set(false);
        });
      }
      return;
    }
    nativeReadKey = key;
    const request = ++nativeRequest;
    queueMicrotask(() => {
      if (request !== nativeRequest) return;
      if (shouldClearContent) nativeContent.set("");
      nativeError.set("");
      nativeLoading.set(true);
      void readNativeToolContent(native, action, message).then((text) => {
        if (request === nativeRequest && text) nativeContent.set(text);
      }).catch((reason) => {
        if (request === nativeRequest) nativeError.set(reason instanceof Error ? reason.message : String(reason));
      }).finally(() => {
        if (request === nativeRequest) nativeLoading.set(false);
      });
    });
  });
  const bodyText = () => {
    if (kind() === "received" || kind() === "message") return props.message.text;
    const agent = details().agent;
    const outputText = parentPending() ? "" : details().outputText;
    if (agent?.action === "dispatch") return agent.task || delegation()?.task || nativeContent() || outputText;
    if (agent?.action === "received") return agent.result || nativeContent() || agent.content || delegation()?.result || outputText;
    if (agent?.action === "sent") return agent.content || agent.task || nativeContent() || outputText;
    return agent?.result || agent?.content || delegation()?.task || agent?.task || outputText;
  };
  const replyText = () => {
    if (kind() === "received" || kind() === "message") return props.message.text;
    const agent = details().agent;
    if (!agent) return "";
    if (agent.action === "dispatch") return agent.result || delegation()?.result || "";
    if (agent.action === "received") return agent.result || nativeContent() || agent.content || delegation()?.result || (parentPending() ? "" : details().outputText);
    return "";
  };
  const outputLimitDetail = () => {
    const failure = /^(?:failed|error|errored|interrupted|incomplete)$/i;
    if (kind() === "received") {
      const letter = props.collaboration?.mailbox.find((entry) => entry.kind === "receipt" && "collaboration-" + entry.id === props.message.id);
      if (!letter) return "";
      const taskId = letter.text.match(/^\[Oint 子智能体结果 \/ internal completion\]\r?\n[^\n]*\n任务 (\S+) · \w+\r?(?:\n|$)/)?.[1];
      const task = taskId && props.collaboration?.tasks.find((entry) => entry.taskId === taskId && entry.childSessionId === letter.from && entry.parent === letter.to);
      return task && failure.test(task.status) ? task.result : "";
    }
    const agent = details().agent;
    if (kind() === "message" || !agent || !["dispatch", "received"].includes(agent.action)) return "";
    const task = agent.taskId || agent.requestId ? delegation() : undefined;
    if (task && !failure.test(task.status)) return "";
    if (!task && ![agent.status, props.message.toolStatus].some((status) => failure.test(status ?? ""))) return "";
    return task?.result || agent.result || (agent.action === "received" ? nativeContent() : "");
  };
  const stepAction = (): "dispatch" | "sent" | "received" | "other" => {
    if (kind() === "received") return "received";
    if (kind() === "message") return "sent";
    if (kind() === "delegation") return "dispatch";
    return details().agent?.action ?? "dispatch";
  };
  const missingBodyText = () => details().agent?.action === "sent"
    ? t("timeline.agent.noSentBody")
    : details().agent?.action === "dispatch"
      ? t("timeline.agent.noTaskPrompt")
      : details().agent?.action === "other"
        ? t("timeline.agent.noToolDetail")
        : t("timeline.agent.noReplyBody");
  const icon = () => details().board?.mode === "wake"
    ? <Icon name="bell" size={16} />
    : backend()
      ? <AgentIcon backend={backend()} size={16} />
      : <Icon name={kind() === "received" || details().agent?.action === "received" ? "mail" : kind() === "message" || details().agent?.action === "sent" ? "send" : "inspectorAgents"} size={16} />;

  const title = () => {
    const info = details();
    if (info.kind === "image") {
      if (props.message.toolName === "imageGeneration") return t("timeline.agent.generatedImage");
      return traceStatus().status === "running" ? t("timeline.agent.viewingImage") : t("timeline.agent.viewedImage");
    }
    if (info.kind === "plan") return t("timeline.agent.plan");
    if (info.kind === "web" && !info.title) return t("timeline.agent.webSearch");
    if ((info.kind === "capabilities" || info.kind === "swarm" || info.kind === "kanban" || info.delegateList) && info.displayLabel) {
      return info.title && info.title !== info.displayLabel ? `${info.displayLabel} · ${info.title}` : info.displayLabel;
    }
    return info.title || props.message.toolName || t("timeline.agent.toolCall");
  };

  const open = () => expanded() ?? (details().kind === "connection" && ["pending", "running"].includes(details().status));
  const status = () => traceStatus();
  const badge = () => statusBadgeIcon(status().status);
  const hasDiffCounts = () => details().kind === "edit" && details().additions !== undefined && details().deletions !== undefined;
  const nonZeroExit = () => details().shell?.exitCode !== undefined && details().shell!.exitCode !== 0;
  const extraDetail = () => {
    if (hasDiffCounts() || details().kind === "image") return "";
    if (details().plan?.length) {
      const done = details().plan!.filter((step) => step.status === "completed").length;
      return `${done}/${details().plan!.length}`;
    }
    return "";
  };

  return (
    <>
    <If when={isCollaboration()}>
      <SubagentTrace
        testID={`trace-step-${props.message.id}`}
        open={collaborationOpen()}
        onToggle={() => expanded.set(!collaborationOpen())}
        title={collaborationTitle()}
        accessibilityDescription={status().label}
        status={traceLineStatus(status().status)}
        icon={icon()}
        inspectLabel={t("timeline.viewExecution", { title: targetName() })}
        onInspect={inspectId() && props.onInspectAgent ? () => props.onInspectAgent?.(inspectId()!) : undefined}
      >
        <View testID={kind() === "message" || kind() === "received" ? `collaboration-message-${props.message.id}` : undefined} class="min-w-0 gap-2">
          {details().agent?.degradedFrom === "steer" && (
            <Text class="text-[11px] text-muted-foreground">{t("timeline.agent.deliveryDegraded")}</Text>
          )}
          <OutputLimitHint detail={outputLimitDetail} />
          {details().board?.mode === "wake" && details().board!.posts.length > 0 ? (
            <BoardReadCard id={props.message.id} board={details().board!} />
          ) : details().swarm && stepAction() === "dispatch" ? (
            <SwarmSpawnBody swarm={details().swarm!} brief={bodyText()} streaming={props.streaming} onInspectAgent={props.onInspectAgent} />
          ) : (
            <If when={!!bodyText() || !!replyText()}>
              <SubagentStepBody action={stepAction()} taskText={bodyText()} replyText={replyText()} agent={details().agent} streaming={props.streaming} />
            </If>
          )}
          {(parentLoading() || nativeLoading()) && !bodyText() && <Text class="text-xs text-muted-foreground">{details().agent?.action === "dispatch" ? t("timeline.agent.readingTask") : t("timeline.agent.readingMessage")}</Text>}
          {!!parentError() && <View class="gap-1"><Text role="alert" class="text-xs text-destructive">{parentError()}</Text><Button class={QUIET_BUTTON + " self-start text-primary"} disabled={parentLoading()} onPress={() => { if (input.remaining()) void input.loadMore(); if (output.remaining()) void output.loadMore(); }}>{t("timeline.agent.retryToolBody")}</Button></View>}
          {!!nativeError() && <View class="gap-1"><Text role="alert" class="text-xs text-destructive">{nativeError()}</Text><Button class={QUIET_BUTTON + " self-start text-primary"} onPress={() => nativeRetry.update((value) => value + 1)}>{t("timeline.agent.retryAgent")}</Button></View>}
          {!bodyText() && !parentPending() && !parentError() && !nativeLoading() && !nativeError() && <Text class="text-xs text-muted-foreground">{missingBodyText()}</Text>}
        </View>
      </SubagentTrace>
    </If>
    <If when={!isCollaboration()}>
    <TraceCollapsible
      testID={`trace-step-${props.message.id}`}
      contentTestID={`trace-content-${props.message.id}`}
      open={open()}
      onToggle={() => expanded.set(!open())}
      accessibilityLabel={title()}
      accessibilityDescription={status().label}
      status={traceLineStatus(status().status)}
      trigger={
        <>
          <TraceIcon><Icon name={details().icon} size={16} /></TraceIcon>
          <TraceTitle running={status().status === "running"}>{title()}</TraceTitle>
          {hasDiffCounts() && (
            <TraceDiffCounts additions={details().additions!} deletions={details().deletions!} />
          )}
          {!!extraDetail() && <TraceDescription>{extraDetail()}</TraceDescription>}
          {nonZeroExit() && <TraceDescription>{t("timeline.agent.exitCode", { code: details().shell!.exitCode! })}</TraceDescription>}
          {badge() && (
            <TraceIcon>
              <Icon
                name={badge()!}
                size={15}
                class={status().status === "running" ? spinnerClass() : ""}
              />
            </TraceIcon>
          )}
        </>
      }
    >
      <ToolDetails
        message={props.message}
        streaming={props.streaming}
        open={open()}
        projectId={props.projectId}
        projectPath={props.projectPath}
        collaboration={props.collaboration}
        onInspectAgent={props.onInspectAgent}
      />
    </TraceCollapsible>
    </If>
    </>
  );
}

function ToolGroup(props: {
  tools: ConversationMessage[];
  streaming: boolean;
  sessionId?: string;
  projectId?: string;
  projectPath?: string;
  collaboration?: CollaborationState | null;
  onInspectAgent?(id: string): void;
}) {
  const first = () => props.tools[0]!;
  const expanded = rowExpansion(`tool-group-${first().id}`);
  const grouped = computed(() => props.tools.length > 1);
  // Sample the single row only when it becomes a group. Closing a child later
  // must not collapse its parent while the user is inspecting another call.
  const initiallyOpen = computed(() => grouped() && untracked(() => rowExpansion(`trace-step-${first().id}`)() === true));
  const open = () => expanded() ?? initiallyOpen();
  const running = () => props.streaming && props.tools.some((item) => toolStatus(item, true).status === "running");
  const title = () => (presentTool(first()).discovery ? "oint_tools · " : "") + t("timeline.toolCalls", { count: props.tools.length });

  return (
    <TraceCollapsible
      testID={`tool-group-${first().id}`}
      inline={!grouped()}
      open={open()}
      onToggle={() => expanded.set(!open())}
      accessibilityLabel={title()}
      status={running() ? "running" : undefined}
      trigger={
        <>
          <TraceIcon>
            <Icon
              name={running() ? "loader" : "wrench"}
              size={16}
              class={running() ? spinnerClass() : ""}
            />
          </TraceIcon>
          <TraceTitle running={running()}>{title()}</TraceTitle>
        </>
      }
    >
      <Trace class="gap-3">
        <Each of={props.tools} key={(step) => step.id}>{(step) => (
          <ToolStep
            message={step()}
            streaming={props.streaming}
            sessionId={props.sessionId}
            projectId={props.projectId}
            projectPath={props.projectPath}
            collaboration={props.collaboration}
            onInspectAgent={props.onInspectAgent}
          />
        )}</Each>
      </Trace>
    </TraceCollapsible>
  );
}

type TimelineGroup =
  | { kind: "reasoning"; messages: ConversationMessage[]; isLast: boolean }
  | { kind: "tools"; messages: ConversationMessage[] }
  | { kind: "output"; message: ConversationMessage };

function groupKey(group: TimelineGroup) {
  return group.kind + ":" + (group.kind === "output" ? group.message.id : group.messages[0]!.id);
}

function sameGroup(previous: TimelineGroup, next: TimelineGroup) {
  if (previous.kind === "output" || next.kind === "output") {
    return previous.kind === "output" && next.kind === "output" && previous.message === next.message;
  }
  if (previous.kind === "reasoning" && next.kind === "reasoning" && previous.isLast !== next.isLast) return false;
  return previous.kind === next.kind && sameItems(previous.messages, next.messages);
}

function groupTimeline(steps: ConversationMessage[]): TimelineGroup[] {
  const groups: TimelineGroup[] = [];
  const visibleSteps = steps.filter((step) => !(step.role === "assistant" && !step.textTruncated && step.text.trim() === ""));
  for (let index = 0; index < visibleSteps.length; index++) {
    const step = visibleSteps[index]!;
    if (step.role === "reasoning") {
      const reasoning: ConversationMessage[] = [step];
      while (visibleSteps[index + 1]?.role === "reasoning") {
        reasoning.push(visibleSteps[++index]!);
      }
      groups.push({ kind: "reasoning", messages: reasoning, isLast: index === visibleSteps.length - 1 });
      continue;
    }
    if (step.role === "assistant" || step.role === "error") {
      groups.push({ kind: "output", message: step });
      continue;
    }
    const isStandalone = (item: ConversationMessage) => {
      if (item.collaborationKind) return true;
      const info = presentTool(item);
      if (info.delegateList) return false;
      return ["image", "agent", "message", "compaction", "swarm", "connection"].includes(info.kind);
    };
    if (isStandalone(step)) {
      groups.push({ kind: "tools", messages: [step] });
      continue;
    }
    const tools: ConversationMessage[] = [step];
    const discovery = !!presentTool(step).discovery;
    while (
      visibleSteps[index + 1] &&
      visibleSteps[index + 1]!.role !== "reasoning" &&
      visibleSteps[index + 1]!.role !== "assistant" &&
      visibleSteps[index + 1]!.role !== "error" &&
      !isStandalone(visibleSteps[index + 1]!) &&
      !!presentTool(visibleSteps[index + 1]!).discovery === discovery
    ) {
      tools.push(visibleSteps[++index]!);
    }
    groups.push({ kind: "tools", messages: tools });
  }
  return groups;
}

function isOutputLimit(detail: string) {
  return /^\s*max_output_tokens\s*$/i.test(detail) || detail.split(/\r?\n/).some((line) =>
    /\bmax_output_tokens\b/i.test(line)
    && /\b(?:incomplete|truncated|output limit)\b|\breason\s*[:=]\s*["'`]?max_output_tokens\b/i.test(line));
}

function OutputLimitHint(props: { detail: () => string }) {
  return <If when={isOutputLimit(props.detail())}>
    <Text testID="output-limit-hint" class="text-xs font-medium leading-5 text-foreground">{t("timeline.status.outputLimit")}</Text>
  </If>;
}

function OutputStep(props: { message: ConversationMessage; streaming: boolean }) {
  const body = useMessageBody(() => props.message, false, () => true, true, FULL_BODY_AUTO_BYTES);
  return (
    <View class="min-w-0 gap-2">
      {props.message.role === "error" && <View class="flex-row items-center gap-1.5 text-destructive"><Icon name="circleAlert" size={14} /><Text class="text-xs font-medium text-destructive">{t("timeline.status.failed")}</Text></View>}
      {props.message.role === "error" && <OutputLimitHint detail={() => body.text()} />}
      <If when={!!body.text()}><MarkdownView markdown={body.text()} streaming={props.streaming || body.remaining()} class={props.message.role === "error" ? "text-destructive" : undefined} /></If>
      {body.remaining() && (!!body.error() || body.exceedsAutoLimit()) && <Button class={QUIET_BUTTON + " self-start text-primary"} disabled={body.reading()} onPress={() => { void body.loadMore(); }}>{body.reading() ? t("timeline.reading") : body.error() ? t("timeline.retryBody") : t("timeline.expandMoreBody")}</Button>}
      {!!body.error() && <Text class="text-xs text-destructive">{body.error()}</Text>}
    </View>
  );
}

function TimelineSteps(props: {
  steps: ConversationMessage[];
  streaming: boolean;
  turnActive: boolean;
  followingAnswer?: boolean;
  sessionId?: string;
  projectId?: string;
  projectPath?: string;
  collaboration?: CollaborationState | null;
  onInspectAgent?(id: string): void;
}) {
  const groups = computed<TimelineGroup[]>((previous) => reuseRows(previous ?? [], groupTimeline(props.steps), groupKey, sameGroup));
  return (
    <Trace class="gap-3">
      <Each of={groups()} key={groupKey}>{(group, index) => {
        const reasoning = () => { const current = group(); return current.kind === "reasoning" ? current : null; };
        const nextGroup = () => groups()[index() + 1];
        const reasoningCollapseAfterContent = () => !!nextGroup() || !!props.followingAnswer;
        const tools = () => { const current = group(); return current.kind === "tools" ? current : null; };
        const output = () => { const current = group(); return current.kind === "output" ? current : null; };
        return <>
          <If when={reasoning()}>{(current) => <ReasoningStep messages={current().messages} streaming={props.streaming && current().isLast} turnActive={props.turnActive} collapseAfterContent={reasoningCollapseAfterContent()} />}</If>
          <If when={tools()}>{(current) => <ToolGroup tools={current().messages} streaming={props.streaming} sessionId={props.sessionId} projectId={props.projectId} projectPath={props.projectPath} collaboration={props.collaboration} onInspectAgent={props.onInspectAgent} />}</If>
          <If when={output()}>{(current) => <OutputStep message={current().message} streaming={props.streaming && index() === groups().length - 1} />}</If>
        </>;
      }}</Each>
    </Trace>
  );
}

function duration(milliseconds: number) {
  const total = Math.floor(Math.max(0, milliseconds) / 1000);
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const seconds = total % 60;
  const parts = [
    days ? t("timeline.duration.days", { count: days }) : "",
    days || hours ? t("timeline.duration.hours", { count: hours }) : "",
    minutes || hours || days ? t("timeline.duration.minutes", { count: minutes }) : "",
    t("timeline.duration.seconds", { count: seconds }),
  ].join("");
  return t("timeline.duration.took", { duration: parts });
}

function messageDuration(row: ConversationRow) {
  if (row.message.turnStartedAt != null && row.message.turnFinishedAt != null && row.message.turnFinishedAt >= row.message.turnStartedAt) {
    return duration(row.message.turnFinishedAt - row.message.turnStartedAt);
  }
  const user = row.timeline.find((item) => item.role === "user");
  return user?.turnStartedAt != null && row.message.turnFinishedAt != null && row.message.turnFinishedAt >= user.turnStartedAt
    ? duration(row.message.turnFinishedAt - user.turnStartedAt)
    : t("timeline.process");
}

function ConversationRunStatus(props: { row: ConversationRow }) {
  const activity = computed(() => conversationRunStatus(props.row));
  return (
    <TraceLine testID="run-status" live status={activity().status}>
      <TraceIcon>
        <Icon
          name={activity().icon}
          size={16}
          class={activity().icon === "loader" ? spinnerClass() : ""}
        />
      </TraceIcon>
      <TraceTitle running={activity().status === "running"}>{activity().label}</TraceTitle>
    </TraceLine>
  );
}

/**
 * Collapsed turn process summary replicating oint-old's `FinalProcess`:
 * - 14px muted-foreground (`text-sm text-muted-foreground hover:text-foreground`), no leading icon
 * - Rotating ChevronRight directly after duration text
 * - NO left vertical line or left indent when expanded (`borderless`), inner steps spaced with `gap-3`
 */
function FinalProcess(props: {
  row: ConversationRow;
  sessionId?: string;
  projectId?: string;
  projectPath?: string;
  collaboration?: CollaborationState | null;
  onInspectAgent?(id: string): void;
}) {
  const expanded = () => rowExpansion(`process-${props.row.message.turnId}`);
  const open = () => expanded()() ?? false;
  const title = () => messageDuration(props.row);

  return (
    <Trace>
      <TraceCollapsible
        testID={`process-${props.row.message.turnId}`}
        contentTestID={`process-content-${props.row.message.turnId}`}
        open={open()}
        onToggle={() => expanded().set(!open())}
        accessibilityLabel={title()}
        borderless
        trigger={<TraceTitle>{title()}</TraceTitle>}
      >
        <TimelineSteps
          steps={props.row.timeline}
          streaming={false}
          turnActive={false}
          sessionId={props.sessionId}
          projectId={props.projectId}
          projectPath={props.projectPath}
          collaboration={props.collaboration}
          onInspectAgent={props.onInspectAgent}
        />
      </TraceCollapsible>
    </Trace>
  );
}

export function TraceRow(props: {
  row: ConversationRow;
  sessionId?: string;
  streaming?: boolean;
  embedded?: boolean;
  projectId?: string;
  projectPath?: string;
  collaboration?: CollaborationState | null;
  onInspectAgent?(id: string): void;
}) {
  const message = () => props.row.message;
  const streaming = () => props.streaming ?? props.row.active;
  const user = () => message().role === "user";
  const error = () => message().role === "error";
  const body = useMessageBody(message, false, () => true, true, FULL_BODY_AUTO_BYTES);

  const userBubbleDocument = () => ({
    blocks: [{ type: "paragraph" as const, content: [{ type: "text" as const, text: body.text() }] }],
  });

  const textContent = () => (
    <View class="min-w-0 gap-2">
      <If when={!!body.text()}>
        <If when={error()} else={<MarkdownView markdown={body.text()} streaming={streaming() || body.remaining()} />}>
          <TextView
            document={userBubbleDocument()}
            classes={{ root: "gap-0 text-xs leading-5 text-destructive" }}
            selectable
          />
        </If>
      </If>
      {body.remaining() && (!!body.error() || body.exceedsAutoLimit()) && (
        <Button class={QUIET_BUTTON + " self-start text-primary"} disabled={body.reading()} onPress={() => { void body.loadMore(); }}>
          {body.reading() ? t("timeline.reading") : body.error() ? t("timeline.retryBody") : t("timeline.expandMoreBody")}
        </Button>
      )}
      {!!body.error() && <Text class="text-xs text-destructive">{body.error()}</Text>}
    </View>
  );

  const terminal = () => ["completed", "failed", "cancelled", "interrupted", "stopped"].includes(message().turnStatus);
  const own = () => !user() && message().role !== "reasoning" && message().role !== "tool";
  const showFinalProcess = () =>
    props.row.process.length > 0 &&
    !!message().turnId &&
    terminal();

  const processOwnsStatus = () => {
    const tail = props.row.timeline.at(-1);
    if (!tail || message().text.trim()) return false;
    return tail.role === "reasoning" && !terminal() && message().turnStatus !== "awaitingApproval";
  };

  const containerPadding = () => props.embedded ? "w-full px-4" : "mx-auto w-full max-w-3xl px-8";

  return (
    <>
    <If when={user()}>
      <View
        testID={"message-" + message().id}
        class={`group ${containerPadding()} items-end ${body.text().trim() ? "-mb-5" : ""}`}
      >
        {!!message().attachments?.length && <View class="mb-1 max-w-[80%] min-w-0 w-full"><AttachmentCards
          attachments={message().attachments!} testID={`message-attachments-${message().id}`} size={56} align="end" /></View>}
        <If when={!!body.text() || body.remaining()}>
        <View class="max-w-[80%] min-w-0 rounded-xl bg-message-user px-3 py-2">
          <If when={!!body.text()}>
            <TextView
              document={userBubbleDocument()}
              classes={{ root: "gap-0 text-sm leading-6 text-foreground" }}
              selectable
            />
          </If>
          {body.remaining() && (!!body.error() || body.exceedsAutoLimit()) && (
            <Button class={QUIET_BUTTON + " mt-1 self-start text-primary"} disabled={body.reading()} onPress={() => { void body.loadMore(); }}>
              {body.reading() ? t("timeline.reading") : body.error() ? t("timeline.retryBody") : t("timeline.expandMoreBody")}
            </Button>
          )}
        </View>
        </If>
        {!!body.text().trim() && (
          <View class={`mt-0.5 flex h-7 w-full flex-row items-center justify-end opacity-0 ${motionClass("transition-opacity duration-150")} group-hover:opacity-100 group-focus-within:opacity-100`}>
            <CopyButton value={body.text()} itemKey={message().id} size="sm" />
          </View>
        )}
      </View>
    </If>
    <If when={!user()}>
    <View testID={"message-" + message().id} class={`${containerPadding()} items-start`}>
      <View class="w-full min-w-0 gap-3">
        <If when={props.row.process.length > 0}>
          <If when={showFinalProcess()} else={
            <TimelineSteps
              steps={props.row.timeline}
              streaming={streaming() && !message().text && !message().textBytes}
              turnActive={props.row.active && !terminal()}
              followingAnswer={!!body.text().trim()}
              sessionId={props.sessionId}
              projectId={props.projectId}
              projectPath={props.projectPath}
              collaboration={props.collaboration}
              onInspectAgent={props.onInspectAgent}
            />
          }>
            <FinalProcess
              row={props.row}
              sessionId={props.sessionId}
              projectId={props.projectId}
              projectPath={props.projectPath}
              collaboration={props.collaboration}
              onInspectAgent={props.onInspectAgent}
            />
          </If>
        </If>

        <If when={error()} else={<If when={own() && (!!body.text() || body.remaining() || !!body.error())}>{textContent()}</If>}>
          <View class="w-full min-w-0 flex-row items-start gap-2 rounded-[5px] bg-destructive/10 px-3.5 py-3 text-destructive">
            <Icon name="circleAlert" size={14} class="mt-0.5 shrink-0 text-destructive" />
            <View class="min-w-0 flex-1 gap-1.5">
              <OutputLimitHint detail={body.text} />
              {textContent()}
            </View>
          </View>
        </If>

        <If when={streaming() && !processOwnsStatus()}>
          <ConversationRunStatus row={props.row} />
        </If>
        <If when={!streaming() && !terminal() && props.row.process.length > 0 && !message().text}>
          <ConversationRunStatus row={props.row} />
        </If>

        <If when={!streaming() && !error() && own() && !!body.text().trim()}>
          <View class="flex-row items-center">
            <CopyButton value={body.text()} itemKey={message().id} size="sm" />
          </View>
        </If>
      </View>
    </View>
    </If>
    </>
  );
}
