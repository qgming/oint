import { signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { ICON_BUTTON } from "../design/controls";
import { Icon } from "../design/icons";
import { t } from "../i18n";
import type { AgentCatalog, KanbanBoard, KanbanModule } from "../workbench";
import { AddStageDialog, ModuleEditorDialog } from "./kanban-dialogs";
import { kanbanStatusMeta } from "./kanban-status";

export function boardProgress(board: KanbanBoard): { done: number; total: number } {
  let done = 0;
  let total = 0;
  for (const stage of board.stages) {
    for (const mod of stage.modules) {
      total += 1;
      if (mod.status === "completed") done += 1;
    }
  }
  return { done, total };
}

export function canRetryModule(mod: KanbanModule): boolean {
  return mod.status === "failed" || mod.status === "merge_conflict";
}

export function createKanbanActions(onBoardUpdated: (board: KanbanBoard) => void) {
  const busy = signal(false);
  const actionError = signal("");
  const addStageOpen = signal(false);
  const moduleDialogStageId = signal("");
  const editingModule = signal<KanbanModule | null>(null);
  const moduleDialogOpen = () => !!moduleDialogStageId();

  const runAction = async (fn: () => Promise<KanbanBoard>) => {
    if (busy()) return;
    busy.set(true);
    actionError.set("");
    try {
      const updated = await fn();
      onBoardUpdated(updated);
    } catch (reason) {
      actionError.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      busy.set(false);
    }
  };

  const openAddModule = (stageId: string) => {
    editingModule.set(null);
    moduleDialogStageId.set(stageId);
  };

  const openEditModule = (stageId: string, mod: KanbanModule) => {
    editingModule.set(mod);
    moduleDialogStageId.set(stageId);
  };

  const closeModuleDialog = () => {
    moduleDialogStageId.set("");
    editingModule.set(null);
  };

  return {
    busy,
    actionError,
    addStageOpen,
    moduleDialogStageId,
    editingModule,
    moduleDialogOpen,
    runAction,
    openAddModule,
    openEditModule,
    closeModuleDialog,
  };
}

export type KanbanActions = ReturnType<typeof createKanbanActions>;

export function KanbanStatusPill(props: {
  status: string;
  suffix?: string;
  rounded?: "rounded" | "rounded-full";
}) {
  const meta = () => kanbanStatusMeta(props.status);
  return (
    <View class={`shrink-0 flex-row items-center gap-1 ${props.rounded ?? "rounded-full"} px-1.5 py-0.5 ${meta().pillClass}`}>
      <View class={`h-1.5 w-1.5 rounded-full ${meta().dotClass}`} />
      <Text class="text-[10px] font-medium">{meta().label}{props.suffix ?? ""}</Text>
    </View>
  );
}

export function KanbanConflictBanner(props: { files: readonly string[]; spaced?: boolean }) {
  return (
    <View class={`${props.spaced ? "gap-0.5 " : ""}rounded bg-destructive/10 px-2 py-1`}>
      <Text class="text-[10px] font-medium text-destructive">
        {t("kanban.board.conflictBanner", { count: props.files.length })}
      </Text>
      <Text class="truncate font-mono text-[10px] text-destructive/80">
        {props.files.join(", ")}
      </Text>
    </View>
  );
}

export function KanbanErrorBanner(props: { error: string; compact?: boolean; onDismiss(): void }) {
  return (
    <View class={`shrink-0 flex-row items-center ${props.compact ? "gap-1.5 px-3 py-1.5" : "gap-2 px-4 py-2"} border-b border-destructive/30 bg-destructive/10`}>
      <Icon name="circleAlert" size={props.compact ? 12 : 14} class="shrink-0 text-destructive" />
      <Text class={`min-w-0 flex-1 ${props.compact ? "text-[11px] leading-4" : "text-xs"} text-destructive`}>{props.error}</Text>
      <Button class={props.compact ? `${ICON_BUTTON} h-5 w-5` : ICON_BUTTON} onPress={props.onDismiss}>
        <Icon name="close" size={props.compact ? 11 : 12} />
      </Button>
    </View>
  );
}

export function KanbanStageDialogs(props: {
  boardId: string;
  catalog?: AgentCatalog | null;
  actions: KanbanActions;
  onUpdated(board: KanbanBoard): void;
}) {
  return (
    <>
      <AddStageDialog
        open={props.actions.addStageOpen}
        boardId={props.boardId}
        onClose={() => props.actions.addStageOpen.set(false)}
        onUpdated={props.onUpdated}
      />
      {props.catalog && (
        <ModuleEditorDialog
          open={props.actions.moduleDialogOpen}
          boardId={props.boardId}
          stageId={props.actions.moduleDialogStageId}
          editing={props.actions.editingModule}
          catalog={props.catalog}
          onClose={props.actions.closeModuleDialog}
          onUpdated={props.onUpdated}
        />
      )}
    </>
  );
}
