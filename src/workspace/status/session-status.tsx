import { computed, effect, linkedSignal, Scroll, Text, View, type Signal } from "nsh";
import { Button, Popover } from "nsh/base";
import { collaborationCopy, collaborationStatus } from "../../collaboration/copy";
import { currentLanguage, t } from "../../i18n";
import { Icon } from "../../design/icons";
import { ICON_BUTTON, OUTLINE_BUTTON } from "../../design/controls";
import type { KanbanBoard, PersistentStatus, Project, Session, SessionPage, SessionTodoItem } from "../../workbench";
import { presentTool } from "../../conversation/timeline/tool-presentation";
import { kanbanStatusMeta } from "../../kanban/kanban-status";
import { createStatusView } from "./controller";
import { statusActive, statusAgents } from "./agents";
import { StatusAgentRow, StatusGitRow, StatusRow } from "./rows";
import { Hint } from "../../design/hint";

function formatCompactDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  if (minutes > 0) return secs > 0 ? `${minutes}m ${secs}s` : `${minutes}m`;
  return `${secs}s`;
}

function isMissingGitRepoError(error: string): boolean {
  const trimmed = error.trim();
  if (!trimmed) return false;
  return trimmed.includes("无法打开 Git 仓库") || /not a git repository/i.test(trimmed);
}

function persistentBadge(state: PersistentStatus): { label: string; cls: string } {
  if (state.sleeping) {
    return { label: t("workspace.status.persistentSleeping"), cls: "bg-[#b2802d]/15 text-[#b2802d] dark:text-[#d4ad67]" };
  }
  if (state.active) {
    return { label: t("workspace.status.persistentActive"), cls: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" };
  }
  return { label: t("workspace.status.persistentStandby"), cls: "bg-muted text-muted-foreground" };
}

function checkpointStatusMeta(status: string): { label: string; tone: string } {
  const normalized = status.trim().toLowerCase();
  if (normalized === "completed" || normalized === "done") {
    return { label: t("workspace.status.checkpointStatusCompleted"), tone: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" };
  }
  if (normalized === "blocked" || normalized === "failed") {
    return { label: t("workspace.status.checkpointStatusBlocked"), tone: "bg-destructive/15 text-destructive" };
  }
  if (normalized === "waiting" || normalized === "paused") {
    return { label: t("workspace.status.checkpointStatusWaiting"), tone: "bg-[#b2802d]/15 text-[#b2802d] dark:text-[#d4ad67]" };
  }
  return { label: t("workspace.status.checkpointStatusInProgress"), tone: "bg-primary/12 text-primary" };
}

function PersistentStatusCard(props: { state: PersistentStatus }) {
  const budgetTotal = () => Math.max(1, props.state.budgetSeconds || 24 * 60 * 60);
  const usedRatio = () => Math.min(100, Math.max(0, Math.round(((budgetTotal() - props.state.budgetRemainingSeconds) / budgetTotal()) * 100)));
  const checkpoint = () => props.state.checkpoint;
  const cpStatus = () => checkpoint() ? checkpointStatusMeta(checkpoint()!.status) : null;

  return (
    <View testID="session-status-persistent" class="mx-1 min-w-0 gap-1.5 rounded-lg border border-border/80 bg-card/60 p-2 dark:bg-input/25">
      <View class="h-1 w-full overflow-hidden rounded-full bg-muted">
        <View class="h-full rounded-full bg-primary/80" style={{ width: `${Math.max(usedRatio(), props.state.active ? 2 : 0)}%` }} />
      </View>

      <View class="min-w-0 flex-row flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
        <View class="min-w-0 flex-row items-center gap-1.5">
          <Icon name={props.state.sleeping ? "clock3" : "clock"} size={12} class={props.state.sleeping ? "text-[#b2802d] dark:text-[#d4ad67]" : "text-primary"} />
          <Text class="text-[11px] tabular-nums text-muted-foreground">
            {t("workspace.status.persistentElapsed", { duration: formatCompactDuration(props.state.sessionElapsedSeconds) })}
            {" · "}
            {t("workspace.status.persistentRemaining", { duration: formatCompactDuration(props.state.budgetRemainingSeconds) })}
          </Text>
        </View>
        {props.state.compactionCount > 0 && (
          <Text class="text-[10px] tabular-nums text-muted-foreground/90">
            {t("workspace.status.persistentCompactions", { count: props.state.compactionCount })}
          </Text>
        )}
      </View>

      {props.state.sleeping && (
        <View testID="session-status-persistent-sleep" class="min-w-0 gap-0.5 rounded-md bg-[#b2802d]/10 px-2 py-1">
          <Text class="text-[11px] font-medium tabular-nums text-[#b2802d] dark:text-[#d4ad67]">
            {t("workspace.status.persistentSleepRemaining", { duration: formatCompactDuration(props.state.sleepRemainingSeconds) })}
          </Text>
          {!!props.state.sleepReason && (
            <Text class="text-[11px] leading-4 text-muted-foreground">{props.state.sleepReason}</Text>
          )}
        </View>
      )}

      {props.state.checkpointEnabled && !props.state.checkpointConflict && (props.state.checkpointStale ? (
        <View testID="session-status-checkpoint-stale" class="min-w-0 gap-1 border-t border-border/60 pt-1.5">
          <Text class="text-[11px] leading-4 text-muted-foreground">{t("workspace.status.checkpointStale")}</Text>
          {!!checkpoint()?.goal && (
            <Text testID="session-status-checkpoint-stale-goal" class="text-[11px] leading-4 font-medium text-foreground">{checkpoint()!.goal}</Text>
          )}
          {!!checkpoint()?.notes && (
            <Text testID="session-status-checkpoint-stale-notes" class="text-[11px] leading-4 text-muted-foreground">{checkpoint()!.notes}</Text>
          )}
        </View>
      ) : checkpoint() ? (
        <View testID="session-status-persistent-checkpoint" class="min-w-0 gap-1 border-t border-border/60 pt-1.5">
          <View class="min-w-0 flex-row items-center gap-1.5">
            <Icon name="notebook" size={12} class="text-muted-foreground" />
            <Text class="min-w-0 flex-1 text-[10px] font-medium text-muted-foreground">
              {t("workspace.status.persistentCheckpoint", { rev: checkpoint()!.revision })}
            </Text>
            {cpStatus() && (
              <Text class={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] leading-3 font-medium ${cpStatus()!.tone}`}>{cpStatus()!.label}</Text>
            )}
          </View>
          {!!checkpoint()!.goal && (
            <Text class="text-[11px] leading-4 font-medium text-foreground">{checkpoint()!.goal}</Text>
          )}
          {!!checkpoint()!.notes && (
            <Text class="text-[11px] leading-4 text-muted-foreground">{checkpoint()!.notes}</Text>
          )}
        </View>
      ) : (
        <Text class="text-[10px] text-muted-foreground/80">{t("workspace.status.persistentNoCheckpoint")}</Text>
      ))}
    </View>
  );
}

function ProgressConflict(props: { view: ReturnType<typeof createStatusView> }) {
  const checkpoint = () => props.view.persistent()?.checkpoint;
  return (
    <View testID="session-status-progress-conflict" class="mx-1 mt-1 min-w-0 gap-1.5 rounded-lg border border-border p-2">
      <Text class="text-[11px] font-medium leading-4">{t("workspace.status.progressConflict")}</Text>
      <Text class="text-[11px] leading-4 text-muted-foreground">{t("workspace.status.checkpointVersion")}</Text>
      {checkpoint()?.completed.map((item) => <Text class="text-[11px] leading-4 text-muted-foreground line-through">{item}</Text>)}
      {checkpoint()?.nextSteps.map((item) => <Text class="text-[11px] leading-4">{item}</Text>)}
      <View class="flex-row flex-wrap gap-1.5">
        <Button testID="session-status-keep-todos" class={OUTLINE_BUTTON} disabled={props.view.resolving()} onPress={() => { void props.view.selectProgress("todos"); }}>{t("workspace.status.keepTodos")}</Button>
        <Button testID="session-status-use-checkpoint" class={OUTLINE_BUTTON} disabled={props.view.resolving() || !checkpoint()} onPress={() => { void props.view.selectProgress("checkpoint"); }}>{t("workspace.status.useCheckpoint")}</Button>
      </View>
      {!!props.view.resolutionError() && <Text testID="session-status-resolution-error" role="alert" class="text-[11px] leading-4 text-destructive">{props.view.resolutionError()}</Text>}
    </View>
  );
}

function StatusTodoList(props: { items: SessionTodoItem[] }) {
  return (
    <View testID="session-status-todos-list" class="mx-1 min-w-0 gap-1.5 rounded-lg border border-border/80 bg-card/60 px-2 py-1.5 dark:bg-input/25">
      <Each of={props.items} key={(item) => item.id}>{(item) => {
        const completed = () => item().status === "completed";
        const inProgress = () => item().status === "in_progress";
        return (
          <View testID={`session-status-todo-${item().id}`} class="min-w-0 flex-row items-start gap-1.5">
            <View class="mt-0.5 shrink-0">
              <Icon
                name={completed() ? "completed" : inProgress() ? "circleDot" : "circle"}
                size={13}
                class={completed() ? "text-emerald-600 dark:text-emerald-400" : inProgress() ? "text-primary" : "text-muted-foreground/75"}
              />
            </View>
            <Text class={`min-w-0 flex-1 text-[11px] leading-4 ${completed() ? "text-muted-foreground line-through" : "text-foreground"}`}>
              {item().content}
            </Text>
          </View>
        );
      }}</Each>
    </View>
  );
}

export interface SessionStatusProps {
  session: Session;
  open: Signal<boolean>;
  progressPage?(): SessionPage | null | undefined;
  project?: Project;
  kanbanBoard?: KanbanBoard;
  onOpenGit(): void;
  onOpenKanban?(): void;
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
  const now = linkedSignal(() => { open(); return Date.now(); });
  effect(() => {
    if (!open() || !agents().some((agent) => statusActive(agent.status) && agent.startedAt !== undefined)) return;
    const timer = setInterval(() => now.set(Date.now()), 1_000);
    return () => clearInterval(timer);
  });
  const hasGit = computed(() => view.git() != null);
  const branch = () => view.git()?.detached ? "HEAD" : view.git()?.branch || "HEAD";
  const sync = () => [view.git()?.ahead ? "↑" + view.git()!.ahead : "", view.git()?.behind ? "↓" + view.git()!.behind : ""].filter(Boolean).join(" ");
  const hasDiffChanges = computed(() => (view.git()?.files.length ?? 0) > 0 || view.changes().added > 0 || view.changes().removed > 0);
  const gitTooltip = () => [
    view.git()?.detached ? t("workspace.status.detachedHead") : "",
    branch(),
    [view.git()?.upstream ?? "", sync()].filter(Boolean).join(" "),
    hasDiffChanges() ? `+${view.changes().added} −${view.changes().removed}` : "",
  ].filter(Boolean).join(" · ");
  const visibleGitError = computed(() => {
    const error = view.gitError();
    return error && !isMissingGitRepoError(error) ? error : "";
  });
  const isPersistentMode = computed(() => props.session.sessionMode === "persistent");
  const persistentState = computed<PersistentStatus | null>(() => {
    if (!isPersistentMode()) return null;
    return view.persistent() ?? {
      sessionMode: "persistent",
      active: false,
      sessionElapsedSeconds: 0,
      turnElapsedSeconds: 0,
      budgetSeconds: 24 * 60 * 60,
      budgetRemainingSeconds: 24 * 60 * 60,
      budgetDeadlineUtc: "",
      compactionCount: 0,
      sleeping: false,
      sleepRequestedSeconds: 0,
      sleepRemainingSeconds: 0,
      sleepReason: "",
      checkpointEnabled: false,
      checkpointStale: false,
      checkpointConflict: false,
      todosRecorded: false,
      checkpoint: null,
      todos: [],
    };
  });
  const nativePlan = computed(() => {
    const progress = view.persistent();
    if (!open() || !progress || progress.todosRecorded || progress.todos.length || progress.checkpoint || progress.checkpointConflict || progress.checkpointStale) return null;
    const page = props.progressPage?.();
    if (!page || page.sessionId !== props.session.id) return null;
    for (let index = page.items.length - 1; index >= 0; index--) {
      const message = page.items[index]!;
      if (message.role !== "tool" || !/^(?:functions\.)?(?:todowrite|update_?plan)$/i.test(message.toolName)) continue;
      const tool = presentTool(message);
      if (tool.status !== "completed") continue;
      if (!tool.plan?.length) return null;
      const items = tool.plan.map((step, position) => ({ id: "native-" + message.id + "-" + position, content: step.text, status: step.status }));
      return { backend: message.backend, items };
    }
    return null;
  });
  const todoItems = computed(() => nativePlan()?.items ?? (view.persistent()?.todos ?? []).filter((item) => item.content.trim().length > 0));
  const todoCompletedCount = computed(() => todoItems().filter((item) => item.status === "completed").length);
  const hasAnyContent = computed(() =>
    (!!props.kanbanBoard && !!props.onOpenKanban)
    || !!group()?.swarm
    || hasGit()
    || !!visibleGitError()
    || !!view.groupError()
    || persistentState() != null
    || view.persistent()?.checkpointConflict
    || todoItems().length > 0
    || agents().length > 0,
  );
  const click = (action: () => void) => { open.set(false); action(); };
  return <Popover open={open()} onOpenChange={({ open: value, reason }) => {
    if (!value && reason === "focus") return;
    open.set(value);
  }} placement="bottom" align="end" offset={12} margin={12}
    popupClass="w-[292px] rounded-xl border border-border bg-sidebar p-1.5 text-foreground shadow-xl"
    trigger={
      <Button
        testID="session-status"
        expanded={open()}
        class={`${ICON_BUTTON} ${open() ? "bg-accent text-foreground" : ""}`}
        accessibilityLabel={t("workspace.status.title")}
        tooltip={<Hint text={t("workspace.status.title")} />}
      >
        <Icon name="squareMenu" size={16} />
      </Button>
    }>
    <Scroll testID="session-status-panel" accessibilityLabel={t("workspace.status.title")} class="max-h-[520px] min-w-0" contentClass="gap-0.5">
      <If when={!!props.kanbanBoard && !!props.onOpenKanban}><StatusRow testID="session-status-kanban" icon="kanban" label={props.kanbanBoard!.title || t("navigation.kanban")} value={kanbanStatusMeta(props.kanbanBoard!.status).label} onPress={() => click(props.onOpenKanban!)} /></If>
      <If when={!!group()?.swarm}><StatusRow testID="session-status-team" icon="usersRound" label={text.team} status={group()!.swarm!.status} value={collaborationStatus(group()!.swarm!.status, text)} onPress={() => click(props.onOpenTeam)} /></If>
      <If when={hasGit()}>
        <StatusGitRow
          branch={branch()}
          sync={sync()}
          added={view.changes().added}
          removed={view.changes().removed}
          hasChanges={hasDiffChanges()}
          tooltip={gitTooltip()}
          onPress={() => click(props.onOpenGit)}
        />
      </If>
      <If when={!!visibleGitError()}><Text testID="session-status-git-error" class="px-1.5 py-1 text-[11px] leading-4 text-muted-foreground">{visibleGitError()}</Text></If>
      <If when={!!view.groupError()}><Text testID="session-status-group-error" class="px-1.5 py-1 text-[11px] leading-4 text-destructive">{view.groupError()}</Text></If>
      <If when={persistentState() != null}><View testID="session-status-persistent-section" class="mt-1">
        <View class="mb-1 min-h-6 flex-row items-center gap-1.5 px-1.5">
          <Text class="min-w-0 flex-1 text-[11px] text-muted-foreground">{t("workspace.status.persistentMode")}</Text>
          <Text testID="session-status-persistent-badge" class={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] leading-3.5 font-medium ${persistentBadge(persistentState()!).cls}`}>{persistentBadge(persistentState()!).label}</Text>
        </View>
        <PersistentStatusCard state={persistentState()!} />
      </View></If>
      <If when={todoItems().length > 0}><View testID="session-status-todos" class="mt-1">
        <View class="mb-1 min-h-6 flex-row items-center gap-1.5 px-1.5">
          <Text class="min-w-0 flex-1 text-[11px] text-muted-foreground">{nativePlan() ? t("timeline.tool.plan") + " · " + (nativePlan()!.backend || "CLI") : t("workspace.status.todos")}</Text>
          <Text testID="session-status-todos-count" class="shrink-0 text-[11px] tabular-nums text-muted-foreground">{todoCompletedCount()}/{todoItems().length}</Text>
        </View>
        <StatusTodoList items={todoItems()} />
      </View></If>
      <If when={!!view.persistent()?.checkpointConflict}><ProgressConflict view={view} /></If>
      <If when={agents().length > 0}><View class="mt-1">
        <View class="mb-1 min-h-6 flex-row items-center px-1.5"><Text class="min-w-0 flex-1 text-[11px] text-muted-foreground">{text.agents} · {running() ? t("workspace.status.runningCount", { count: running() }) : t("workspace.status.totalCount", { count: agents().length })}</Text><Button testID="session-status-all-agents" class="h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent focus-visible:bg-accent" accessibilityLabel={t("workspace.status.showAllAgents")} onPress={() => click(() => props.onOpenAgents())}><Icon name="more" size={14} /></Button></View>
        <Scroll class="max-h-56"><Each of={agents()} key={(agent) => agent.selection}>{(agent) => <StatusAgentRow agent={agent()} now={now()} onPress={() => click(() => agent().member ? props.onOpenTeam() : props.onOpenAgents(agent().selection))} />}</Each></Scroll>
      </View></If>
      <If when={view.loaded() && !hasAnyContent()}>
        <Text testID="session-status-empty" class="px-2 py-2.5 text-center text-[11px] text-muted-foreground">{t("workspace.status.empty")}</Text>
      </If>
    </Scroll>
  </Popover>;
}
