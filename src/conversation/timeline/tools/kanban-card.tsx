import { Scroll, Text, View } from "nsh";
import { AgentIcon, Icon } from "../../../design/icons";
import { t } from "../../../i18n";
import { MarkdownView } from "../markdown-view";
import type { ToolKanbanPresentation } from "../tool-presentation";
import { ErrorBanner, kanbanActionLabel, StatusPill } from "./shared";

export function KanbanCard(props: { id: string; kanban: ToolKanbanPresentation; errorText?: string }) {
  const stageCount = () => props.kanban.stageCount ?? props.kanban.stages.length;
  const moduleCount = () => props.kanban.moduleCount
    ?? props.kanban.stages.reduce((sum, stage) => sum + stage.modules.length, 0);

  return (
    <View testID={`tool-kanban-${props.id}`} class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30">
      <View class="min-w-0 flex-row items-center gap-2 border-b border-border/50 px-2.5 py-1.5">
        {props.kanban.backend ? <AgentIcon backend={props.kanban.backend} size={14} /> : <Icon name="kanban" size={14} class="text-primary" />}
        <Text class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
          {props.kanban.title || t("timeline.tool.kanban")}
        </Text>
        <Text class="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] leading-3.5 text-muted-foreground">
          {kanbanActionLabel(props.kanban.action)}
        </Text>
        {!!props.kanban.status && <StatusPill text={props.kanban.status} />}
      </View>

      <View class="min-w-0 gap-2 p-2">
        {!!props.errorText && <ErrorBanner message={props.errorText} />}

        {(stageCount() > 0 || props.kanban.diff) && (
          <View class="flex-row flex-wrap items-center gap-1.5 px-0.5">
            {stageCount() > 0 && (
              <Text class="rounded-full bg-muted px-2 py-0.5 text-[10px] leading-3.5 tabular-nums text-muted-foreground">
                {t("timeline.detail.kanbanSummaryCounts", { stages: stageCount(), modules: moduleCount() })}
              </Text>
            )}
            {props.kanban.diff && (
              <Text class="rounded-full bg-muted px-2 py-0.5 font-mono text-[10px] leading-3.5 tabular-nums text-muted-foreground">
                {t("timeline.detail.kanbanDiffFiles", {
                  files: props.kanban.diff.filesChanged,
                  added: props.kanban.diff.insertions,
                  removed: props.kanban.diff.deletions,
                })}
              </Text>
            )}
          </View>
        )}

        {!!props.kanban.conflictFiles?.length && (
          <ErrorBanner message={t("timeline.detail.kanbanConflicts", { files: props.kanban.conflictFiles.join(", ") })} />
        )}

        {!!props.kanban.summary && (
          <View class="px-0.5">
            <MarkdownView markdown={props.kanban.summary} muted />
          </View>
        )}

        {props.kanban.stages.length > 0 ? (
          <Scroll class="max-h-72" contentClass="gap-1.5">
            {props.kanban.stages.map((stage) => (
              <View class="min-w-0 gap-1.5 rounded-md border border-border/50 bg-muted/20 p-2">
                <View class="min-w-0 flex-row items-center gap-2">
                  <Icon name="layers" size={13} class="text-muted-foreground" />
                  <Text class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{stage.title}</Text>
                  <StatusPill text={stage.status} />
                </View>
                {stage.modules.length > 0 && (
                  <View class="min-w-0 gap-1 pl-1">
                    {stage.modules.map((mod) => (
                      <View class="min-w-0 gap-0.5 rounded bg-background/50 px-2 py-1">
                        <View class="min-w-0 flex-row items-center gap-1.5">
                          {mod.backend ? <AgentIcon backend={mod.backend} size={12} /> : <Icon name="circleDot" size={12} class="text-muted-foreground" />}
                          <Text class="min-w-0 flex-1 truncate text-[11px] font-medium text-foreground">{mod.title}</Text>
                          {!!mod.assignee && (
                            <Text class="shrink-0 rounded bg-muted px-1 py-0.5 font-mono text-[10px] leading-3 text-muted-foreground">@{mod.assignee}</Text>
                          )}
                          <StatusPill text={mod.status} />
                        </View>
                        {!!mod.summary && (
                          <Text class="line-clamp-2 pl-[18px] text-[11px] leading-4 text-muted-foreground">{mod.summary}</Text>
                        )}
                      </View>
                    ))}
                  </View>
                )}
              </View>
            ))}
          </Scroll>
        ) : !props.kanban.summary && !props.kanban.status && !props.errorText ? (
          <Text class="px-0.5 text-xs text-muted-foreground">{t("timeline.detail.kanbanEmpty")}</Text>
        ) : null}
      </View>
    </View>
  );
}
