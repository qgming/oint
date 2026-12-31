import { computed, resource, Scroll, signal, Text, View, type InputRef } from "nsh";
import { Button, Input, Select } from "nsh/base";
import { backendChoices, sessionDefaults } from "../configuration";
import { FIELD, IconButton, MENU, MENU_ITEM, OUTLINE_BUTTON, PRIMARY_BUTTON } from "../design/controls";
import { AgentIcon, Icon, type IconName } from "../design/icons";
import { ModalDialog } from "../design/modal-dialog";
import { locale, t } from "../i18n";
import { gitProbe, type AgentCatalog, type BoardAction, type BoardLane, type BoardTask, type ProjectBoard } from "../workbench";

const DEFAULT_KINDS = ["backlog", "todo", "inProgress", "review", "blocked", "completed", "cancelled"] as const;
export const PRIORITIES = ["none", "low", "medium", "high", "urgent"] as const;
const RUN_STATES = ["idle", "queued", "running", "awaitingApproval", "delivered", "failed", "stopped", "interrupted", "merging", "waitingMerge", "mergeConflict", "merged", "completed", "verifying", "published"] as const;

export function laneLabel(lane: BoardLane): string {
  const kind = DEFAULT_KINDS.find((item) => item === lane.kind);
  if (!kind) return lane.title;
  const key = `projectBoard.lane.${kind}` as const;
  return t(key, { locale: "zh-CN" }) === lane.title ? t(key) : lane.title;
}

export function priorityLabel(priority: string): string {
  const value = PRIORITIES.find((item) => item === priority);
  return value ? t(`projectBoard.priority.${value}`) : priority;
}

export function runLabel(status: string): string {
  const value = RUN_STATES.find((item) => item === status);
  return value ? t(`projectBoard.run.${value}`) : status;
}

export function activeRun(status: string) {
  return ["queued", "running", "awaitingApproval", "verifying"].includes(status);
}

export function completionLabel(task: BoardTask) {
  if (task.runStatus === "mergeConflict") return t("projectBoard.task.retryMerge");
  return task.worktreePath ? t("projectBoard.task.merge") : t("projectBoard.task.complete");
}

export function agentLabel(catalog: AgentCatalog, agent: string): string {
  return agent ? catalog.backends.find((backend) => backend.id === agent)?.label || agent : t("projectBoard.task.unassigned");
}

interface TaskActions {
  board: ProjectBoard;
  catalog: AgentCatalog;
  onAction(input: BoardAction): Promise<ProjectBoard>;
}

interface TaskDialogProps extends TaskActions {
  open: () => boolean;
  statusId: string;
  defaultAgent?: string;
  task?: BoardTask;
  onClose(): void;
}

function TaskSelect(props: {
  testID: string;
  label: string;
  value: string;
  items: { value: string; title: string; disabled?: boolean }[];
  disabled: boolean;
  onChange(value: string): void;
}) {
  return <View class="min-w-0 flex-1 gap-1.5">
    <Text class="text-xs font-medium">{props.label}</Text>
    <Select testID={props.testID} accessibilityLabel={props.label} disabled={props.disabled}
      value={props.value} items={props.items} popupClass={MENU} itemClass={MENU_ITEM}
      onChange={({ value }) => { if (value != null) props.onChange(value); }}
      renderItem={(item) => <View testID={`${props.testID}-option-${item.value || "unassigned"}`}
        accessibilityState={{ disabled: item.disabled }} class="min-w-0 flex-1">
        <Text class="truncate text-xs">{item.title}</Text>
      </View>}
      trigger={<View class={`${FIELD} flex-row items-center gap-2`}>
        <Text class="min-w-0 flex-1 truncate text-[13px]">{props.items.find((item) => item.value === props.value)?.title ?? props.value}</Text>
        <Icon name="chevronDown" size={13} class="text-muted-foreground" />
      </View>} />
  </View>;
}

function VerificationPicker(props: { value: string; disabled: boolean; onChange(value: string): void }) {
  return <View class="gap-1.5">
    <TaskSelect testID="project-task-verification" label={t("projectBoard.task.acceptance")} disabled={props.disabled}
      items={[{ value: "", title: t("projectBoard.task.noCheck") }, { value: "cargo", title: "cargo test --locked --offline" }, { value: "nsh", title: "nsh test --offline" }]}
      value={props.value} onChange={props.onChange} />
    {!!props.value && <Text class="text-xs leading-5 text-warning">{t("projectBoard.task.acceptanceHint")}</Text>}
  </View>;
}

export function ProjectTaskDialog(props: TaskDialogProps) {
  return <Each of={props.open() ? [props.task?.id ?? props.statusId] : []}>
    {() => <TaskForm board={props.board} catalog={props.catalog} task={props.task} statusId={props.statusId} defaultAgent={props.defaultAgent}
      open={props.open} onClose={props.onClose} onAction={props.onAction} />}
  </Each>;
}

function TaskForm(props: TaskDialogProps) {
  const initial = props.task;
  const verification = signal("");
  const title = signal(initial?.title ?? "");
  const description = signal(initial?.description ?? "");
  const statusId = signal(initial?.statusId ?? props.statusId);
  const priority = signal(initial?.priority ?? "none");
  const choices = computed(() => backendChoices(props.catalog));
  const selectedAgent = signal(initial?.agent);
  const agent = computed(() => selectedAgent() ?? props.defaultAgent ?? sessionDefaults(props.catalog).backend);
  const deadline = signal(initial?.deadline ?? "");
  const tags = signal(initial?.tags.join(", ") ?? "");
  const saving = signal(false);
  const error = signal("");
  let titleInput: InputRef | undefined;
  const lane = () => props.board.lanes.find((item) => item.id === statusId());
  const fields = () => ({
    title: title().trim(), description: description().trim(), statusId: statusId(), priority: priority(), agent: agent(),
    deadline: deadline().trim(), tags: [...new Set(tags().split(/[,，]/).map((tag) => tag.trim()).filter(Boolean))],
  });
  const changes = computed(() => {
    const draft = fields();
    if (!initial) return draft;
    return {
      ...(draft.title !== initial.title && { title: draft.title }),
      ...(draft.description !== initial.description && { description: draft.description }),
      ...(draft.statusId !== initial.statusId && { statusId: draft.statusId }),
      ...(draft.priority !== initial.priority && { priority: draft.priority }),
      ...(draft.agent !== initial.agent && { agent: draft.agent }),
      ...(draft.deadline !== initial.deadline && { deadline: draft.deadline }),
      ...(JSON.stringify(draft.tags) !== JSON.stringify(initial.tags) && { tags: draft.tags }),
    };
  });
  const canEnter = (item?: BoardLane) => !!item && (item.kind !== "completed" || item.id === initial?.statusId);
  const canSave = () => !!title().trim() && canEnter(lane()) && Object.keys(changes()).length > 0 && (!verification() || !!agent());
  const save = async () => {
    if (saving() || !canSave()) return;
    const date = deadline().trim();
    if (date && (date.startsWith("0000-") || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)) {
      error.set(t("projectBoard.task.dateError"));
      return;
    }
    saving.set(true);
    error.set("");
    try {
      await props.onAction(initial ? { action: "update_task", taskId: initial.id, ...changes() } : { action: "create_task", ...fields(), ...(verification() && { verification: verification(), statusId: "todo" }) });
      props.onClose();
    } catch (reason) {
      error.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      saving.set(false);
    }
  };

  return <ModalDialog testID="project-task-dialog" open={props.open} state={{ saving, error }}
    title={() => initial ? t("projectBoard.task.edit") : t("projectBoard.task.new")}
    confirmLabel={() => initial ? t("common.save") : verification() ? t("projectBoard.task.authorize") : t("projectBoard.task.create")}
    onOpen={() => titleInput?.focus()} onClose={props.onClose} onConfirm={() => { void save(); }} confirmDisabled={() => !canSave()}>
    <Input ref={(input) => { titleInput = input; }} testID="project-task-title" autoFocus disabled={saving()}
      class={`${FIELD} font-medium`} accessibilityLabel={t("projectBoard.task.title")} placeholder={t("projectBoard.task.title")}
      value={title()} onChange={({ value }) => title.set(value)} />
    <Input testID="project-task-description" class={`${FIELD} h-24 py-2`} multiline disabled={saving()}
      accessibilityLabel={t("projectBoard.task.description")} placeholder={t("projectBoard.task.prompt")}
      value={description()} onChange={({ value }) => description.set(value)} />
    <View class="flex-row gap-3">
      <TaskSelect testID="project-task-status" label={t("projectBoard.task.status")} value={verification() ? "todo" : statusId()} disabled={saving() || !!verification()}
        items={props.board.lanes.map((item) => ({ value: item.id, title: laneLabel(item), disabled: !canEnter(item) }))} onChange={statusId.set} />
      <TaskSelect testID="project-task-priority" label={t("projectBoard.task.priority")} value={priority()} disabled={saving()}
        items={PRIORITIES.map((value) => ({ value, title: priorityLabel(value) }))} onChange={priority.set} />
    </View>
    <View class="flex-row gap-3">
      <TaskSelect testID="project-task-agent" label={t("projectBoard.task.agent")} value={agent()} disabled={saving()}
        items={[{ value: "", title: t("projectBoard.task.unassigned") }, ...choices()]} onChange={selectedAgent.set} />
      <View class="min-w-0 flex-1 gap-1.5">
        <Text class="text-xs font-medium">{t("projectBoard.task.deadline")}</Text>
        <Input testID="project-task-deadline" class={FIELD} autoCorrect={false} disabled={saving()} accessibilityLabel={t("projectBoard.task.deadline")}
          placeholder={t("projectBoard.task.dateHint")} value={deadline()} onChange={({ value }) => { deadline.set(value); error.set(""); }} />
      </View>
    </View>
    <View class="gap-1.5">
      <Text class="text-xs font-medium">{t("projectBoard.task.tags")}</Text>
      <Input testID="project-task-tags" class={FIELD} disabled={saving()} accessibilityLabel={t("projectBoard.task.tags")}
        placeholder={t("projectBoard.task.tagHint")} value={tags()} onChange={({ value }) => tags.set(value)} />
    </View>
    {!initial && <VerificationPicker value={verification()} disabled={saving()} onChange={verification.set} />}
    {!verification() && !initial?.verification && lane()?.autoStart && !!agent() && (statusId() !== initial?.statusId || agent() !== initial?.agent) &&
      <Text class="text-xs leading-5 text-muted-foreground">{t("projectBoard.task.autoStart")}</Text>}
  </ModalDialog>;
}

interface TaskDetailProps extends TaskActions {
  task: BoardTask;
  onOpenConversation(): void;
  onInitGit(): Promise<void>;
  onDeleteTask(): void;
}

function TaskProperty(props: { icon: IconName; label: string; value: string; mono?: boolean; agent?: string }) {
  return <View class="min-w-0 flex-row items-start gap-2">
    <View class="w-28 shrink-0 flex-row items-center gap-2 text-muted-foreground">
      <Icon name={props.icon} size={13} />
      <Text class="text-xs leading-5">{props.label}</Text>
    </View>
    <View selectable class="min-w-0 flex-1 flex-row items-center gap-1.5">
      {!!props.agent && <AgentIcon backend={props.agent} size={14} />}
      <Text class={props.mono ? "min-w-0 flex-1 font-mono text-[11px] leading-5" : "min-w-0 flex-1 text-xs leading-5"}>{props.value}</Text>
    </View>
  </View>;
}

export function ProjectBoardDetail(props: TaskDetailProps) {
  return <Each of={[props.task]} key={(task) => task.id}>
    {(task) => <TaskContent task={task()} board={props.board} catalog={props.catalog} onAction={props.onAction}
      onOpenConversation={props.onOpenConversation} onInitGit={props.onInitGit} onDeleteTask={props.onDeleteTask} />}
  </Each>;
}

function TaskContent(props: TaskDetailProps) {
  const editing = signal(false);
  const busy = signal(false);
  const error = signal("");
  const lane = () => props.board.lanes.find((item) => item.id === props.task.statusId);
  const status = () => props.task.runStatus;
  const completed = () => lane()?.kind === "completed";
  const active = () => activeRun(status());
  const ready = () => ["delivered", "waitingMerge", "mergeConflict"].includes(status());
  const closed = () => completed() || lane()?.kind === "cancelled";
  const locked = () => !!props.task.verification && (active() || status() === "published");
  const canRun = () => !closed() && ["idle", "failed", "interrupted", "stopped"].includes(status());
  const verification = signal("");
  const canComplete = () => !verification() && !props.task.verification && !closed() && !active() && status() !== "merging";
  const git = resource(() => !props.task.worktreePath && canRun() ? props.board.projectId : null, gitProbe);
  const needsGit = () => canRun() && !!git() && (!git()!.isGitRepo || git()!.unborn);
  const dates = computed(() => new Intl.DateTimeFormat(locale(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }));
  const act = async (action: "run_task" | "stop_task" | "complete_task" | "reopen" | "init_git") => {
    if (busy()) return;
    busy.set(true);
    error.set("");
    try {
      if (action === "init_git") {
        await props.onInitGit();
        git.refetch();
      } else if (action === "run_task" && verification() && !props.task.verification) {
        await props.onAction({ action: "run_verified", taskId: props.task.id, verification: verification() });
      } else if (action === "reopen") {
        await props.onAction({ action: "update_task", taskId: props.task.id, statusId: "backlog" });
      } else {
        await props.onAction({ action, taskId: props.task.id });
      }
    } catch (reason) {
      error.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      busy.set(false);
    }
  };

  return <Scroll testID="project-board-detail" class="min-h-0 min-w-0 flex-1" contentClass="gap-4 px-4 pb-6 pt-3">
    <View class="gap-2">
      <View class="flex-row items-center gap-2">
        <Text class="font-mono text-xs text-muted-foreground">#{props.task.number}</Text>
        <If when={lane()}>{(current) => <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
          <View class="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: current().color }} />
          <Text class="min-w-0 flex-1 truncate text-xs">{laneLabel(current())}</Text>
        </View>}</If>
        <IconButton testID="project-task-edit" icon="pencil" label={t("projectBoard.task.edit")} disabled={busy() || locked()} onPress={() => editing.set(true)} />
        <IconButton testID="project-task-delete" icon="trash" label={t("projectBoard.task.delete")} disabled={busy() || status() === "merging" || status() === "verifying"} onPress={props.onDeleteTask} />
      </View>
      <View selectable><Text role="header" class="text-base font-semibold leading-6">{props.task.title}</Text></View>
      {!!props.task.tags.length && <View class="flex-row flex-wrap items-center gap-1.5">
        <Each of={props.task.tags}>{(tag) => <Text class="max-w-full rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{tag()}</Text>}</Each>
      </View>}
    </View>
    <View class="gap-2.5 rounded-lg border border-border bg-muted/20 p-3">
      <View class="flex-row items-center gap-2" accessibilityLiveRegion="polite">
        <Icon name={completed() ? "completed" : ready() ? "gitMerge" : "activity"} size={14} class="text-muted-foreground" />
        <Text class="text-xs font-semibold">{runLabel(status())}</Text>
      </View>
      {!!props.task.runMessage && <View selectable accessibilityLiveRegion="polite"><Text class="text-xs leading-5 text-muted-foreground">{props.task.runMessage}</Text></View>}
      {canRun() && !needsGit() && !props.task.verification && <VerificationPicker value={verification()} disabled={busy()} onChange={verification.set} />}
      {!!props.task.verification && <Text class="font-mono text-xs text-muted-foreground">{props.task.verification === "cargo" ? "cargo test --locked --offline" : "nsh test --offline"}</Text>}
      {needsGit() && <Text class="text-xs leading-5 text-muted-foreground">{t("projectBoard.task.gitHint")}</Text>}
      {canRun() && !props.task.agent && <Text class="text-xs leading-5 text-muted-foreground">{t("projectBoard.task.assignHint")}</Text>}
      <View class="flex-row flex-wrap items-center gap-2">
        {needsGit() && <Button testID="project-task-init-git" class={PRIMARY_BUTTON} disabled={busy()} onPress={() => { void act("init_git"); }}>
          {t("projectBoard.task.initGit")}
        </Button>}
        {canRun() && !needsGit() && <Button testID="project-task-run" class={PRIMARY_BUTTON + " flex-row gap-1.5"} disabled={busy() || !props.task.agent} onPress={() => { void act("run_task"); }}>
          <Icon name={status() === "idle" ? "play" : "rotateCcw"} size={13} />
          <Text>{verification() && !props.task.verification ? t("projectBoard.task.authorize") : status() === "idle" ? t("projectBoard.task.run") : t("projectBoard.task.retry")}</Text>
        </Button>}
        {active() && <Button testID="project-task-stop" class={OUTLINE_BUTTON + " text-destructive"} disabled={busy()} onPress={() => { void act("stop_task"); }}>
          <Icon name="stop" size={13} /><Text>{t("projectBoard.task.stop")}</Text>
        </Button>}
        {canComplete() && <Button testID="project-task-complete" class={ready() ? PRIMARY_BUTTON + " flex-row gap-1.5" : OUTLINE_BUTTON} disabled={busy()} onPress={() => { void act("complete_task"); }}>
          <Icon name={props.task.worktreePath ? "gitMerge" : "completed"} size={13} />
          <Text>{completionLabel(props.task)}</Text>
        </Button>}
        {status() !== "published" && (closed() || status() === "merged") && !active() && status() !== "merging" && <Button testID="project-task-reopen" class={OUTLINE_BUTTON} disabled={busy()} onPress={() => { void act("reopen"); }}>
          <Icon name="rotateCcw" size={13} /><Text>{t("projectBoard.task.reopen")}</Text>
        </Button>}
        <Button testID="project-task-conversation" class={OUTLINE_BUTTON} onPress={props.onOpenConversation}>
          <Icon name="messageSquare" size={13} /><Text>{t("projectBoard.task.conversation")}</Text>
        </Button>
      </View>
      {!!error() && <Text role="alert" accessibilityLiveRegion="assertive" class="text-xs leading-5 text-destructive">{error()}</Text>}
    </View>
    <View class="gap-2">
      <TaskProperty icon="terminal" label={t("projectBoard.task.agent")} value={agentLabel(props.catalog, props.task.agent)} agent={props.task.agent} />
      <TaskProperty icon="arrowUp" label={t("projectBoard.task.priority")} value={priorityLabel(props.task.priority)} />
      {!!props.task.deadline && <TaskProperty icon="clock" label={t("projectBoard.task.deadline")} value={props.task.deadline} />}
      {!!props.task.targetBranch && <TaskProperty icon="gitBranch" label={t("projectBoard.task.branch")} value={props.task.targetBranch} mono />}
      {!!props.task.worktreePath && <TaskProperty icon="folderTree" label={t("projectBoard.task.worktree")} value={props.task.worktreePath} mono />}
      {!!props.task.mergedCommit && <TaskProperty icon="gitMerge" label={t("projectBoard.task.commit")} value={props.task.mergedCommit} mono />}
    </View>
    {!!props.task.description && <View class="gap-2 border-t border-border pt-3">
      <Text role="header" class="text-xs font-semibold">{t("projectBoard.task.description")}</Text>
      <View selectable><Text class="text-[13px] leading-5">{props.task.description}</Text></View>
    </View>}
    <View class="gap-3 border-t border-border pt-3">
      <Text role="header" class="text-xs font-semibold">{t("projectBoard.task.activity")}</Text>
      {!props.task.activities.length && <Text class="text-xs text-muted-foreground">{t("projectBoard.task.empty")}</Text>}
      <Each of={props.task.activities.slice().reverse()} key={(entry) => entry.id}>
        {(entry) => <View class="flex-row items-start gap-2">
          <View class="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-muted-foreground/50" />
          <Text class="min-w-0 flex-1 text-xs leading-5">{entry().message || runLabel(entry().kind)}</Text>
          <Text class="shrink-0 text-[10px] leading-5 text-muted-foreground">{dates().format(entry().at)}</Text>
        </View>}
      </Each>
    </View>
    <ProjectTaskDialog board={props.board} task={props.task} catalog={props.catalog} statusId={props.task.statusId}
      open={editing} onAction={props.onAction} onClose={() => editing.set(false)} />
  </Scroll>;
}
