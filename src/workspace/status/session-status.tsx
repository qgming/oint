import { computed, effect, Scroll, signal, Text, untracked, View, type Signal } from "nsh";
import { Button, Popover } from "nsh/base";
import { collaborationCopy, collaborationStatus } from "../../collaboration/copy";
import { currentLanguage, t } from "../../i18n";
import { backendLabel } from "../../configuration";
import { AgentIcon, Icon } from "../../design/icons";
import { ICON_BUTTON } from "../../design/controls";
import type { Project, Session } from "../../workbench";
import { createStatusView } from "./controller";
import { statusActive, statusAgents } from "./agents";
import { StatusAgentRow, StatusDiffRow, StatusDot, StatusRow } from "./rows";
import { Hint } from "../../design/hint";

export interface SessionStatusProps {
  session: Session;
  open: Signal<boolean>;
  project?: Project;
  onOpenWorkspace(): void;
  onOpenDiff(): void;
  onOpenGit(): void;
  onOpenAgents(agentId?: string): void;
  onOpenTeam(): void;
}

export function SessionStatus(props: SessionStatusProps) {
  const text = collaborationCopy(currentLanguage());
  const open = props.open;
  const view = createStatusView(open, () => props.session);
  const group = view.group;
  const agents = computed(() => statusAgents(group(), props.session.id));
  const running = computed(() => agents().filter((agent) => statusActive(agent.status)).length);
  const now = signal(Date.now());
  effect(() => {
    if (!open() || !agents().some((agent) => statusActive(agent.status) && agent.startedAt !== undefined)) return;
    untracked(() => now.set(Date.now()));
    const timer = setInterval(() => now.set(Date.now()), 1_000);
    return () => clearInterval(timer);
  });
  const branch = () => view.git()?.detached ? "HEAD" : view.git()?.branch ?? "";
  const sync = () => [view.git()?.ahead ? "↑" + view.git()!.ahead : "", view.git()?.behind ? "↓" + view.git()!.behind : ""].filter(Boolean).join(" ");
  const gitDetail = () => [view.git()?.upstream ?? "", sync()].filter(Boolean).join(" ");
  const status = () => props.session.status;
  const click = (action: () => void) => { open.set(false); action(); };
  return <Popover open={open()} onOpenChange={({ open: value, reason }) => {
    if (!value && reason === "focus") return;
    open.set(value);
  }} placement="bottom" align="end" offset={12} margin={12}
    popupClass="w-[280px] rounded-xl border border-border bg-sidebar p-1.5 text-foreground shadow-xl"
    trigger={<Button testID="session-status" class={ICON_BUTTON} accessibilityLabel={t("workspace.status.title")} tooltip={<Hint text={t("workspace.status.title")} />}><Icon name="squareMenu" size={16} /></Button>}>
    <Scroll testID="session-status-panel" accessibilityLabel={t("workspace.status.title")} class="max-h-[480px] min-w-0" contentClass="gap-0.5">
      <View class="min-h-[30px] min-w-0 flex-row items-center gap-2 px-1.5 py-1"><AgentIcon backend={props.session.backend} size={16} /><Text class="min-w-0 flex-1 text-xs">{backendLabel(props.session.backend)}</Text><StatusDot status={status()} /><Text testID="session-status-label" class="text-[11px] text-muted-foreground">{collaborationStatus(status(), text)}</Text></View>
      <If when={!!group()?.team}><StatusRow testID="session-status-team" icon="usersRound" label={text.team} status={group()!.team!.status} value={collaborationStatus(group()!.team!.status, text)} onPress={() => click(props.onOpenTeam)} /></If>
      <StatusRow testID="session-status-workspace" icon="folderOpen" label={t("workspace.status.explorer")} onPress={() => click(props.onOpenWorkspace)} />
      <If when={!!branch()}><StatusRow testID="session-status-branch" icon="gitBranch" label={branch()} value={gitDetail()} tooltip={[view.git()?.detached ? t("workspace.status.detachedHead") : "", branch(), gitDetail()].filter(Boolean).join(" · ")} onPress={() => click(props.onOpenGit)} /></If>
      <StatusDiffRow loaded={view.git() != null} added={view.changes().added} removed={view.changes().removed} onPress={() => click(props.onOpenDiff)} />
      <If when={!!view.gitError()}><Text testID="session-status-git-error" class="px-1.5 py-1 text-[11px] leading-4 text-muted-foreground">{view.gitError()}</Text></If>
      <If when={!!view.groupError()}><Text testID="session-status-group-error" class="px-1.5 py-1 text-[11px] leading-4 text-destructive">{view.groupError()}</Text></If>
      <If when={agents().length > 0}><View class="mt-1">
        <View class="mb-1 min-h-6 flex-row items-center px-1.5"><Text class="min-w-0 flex-1 text-[11px] text-muted-foreground">{text.agents} · {running() ? t("workspace.status.runningCount", { count: running() }) : t("workspace.status.totalCount", { count: agents().length })}</Text><Button testID="session-status-all-agents" class="h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent focus-visible:bg-accent" accessibilityLabel={t("workspace.status.showAllAgents")} onPress={() => click(() => props.onOpenAgents())}><Icon name="more" size={14} /></Button></View>
        <Scroll class="max-h-56"><Each of={agents()} key={(agent) => agent.selection}>{(agent) => <StatusAgentRow agent={agent()} now={now()} onPress={() => click(() => agent().member ? props.onOpenTeam() : props.onOpenAgents(agent().selection))} />}</Each></Scroll>
      </View></If>
    </Scroll>
  </Popover>;
}
