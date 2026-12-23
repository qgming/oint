import { computed, effect, Scroll, signal, Text, View } from "nsh";
import { Button, Tab, Tabs } from "nsh/base";
import { backendLabel } from "../configuration";
import { FOCUS, ICON_BUTTON, OUTLINE_BUTTON, PRIMARY_BUTTON } from "../design/controls";
import { Hint } from "../design/hint";
import { AgentIcon, Icon } from "../design/icons";
import { t } from "../i18n";
import { AddStageDialog, CreateSessionKanbanDialog, ModuleEditorDialog } from "../kanban/kanban-dialogs";
import { kanbanStatusMeta } from "../kanban/kanban-status";
import {
  approveKanbanStageGate,
  deleteKanbanModule,
  deleteKanbanStage,
  gitInitRepository,
  kanbanGitOverview,
  mergeKanbanBoardToBaseline,
  pauseKanbanBoard,
  resumeKanbanBoard,
  retryKanbanModule,
  startKanbanBoard,
  type AgentCatalog,
  type GitOverview,
  type KanbanBoard,
  type KanbanModule,
  type Project,
  type Session,
} from "../workbench";
import { InspectorEmptyState } from "./empty-state";

type SurfaceTab = "stages" | "diff" | "events";

function boardProgress(board: KanbanBoard): { done: number; total: number } {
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

export function KanbanSurface(props: {
  session?: Session | null;
  project?: Project | null;
  boards: readonly KanbanBoard[];
  catalog?: AgentCatalog | null;
  onBoardUpdated(board: KanbanBoard): void;
  onRefreshBoard(): void;
  onExpandBoard(boardId: string): void;
  onOpenModuleSession(sessionId: string): void;
  onDeleteBoard(board: KanbanBoard): void;
}) {
  const activeTab = signal<SurfaceTab>("stages");
  const busy = signal(false);
  const actionError = signal("");
  const createOpen = signal(false);
  const addStageOpen = signal(false);
  const moduleDialogStageId = signal("");
  const editingModule = signal<KanbanModule | null>(null);
  const collapsedStages = signal<Set<string>>(new Set());
  const gitOverview = signal<GitOverview | null>(null);
  const gitLoading = signal(false);
  const gitError = signal("");

  const board = computed(() => {
    const sid = props.session?.id;
    if (!sid) return undefined;
    return props.boards.find(
      (item) =>
        item.orchestratorSessionId === sid
        || item.stages.some((stage) => stage.modules.some((mod) => mod.sessionId === sid)),
    );
  });

  const moduleDialogOpen = () => !!moduleDialogStageId();

  const toggleStage = (stageId: string) => {
    collapsedStages.update((prev) => {
      const next = new Set(prev);
      if (next.has(stageId)) next.delete(stageId);
      else next.add(stageId);
      return next;
    });
  };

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

  const handleInitGit = async () => {
    const current = board();
    if (!current || busy()) return;
    busy.set(true);
    actionError.set("");
    try {
      await gitInitRepository(current.projectId, true);
      props.onRefreshBoard();
    } catch (reason) {
      actionError.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      busy.set(false);
    }
  };

  const refreshDiff = async () => {
    const current = board();
    if (!current) return;
    gitLoading.set(true);
    gitError.set("");
    try {
      const overview = await kanbanGitOverview(current.id);
      gitOverview.set(overview);
    } catch (reason) {
      gitError.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      gitLoading.set(false);
    }
  };

  effect(() => {
    const current = board();
    const tab = activeTab();
    if (current && tab === "diff") void refreshDiff();
  });

  const hasModules = () => !!board()?.stages.some((s) => s.modules.length > 0);
  const progress = () => board() ? boardProgress(board()!) : { done: 0, total: 0 };
  const statusMeta = () => board() ? kanbanStatusMeta(board()!.status) : undefined;
  const canStart = () => {
    const b = board();
    return !!b && (b.status === "planning" || b.status === "awaiting_confirmation") && hasModules();
  };
  const reversedEvents = () => {
    const current = board();
    return current ? [...current.events].reverse() : [];
  };

  return (
    <View testID="kanban-surface" class="min-h-0 min-w-0 flex-1 flex-col">
      <If
        when={!!props.session}
        else={<InspectorEmptyState icon="kanban" message={t("kanban.surface.noSession")} />}
      >
        <If
          when={!!board()}
          else={
            <InspectorEmptyState
              testID="kanban-surface-empty"
              icon="kanban"
              message={props.session?.projectId ? t("kanban.surface.emptyBody") : t("kanban.surface.noProject")}
            >
              {!!props.session?.projectId && (
                <Button
                  testID="kanban-surface-create"
                  class={`${OUTLINE_BUTTON} h-7 flex-row gap-1.5 px-3`}
                  onPress={() => createOpen.set(true)}
                >
                  <Icon name="plus" size={12} />
                  <Text class="text-xs">{t("kanban.surface.create")}</Text>
                </Button>
              )}
            </InspectorEmptyState>
          }
        >
          <View class="min-h-0 min-w-0 flex-1 flex-col">
            {/* Single-line Header (Swarm-matched, icon-only Run/Pause/Resume left of Expand) */}
            <View testID="kanban-surface-header" class="shrink-0 border-b border-border px-3 py-2">
              <View class="flex-row items-center gap-1.5">
                <Icon name="kanban" size={15} class="shrink-0 text-muted-foreground" />
                <Text class="min-w-0 flex-1 truncate text-xs font-medium">{board()!.title}</Text>
                <View class={`shrink-0 flex-row items-center gap-1 rounded px-1.5 py-0.5 ${statusMeta()!.pillClass}`}>
                  <View class={`h-1.5 w-1.5 rounded-full ${statusMeta()!.dotClass}`} />
                  <Text class="text-[10px] font-medium">
                    {statusMeta()!.label}{progress().total > 0 ? ` · ${progress().done}/${progress().total}` : ""}
                  </Text>
                </View>
                {canStart() && (
                  <Button
                    testID="kanban-surface-start"
                    disabled={busy()}
                    class={`${ICON_BUTTON} h-6 w-6 text-primary hover:bg-primary/10 hover:text-primary`}
                    accessibilityLabel={t("kanban.board.startPlan")}
                    tooltip={<Hint text={t("kanban.board.startPlan")} />}
                    onPress={() => { void runAction(() => startKanbanBoard(board()!.id)); }}
                  >
                    <Icon name="play" size={12} />
                  </Button>
                )}
                {board()!.status === "running" && (
                  <Button
                    testID="kanban-surface-pause"
                    disabled={busy()}
                    class={`${ICON_BUTTON} h-6 w-6`}
                    accessibilityLabel={t("kanban.board.pause")}
                    tooltip={<Hint text={t("kanban.board.pause")} />}
                    onPress={() => { void runAction(() => pauseKanbanBoard(board()!.id, "用户手动暂停")); }}
                  >
                    <Icon name="pause" size={12} />
                  </Button>
                )}
                {board()!.status === "paused" && (
                  <Button
                    testID="kanban-surface-resume"
                    disabled={busy()}
                    class={`${ICON_BUTTON} h-6 w-6 text-primary hover:bg-primary/10 hover:text-primary`}
                    accessibilityLabel={t("kanban.board.resume")}
                    tooltip={<Hint text={t("kanban.board.resume")} />}
                    onPress={() => { void runAction(() => resumeKanbanBoard(board()!.id)); }}
                  >
                    <Icon name="play" size={12} />
                  </Button>
                )}
                <Button
                  testID="kanban-surface-expand"
                  class={`${ICON_BUTTON} h-6 w-6`}
                  accessibilityLabel={t("kanban.surface.expandTab")}
                  tooltip={<Hint text={t("kanban.surface.expandTab")} />}
                  onPress={() => props.onExpandBoard(board()!.id)}
                >
                  <Icon name="maximize" size={12} />
                </Button>
                <Button
                  testID="kanban-surface-delete"
                  disabled={busy()}
                  class={`${ICON_BUTTON} h-6 w-6 hover:text-destructive`}
                  accessibilityLabel={t("kanban.board.deleteBoard")}
                  tooltip={<Hint text={t("kanban.board.deleteBoard")} />}
                  onPress={() => props.onDeleteBoard(board()!)}
                >
                  <Icon name="trash" size={12} />
                </Button>
              </View>
            </View>

            {/* Segmented Sub-tabs (Swarm-matched) */}
            <Tabs
              testID="kanban-surface-tabs"
              orientation="horizontal"
              accessibilityLabel={t("kanban.surface.tabStages")}
              class="shrink-0 flex-row items-center gap-1 border-b border-border px-2 py-1.5"
            >
              <Tab
                testID="kanban-surface-tab-stages"
                selected={activeTab() === "stages"}
                class={`h-7 flex-1 flex-row items-center justify-center gap-1 rounded-md px-2 text-xs ${activeTab() === "stages" ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}`}
                onPress={() => activeTab.set("stages")}
              >
                <Text class="text-xs">{t("kanban.surface.tabStages")}</Text>
                {board()!.stages.length > 0 && (
                  <Text class="text-[10px] text-muted-foreground">{board()!.stages.length}</Text>
                )}
              </Tab>
              <Tab
                testID="kanban-surface-tab-diff"
                selected={activeTab() === "diff"}
                class={`h-7 flex-1 flex-row items-center justify-center gap-1 rounded-md px-2 text-xs ${activeTab() === "diff" ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}`}
                onPress={() => activeTab.set("diff")}
              >
                <Text class="text-xs">{t("kanban.surface.tabGit")}</Text>
              </Tab>
              <Tab
                testID="kanban-surface-tab-events"
                selected={activeTab() === "events"}
                class={`h-7 flex-1 flex-row items-center justify-center gap-1 rounded-md px-2 text-xs ${activeTab() === "events" ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}`}
                onPress={() => activeTab.set("events")}
              >
                <Text class="text-xs">{t("kanban.surface.tabEvents")}</Text>
                {board()!.events.length > 0 && (
                  <Text class="text-[10px] text-muted-foreground">{board()!.events.length}</Text>
                )}
              </Tab>
            </Tabs>

            {/* Completed Merge Strip */}
            {board()!.status === "completed" && board()!.gitEnabled && (
              <View class="shrink-0 flex-row items-center justify-between gap-2 border-b border-border bg-muted/20 px-3 py-1.5">
                <Text class="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">
                  {board()!.integrationBranch || statusMeta()!.label}
                </Text>
                <Button
                  testID="kanban-surface-merge-baseline"
                  disabled={busy()}
                  class={`${PRIMARY_BUTTON} h-6 shrink-0 flex-row gap-1 px-2.5`}
                  onPress={() => { void runAction(() => mergeKanbanBoardToBaseline(board()!.id, true)); }}
                >
                  <Icon name="gitMerge" size={11} />
                  <Text class="text-[11px] font-medium text-primary-foreground">
                    {t("kanban.board.mergeBaseline", { branch: board()!.baselineBranch || "main" })}
                  </Text>
                </Button>
              </View>
            )}

            {/* Pause Reason Banner */}
            {board()!.status === "paused" && !!board()!.pauseReason && (
              <View testID="kanban-surface-paused-banner" class="shrink-0 flex-row items-center gap-1.5 border-b border-amber-500/30 bg-amber-500/10 px-3 py-1.5">
                <Icon name="warning" size={12} class="shrink-0 text-amber-600 dark:text-amber-400" />
                <Text class="min-w-0 flex-1 text-[11px] leading-4 text-amber-800 dark:text-amber-300">
                  {board()!.pauseReason}
                </Text>
              </View>
            )}

            {/* Non-Git Reminder */}
            {!board()!.gitEnabled && !board()!.baselineBranch && (
              <View class="shrink-0 flex-row items-center gap-2 border-b border-border bg-amber-500/10 px-3 py-1.5">
                <Icon name="git" size={12} class="shrink-0 text-amber-600 dark:text-amber-400" />
                <Text class="min-w-0 flex-1 truncate text-[11px] text-amber-800 dark:text-amber-300">
                  {t("kanban.surface.noGitHint")}
                </Text>
                <Button
                  testID="kanban-surface-git-init"
                  disabled={busy()}
                  class="shrink-0 rounded border border-amber-500/40 bg-background px-2 py-0.5 hover:bg-muted"
                  onPress={() => { void handleInitGit(); }}
                >
                  <Text class="text-[10px] font-medium text-foreground">{t("kanban.surface.initGit")}</Text>
                </Button>
              </View>
            )}

            {/* Action Error */}
            {!!actionError() && (
              <View class="shrink-0 flex-row items-center gap-1.5 border-b border-destructive/30 bg-destructive/10 px-3 py-1.5">
                <Icon name="circleAlert" size={12} class="shrink-0 text-destructive" />
                <Text class="min-w-0 flex-1 text-[11px] leading-4 text-destructive">{actionError()}</Text>
                <Button class={`${ICON_BUTTON} h-5 w-5`} onPress={() => actionError.set("")}>
                  <Icon name="close" size={11} />
                </Button>
              </View>
            )}

            {/* Tab 1: Rounded Stage Cards (matching expanded KanbanBoardView) */}
            <If when={activeTab() === "stages"}>
              <Scroll class="min-h-0 flex-1" contentClass="gap-2.5 p-2.5 pb-4">
                <If
                  when={board()!.stages.length > 0}
                  else={
                    <View testID="kanban-surface-no-stages" class="items-center gap-2 rounded-xl border border-dashed border-border px-4 py-6">
                      <Text class="text-center text-xs leading-5 text-muted-foreground">
                        {t("kanban.surface.noStagesHint")}
                      </Text>
                    </View>
                  }
                >
                  <Each of={board()!.stages} key={(stage) => stage.id}>
                    {(stage, idx) => {
                      const sMeta = () => kanbanStatusMeta(stage().status);
                      const isCollapsed = () => collapsedStages().has(stage().id);
                      return (
                        <View
                          testID={`kanban-surface-stage-${stage().id}`}
                          class="rounded-xl border border-border bg-muted/20"
                        >
                          {/* Stage Card Header */}
                          <View class={`flex-row items-center gap-1.5 px-3 py-2.5 ${!isCollapsed() ? "border-b border-border/70" : ""}`}>
                            <Button
                              class={`min-w-0 flex-1 flex-row items-center gap-1.5 text-left ${FOCUS}`}
                              onPress={() => toggleStage(stage().id)}
                            >
                              <Icon
                                name={isCollapsed() ? "chevronRight" : "chevronDown"}
                                size={12}
                                class="shrink-0 text-muted-foreground"
                              />
                              <View class="h-5 min-w-6 shrink-0 items-center justify-center rounded bg-muted px-1.5">
                                <Text class="font-mono text-[10px] font-semibold text-muted-foreground">S{idx() + 1}</Text>
                              </View>
                              <Text class="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">
                                {stage().title}
                              </Text>
                            </Button>
                            <View class={`shrink-0 flex-row items-center gap-1 rounded-full px-1.5 py-0.5 ${sMeta().pillClass}`}>
                              <View class={`h-1.5 w-1.5 rounded-full ${sMeta().dotClass}`} />
                              <Text class="text-[10px] font-medium">{sMeta().label}</Text>
                            </View>
                            <Button
                              testID={`kanban-surface-add-module-${stage().id}`}
                              disabled={busy()}
                              class={`${ICON_BUTTON} h-6 w-6`}
                              accessibilityLabel={t("kanban.board.addModule")}
                              tooltip={<Hint text={t("kanban.board.addModule")} />}
                              onPress={() => { editingModule.set(null); moduleDialogStageId.set(stage().id); }}
                            >
                              <Icon name="plus" size={12} />
                            </Button>
                            {stage().modules.length === 0 && (
                              <Button
                                testID={`kanban-surface-delete-stage-${stage().id}`}
                                disabled={busy()}
                                class={`${ICON_BUTTON} h-6 w-6 hover:text-destructive`}
                                accessibilityLabel={t("navigation.dialog.delete")}
                                onPress={() => { void runAction(() => deleteKanbanStage(board()!.id, stage().id)); }}
                              >
                                <Icon name="trash" size={11} />
                              </Button>
                            )}
                          </View>

                          {/* Stage Card Body */}
                          {!isCollapsed() && (
                            <View class="gap-2 p-2.5">
                              {stage().status === "awaiting_gate" && (
                                <Button
                                  testID={`kanban-surface-approve-gate-${stage().id}`}
                                  disabled={busy()}
                                  class={`${PRIMARY_BUTTON} h-7 w-full flex-row gap-1`}
                                  onPress={() => { void runAction(() => approveKanbanStageGate(board()!.id, stage().id)); }}
                                >
                                  <Icon name="check" size={12} />
                                  <Text class="text-[11px] font-medium text-primary-foreground">{t("kanban.board.approveGate")}</Text>
                                </Button>
                              )}

                              <If
                                when={stage().modules.length > 0}
                                else={
                                  <Text class="py-2 text-center text-[11px] text-muted-foreground">
                                    {t("kanban.surface.noModules")}
                                  </Text>
                                }
                              >
                                <Each of={stage().modules} key={(mod) => mod.id}>
                                  {(mod) => {
                                    const mMeta = () => kanbanStatusMeta(mod().status);
                                    const isActiveSession = () => props.session?.id === mod().sessionId;
                                    const canRetry = () => mod().status === "failed" || mod().status === "merge_conflict";
                                    return (
                                      <View
                                        class={`rounded-lg border p-2.5 shadow-2xs transition-colors ${isActiveSession() ? "border-primary/50 bg-primary/5" : "border-border bg-background hover:border-foreground/25"}`}
                                      >
                                        <Button
                                          testID={`kanban-surface-module-${mod().id}`}
                                          class={`w-full flex-col items-stretch gap-1.5 text-left ${FOCUS}`}
                                          onPress={() => props.onOpenModuleSession(mod().sessionId)}
                                        >
                                          <View class="flex-row items-center gap-1.5">
                                            <AgentIcon backend={mod().cli} size={15} />
                                            <Text class="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">
                                              {mod().title}
                                            </Text>
                                            <View class={`shrink-0 flex-row items-center gap-1 rounded-full px-1.5 py-0.5 ${mMeta().pillClass}`}>
                                              <View class={`h-1.5 w-1.5 rounded-full ${mMeta().dotClass}`} />
                                              <Text class="text-[10px] font-medium">{mMeta().label}</Text>
                                            </View>
                                          </View>
                                          {!!(mod().summary || mod().prompt) && (
                                            <Text class="line-clamp-2 text-[11px] leading-4 text-muted-foreground">
                                              {mod().summary || mod().prompt}
                                            </Text>
                                          )}
                                          {!!mod().error && (
                                            <Text class="line-clamp-2 rounded bg-destructive/10 px-2 py-1 text-[10px] leading-4 text-destructive">
                                              {mod().error}
                                            </Text>
                                          )}
                                          {mod().conflictFiles.length > 0 && (
                                            <View class="rounded bg-destructive/10 px-2 py-1">
                                              <Text class="text-[10px] font-medium text-destructive">
                                                {t("kanban.board.conflictBanner", { count: mod().conflictFiles.length })}
                                              </Text>
                                              <Text class="truncate font-mono text-[10px] text-destructive/80">
                                                {mod().conflictFiles.join(", ")}
                                              </Text>
                                            </View>
                                          )}
                                        </Button>

                                        <View class="mt-2 flex-row items-center justify-between gap-1 border-t border-border/50 pt-1.5">
                                          <View class="min-w-0 flex-1 flex-row flex-wrap items-center gap-1">
                                            <Text class="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                              {backendLabel(mod().cli)}
                                            </Text>
                                            {mod().swarmActive && (
                                              <Text class="rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                                                {t("kanban.board.swarmActive", { count: mod().swarmMemberCount })}
                                              </Text>
                                            )}
                                          </View>
                                          <View class="shrink-0 flex-row items-center gap-0.5">
                                            {canRetry() && (
                                              <Button
                                                testID={`kanban-surface-retry-${mod().id}`}
                                                disabled={busy()}
                                                class={`${ICON_BUTTON} h-6 w-6 text-amber-600 dark:text-amber-400`}
                                                accessibilityLabel={t("kanban.board.retryModule")}
                                                tooltip={<Hint text={t("kanban.board.retryModule")} />}
                                                onPress={() => { void runAction(() => retryKanbanModule(board()!.id, mod().id)); }}
                                              >
                                                <Icon name="rotateCcw" size={11} />
                                              </Button>
                                            )}
                                            <Button
                                              class={`${ICON_BUTTON} h-6 w-6`}
                                              accessibilityLabel={t("kanban.dialog.editModuleTitle")}
                                              onPress={() => { editingModule.set(mod()); moduleDialogStageId.set(stage().id); }}
                                            >
                                              <Icon name="pencil" size={11} />
                                            </Button>
                                            <Button
                                              class={`${ICON_BUTTON} h-6 w-6 hover:text-destructive`}
                                              accessibilityLabel={t("navigation.dialog.delete")}
                                              onPress={() => { void runAction(() => deleteKanbanModule(board()!.id, mod().id)); }}
                                            >
                                              <Icon name="trash" size={11} />
                                            </Button>
                                          </View>
                                        </View>
                                      </View>
                                    );
                                  }}
                                </Each>
                              </If>

                              {!!stage().handoffBrief && (
                                <View class="rounded-lg border border-border/60 bg-muted/40 px-2.5 py-2">
                                  <Text class="text-[10px] font-medium text-muted-foreground">{t("kanban.board.handoffBrief")}</Text>
                                  <Text class="mt-0.5 line-clamp-3 text-[11px] leading-4 text-foreground/85">{stage().handoffBrief}</Text>
                                </View>
                              )}
                            </View>
                          )}
                        </View>
                      );
                    }}
                  </Each>
                </If>

                <Button
                  testID="kanban-surface-add-stage"
                  disabled={busy()}
                  class={`h-8 w-full flex-row items-center justify-center gap-1.5 rounded-xl border border-dashed border-border text-xs text-muted-foreground hover:border-foreground/30 hover:bg-accent/50 hover:text-foreground ${FOCUS}`}
                  onPress={() => addStageOpen.set(true)}
                >
                  <Icon name="plus" size={12} />
                  <Text class="text-xs">{t("kanban.board.addStage")}</Text>
                </Button>
              </Scroll>
            </If>

            {/* Tab 2: Integration Git Diff */}
            <If when={activeTab() === "diff"}>
              <Scroll class="min-h-0 flex-1" contentClass="pb-4">
                <View class="flex-row items-center justify-between gap-2 border-b border-border px-3 py-2">
                  <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
                    <Icon name="gitBranch" size={12} class="shrink-0 text-muted-foreground" />
                    <Text class="min-w-0 truncate font-mono text-[11px] text-muted-foreground">
                      {board()!.integrationBranch || board()!.baselineBranch || t("kanban.surface.noGitShort")}
                    </Text>
                  </View>
                  <Button class={`${ICON_BUTTON} h-6 w-6`} disabled={gitLoading()} onPress={() => { void refreshDiff(); }}>
                    <Icon name="refresh" size={12} />
                  </Button>
                </View>
                {!!gitError() && <Text class="px-3 py-2 text-xs text-destructive">{gitError()}</Text>}
                <If
                  when={!!gitOverview()?.files.length}
                  else={
                    <InspectorEmptyState
                      icon="inspectorDiff"
                      message={gitLoading() ? "…" : t("kanban.board.noDiff")}
                    />
                  }
                >
                  <Each of={gitOverview()?.files ?? []} key={(file) => file.path}>
                    {(file) => (
                      <View class="flex-row items-center gap-2 border-b border-border/60 px-3 py-2">
                        <Text class="w-4 shrink-0 font-mono text-[10px] font-semibold text-primary">
                          {file().index.trim() || file().worktree.trim() || "M"}
                        </Text>
                        <Text class="min-w-0 flex-1 truncate font-mono text-xs text-foreground">{file().path}</Text>
                      </View>
                    )}
                  </Each>
                </If>
              </Scroll>
            </If>

            {/* Tab 3: Activity Events */}
            <If when={activeTab() === "events"}>
              <Scroll class="min-h-0 flex-1" contentClass="grow pb-4">
                <If
                  when={reversedEvents().length > 0}
                  else={<InspectorEmptyState icon="activity" message={t("kanban.board.noEvents")} />}
                >
                  <Each of={reversedEvents()} key={(ev) => ev.id}>
                    {(ev) => (
                      <View class="gap-1 border-b border-border/60 px-3 py-2.5">
                        <View class="flex-row items-center justify-between gap-2">
                          <Text class="font-mono text-[10px] text-muted-foreground">{ev().kind}</Text>
                          <Text class="text-[10px] text-muted-foreground">
                            {new Date(ev().createdAt).toLocaleTimeString()}
                          </Text>
                        </View>
                        <Text class="text-xs leading-5 text-foreground/90">{ev().message}</Text>
                      </View>
                    )}
                  </Each>
                </If>
              </Scroll>
            </If>

            <AddStageDialog
              open={addStageOpen}
              boardId={board()!.id}
              onClose={() => addStageOpen.set(false)}
              onUpdated={props.onBoardUpdated}
            />
            {props.catalog && (
              <ModuleEditorDialog
                open={moduleDialogOpen}
                boardId={board()!.id}
                stageId={moduleDialogStageId}
                editing={editingModule}
                catalog={props.catalog}
                onClose={() => { moduleDialogStageId.set(""); editingModule.set(null); }}
                onUpdated={props.onBoardUpdated}
              />
            )}
          </View>
        </If>
      </If>

      <CreateSessionKanbanDialog
        open={createOpen}
        session={() => props.session}
        project={() => props.project}
        onClose={() => createOpen.set(false)}
        onCreated={props.onBoardUpdated}
      />
    </View>
  );
}
