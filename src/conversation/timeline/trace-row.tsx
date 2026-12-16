import { signal, Text, View, type JSX } from "nsh";
import { Button, Collapsible, TextView } from "nsh/base";
import { FOCUS, QUIET_BUTTON } from "../../design/controls";
import { AgentIcon, Icon, type IconName } from "../../design/icons";
import type { CollaborationState } from "../../collaboration/types";
import type { Message } from "../../workbench";
import type { ConversationMessage, ConversationRow } from "../conversation-rows";
import { useMessageBody } from "./message-body";
import { ToolDetails } from "./tool-details";
import { presentTool } from "./tool-presentation";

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
  if (["error", "failed", "errored"].includes(message.toolStatus) || message.role === "tool" && /\b(error|failed|failure)\b/.test(raw)) return { label: "执行失败", status: "error" };
  if (["cancelled", "canceled", "interrupted", "stopped"].includes(message.toolStatus) || /\b(interrupted|cancelled)\b/.test(message.turnStatus.toLowerCase())) return { label: "已停止", status: "stopped" };
  if (/approval.*(requested|pending)|awaitingapproval/.test(raw) || message.turnStatus === "awaitingApproval") return { label: "等待权限确认", status: "pending" };
  if (["running", "input-available", "pending", "queued", "dispatching"].includes(message.toolStatus)) return streaming ? { label: "执行中", status: "running" } : { label: "等待完成", status: "pending" };
  if (["completed", "output-available", "success"].includes(message.toolStatus)) return { label: "已完成", status: "completed" };
  if (message.role === "tool") return { label: streaming ? "已完成" : "已完成", status: "completed" };
  return streaming ? { label: "进行中", status: "running" } : { label: "已完成", status: "completed" };
}

function TraceItem(props: { testID: string; icon: IconName; agentBackend?: string; title: string; subtitle?: string; status: { label: string; status: TraceStatus }; defaultOpen?: boolean; children: JSX.Element }) {
  const expanded = rowExpansion(props.testID);
  const open = () => expanded() ?? !!props.defaultOpen;
  const icon: IconName | undefined = props.status.status === "error" ? "warning" : props.status.status === "running" ? "loader" : undefined;
  return <Collapsible open={open()} reveal class="w-full" content={<View class="ml-2 border-l border-border py-2 pl-4">{props.children}</View>}>
    <Button testID={props.testID} accessibilityLabel={`${props.title}${props.subtitle ? `, ${props.subtitle}` : ""}`} accessibilityDescription={props.status.label} accessibilityState={{ expanded: open() }}
      class={`min-h-9 w-full flex-row items-center gap-2 rounded-lg px-2 text-left hover:bg-muted ${FOCUS}`} onPress={() => expanded.set(!open())}>
      {props.agentBackend ? <AgentIcon backend={props.agentBackend} size={15} /> : <Icon name={props.icon} size={15} class={props.status.status === "error" ? "text-destructive" : props.status.status === "running" ? "text-primary" : "text-muted-foreground"} />}
      <Text class="min-w-0 flex-1 truncate text-[13px]">{props.title}</Text>
      <Icon name="chevronRight" size={13} class={"shrink-0 text-muted-foreground transition-transform " + (open() ? "rotate-90" : "")} />
      {!!props.subtitle && <Text class="shrink-0 text-[11px] text-muted-foreground">{props.subtitle}</Text>}
      {icon && <Icon name={icon} size={12} class={(props.status.status === "running" ? "animate-spin motion-reduce:animate-none text-primary" : "text-destructive")} />}
    </Button>
  </Collapsible>;
}

function ReasoningStep(props: { message: Message; streaming: boolean }) {
  const body = useMessageBody(() => props.message, false, () => props.streaming);
  const status = () => props.streaming ? { label: "思考中", status: "running" as const } : { label: "已完成", status: "completed" as const };
  return <TraceItem testID={`trace-step-${props.message.id}`} icon="brain" title={props.streaming ? "正在思考" : "思考过程"} status={status()} defaultOpen={props.streaming}>
    <View class="gap-1.5 py-1">
      {!!body.text() && <TextView markdown={body.text()} options={{ streaming: props.streaming || body.remaining() }} class="text-sm leading-6 text-muted-foreground" selectable />}
      {body.remaining() && <Button class={QUIET_BUTTON + " self-start text-primary"} disabled={body.reading()} onPress={() => { void body.loadMore(); }}>{body.reading() ? "读取中…" : "展开更多"}</Button>}
      {!!body.error() && <Text class="text-xs text-destructive">{body.error()}</Text>}
    </View>
  </TraceItem>;
}

function ToolStep(props: { message: ConversationMessage; streaming: boolean; projectId?: string; projectPath?: string; collaboration?: CollaborationState | null; onInspectAgent?(id: string): void }) {
  const details = () => presentTool(props.message);
  const status = () => details().statusLabel ? { label: details().statusLabel, status: details().status } : toolStatus(props.message, props.streaming);
  const title = () => props.message.collaborationTitle || details().title || props.message.toolName || "工具调用";
  const agentId = () => props.message.collaborationAgentId || details().agent?.childSessionId;
  const selected = () => props.collaboration?.agents.find((agent) => agent.id === agentId());
  const delegation = () => props.collaboration?.tasks.find((task) => task.childSessionId === agentId());
  const traceStatus = () => {
    if (props.message.collaborationKind && props.message.toolStatus) {
      const raw = props.message.toolStatus.toLowerCase();
      if (["error", "failed", "errored"].includes(raw)) return { label: "执行失败", status: "error" as const };
      if (["cancelled", "canceled", "interrupted", "stopped"].includes(raw)) return { label: "已停止", status: "stopped" as const };
      if (["running", "dispatching"].includes(raw)) return { label: "运行中", status: "running" as const };
      if (["queued", "waiting", "pending"].includes(raw)) return { label: "等待响应", status: "pending" as const };
      return { label: "已完成", status: "completed" as const };
    }
    if (props.message.collaborationKind === "delegation") {
      const raw = delegation()?.status || props.message.toolStatus;
      if (["error", "failed", "errored"].includes(raw)) return { label: "执行失败", status: "error" as const };
      if (["cancelled", "canceled", "interrupted", "stopped"].includes(raw)) return { label: "已停止", status: "stopped" as const };
      if (["running", "dispatching", "queued", "waiting"].includes(raw)) return { label: raw === "running" ? "运行中" : raw === "waiting" ? "等待响应" : "等待派遣", status: raw === "running" ? "running" as const : "pending" as const };
      return { label: "已完成", status: "completed" as const };
    }
    return status();
  };
  return <TraceItem testID={`trace-step-${props.message.id}`} icon={details().icon} agentBackend={selected()?.backend || (details().kind === "agent" ? props.message.backend : undefined)}
    title={title()} subtitle={details().subtitle} status={traceStatus()} defaultOpen={props.streaming && traceStatus().status === "running" || traceStatus().status === "error" || details().kind === "image" && !props.streaming || props.message.collaborationKind === "delegation" && traceStatus().status !== "completed"}>
    <ToolDetails message={props.message} streaming={props.streaming} projectId={props.projectId} projectPath={props.projectPath} collaboration={props.collaboration} onInspectAgent={props.onInspectAgent} />
  </TraceItem>;
}

function duration(milliseconds: number) {
  const total = Math.floor(Math.max(0, milliseconds) / 1000);
  const days = Math.floor(total / 86_400); const hours = Math.floor(total % 86_400 / 3_600); const minutes = Math.floor(total % 3_600 / 60); const seconds = total % 60;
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

function Thinking(props: { message: Message; processing: boolean }) {
  const waiting = () => props.message.turnStatus === "awaitingApproval";
  const stopped = () => ["cancelled", "interrupted", "failed"].includes(props.message.turnStatus);
  const title = () => waiting() ? "等待权限确认" : stopped() ? props.message.turnStatus === "failed" ? "执行失败" : "已停止" : props.processing ? "正在组织回答" : "正在思考…";
  return <View testID="run-status" accessibilityLiveRegion="polite" class="min-h-9 flex-row items-center gap-2 px-2 text-muted-foreground">
    <Icon name={waiting() ? "shield" : stopped() ? props.message.turnStatus === "failed" ? "warning" : "interrupted" : props.processing ? "sparkles" : "loader"} size={14} class={waiting() ? "text-amber-500" : stopped() ? "text-destructive" : "animate-spin motion-reduce:animate-none text-primary"} />
    <Text class={stopped() ? "text-xs text-destructive" : "text-xs"}>{title()}</Text>
  </View>;
}

function FinalProcess(props: { row: ConversationRow; projectId?: string; projectPath?: string; collaboration?: CollaborationState | null; onInspectAgent?(id: string): void }) {
  const expanded = rowExpansion(`process-${props.row.message.turnId}`);
  const open = () => expanded() ?? false;
  const message = props.row.message;
  const title = messageDuration(props.row);
  return <Collapsible open={open()} reveal class="w-full" content={<View class="ml-2 border-l border-border py-2 pl-4">
    {props.row.timeline.map((step) => step.role === "reasoning" ? <ReasoningStep message={step} streaming={false} /> : <ToolStep message={step} streaming={false} projectId={props.projectId} projectPath={props.projectPath} collaboration={props.collaboration} onInspectAgent={props.onInspectAgent} />)}
  </View>}>
    <Button testID={`process-${message.turnId}`} accessibilityLabel={title} accessibilityState={{ expanded: open() }} class={`min-h-8 w-full flex-row items-center gap-2 rounded-lg px-2 text-left text-muted-foreground hover:bg-muted ${FOCUS}`} onPress={() => expanded.set(!open())}>
      <Icon name="chevronRight" size={13} class={open() ? "rotate-90" : ""} /><Text class="flex-1 text-xs">{title}</Text>
    </Button>
  </Collapsible>;
}

export function TraceRow(props: { row: ConversationRow; streaming?: boolean; projectId?: string; projectPath?: string; collaboration?: CollaborationState | null; onInspectAgent?(id: string): void }) {
  const message = () => props.row.message; const streaming = () => props.streaming ?? props.row.active;
  const user = () => message().role === "user"; const error = () => message().role === "error";
  const body = useMessageBody(message, false, () => streaming());
  const textContent = () => <View class="gap-1.5">
    {!!body.text() && <TextView markdown={body.text()} options={{ streaming: streaming() || body.remaining() }} class="text-sm leading-6" selectable />}
    {body.remaining() && <Button class={QUIET_BUTTON + " self-start text-primary"} disabled={body.reading()} onPress={() => { void body.loadMore(); }}>{body.reading() ? "读取中…" : "展开更多正文"}</Button>}
    {!!body.error() && <Text class="text-xs text-destructive">{body.error()}</Text>}
  </View>;
  const terminal = () => ["completed", "failed", "cancelled", "interrupted"].includes(message().turnStatus);
  const own = () => !user() && message().role !== "reasoning" && message().role !== "tool";
  return <View testID={"message-" + message().id} class={"mx-auto w-full max-w-3xl px-6 " + (user() ? "items-end" : "items-start")}>
    {user() ? <View class="max-w-3/4 rounded-2xl bg-muted px-4 py-3">{textContent()}</View> : <View class={error() ? "w-full rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3" : "w-full gap-1 py-0.5"}>
      {!!props.row.process.length && <View class="gap-0.5">
        {terminal() && !!message().turnStartedAt && !!message().turnFinishedAt
          ? <FinalProcess row={props.row} projectId={props.projectId} projectPath={props.projectPath} collaboration={props.collaboration} onInspectAgent={props.onInspectAgent} />
          : props.row.timeline.map((step) => step.role === "reasoning"
            ? <ReasoningStep message={step} streaming={streaming() && step === props.row.timeline.at(-1)} />
            : <ToolStep message={step} streaming={streaming()} projectId={props.projectId} projectPath={props.projectPath} collaboration={props.collaboration} onInspectAgent={props.onInspectAgent} />)}
      </View>}
      {error() && <View class="mb-1 flex-row items-center gap-2"><Icon name="warning" size={15} class="text-destructive" /><Text class="text-xs font-medium text-destructive">处理未完成</Text></View>}
      {own() && textContent()}
      {streaming() && <Thinking message={message()} processing={!!message().text} />}
      {!streaming() && !terminal() && props.row.process.length > 0 && !message().text && <Thinking message={message()} processing={false} />}
    </View>}
  </View>;
}
