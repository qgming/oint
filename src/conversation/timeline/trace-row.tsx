import { signal, Text, View } from "nsh";
import { Button, TextView } from "nsh/base";
import { QUIET_BUTTON } from "../../design/controls";
import { AgentIcon, Icon, type IconName } from "../../design/icons";
import type { CollaborationState } from "../../collaboration/types";
import type { Message } from "../../workbench";
import type { ConversationMessage, ConversationRow } from "../conversation-rows";
import { useMessageBody } from "./message-body";
import { CopyButton } from "./code-block";
import { MarkdownView } from "./markdown-view";
import { ToolDetails } from "./tool-details";
import { presentTool } from "./tool-presentation";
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

function rowExpansion(id: string) {
  let state = expandedRows.get(id);
  if (!state) { state = signal<boolean | null>(null); expandedRows.set(id, state); }
  return state;
}

function toolStatus(message: Message, streaming: boolean): { label: string; status: TraceStatus } {
  const raw = `${message.toolStatus} ${message.text}`.toLowerCase();
  if (message.role === "error" || /approval.*denied|permission.*denied|\bdenied\b/.test(raw)) return { label: "已拒绝", status: "error" };
  if (["error", "failed", "errored"].includes(message.toolStatus) || message.role === "tool" && /\b(error|failed|failure)\b/.test(raw)) return { label: "处理未完成", status: "error" };
  if (["cancelled", "canceled", "interrupted", "stopped"].includes(message.toolStatus) || /\b(interrupted|cancelled)\b/.test(message.turnStatus.toLowerCase())) return { label: "处理已停止", status: "stopped" };
  if (/approval.*(requested|pending)|awaitingapproval/.test(raw) || message.turnStatus === "awaitingApproval") return { label: "等待权限确认", status: "pending" };
  if (["running", "input-available", "pending", "queued", "dispatching"].includes(message.toolStatus)) return streaming ? { label: "执行中…", status: "running" } : { label: "正在处理…", status: "pending" };
  if (["completed", "output-available", "success"].includes(message.toolStatus)) return { label: "已完成", status: "completed" };
  if (message.role === "tool") return { label: "已完成", status: "completed" };
  return streaming ? { label: "执行中…", status: "running" } : { label: "已完成", status: "completed" };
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

function ReasoningStep(props: { messages: Message[]; streaming: boolean }) {
  const first = () => props.messages[0]!;
  const last = () => props.messages.at(-1)!;
  const body = useMessageBody(last, false, () => props.streaming);
  const expanded = rowExpansion(`trace-step-${first().id}`);
  const open = () => expanded() ?? props.streaming;
  const combinedText = () => {
    if (props.messages.length === 1) return body.text();
    const head = props.messages.slice(0, -1).map((item) => item.text).filter((value) => value.trim());
    const tail = body.text();
    return [...head, ...(tail.trim() ? [tail] : [])].join("\n\n");
  };
  const title = () => props.streaming ? "思考中…" : "思考过程";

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
        {!!combinedText() && <MarkdownView markdown={combinedText()} streaming={props.streaming || body.remaining()} muted />}
        {body.remaining() && (
          <Button class={QUIET_BUTTON + " self-start text-primary"} disabled={body.reading()} onPress={() => { void body.loadMore(); }}>
            {body.reading() ? "读取中…" : "展开更多"}
          </Button>
        )}
        {!!body.error() && <Text class="text-xs text-destructive">{body.error()}</Text>}
      </View>
    </TraceCollapsible>
  );
}

function ToolStep(props: {
  message: ConversationMessage;
  streaming: boolean;
  projectId?: string;
  projectPath?: string;
  collaboration?: CollaborationState | null;
  onInspectAgent?(id: string): void;
}) {
  const details = () => presentTool(props.message);
  const baseStatus = () => details().statusLabel ? { label: details().statusLabel, status: details().status } : toolStatus(props.message, props.streaming);
  const agentId = () => props.message.collaborationAgentId || details().agent?.childSessionId;
  const selected = () => props.collaboration?.agents.find((agent) => agent.id === agentId());
  const delegation = () => props.collaboration?.tasks.find((task) => task.childSessionId === agentId());
  const traceStatus = (): { label: string; status: TraceStatus } => {
    if (props.message.collaborationKind && props.message.toolStatus) {
      const raw = props.message.toolStatus.toLowerCase();
      if (["error", "failed", "errored"].includes(raw)) return { label: "处理未完成", status: "error" };
      if (["cancelled", "canceled", "interrupted", "stopped"].includes(raw)) return { label: "处理已停止", status: "stopped" };
      if (["running", "dispatching"].includes(raw)) return { label: "执行中…", status: "running" };
      if (["queued", "waiting", "pending"].includes(raw)) return { label: "正在处理…", status: "pending" };
      return { label: "已完成", status: "completed" };
    }
    if (props.message.collaborationKind === "delegation") {
      const raw = delegation()?.status || props.message.toolStatus;
      if (["error", "failed", "errored"].includes(raw)) return { label: "处理未完成", status: "error" };
      if (["cancelled", "canceled", "interrupted", "stopped"].includes(raw)) return { label: "处理已停止", status: "stopped" };
      if (["running", "dispatching", "queued", "waiting"].includes(raw)) {
        return { label: raw === "running" ? "执行中…" : "正在处理…", status: raw === "running" ? "running" : "pending" };
      }
      return { label: "已完成", status: "completed" };
    }
    return baseStatus();
  };

  const expanded = rowExpansion(`trace-step-${props.message.id}`);
  const isCollaboration = () => Boolean(props.message.collaborationKind || details().kind === "agent");

  if (isCollaboration()) {
    const kind = props.message.collaborationKind;
    const targetName = selected()?.name || props.message.collaborationAgentId || details().title || props.message.toolName || "子代理";
    const title = props.message.collaborationTitle
      || (kind === "received" || kind === "message"
        ? `消息来自@${targetName}`
        : kind === "delegation" || details().kind === "agent" ? `派遣@${targetName}` : targetName);
    const backend = selected()?.backend || (details().kind === "agent" ? props.message.backend : "");
    const status = traceStatus();
    const defaultOpen = kind === "delegation" && status.status !== "completed";
    const open = () => expanded() ?? defaultOpen;
    const bodyText = () => kind === "received" || kind === "message"
      ? props.message.text
      : (delegation()?.task || details().agent?.task || props.message.text);
    const icon = () => backend
      ? <AgentIcon backend={backend} size={16} />
      : <Icon name={kind === "received" || kind === "message" ? "messageSquare" : "inspectorAgents"} size={16} />;

    return (
      <SubagentTrace
        testID={`trace-step-${props.message.id}`}
        open={open()}
        onToggle={() => expanded.set(!open())}
        title={title}
        accessibilityDescription={status.label}
        status={traceLineStatus(status.status)}
        icon={icon()}
        inspectLabel={`查看执行: ${targetName}`}
        onInspect={agentId() && props.onInspectAgent ? () => props.onInspectAgent?.(agentId()!) : undefined}
      >
        <View testID={kind === "message" || kind === "received" ? `collaboration-message-${props.message.id}` : undefined} class="min-w-0 gap-2">
          {!!bodyText() && <MarkdownView markdown={bodyText()} muted />}
        </View>
      </SubagentTrace>
    );
  }

  const title = () => {
    const info = details();
    if (info.kind === "image") {
      if (props.message.toolName === "imageGeneration") return "已生成图片";
      return traceStatus().status === "running" ? "正在查看图片…" : "已查看图片";
    }
    if (info.kind === "plan") return "计划";
    if (info.kind === "web" && !info.title) return "网络搜索";
    return info.title || props.message.toolName || "工具调用";
  };

  const defaultOpen = () =>
    (props.streaming && traceStatus().status === "running") ||
    traceStatus().status === "error" ||
    details().kind === "image" ||
    details().kind === "plan";
  const open = () => expanded() ?? defaultOpen();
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
          {nonZeroExit() && <TraceDescription>{`退出码: ${details().shell!.exitCode}`}</TraceDescription>}
          {badge() && (
            <TraceIcon>
              <Icon
                name={badge()!}
                size={15}
                class={status().status === "running" ? "animate-spin motion-reduce:animate-none" : ""}
              />
            </TraceIcon>
          )}
        </>
      }
    >
      <ToolDetails
        message={props.message}
        streaming={props.streaming}
        projectId={props.projectId}
        projectPath={props.projectPath}
        collaboration={props.collaboration}
        onInspectAgent={props.onInspectAgent}
      />
    </TraceCollapsible>
  );
}

function ToolGroup(props: {
  tools: ConversationMessage[];
  streaming: boolean;
  projectId?: string;
  projectPath?: string;
  collaboration?: CollaborationState | null;
  onInspectAgent?(id: string): void;
}) {
  const first = () => props.tools[0]!;
  const expanded = rowExpansion(`tool-group-${first().id}`);
  const open = () => expanded() ?? false;
  const running = () => props.streaming && props.tools.some((item) => toolStatus(item, true).status === "running");
  const title = () => `${props.tools.length} 次工具调用`;

  return (
    <TraceCollapsible
      testID={`tool-group-${first().id}`}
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
              class={running() ? "animate-spin motion-reduce:animate-none" : ""}
            />
          </TraceIcon>
          <TraceTitle running={running()}>{title()}</TraceTitle>
        </>
      }
    >
      <Trace class="gap-3">
        {props.tools.map((step) => (
          <ToolStep
            message={step}
            streaming={props.streaming}
            projectId={props.projectId}
            projectPath={props.projectPath}
            collaboration={props.collaboration}
            onInspectAgent={props.onInspectAgent}
          />
        ))}
      </Trace>
    </TraceCollapsible>
  );
}

type TimelineGroup =
  | { kind: "reasoning"; messages: ConversationMessage[]; isLast: boolean }
  | { kind: "tools"; messages: ConversationMessage[] }
  | { kind: "single"; message: ConversationMessage };

function groupTimeline(steps: ConversationMessage[]): TimelineGroup[] {
  const groups: TimelineGroup[] = [];
  for (let index = 0; index < steps.length; index++) {
    const step = steps[index]!;
    if (step.role === "reasoning") {
      const reasoning: ConversationMessage[] = [step];
      while (steps[index + 1]?.role === "reasoning") {
        reasoning.push(steps[++index]!);
      }
      groups.push({ kind: "reasoning", messages: reasoning, isLast: index === steps.length - 1 });
      continue;
    }
    const isStandalone = (item: ConversationMessage) =>
      Boolean(item.collaborationKind) || presentTool(item).kind === "image";
    if (isStandalone(step)) {
      groups.push({ kind: "single", message: step });
      continue;
    }
    const tools: ConversationMessage[] = [step];
    while (
      steps[index + 1] &&
      steps[index + 1]!.role !== "reasoning" &&
      !isStandalone(steps[index + 1]!)
    ) {
      tools.push(steps[++index]!);
    }
    if (tools.length > 1) groups.push({ kind: "tools", messages: tools });
    else groups.push({ kind: "single", message: step });
  }
  return groups;
}

function TimelineSteps(props: {
  steps: ConversationMessage[];
  streaming: boolean;
  projectId?: string;
  projectPath?: string;
  collaboration?: CollaborationState | null;
  onInspectAgent?(id: string): void;
}) {
  const groups = () => groupTimeline(props.steps);
  return (
    <Trace class="gap-3">
      {groups().map((group) =>
        group.kind === "reasoning" ? (
          <ReasoningStep messages={group.messages} streaming={props.streaming && group.isLast} />
        ) : group.kind === "tools" ? (
          <ToolGroup
            tools={group.messages}
            streaming={props.streaming}
            projectId={props.projectId}
            projectPath={props.projectPath}
            collaboration={props.collaboration}
            onInspectAgent={props.onInspectAgent}
          />
        ) : (
          <ToolStep
            message={group.message}
            streaming={props.streaming}
            projectId={props.projectId}
            projectPath={props.projectPath}
            collaboration={props.collaboration}
            onInspectAgent={props.onInspectAgent}
          />
        ),
      )}
    </Trace>
  );
}

function duration(milliseconds: number) {
  const total = Math.floor(Math.max(0, milliseconds) / 1000);
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const seconds = total % 60;
  return `用时${days ? `${days}天` : ""}${days || hours ? `${hours}小时` : ""}${minutes || hours || days ? `${minutes}分` : ""}${seconds}秒`;
}

function messageDuration(row: ConversationRow) {
  if (row.message.turnStartedAt != null && row.message.turnFinishedAt != null && row.message.turnFinishedAt >= row.message.turnStartedAt) {
    return duration(row.message.turnFinishedAt - row.message.turnStartedAt);
  }
  const user = row.timeline.find((item) => item.role === "user");
  return user?.turnStartedAt != null && row.message.turnFinishedAt != null && row.message.turnFinishedAt >= user.turnStartedAt
    ? duration(row.message.turnFinishedAt - user.turnStartedAt)
    : "处理过程";
}

function ConversationRunStatus(props: { message: Message; processing: boolean }) {
  const waiting = () => props.message.turnStatus === "awaitingApproval";
  const stopped = () => ["cancelled", "interrupted", "failed"].includes(props.message.turnStatus);
  const title = () => waiting()
    ? "等待权限确认"
    : stopped()
      ? (props.message.turnStatus === "failed" ? "处理未完成" : "处理已停止")
      : props.processing
        ? "正在回复…"
        : "思考中…";
  const status = (): TraceLineStatus => waiting() ? "pending" : stopped() ? "error" : "running";
  const icon = (): IconName => waiting()
    ? "terminal"
    : stopped()
      ? (props.message.turnStatus === "failed" ? "circleAlert" : "interrupted")
      : "loader";

  return (
    <TraceLine testID="run-status" live status={status()}>
      <TraceIcon>
        <Icon
          name={icon()}
          size={16}
          class={!waiting() && !stopped() ? "animate-spin motion-reduce:animate-none" : ""}
        />
      </TraceIcon>
      <TraceTitle running={!waiting() && !stopped()}>{title()}</TraceTitle>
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
  projectId?: string;
  projectPath?: string;
  collaboration?: CollaborationState | null;
  onInspectAgent?(id: string): void;
}) {
  const expanded = rowExpansion(`process-${props.row.message.turnId}`);
  const open = () => expanded() ?? false;
  const title = () => messageDuration(props.row);

  return (
    <Trace>
      <TraceCollapsible
        testID={`process-${props.row.message.turnId}`}
        contentTestID={`process-content-${props.row.message.turnId}`}
        open={open()}
        onToggle={() => expanded.set(!open())}
        accessibilityLabel={title()}
        borderless
        trigger={<TraceTitle>{title()}</TraceTitle>}
      >
        <TimelineSteps
          steps={props.row.timeline}
          streaming={false}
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
  const body = useMessageBody(message, false, () => streaming());

  const userBubbleDocument = () => ({
    blocks: [{ type: "paragraph" as const, content: [{ type: "text" as const, text: body.text() }] }],
  });

  const textContent = () => (
    <View class="min-w-0 gap-2">
      {!!body.text() && (
        error() ? (
          <TextView
            document={userBubbleDocument()}
            classes={{ root: "gap-0 text-xs leading-5 text-destructive" }}
            selectable
          />
        ) : (
          <MarkdownView markdown={body.text()} streaming={streaming() || body.remaining()} />
        )
      )}
      {body.remaining() && (
        <Button class={QUIET_BUTTON + " self-start text-primary"} disabled={body.reading()} onPress={() => { void body.loadMore(); }}>
          {body.reading() ? "读取中…" : "展开更多正文"}
        </Button>
      )}
      {!!body.error() && <Text class="text-xs text-destructive">{body.error()}</Text>}
    </View>
  );

  const terminal = () => ["completed", "failed", "cancelled", "interrupted"].includes(message().turnStatus);
  const own = () => !user() && message().role !== "reasoning" && message().role !== "tool";
  const showFinalProcess = () =>
    props.row.process.length > 0 &&
    message().role === "assistant" &&
    message().turnStatus === "completed" &&
    !!body.text().trim() &&
    message().turnStartedAt != null &&
    message().turnFinishedAt != null;

  const processOwnsStatus = () => {
    const tail = props.row.timeline.at(-1);
    if (!tail || message().text.trim()) return false;
    if (tail.role === "reasoning") return true;
    return toolStatus(tail, true).status === "running";
  };

  const containerPadding = () => props.embedded ? "w-full px-4" : "mx-auto w-full max-w-3xl px-8";

  if (user()) {
    return (
      <View
        testID={"message-" + message().id}
        class={`group ${containerPadding()} items-end ${body.text().trim() ? "-mb-5" : ""}`}
      >
        <View class="max-w-[80%] min-w-0 rounded-xl bg-muted px-3 py-2">
          {!!body.text() && (
            <TextView
              document={userBubbleDocument()}
              classes={{ root: "gap-0 text-sm leading-6 text-foreground" }}
              selectable
            />
          )}
          {body.remaining() && (
            <Button class={QUIET_BUTTON + " mt-1 self-start text-primary"} disabled={body.reading()} onPress={() => { void body.loadMore(); }}>
              {body.reading() ? "读取中…" : "展开更多正文"}
            </Button>
          )}
        </View>
        {!!body.text().trim() && (
          <View class="mt-0.5 flex h-7 w-full flex-row items-center justify-end opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100">
            <CopyButton value={body.text()} size="sm" />
          </View>
        )}
      </View>
    );
  }

  return (
    <View testID={"message-" + message().id} class={`${containerPadding()} items-start`}>
      <View class="w-full min-w-0 gap-3">
        {!!props.row.process.length && (
          showFinalProcess() ? (
            <FinalProcess
              row={props.row}
              projectId={props.projectId}
              projectPath={props.projectPath}
              collaboration={props.collaboration}
              onInspectAgent={props.onInspectAgent}
            />
          ) : (
            <TimelineSteps
              steps={props.row.timeline}
              streaming={streaming()}
              projectId={props.projectId}
              projectPath={props.projectPath}
              collaboration={props.collaboration}
              onInspectAgent={props.onInspectAgent}
            />
          )
        )}

        {error() ? (
          <View class="w-full min-w-0 flex-row items-start gap-2 rounded-[5px] bg-destructive/10 px-3.5 py-3 text-destructive">
            <Icon name="circleAlert" size={14} class="mt-0.5 shrink-0 text-destructive" />
            <View class="min-w-0 flex-1">{textContent()}</View>
          </View>
        ) : (
          own() && (!!body.text() || body.remaining() || !!body.error()) && textContent()
        )}

        {streaming() && !processOwnsStatus() && (
          <ConversationRunStatus message={message()} processing={!!message().text} />
        )}
        {!streaming() && !terminal() && props.row.process.length > 0 && !message().text && (
          <ConversationRunStatus message={message()} processing={false} />
        )}

        {!streaming() && !error() && own() && !!body.text().trim() && (
          <View class="flex-row items-center">
            <CopyButton value={body.text()} size="sm" />
          </View>
        )}
      </View>
    </View>
  );
}
