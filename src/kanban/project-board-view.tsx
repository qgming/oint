import { batch, computed, Scroll, signal, Text, View } from "nsh";
import { Button, Input, Menu, MenuItem, Select, Switch } from "nsh/base";
import { ActionMenu, ActionMenuItem } from "../design/action-menu";
import { FIELD, FOCUS, ICON_BUTTON, IconButton, MENU, MENU_ITEM, OUTLINE_BUTTON, PRIMARY_BUTTON } from "../design/controls";
import { Hint } from "../design/hint";
import { AgentIcon, Icon } from "../design/icons";
import { ModalDialog } from "../design/modal-dialog";
import { t } from "../i18n";
import type { AgentCatalog, BoardAction, BoardLane, BoardTask, ProjectBoard } from "../workbench";
import { agentLabel, laneLabel, PRIORITIES, priorityLabel, ProjectTaskDialog, runLabel } from "./project-board-detail";

type BoardProps = {
  board: ProjectBoard;
  catalog: AgentCatalog;
  defaultAgent?: string;
  selectedTaskId?: string;
  onSelectTask(id: string): void;
  onAction(input: BoardAction): Promise<ProjectBoard>;
  onInitGit?(): Promise<void>;
};

type LaneDialogState = { mode: "add" } | { mode: "edit" | "delete"; lane: BoardLane };
type TaskDrag = { projectId: string; taskId: string };

function acceptsTask(value: unknown, projectId: string): value is TaskDrag {
  return typeof value === "object" && value !== null && "projectId" in value && value.projectId === projectId
    && "taskId" in value && typeof value.taskId === "string";
}

function moveForDrop(board: ProjectBoard, value: unknown, target: BoardLane, anchorId?: string, after = false): BoardAction | null {
  if (!acceptsTask(value, board.projectId) || value.taskId === anchorId) return null;
  const source = board.tasks.find((task) => task.id === value.taskId);
  if (!source) return null;
  const statusId = target.id;
  const lane = board.tasks.filter((task) => task.statusId === statusId);
  const index = anchorId === undefined ? lane.length : lane.findIndex((task) => task.id === anchorId);
  if (index < 0) return null;
  if (target.kind === "completed" && source.statusId !== statusId) return { action: "complete_task", taskId: source.id };
  const beforeTaskId = lane[index + (after ? 1 : 0)]?.id;
  if (source.statusId === statusId) {
    const current = lane.findIndex((task) => task.id === source.id);
    if (beforeTaskId === source.id || beforeTaskId === lane[current + 1]?.id) return null;
  }
  return { action: "move_task", taskId: source.id, statusId, beforeTaskId };
}

function runTone(status: string) {
  switch (status) {
    case "failed": case "mergeConflict": return "text-destructive";
    case "awaitingApproval": case "interrupted": case "waitingMerge": return "text-warning";
    case "delivered": case "merged": case "completed": return "text-success";
    case "running": case "merging": return "text-link";
    default: return "text-muted-foreground";
  }
}

function PriorityMark(props: { priority: string }) {
  const level = () => ["none", "low", "medium", "high"].indexOf(props.priority);
  return <View class="h-4 w-4 shrink-0 flex-row items-end justify-center gap-0.5 pb-0.5" tooltip={<Hint text={priorityLabel(props.priority)} />}>
    {props.priority === "urgent" ? <Icon name="circleAlert" size={14} class="text-destructive" />
      : level() <= 0 ? <Icon name="minus" size={13} class="text-muted-foreground" />
      : [1, 2, 3].map((bar) => <View style={{ height: bar * 3 + 2 }} class={`w-[3px] rounded-sm ${bar > level() ? "bg-muted" : level() === 3 ? "bg-warning" : "bg-muted-foreground"}`} />)}
  </View>;
}

function TaskCard(props: {
  task: BoardTask;
  projectId: string;
  catalog: AgentCatalog;
  selected: boolean;
  canDrop(value: unknown): boolean;
  onDrop(value: unknown, anchorId: string, after: boolean): void;
  onSelect(): void;
}) {
  const edge = signal<"before" | "after" | null>(null);
  const agent = () => agentLabel(props.catalog, props.task.agent);
  const label = () => [`#${props.task.number}`, props.task.title, priorityLabel(props.task.priority), agent(),
    runLabel(props.task.runStatus), props.task.deadline, ...props.task.tags].filter(Boolean).join(", ");
  return <View class="relative shrink-0 py-1" canDrop={props.canDrop}
    onDragOver={({ value, y, height }) => {
      if (acceptsTask(value, props.projectId) && value.taskId !== props.task.id) edge.set(y < height / 2 ? "before" : "after");
    }}
    onDragLeave={() => edge.set(null)}
    onDrop={({ value, y, height }) => {
      edge.set(null);
      props.onDrop(value, props.task.id, y >= height / 2);
    }}>
    {!!edge() && <View class={`absolute left-0 right-0 h-0.5 rounded-full bg-link ${edge() === "before" ? "top-0" : "bottom-0"}`} />}
    <View testID={`project-board-task-${props.task.id}`} role="button" focusable accessibilityLabel={label()}
      accessibilityHint={t("projectBoard.cardHint")} accessibilityState={{ selected: props.selected }} onPress={props.onSelect}
      dragValue={{ projectId: props.projectId, taskId: props.task.id }}
      dragPreview={<View class="w-[212px] flex-row items-center gap-2 rounded-lg border border-link bg-card p-3 shadow-lg">
        <Text class="font-mono text-[11px] text-muted-foreground">#{props.task.number}</Text>
        <Text class="min-w-0 flex-1 truncate text-xs font-medium text-card-foreground">{props.task.title}</Text>
      </View>}
      class={`gap-2 rounded-lg border px-3 py-2.5 text-card-foreground shadow-sm data-dragging:opacity-40 ${FOCUS} ${
        props.selected ? "border-link bg-link/5" : "border-border bg-card hover:border-foreground/30"}`}>
      <View class="flex-row items-center gap-2">
        <Text class="font-mono text-[11px] text-muted-foreground">#{props.task.number}</Text>
        <View class="min-w-0 flex-1 flex-row items-center justify-end gap-1">
          {props.task.runStatus !== "idle" && <Text class={`min-w-0 shrink truncate text-[11px] font-medium ${runTone(props.task.runStatus)}`}>{runLabel(props.task.runStatus)}</Text>}
        </View>
        <PriorityMark priority={props.task.priority} />
      </View>
      <Text class="line-clamp-3 text-[13px] font-medium leading-5">{props.task.title}</Text>
      {props.task.tags.length > 0 && <View class="min-w-0 flex-row items-center gap-1">
        {props.task.tags.slice(0, 2).map((tag) => <View class="min-w-0 shrink rounded bg-muted px-1.5 py-0.5">
          <Text class="truncate text-[10px] text-muted-foreground">{tag}</Text>
        </View>)}
        {props.task.tags.length > 2 && <Text class="text-[10px] text-muted-foreground">+{props.task.tags.length - 2}</Text>}
      </View>}
      <View class="flex-row items-center gap-1.5 text-muted-foreground">
        {props.task.agent ? <AgentIcon backend={props.task.agent} size={14} /> : <Icon name="userPlus" size={13} />}
        <Text class="min-w-0 flex-1 truncate text-[11px]">{agent()}</Text>
        {!!props.task.deadline && <View class="shrink-0 flex-row items-center gap-1">
          <Icon name="clock" size={11} /><Text class="text-[11px] tabular-nums">{props.task.deadline}</Text>
        </View>}
      </View>
    </View>
  </View>;
}

function BoardColumn(props: {
  board: ProjectBoard;
  catalog: AgentCatalog;
  lane: BoardLane;
  tasks: BoardTask[];
  selectedTaskId?: string;
  width: number;
  filtered: boolean;
  busy: boolean;
  onAdd(): void;
  onSelectTask(id: string): void;
  onDialog(dialog: LaneDialogState): void;
  onChange(input: BoardAction): void;
}) {
  const name = () => laneLabel(props.lane);
  const visible = () => props.board.lanes.filter((lane) => !lane.hidden);
  const neighbor = (step: number) => visible()[visible().findIndex((lane) => lane.id === props.lane.id) + step];
  const move = (step: number) => {
    const target = neighbor(step);
    if (target) props.onChange({ action: "update_status", statusId: props.lane.id, position: props.board.lanes.indexOf(target) });
  };
  const completed = () => props.lane.kind === "completed";
  const canDrop = (value: unknown) => !props.busy && acceptsTask(value, props.board.projectId);
  const drop = (value: unknown, anchorId?: string, after?: boolean) => {
    if (!canDrop(value)) return;
    const action = moveForDrop(props.board, value, props.lane, anchorId, after);
    if (action) props.onChange(action);
  };
  return <View testID={`project-board-lane-${props.lane.id}`} class="min-h-0 shrink-0 rounded-xl bg-muted/40 data-drag-over:bg-link/10 data-drag-over:ring-1 data-drag-over:ring-link"
    style={{ width: props.width }} canDrop={canDrop} onDrop={({ value }) => drop(value)}>
    <View class="h-10 shrink-0 flex-row items-center gap-1.5 pl-3 pr-1.5">
      <View class="h-3 w-3 items-center justify-center rounded-full border-2" style={{ borderColor: props.lane.color }}>
        {props.lane.autoStart && <View class="h-1 w-1 rounded-full" style={{ backgroundColor: props.lane.color }} />}
      </View>
      <Text role="header" class="min-w-0 shrink truncate text-[13px] font-semibold" tooltip={<Hint text={name()} />}>{name()}</Text>
      <Text class="text-xs tabular-nums text-muted-foreground">{props.tasks.length}</Text>
      {props.lane.autoStart && <View tooltip={<Hint text={t("projectBoard.lane.autoStart")} />}><Icon name="play" size={11} class="text-muted-foreground" /></View>}
      <View class="flex-1" />
      <ActionMenu trigger={<Button testID={`project-board-lane-menu-${props.lane.id}`} class={ICON_BUTTON} disabled={props.busy}
        accessibilityLabel={t("projectBoard.lane.options", { name: name() })}><Icon name="more" size={15} /></Button>}
        items={[
          { icon: "pencil", label: t("projectBoard.lane.edit"), onSelect: () => props.onDialog({ mode: "edit", lane: props.lane }) },
          { icon: "chevronLeft", label: t("projectBoard.lane.left"), disabled: !neighbor(-1), onSelect: () => move(-1) },
          { icon: "chevronRight", label: t("projectBoard.lane.right"), disabled: !neighbor(1), onSelect: () => move(1) },
          { icon: "eye", label: t("projectBoard.lane.hide"), disabled: visible().length < 2,
            onSelect: () => props.onChange({ action: "update_status", statusId: props.lane.id, hidden: true }) },
          { icon: "trash", label: t("projectBoard.lane.delete"), destructive: true, disabled: props.lane.kind !== "custom" || props.board.lanes.length < 2,
            tooltip: props.lane.kind !== "custom" ? t("projectBoard.lane.builtIn") : undefined,
            onSelect: () => props.onDialog({ mode: "delete", lane: props.lane }) },
        ]} />
      {!completed() && <IconButton testID={`project-board-add-task-${props.lane.id}`} icon="plus" label={t("projectBoard.addHere", { name: name() })} onPress={props.onAdd} />}
    </View>
    <Scroll testID={`project-board-lane-scroll-${props.lane.id}`} class="min-h-0 flex-1" contentClass="px-2 pb-3">
      <Each of={props.tasks} key={(task) => task.id}>
        {(task) => <TaskCard task={task()} projectId={props.board.projectId} catalog={props.catalog} selected={task().id === props.selectedTaskId}
          canDrop={canDrop} onDrop={drop} onSelect={() => props.onSelectTask(task().id)} />}
      </Each>
      {props.filtered && !props.tasks.length && <Text class="py-3 text-center text-xs text-muted-foreground">{t("projectBoard.noMatches")}</Text>}
      {completed() && !props.filtered && !props.tasks.length && <Text class="px-3 py-3 text-center text-xs leading-5 text-muted-foreground">{t("projectBoard.lane.mergeHint")}</Text>}
      {!completed() && <Button testID={`project-board-append-${props.lane.id}`} accessibilityLabel={t("projectBoard.addHere", { name: name() })}
        onPress={props.onAdd} class={`mt-1 flex-row items-center gap-1.5 rounded-lg px-3 text-xs text-muted-foreground hover:bg-hover hover:text-foreground ${FOCUS} ${
          props.tasks.length ? "h-8" : "h-12 justify-center border border-dashed border-border"}`}>
        <Icon name="plus" size={14} /><Text>{t("projectBoard.task.new")}</Text>
      </Button>}
    </Scroll>
  </View>;
}

const COLORS = ["#8b8f97", "#3578e5", "#8849d8", "#d29024", "#d24a43", "#3a9a68", "#128897", "#dc4382"];

function LaneDialog(props: {
  board: ProjectBoard;
  dialog: LaneDialogState;
  onAction(input: BoardAction): Promise<ProjectBoard>;
  onClose(): void;
}) {
  const lane = props.dialog.mode === "add" ? undefined : props.dialog.lane;
  const deleting = props.dialog.mode === "delete";
  const title = signal(lane ? laneLabel(lane) : "");
  const color = signal(lane?.color ?? COLORS[1]);
  const swatches = lane && !COLORS.includes(lane.color) ? [...COLORS, lane.color] : COLORS;
  const autoStart = signal(lane?.autoStart ?? false);
  const saving = signal(false);
  const error = signal("");
  const targets = () => props.board.lanes.filter((item) => item.id !== lane?.id && item.kind !== "completed");
  const targetId = signal(targets().find((item) => !item.hidden && !item.autoStart)?.id ?? targets()[0]?.id ?? "");
  const target = () => targets().find((item) => item.id === targetId());
  const taskCount = () => props.board.tasks.filter((task) => task.statusId === lane?.id).length;
  const disabled = () => deleting ? taskCount() > 0 && !target() : !title().trim();
  const save = async () => {
    if (disabled() || saving()) return;
    error.set("");
    saving.set(true);
    try {
      const fields = { title: title().trim(), color: color(), autoStart: autoStart() };
      if (lane && deleting) {
        await props.onAction({ action: "delete_status", statusId: lane.id, moveToStatusId: taskCount() ? targetId() : undefined, confirmed: true });
      } else if (lane) {
        if (fields.title === laneLabel(lane)) fields.title = lane.title;
        await props.onAction({ action: "update_status", statusId: lane.id, ...fields });
      } else {
        await props.onAction({ action: "add_status", ...fields });
      }
      props.onClose();
    } catch (reason) {
      error.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      saving.set(false);
    }
  };
  return <ModalDialog testID="project-board-lane-dialog" open={() => true} state={{ saving, error }} destructive={deleting}
    title={() => deleting ? t("projectBoard.lane.delete") : lane ? t("projectBoard.lane.edit") : t("projectBoard.lane.add")}
    confirmLabel={() => deleting ? t("projectBoard.lane.delete") : t("common.save")} confirmDisabled={disabled}
    onClose={props.onClose} onConfirm={() => { void save(); }}>
    {deleting && lane ? <>
      <Text class="text-sm leading-5">{t("projectBoard.lane.confirmDelete", { name: laneLabel(lane) })}</Text>
      {taskCount() > 0 && <View class="gap-1.5">
        <Text class="text-xs font-medium">{t("projectBoard.lane.moveTasks", { count: taskCount() })}</Text>
        <Select testID="project-board-lane-target" value={targetId()} popupClass={MENU} itemClass={MENU_ITEM}
          accessibilityLabel={t("projectBoard.lane.moveTasks", { count: taskCount() })} disabled={saving()}
          items={targets().map((item) => ({ value: item.id, title: laneLabel(item) }))}
          onChange={({ value }) => { if (value) targetId.set(value); }}
          trigger={<View class={`${FIELD} flex-row items-center gap-2`}>
            <Text class="min-w-0 flex-1 truncate text-[13px]">{target() ? laneLabel(target()!) : ""}</Text>
            <Icon name="chevronDown" size={14} class="text-muted-foreground" />
          </View>} />
        {target()?.autoStart && <Text class="text-xs leading-5 text-warning">{t("projectBoard.task.autoStart")}</Text>}
      </View>}
    </> : <>
      <Input testID="project-board-lane-title" class={FIELD} autoFocus disabled={saving()} value={title()}
        placeholder={t("projectBoard.lane.name")} accessibilityLabel={t("projectBoard.lane.name")}
        onChange={({ value }) => title.set(value)} onSubmit={() => { void save(); }} />
      <View class="gap-1.5">
        <Text class="text-xs font-medium">{t("projectBoard.lane.color")}</Text>
        <View class="flex-row flex-wrap gap-2">
          {swatches.map((swatch) => <Button class={`h-7 w-7 items-center justify-center rounded-full border-2 ${FOCUS} ${
            color() === swatch ? "border-foreground" : "border-transparent"}`} selected={color() === swatch} disabled={saving()}
            accessibilityLabel={`${t("projectBoard.lane.color")} ${swatch}`} onPress={() => color.set(swatch)}>
            <View class="h-5 w-5 rounded-full" style={{ backgroundColor: swatch }} />
          </Button>)}
        </View>
      </View>
      {lane?.kind !== "completed" && lane?.kind !== "cancelled" && <View class="flex-row items-center gap-2">
        <Text class="min-w-0 flex-1 text-xs">{t("projectBoard.lane.autoStart")}</Text>
        <Switch testID="project-board-lane-auto" accessibilityLabel={t("projectBoard.lane.autoStart")} checked={autoStart()} disabled={saving()}
          class="h-5 w-9 shrink-0 rounded-full p-0.5" trackClass="h-5 w-9 rounded-full bg-muted checked:bg-primary-fill"
          thumbClass="h-4 w-4 rounded-full bg-background shadow-sm" onChange={({ checked }) => autoStart.set(checked)} />
      </View>}
    </>}
  </ModalDialog>;
}

export function ProjectBoardView(props: BoardProps) {
  const search = signal("");
  const priority = signal("");
  const agent = signal<string | null>(null);
  const width = signal(1024);
  const busy = signal(false);
  const error = signal("");
  const newTaskLane = signal("");
  const dialog = signal<LaneDialogState | null>(null);
  const visible = computed(() => props.board.lanes.filter((lane) => !lane.hidden));
  const agents = computed(() => [...new Set(["", ...props.catalog.backends.filter((backend) => backend.enabled).map((backend) => backend.id),
    ...props.board.tasks.map((task) => task.agent)])]);
  const filters = () => Number(!!priority()) + Number(agent() !== null);
  const filtered = () => !!search().trim() || filters() > 0;
  const clear = () => batch(() => { search.set(""); priority.set(""); agent.set(null); });
  const columns = computed(() => {
    const query = search().trim().toLowerCase();
    const groups = new Map<string, BoardTask[]>();
    for (const task of props.board.tasks) {
      if ((priority() && task.priority !== priority()) || (agent() !== null && task.agent !== agent())) continue;
      if (query && ![`#${task.number}`, task.title, task.description, task.agent, ...task.tags].some((field) => field.toLowerCase().includes(query))) continue;
      const tasks = groups.get(task.statusId) ?? [];
      tasks.push(task);
      groups.set(task.statusId, tasks);
    }
    return groups;
  });
  const columnWidth = computed(() => {
    const available = width() - 12;
    const count = Math.max(1, Math.floor(available / 240));
    return Math.max(228, Math.min(280, Math.floor(available / count) - 12));
  });
  const change = async (input: BoardAction) => {
    if (busy()) return;
    busy.set(true);
    error.set("");
    try {
      await props.onAction(input);
    } catch (reason) {
      error.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      busy.set(false);
    }
  };
  const addLane = () => dialog.set({ mode: "add" });
  const defaultLane = () => visible().find((lane) => lane.kind === "backlog") ?? visible().find((lane) => lane.kind !== "completed");
  const addTask = () => newTaskLane.set(defaultLane()?.id ?? "");
  const compact = () => width() < 570;
  return <View testID={`project-board-view-${props.board.projectId}`} class="min-h-0 min-w-0 flex-1 bg-background text-foreground"
    onLayout={({ bounds }) => width.set(bounds.size.width)}>
    <View class="shrink-0 flex-row flex-wrap items-center gap-2 px-3 py-2.5">
      <View class="h-8 min-w-[112px] max-w-[248px] flex-1 flex-row items-center gap-1.5 rounded-md border border-input px-2 focus-within:border-ring">
        <Icon name="search" size={14} class="text-muted-foreground" />
        <Input testID="project-board-search" value={search()} autoCorrect={false} autoCapitalize="none"
          accessibilityLabel={t("projectBoard.search")} placeholder={t("projectBoard.search")} onChange={({ value }) => search.set(value)}
          class="h-full min-w-0 flex-1 bg-transparent text-xs placeholder:text-muted-foreground" />
        {!!search() && <IconButton icon="close" size={12} label={t("navigation.clearSearch")} onPress={() => search.set("")} />}
      </View>
      <Menu presentation="popover" placement="bottom" align="start" offset={6} popupClass={MENU} trigger={
        <Button testID="project-board-filter" class={`${OUTLINE_BUTTON} ${filters() ? "border-link/50 bg-link/10 text-link" : ""}`}
          accessibilityLabel={t("projectBoard.filter")} tooltip={<Hint text={t("projectBoard.filter")} />}>
          <Icon name="filter" size={14} />{!compact() && <Text>{t("projectBoard.filter")}</Text>}
          {filters() > 0 && <Text class="font-semibold">{filters()}</Text>}
        </Button>}>
        <Text class="px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground">{t("projectBoard.task.priority")}</Text>
        {PRIORITIES.map((item) => <MenuItem testID={`project-board-priority-${item}`} class={MENU_ITEM} checked={priority() === item}
          closeOnSelect={false} onSelect={() => priority.set(priority() === item ? "" : item)}>
          <PriorityMark priority={item} /><Text class="flex-1">{priorityLabel(item)}</Text>
          {priority() === item && <Icon name="check" size={14} />}
        </MenuItem>)}
        <Text class="mt-1 border-t border-border px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground">{t("projectBoard.task.agent")}</Text>
        <Each of={agents()}>{(item) => <MenuItem testID={`project-board-agent-${item() || "unassigned"}`} class={MENU_ITEM}
          checked={agent() === item()} closeOnSelect={false} onSelect={() => agent.set(agent() === item() ? null : item())}>
          {item() ? <AgentIcon backend={item()} size={15} /> : <Icon name="userPlus" size={15} />}
          <Text class="flex-1">{agentLabel(props.catalog, item())}</Text>
          {agent() === item() && <Icon name="check" size={14} />}
        </MenuItem>}</Each>
        <ActionMenuItem presentation={{ label: t("projectBoard.clearFilters"), icon: "rotateCcw" }} disabled={!filtered()} onSelect={clear} />
      </Menu>
      <View class="flex-1" />
      <Menu presentation="popover" placement="bottom" align="end" offset={6} popupClass={`${MENU} w-[220px]`} trigger={
        <Button testID="project-board-display" class={OUTLINE_BUTTON} accessibilityLabel={t("projectBoard.display")} tooltip={<Hint text={t("projectBoard.display")} />}>
          <Icon name="columns3" size={14} />{!compact() && <Text>{t("projectBoard.display")}</Text>}
        </Button>}>
        <Each of={props.board.lanes} key={(lane) => lane.id}>{(lane) => <MenuItem testID={`project-board-visible-${lane().id}`}
          class={MENU_ITEM} checked={!lane().hidden} closeOnSelect={false} disabled={busy() || (!lane().hidden && visible().length === 1)}
          onSelect={() => { void change({ action: "update_status", statusId: lane().id, hidden: !lane().hidden }); }}>
          <View class="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: lane().color }} />
          <Text class="min-w-0 flex-1 truncate">{laneLabel(lane())}</Text>
          {!lane().hidden && <Icon name="check" size={14} />}
        </MenuItem>}</Each>
        <ActionMenuItem testID="project-board-new-lane" presentation={{ label: t("projectBoard.lane.add"), icon: "plus" }} onSelect={addLane} />
      </Menu>
      <Button testID="project-board-new-task" class={`${PRIMARY_BUTTON} flex-row gap-1.5`} disabled={!defaultLane()}
        accessibilityLabel={t("projectBoard.task.new")} tooltip={<Hint text={t("projectBoard.task.new")} />} onPress={addTask}>
        <Icon name="plus" size={15} />{width() >= 430 && <Text class="font-medium">{t("projectBoard.task.new")}</Text>}
      </Button>
    </View>
    {!!error() && <View class="mx-3 mb-2 shrink-0 flex-row items-center gap-2 rounded-lg bg-destructive/10 px-3 py-1.5">
      <Icon name="circleAlert" size={14} class="text-destructive" />
      <Text role="alert" class="min-w-0 flex-1 text-xs text-destructive">{error()}</Text>
      <IconButton icon="close" label={t("common.close")} onPress={() => error.set("")} />
    </View>}
    {!visible().length && <Text class="px-3 py-2 text-xs text-muted-foreground">{t("projectBoard.noColumns")}</Text>}
    <Scroll testID="project-board-columns" horizontal class="min-h-0 min-w-0 flex-1" contentClass="h-full flex-row items-stretch gap-3 px-3 pb-3">
      <Each of={visible()} key={(lane) => lane.id}>{(lane) => <BoardColumn board={props.board} lane={lane()} tasks={columns().get(lane().id) ?? []}
        width={columnWidth()} catalog={props.catalog} busy={busy()} filtered={filtered()} selectedTaskId={props.selectedTaskId}
        onSelectTask={props.onSelectTask} onDialog={(next) => dialog.set(next)} onAdd={() => newTaskLane.set(lane().id)}
        onChange={(input) => { void change(input); }} />}</Each>
      <Button testID="project-board-add-column" class={`${OUTLINE_BUTTON} h-10 shrink-0 self-start border-dashed text-muted-foreground`} onPress={addLane}>
        <Icon name="plus" size={14} /><Text>{t("projectBoard.lane.add")}</Text>
      </Button>
    </Scroll>
    <ProjectTaskDialog open={() => !!newTaskLane()} board={props.board} catalog={props.catalog} statusId={newTaskLane()} defaultAgent={props.defaultAgent}
      onAction={props.onAction} onClose={() => newTaskLane.set("")} />
    <If when={dialog()}>{(state) => <LaneDialog board={props.board} dialog={state()} onAction={props.onAction} onClose={() => dialog.set(null)} />}</If>
  </View>;
}
