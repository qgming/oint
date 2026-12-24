import { Text, View } from "nsh";
import { Button } from "nsh/base";
import { collaborationCopy, collaborationStatus } from "../../collaboration/copy";
import { backendLabel } from "../../configuration";
import { AgentIcon, Icon, type IconName } from "../../design/icons";
import { statusElapsed, type StatusAgent } from "./agents";
import { Hint } from "../../design/hint";
import { StatusDot } from "../../design/status-dot";
import { currentLanguage, t } from "../../i18n";
export { StatusDot, statusColor } from "../../design/status-dot";

export const STATUS_ROW = "min-h-[30px] min-w-0 w-full flex-row items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs hover:bg-accent focus-visible:bg-accent";

export function StatusRow(props: { icon: IconName; label: string; value?: string; status?: string; tooltip?: string; testID: string; onPress(): void }) {
  return <Button testID={props.testID} class={STATUS_ROW} tooltip={<Hint text={props.tooltip} />} onPress={props.onPress}>
    <Icon name={props.icon} size={16} class="text-muted-foreground" />
    <Text class="min-w-0 flex-1 line-clamp-1">{props.label}</Text>
    {props.status && <StatusDot status={props.status} />}
    {props.value && <Text class="max-w-[44%] line-clamp-1 text-[11px] text-muted-foreground">{props.value}</Text>}
  </Button>;
}

export function StatusAgentRow(props: { agent: StatusAgent; now: number; onPress(): void }) {
  const label = () => collaborationStatus(props.agent.status, collaborationCopy(currentLanguage()));
  const detail = () => [backendLabel(props.agent.backend), props.agent.native ? t("workspace.status.nativeAgent") : "", props.agent.parentName ? "↳ " + props.agent.parentName : "", label()].filter(Boolean).join(" · ");
  return <Button testID={(props.agent.native ? "session-status-native-agent-" : "session-status-agent-") + props.agent.id} class={STATUS_ROW} accessibilityLabel={props.agent.name + " · " + detail()} tooltip={<Hint text={props.agent.name + "\n" + detail()} />} onPress={props.onPress}>
    <View class="relative h-5 w-4 shrink-0 items-center justify-center"><AgentIcon backend={props.agent.backend} size={16} /><View class="absolute -bottom-0.5 -right-0.5 rounded-full border-2 border-sidebar"><StatusDot status={props.agent.status} /></View></View>
    <Text class="min-w-0 flex-1 line-clamp-1">{props.agent.name}</Text><Text class="max-w-[44%] line-clamp-1 text-[11px] tabular-nums text-muted-foreground">{statusElapsed(props.agent, props.now) ?? label()}</Text>
  </Button>;
}

export function StatusGitRow(props: {
  branch: string;
  sync?: string;
  added: number;
  removed: number;
  hasChanges: boolean;
  tooltip?: string;
  onPress(): void;
}) {
  const accessibilityLabel = () => props.hasChanges
    ? t("workspace.status.branchWithDiff", { branch: props.branch, added: props.added, removed: props.removed })
    : props.branch;
  return (
    <Button
      testID="session-status-branch"
      class={STATUS_ROW}
      accessibilityLabel={accessibilityLabel()}
      tooltip={<Hint text={props.tooltip} />}
      onPress={props.onPress}
    >
      <Icon name="gitBranch" size={16} class="text-muted-foreground" />
      <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
        <Text class="min-w-0 shrink line-clamp-1 text-xs">{props.branch}</Text>
        {!!props.sync && <Text class="shrink-0 text-[11px] tabular-nums text-muted-foreground">{props.sync}</Text>}
      </View>
      {props.hasChanges && (
        <View testID="session-status-diff" class="shrink-0 flex-row items-center gap-1.5">
          <Text class="text-[11px] tabular-nums text-emerald-600 dark:text-emerald-400">+{props.added}</Text>
          <Text class="text-[11px] tabular-nums text-destructive">−{props.removed}</Text>
        </View>
      )}
    </Button>
  );
}
