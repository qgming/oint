import { Scroll, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { backendLabel } from "../configuration";
import { FOCUS, ICON_BUTTON, OUTLINE_BUTTON, PRIMARY_BUTTON } from "../design/controls";
import { Hint } from "../design/hint";
import { AgentIcon, Icon, ProjectIcon } from "../design/icons";
import { t } from "../i18n";
import {
  approveKanbanStageGate,
  deleteKanbanModule,
  deleteKanbanStage,
  mergeKanbanBoardToBaseline,
  pauseKanbanBoard,
  resumeKanbanBoard,
  retryKanbanModule,
  startKanbanBoard,
  type AgentCatalog,
  type KanbanBoard,
  type KanbanModule,
  type KanbanStage,
  type Project,
} from "../workbench";
import { AddStageDialog, ModuleEditorDialog } from "./kanban-dialogs";
import { kanbanStatusMeta } from "./kanban-status";

function ModuleCard(props: {
  module: KanbanModule;
  onOpen(): void;
  onEdit(): void;
  onDelete(): void;
  onRetry(): void;
  busy: boolean;
}) {
  const status = () => kanbanStatusMeta(props.module.status);
  const canRetry = () => props.module.status === "failed" || props.module.status === "merge_conflict";

  return (
    <View
      testID={`kanban-module-card-${props.module.id}`}
      class="group rounded-lg border border-border bg-background p-3 shadow-2xs transition-colors hover:border-foreground/25"
    >
      <View class="flex-row items-start gap-2">
        <Button
          testID={`kanban-open-module-${props.module.id}`}
          class={`min-w-0 flex-1 flex-col items-stretch gap-2 text-left ${FOCUS}`}
          onPress={props.onOpen}
        >
          <View class="flex-row items-center gap-2">
            <AgentIcon backend={props.module.cli} size={15} />
            <Text class="min-w-0 flex-1 line-clamp-1 text-xs font-semibold text-foreground">{props.module.title}</Text>
            <View class={`shrink-0 flex-row items-center gap-1 rounded-full px-1.5 py-0.5 ${status().pillClass}`}>
              <View class={`h-1.5 w-1.5 rounded-full ${status().dotClass}`} />
              <Text class="text-[10px] font-medium">{status().label}</Text>
            </View>
          </View>

          {!!props.module.prompt && (
            <Text class="line-clamp-2 text-[11px] leading-4 text-muted-foreground">{props.module.prompt}</Text>
          )}

          <View class="flex-row flex-wrap items-center gap-1.5">
            <Text class="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{backendLabel(props.module.cli)}</Text>
            <Text class="rounded bg-muted/70 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              {props.module.readonly ? "readonly" : props.module.workspace}
            </Text>
            {props.module.swarmActive && (
              <View class="flex-row items-center gap-1 rounded bg-primary/15 px-1.5 py-0.5">
                <Icon name="inspectorTeam" size={10} class="text-primary" />
                <Text class="text-[10px] font-medium text-primary">{t("kanban.board.swarmActive", { count: props.module.swarmMemberCount })}</Text>
              </View>
            )}
            {props.module.diff && props.module.diff.filesChanged > 0 && (
              <View class="flex-row items-center gap-1 rounded bg-muted/60 px-1.5 py-0.5">
                <Text class="font-mono text-[10px] text-emerald-600 dark:text-emerald-400">+{props.module.diff.insertions}</Text>
                <Text class="font-mono text-[10px] text-destructive">-{props.module.diff.deletions}</Text>
              </View>
            )}
          </View>

          {props.module.blockedBy.length > 0 && (
            <View class="flex-row flex-wrap items-center gap-1">
              <Icon name="link" size={10} class="text-muted-foreground" />
              {props.module.blockedBy.map((dep) => (
                <Text class="rounded bg-muted/60 px-1 py-0.5 font-mono text-[10px] text-muted-foreground">{dep}</Text>
              ))}
            </View>
          )}

          {!!props.module.summary && (
            <Text class="line-clamp-2 rounded bg-muted/40 px-2 py-1 text-[11px] leading-4 text-foreground/85">{props.module.summary}</Text>
          )}

          {!!props.module.error && (
            <Text class="line-clamp-2 rounded bg-destructive/10 px-2 py-1 text-[11px] leading-4 text-destructive">{props.module.error}</Text>
          )}

          {props.module.conflictFiles.length > 0 && (
            <View class="gap-0.5 rounded bg-destructive/10 px-2 py-1">
              <Text class="text-[10px] font-medium text-destructive">{t("kanban.board.conflictBanner", { count: props.module.conflictFiles.length })}</Text>
              <Text class="truncate font-mono text-[10px] text-destructive/80">{props.module.conflictFiles.join(", ")}</Text>
            </View>
          )}
        </Button>
      </View>

      <View class="mt-2 flex-row items-center justify-between border-t border-border/50 pt-2">
        <Button
          testID={`kanban-module-open-btn-${props.module.id}`}
          class={`h-6 flex-row items-center gap-1 rounded px-1.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground ${FOCUS}`}
          onPress={props.onOpen}
        >
          <Icon name="arrowUpRight" size={12} />
          <Text class="text-[11px]">{t("kanban.board.openModuleTab")}</Text>
        </Button>
        <View class="flex-row items-center gap-1">
          {canRetry() && (
            <Button
              testID={`kanban-module-retry-${props.module.id}`}
              disabled={props.busy}
              class={`h-6 flex-row items-center gap-1 rounded bg-amber-500/15 px-2 text-[11px] font-medium text-amber-700 hover:bg-amber-500/25 dark:text-amber-400 ${FOCUS}`}
              onPress={props.onRetry}
            >
              <Icon name="rotateCcw" size={11} />
              <Text class="text-[11px]">{t("kanban.board.retryModule")}</Text>
            </Button>
          )}
          <Button
            testID={`kanban-module-edit-${props.module.id}`}
            disabled={props.busy}
            class={`${ICON_BUTTON} h-6 w-6`}
            accessibilityLabel={t("kanban.dialog.editModuleTitle")}
            onPress={props.onEdit}
          >
            <Icon name="pencil" size={12} />
          </Button>
          <Button
            testID={`kanban-module-delete-${props.module.id}`}
            disabled={props.busy}
            class={`${ICON_BUTTON} h-6 w-6 hover:text-destructive`}
            accessibilityLabel={t("navigation.dialog.delete")}
            onPress={props.onDelete}
          >
            <Icon name="trash" size={12} />
          </Button>
        </View>
      </View>
    </View>
  );
}

function StageColumn(props: {
  stage: KanbanStage;
  stageNumber: number;
  busy: boolean;
  onAddModule(): void;
  onDeleteStage(): void;
  onApproveGate(): void;
  onOpenModule(sessionId: string): void;
  onEditModule(mod: KanbanModule): void;
  onDeleteModule(moduleId: string): void;
  onRetryModule(moduleId: string): void;
}) {
  const status = () => kanbanStatusMeta(props.stage.status);

  return (
    <View
      testID={`kanban-stage-col-${props.stage.id}`}
      class="min-h-0 w-[312px] shrink-0 flex-col rounded-xl border border-border bg-muted/20"
    >
      <View class="shrink-0 gap-1.5 border-b border-border/70 px-3.5 py-3">
        <View class="flex-row items-center gap-2">
          <View class="h-5 min-w-6 items-center justify-center rounded bg-muted px-1.5">
            <Text class="font-mono text-[10px] font-semibold text-muted-foreground">S{props.stageNumber}</Text>
          </View>
          <Text class="min-w-0 flex-1 truncate text-xs font-semibold">{props.stage.title}</Text>
          <View class={`shrink-0 flex-row items-center gap-1 rounded-full px-1.5 py-0.5 ${status().pillClass}`}>
            <View class={`h-1.5 w-1.5 rounded-full ${status().dotClass}`} />
            <Text class="text-[10px] font-medium">{status().label}</Text>
          </View>
        </View>
        {!!props.stage.summary && (
          <Text class="line-clamp-2 text-[11px] leading-4 text-muted-foreground">{props.stage.summary}</Text>
        )}
        <View class="flex-row items-center gap-1.5 pt-0.5">
          {!!props.stage.checkCommand && (
            <View class="min-w-0 flex-1 flex-row items-center gap-1 rounded bg-muted/80 px-1.5 py-0.5">
              <Icon name="terminal" size={10} class="text-muted-foreground" />
              <Text class="min-w-0 flex-1 truncate font-mono text-[10px] text-muted-foreground">{props.stage.checkCommand}</Text>
            </View>
          )}
          <View class="flex-1" />
          <Button
            testID={`kanban-stage-add-module-${props.stage.id}`}
            disabled={props.busy}
            class={`${ICON_BUTTON} h-6 w-6`}
            accessibilityLabel={t("kanban.board.addModule")}
            tooltip={<Hint text={t("kanban.board.addModule")} />}
            onPress={props.onAddModule}
          >
            <Icon name="plus" size={13} />
          </Button>
          {props.stage.modules.length === 0 && (
            <Button
              testID={`kanban-stage-delete-${props.stage.id}`}
              disabled={props.busy}
              class={`${ICON_BUTTON} h-6 w-6 hover:text-destructive`}
              accessibilityLabel={t("navigation.dialog.delete")}
              onPress={props.onDeleteStage}
            >
              <Icon name="trash" size={12} />
            </Button>
          )}
        </View>
      </View>

      {props.stage.status === "awaiting_gate" && (
        <View class="shrink-0 border-b border-amber-500/30 bg-amber-500/10 p-2.5">
          <Button
            testID={`kanban-stage-approve-gate-${props.stage.id}`}
            disabled={props.busy}
            class={`${PRIMARY_BUTTON} w-full flex-row gap-1.5`}
            onPress={props.onApproveGate}
          >
            <Icon name="check" size={13} />
            <Text class="text-xs font-medium text-primary-foreground">{t("kanban.board.approveGate")}</Text>
          </Button>
        </View>
      )}

      <Scroll class="min-h-0 flex-1" contentClass="gap-2.5 p-3">
        <Each of={props.stage.modules} key={(mod) => mod.id}>
          {(mod) => (
            <ModuleCard
              module={mod()}
              busy={props.busy}
              onOpen={() => props.onOpenModule(mod().sessionId)}
              onEdit={() => props.onEditModule(mod())}
              onDelete={() => props.onDeleteModule(mod().id)}
              onRetry={() => props.onRetryModule(mod().id)}
            />
          )}
        </Each>
        <Button
          testID={`kanban-stage-footer-add-${props.stage.id}`}
          disabled={props.busy}
          class={`h-8 w-full flex-row items-center justify-center gap-1.5 rounded-lg border border-dashed border-border text-xs text-muted-foreground hover:border-foreground/30 hover:bg-accent/50 hover:text-foreground ${FOCUS}`}
          onPress={props.onAddModule}
        >
          <Icon name="plus" size={13} />
          <Text class="text-xs">{t("kanban.board.addModule")}</Text>
        </Button>
      </Scroll>

      {!!props.stage.handoffBrief && (
        <View class="shrink-0 border-t border-border/70 bg-muted/30 px-3 py-2">
          <Text class="text-[10px] font-medium text-muted-foreground">{t("kanban.board.handoffBrief")}</Text>
          <Text class="mt-0.5 line-clamp-3 text-[11px] leading-4 text-foreground/85">{props.stage.handoffBrief}</Text>
        </View>
      )}
    </View>
  );
}

export function KanbanBoardView(props: {
  board: KanbanBoard;
  project?: Project;
  catalog: AgentCatalog;
  onBoardUpdated(board: KanbanBoard): void;
  onOpenModuleSession(sessionId: string): void;
  onDeleteBoard(board: KanbanBoard): void;
}) {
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
      props.onBoardUpdated(updated);
    } catch (reason) {
      actionError.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      busy.set(false);
    }
  };

  const status = () => kanbanStatusMeta(props.board.status);
  const hasModules = () => props.board.stages.some((s) => s.modules.length > 0);
  const canStart = () => props.board.status === "planning" || props.board.status === "awaiting_confirmation";

  return (
    <View testID={`kanban-board-view-${props.board.id}`} class="min-h-0 min-w-0 flex-1 flex-row bg-background">
      {/* Main Pipeline Swimlane Area */}
      <View class="min-h-0 min-w-0 flex-1 flex-col">
        {/* Board Toolbar */}
        <View class="shrink-0 flex-row flex-wrap items-center gap-2 border-b border-border px-4 py-2">
          <ProjectIcon icon={props.project?.icon ?? "folder"} name={props.project?.name ?? props.board.projectName} projectId={props.board.projectId} size={18} />
          <View class="min-w-0 flex-1 flex-row items-center gap-2">
            <Text class="min-w-0 truncate text-xs font-medium">{props.board.title}</Text>
            <View class={`shrink-0 flex-row items-center gap-1 rounded px-1.5 py-0.5 ${status().pillClass}`}>
              <View class={`h-1.5 w-1.5 rounded-full ${status().dotClass}`} />
              <Text class="text-[10px] font-medium">{status().label}</Text>
            </View>
            {!!props.board.integrationBranch && (
              <View class="hidden shrink-0 flex-row items-center gap-1 rounded bg-muted px-1.5 py-0.5 sm:flex">
                <Icon name="gitBranch" size={11} class="text-muted-foreground" />
                <Text class="font-mono text-[10px] text-muted-foreground">{props.board.integrationBranch}</Text>
              </View>
            )}
          </View>

          <View class="flex-row items-center gap-1.5">
            {canStart() && hasModules() && (
              <Button
                testID="kanban-start-board"
                disabled={busy()}
                class={`${PRIMARY_BUTTON} h-7 flex-row gap-1.5 px-2.5`}
                onPress={() => { void runAction(() => startKanbanBoard(props.board.id)); }}
              >
                <Icon name="play" size={12} />
                <Text class="text-xs font-medium text-primary-foreground">{t("kanban.board.startPlan")}</Text>
              </Button>
            )}
            {props.board.status === "running" && (
              <Button
                testID="kanban-pause-board"
                disabled={busy()}
                class={`${OUTLINE_BUTTON} h-7 flex-row gap-1.5 px-2.5`}
                onPress={() => { void runAction(() => pauseKanbanBoard(props.board.id, "用户手动暂停")); }}
              >
                <Icon name="pause" size={12} />
                <Text class="text-xs">{t("kanban.board.pause")}</Text>
              </Button>
            )}
            {props.board.status === "paused" && (
              <Button
                testID="kanban-resume-board"
                disabled={busy()}
                class={`${PRIMARY_BUTTON} h-7 flex-row gap-1.5 px-2.5`}
                onPress={() => { void runAction(() => resumeKanbanBoard(props.board.id)); }}
              >
                <Icon name="play" size={12} />
                <Text class="text-xs font-medium text-primary-foreground">{t("kanban.board.resume")}</Text>
              </Button>
            )}
            {props.board.status === "completed" && props.board.gitEnabled && (
              <Button
                testID="kanban-merge-baseline"
                disabled={busy()}
                class={`${PRIMARY_BUTTON} h-7 flex-row gap-1.5 px-2.5`}
                onPress={() => { void runAction(() => mergeKanbanBoardToBaseline(props.board.id, true)); }}
              >
                <Icon name="gitMerge" size={12} />
                <Text class="text-xs font-medium text-primary-foreground">
                  {t("kanban.board.mergeBaseline", { branch: props.board.baselineBranch || "main" })}
                </Text>
              </Button>
            )}
            <Button
              testID="kanban-add-stage"
              disabled={busy()}
              class={`${OUTLINE_BUTTON} h-7 flex-row gap-1 px-2.5`}
              onPress={() => addStageOpen.set(true)}
            >
              <Icon name="plus" size={12} />
              <Text class="text-xs">{t("kanban.board.addStage")}</Text>
            </Button>
            <Button
              testID="kanban-board-delete"
              disabled={busy()}
              class={`${ICON_BUTTON} h-7 w-7 hover:text-destructive`}
              accessibilityLabel={t("kanban.board.deleteBoard")}
              tooltip={<Hint text={t("kanban.board.deleteBoard")} />}
              onPress={() => props.onDeleteBoard(props.board)}
            >
              <Icon name="trash" size={13} />
            </Button>
          </View>
        </View>

        {/* Paused / Error Banners */}
        {props.board.status === "paused" && !!props.board.pauseReason && (
          <View testID="kanban-paused-banner" class="shrink-0 flex-row items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2">
            <Icon name="warning" size={14} class="text-amber-600 dark:text-amber-400" />
            <Text class="min-w-0 flex-1 text-xs text-amber-800 dark:text-amber-300">
              {t("kanban.board.pausedBanner", { reason: props.board.pauseReason })}
            </Text>
          </View>
        )}
        {!!actionError() && (
          <View class="shrink-0 flex-row items-center gap-2 border-b border-destructive/30 bg-destructive/10 px-4 py-2">
            <Icon name="circleAlert" size={14} class="text-destructive" />
            <Text class="min-w-0 flex-1 text-xs text-destructive">{actionError()}</Text>
            <Button class={ICON_BUTTON} onPress={() => actionError.set("")}><Icon name="close" size={12} /></Button>
          </View>
        )}

        {/* Horizontal Stage Pipeline Swimlanes */}
        <If
          when={props.board.stages.length > 0}
          else={
            <View testID="kanban-empty-stages" class="min-h-0 flex-1 items-center justify-center p-8">
              <View class="max-w-[380px] items-center gap-3">
                <View class="h-12 w-12 items-center justify-center rounded-2xl bg-muted/70">
                  <Icon name="columns3" size={22} class="text-muted-foreground" />
                </View>
                <Text class="text-sm font-medium">{t("kanban.board.noStages")}</Text>
                <Text class="text-center text-xs leading-5 text-muted-foreground">{t("kanban.board.noStagesHint")}</Text>
                <Button testID="kanban-empty-add-stage" class={`${OUTLINE_BUTTON} mt-1 flex-row gap-1.5`} onPress={() => addStageOpen.set(true)}>
                  <Icon name="plus" size={13} />
                  <Text class="text-xs">{t("kanban.board.addStage")}</Text>
                </Button>
              </View>
            </View>
          }
        >
          <Scroll horizontal class="min-h-0 min-w-0 flex-1" contentClass="min-h-full flex-row items-stretch gap-3 p-4">
            <Each of={props.board.stages} key={(stage) => stage.id}>
              {(stage, idx) => (
                <StageColumn
                  stage={stage()}
                  stageNumber={idx() + 1}
                  busy={busy()}
                  onAddModule={() => { editingModule.set(null); moduleDialogStageId.set(stage().id); }}
                  onDeleteStage={() => { void runAction(() => deleteKanbanStage(props.board.id, stage().id)); }}
                  onApproveGate={() => { void runAction(() => approveKanbanStageGate(props.board.id, stage().id)); }}
                  onOpenModule={props.onOpenModuleSession}
                  onEditModule={(mod) => { editingModule.set(mod); moduleDialogStageId.set(stage().id); }}
                  onDeleteModule={(moduleId) => { void runAction(() => deleteKanbanModule(props.board.id, moduleId)); }}
                  onRetryModule={(moduleId) => { void runAction(() => retryKanbanModule(props.board.id, moduleId)); }}
                />
              )}
            </Each>
          </Scroll>
        </If>
      </View>

      <AddStageDialog
        open={addStageOpen}
        boardId={props.board.id}
        onClose={() => addStageOpen.set(false)}
        onUpdated={props.onBoardUpdated}
      />
      <ModuleEditorDialog
        open={moduleDialogOpen}
        boardId={props.board.id}
        stageId={moduleDialogStageId}
        editing={editingModule}
        catalog={props.catalog}
        onClose={() => { moduleDialogStageId.set(""); editingModule.set(null); }}
        onUpdated={props.onBoardUpdated}
      />
    </View>
  );
}
