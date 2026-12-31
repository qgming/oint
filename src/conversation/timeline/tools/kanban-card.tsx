import { Scroll, Text, View } from "nsh";
import { AgentIcon, Icon } from "../../../design/icons";
import { t } from "../../../i18n";
import { kanbanActionLabel, type ToolKanbanPresentation, type ToolKanbanTask } from "../tool-presentation";
import { ErrorBanner, StatusPill } from "./shared";

function TaskRow(props: { task: ToolKanbanTask }) {
  return (
    <View class="min-w-0 gap-0.5 rounded bg-muted/35 px-2 py-1">
      <View class="min-w-0 flex-row items-center gap-1.5">
        {props.task.agent && <AgentIcon backend={props.task.agent} size={12} />}
        <Text class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{props.task.title}</Text>
        {(props.task.statusTitle || props.task.statusId) && (
          <Text class="max-w-32 truncate text-[10px] text-muted-foreground">{props.task.statusTitle || props.task.statusId}</Text>
        )}
        {props.task.runStatus && props.task.runStatus !== "idle" && <StatusPill text={props.task.runStatus} />}
      </View>
      {props.task.description && <Text class="line-clamp-2 text-[11px] leading-4 text-muted-foreground">{props.task.description}</Text>}
    </View>
  );
}

export function KanbanCard(props: { id: string; kanban: ToolKanbanPresentation; errorText?: string }) {
  const counts = () => props.kanban.laneCount !== undefined
    ? t("timeline.detail.kanbanSummaryCounts", { lanes: props.kanban.laneCount, tasks: props.kanban.taskCount ?? 0 })
    : props.kanban.taskCount !== undefined
      ? t("timeline.detail.kanbanTaskCount", { count: props.kanban.taskCount })
      : "";
  const target = () => props.kanban.task ? "" : props.kanban.target;
  const remaining = () => (props.kanban.taskCount ?? 0) - (props.kanban.tasks?.length ?? 0);
  return (
    <View testID={"tool-kanban-" + props.id} class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card">
      <View class="min-w-0 flex-row items-center gap-2 px-2.5 py-1.5">
        <Icon name="kanban" size={14} class="text-primary" />
        <Text class="min-w-0 shrink truncate text-xs font-medium text-foreground">{kanbanActionLabel(props.kanban.action)}</Text>
        {target() && <Text class="min-w-0 flex-1 truncate text-xs text-muted-foreground">{target()}</Text>}
        {counts() && <Text class="shrink-0 text-[10px] tabular-nums text-muted-foreground">{counts()}</Text>}
      </View>
      {(props.errorText || props.kanban.task || props.kanban.tasks?.length || props.kanban.message) && (
        <View class="min-w-0 gap-1.5 border-t border-border/50 p-2">
          {props.errorText && <ErrorBanner message={props.errorText} />}
          {props.kanban.task && <TaskRow task={props.kanban.task} />}
          {!!props.kanban.tasks?.length && (
            <Scroll class="max-h-48" contentClass="gap-1">
              {props.kanban.tasks.map((task) => <TaskRow task={task} />)}
            </Scroll>
          )}
          {props.kanban.tasks && remaining() > 0 && (
            <Text class="text-[11px] text-muted-foreground">{t("timeline.detail.kanbanMoreTasks", { count: remaining() })}</Text>
          )}
          {props.kanban.message && <Text class="line-clamp-3 text-xs leading-4 text-muted-foreground">{props.kanban.message}</Text>}
        </View>
      )}
    </View>
  );
}
