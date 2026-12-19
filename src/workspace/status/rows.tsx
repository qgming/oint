import { Text, View } from "nsh";
import { Button } from "nsh/base";
import { collaborationCopy, collaborationStatus } from "../../collaboration/copy";
import { backendLabel } from "../../configuration";
import { AgentIcon, Icon, type IconName } from "../../design/icons";
import { statusActive, statusElapsed, type StatusAgent } from "./agents";
import { Hint } from "../../design/hint";

export const STATUS_ROW = "min-h-[30px] min-w-0 w-full flex-row items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs hover:bg-accent focus-visible:bg-accent";

export function statusColor(status: string) {
  if (["failed", "error", "errored", "notFound"].includes(status)) return "bg-destructive";
  if (["waiting", "waiting-approval", "awaitingApproval"].includes(status)) return "bg-amber-500";
  if (statusActive(status)) return "bg-blue-500";
  if (["completed", "active"].includes(status)) return "bg-emerald-500";
  return "bg-muted-foreground/60";
}

export function StatusDot(props: { status: string }) {
  return <View accessible={false} class={"h-[5px] w-[5px] shrink-0 rounded-full " + statusColor(props.status)} />;
}

export function StatusRow(props: { icon: IconName; label: string; value?: string; status?: string; tooltip?: string; testID: string; onPress(): void }) {
  return <Button testID={props.testID} class={STATUS_ROW} tooltip={<Hint text={props.tooltip} />} onPress={props.onPress}>
    <Icon name={props.icon} size={16} class="text-muted-foreground" />
    <Text class="min-w-0 flex-1 line-clamp-1">{props.label}</Text>
    {props.status && <StatusDot status={props.status} />}
    {props.value && <Text class="max-w-[44%] line-clamp-1 text-[11px] text-muted-foreground">{props.value}</Text>}
  </Button>;
}

export function StatusAgentRow(props: { agent: StatusAgent; now: number; onPress(): void }) {
  const label = () => collaborationStatus(props.agent.status, collaborationCopy("zh"));
  const detail = () => [backendLabel(props.agent.backend), props.agent.native ? "原生子代理" : "", props.agent.parentName ? "↳ " + props.agent.parentName : "", label()].filter(Boolean).join(" · ");
  return <Button testID={(props.agent.native ? "session-status-native-agent-" : "session-status-agent-") + props.agent.id} class={STATUS_ROW} accessibilityLabel={props.agent.name + " · " + detail()} tooltip={<Hint text={props.agent.name + "\n" + detail()} />} onPress={props.onPress}>
    <View class="relative h-5 w-4 shrink-0 items-center justify-center"><AgentIcon backend={props.agent.backend} size={16} /><View class="absolute -bottom-0.5 -right-0.5 rounded-full border-2 border-sidebar"><StatusDot status={props.agent.status} /></View></View>
    <Text class="min-w-0 flex-1 line-clamp-1">{props.agent.name}</Text><Text class="max-w-[44%] line-clamp-1 text-[11px] tabular-nums text-muted-foreground">{statusElapsed(props.agent, props.now) ?? label()}</Text>
  </Button>;
}

export function StatusDiffRow(props: { loaded: boolean; added: number; removed: number; onPress(): void }) {
  return <Button testID="session-status-diff" class={STATUS_ROW} accessibilityLabel={props.loaded ? `差异: +${props.added} −${props.removed}` : "差异"} onPress={props.onPress}>
    <Icon name="fileDiff" size={16} class="text-muted-foreground" /><Text class="min-w-0 flex-1">差异</Text>
    {props.loaded ? <View class="flex-row gap-1.5"><Text class="text-[11px] tabular-nums text-emerald-600 dark:text-emerald-400">+{props.added}</Text><Text class="text-[11px] tabular-nums text-destructive">−{props.removed}</Text></View> : <Text class="text-[11px] text-muted-foreground">—</Text>}
  </Button>;
}
