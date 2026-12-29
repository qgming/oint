import { cleanup, computed, resource, Scroll, signal, Text, View } from "nsh";
import { Button, Progress } from "nsh/base";
import { ICON_BUTTON, OUTLINE_BUTTON } from "../design/controls";
import { Hint } from "../design/hint";
import { Icon } from "../design/icons";
import { t } from "../i18n";
import {
  cancelProjectIndex,
  clearProjectIndex,
  projectIndexStatus,
  startProjectIndex,
  watch,
  type Project,
  type ProjectIndexStatusView,
} from "../workbench";
import { InspectorEmptyState } from "./empty-state";

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDuration(ms: number): string {
  if (!ms || ms <= 0) return "—";
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatTimestamp(ms: number): string {
  if (!ms || ms <= 0) return t("inspector.codeIndex.never");
  try {
    const date = new Date(ms);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  } catch {
    return t("inspector.codeIndex.never");
  }
}

function phaseLabel(phase: string): string {
  switch (phase) {
    case "scanning":
      return t("inspector.codeIndex.progressPhaseScanning");
    case "indexing":
      return t("inspector.codeIndex.progressPhaseIndexing");
    case "linking":
      return t("inspector.codeIndex.progressPhaseLinking");
    case "finalizing":
      return t("inspector.codeIndex.progressPhaseFinalizing");
    default:
      return t("inspector.codeIndex.statusIndexing");
  }
}

function statusPillMeta(
  view: ProjectIndexStatusView | null,
): { label: string; dot: string; pill: string } {
  const state = view?.state ?? "idle";
  if (state === "indexing") {
    return {
      label: t("inspector.codeIndex.statusIndexing"),
      dot: "bg-primary",
      pill: "bg-primary/15 text-primary",
    };
  }
  if (state === "error") {
    return {
      label: t("inspector.codeIndex.statusError"),
      dot: "bg-destructive",
      pill: "bg-destructive/15 text-destructive",
    };
  }
  if (state === "ready" || view?.indexed) {
    const stale = view?.staleFiles ?? 0;
    if (stale > 0) {
      return {
        label: `${t("inspector.codeIndex.statusStale")} · ${stale}`,
        dot: "bg-amber-500",
        pill: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
      };
    }
    return {
      label: t("inspector.codeIndex.statusReady"),
      dot: "bg-emerald-500",
      pill: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
    };
  }
  return {
    label: t("inspector.codeIndex.statusUnindexed"),
    dot: "bg-muted-foreground/60",
    pill: "bg-muted text-muted-foreground",
  };
}

export function CodeIndexSurface(props: { project?: Project | null }) {
  return (
    <If when={props.project} else={<InspectorEmptyState
      testID="inspector-code-index-empty"
      icon="inspectorIndex"
      message={t("inspector.codeIndex.noProject")}
    />}>
      <Each of={props.project ? [props.project] : []} key={(project) => project.id}>
        {(project) => <ProjectIndex project={project()} />}
      </Each>
    </If>
  );
}

function ProjectIndex(props: { project: Project }) {
  const pid = props.project.id;
  const refresh = signal(0);
  const status = resource(refresh, (_, info) => projectIndexStatus(pid, !info.refetching), { initialValue: null as ProjectIndexStatusView | null });
  const loading = () => status.loading() && !status();
  const actionBusy = signal(false);
  const actionError = signal("");
  const error = () => {
    const reason = status.error();
    return actionError() || (reason instanceof Error ? reason.message : String(reason ?? ""));
  };

  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  const unwatch = watch(() => {
    if (refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      status.refetch();
    }, 120);
  }, "index", false);

  let disposed = false;
  cleanup(() => {
    disposed = true;
    if (refreshTimer) clearTimeout(refreshTimer);
    unwatch();
  });

  const runAction = async (action: () => Promise<ProjectIndexStatusView | boolean>) => {
    if (actionBusy()) return;
    actionBusy.set(true);
    actionError.set("");
    try {
      const next = await action();
      if (disposed) return;
      if (typeof next === "boolean") status.refetch();
      else status.mutate(next);
    } catch (reason) {
      if (!disposed) actionError.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (!disposed) actionBusy.set(false);
    }
  };
  const handleStart = (full: boolean) => runAction(() => startProjectIndex(pid, full));

  const progressRatio = computed(() => {
    const p = status()?.progress;
    if (!p || !p.totalFiles || p.totalFiles <= 0) return 0;
    return Math.min(100, Math.max(4, Math.round((p.scannedFiles / p.totalFiles) * 100)));
  });

  const isIndexing = () => status()?.state === "indexing";
  const hasIndex = () => Boolean(status()?.indexed) || (status()?.totalFiles ?? 0) > 0;
  const staleCount = () => status()?.staleFiles ?? 0;
  const pill = () => statusPillMeta(status());
  const topLangFiles = computed(() => Math.max(1, status()?.totalFiles ?? 1));

  return (
    <View testID="inspector-code-index" class="min-h-0 min-w-0 flex-1 flex-col">
      {/* Single-line Header (Swarm & Kanban matched; strictly bound to active project) */}
      <View testID="code-index-header" class="shrink-0 border-b border-border px-3 py-2">
        <View class="flex-row items-center gap-1.5">
          <Icon name="inspectorIndex" size={15} class="shrink-0 text-muted-foreground" />
          <Text testID="code-index-project-title" class="min-w-0 flex-1 truncate text-xs font-medium">
            {props.project.name}
          </Text>
          <View
            testID="code-index-status-badge"
            class={`shrink-0 flex-row items-center gap-1 rounded px-1.5 py-0.5 ${pill().pill}`}
          >
            {isIndexing() ? (
              <Icon name="loader" size={10} class="animate-spin" />
            ) : (
              <View class={`h-1.5 w-1.5 rounded-full ${pill().dot}`} />
            )}
            <Text class="text-[10px] font-medium">{pill().label}</Text>
          </View>
          {isIndexing() ? (
            <Button
              testID="code-index-cancel"
              disabled={actionBusy()}
              class={`${ICON_BUTTON} h-6 w-6 hover:text-destructive`}
              accessibilityLabel={t("inspector.codeIndex.cancel")}
              tooltip={<Hint text={t("inspector.codeIndex.cancel")} />}
              onPress={() => { void runAction(() => cancelProjectIndex(pid)); }}
            >
              <Icon name="stop" size={12} />
            </Button>
          ) : (
            <>
              {hasIndex() && (
                <Button
                  testID="code-index-build"
                  disabled={actionBusy() || loading()}
                  class={`${ICON_BUTTON} h-6 w-6 ${staleCount() > 0 ? "text-primary hover:bg-primary/10 hover:text-primary" : ""}`}
                  accessibilityLabel={t("inspector.codeIndex.update")}
                  tooltip={<Hint text={t("inspector.codeIndex.update")} />}
                  onPress={() => { void handleStart(false); }}
                >
                  <Icon name="play" size={12} />
                </Button>
              )}
              {hasIndex() && (
                <Button
                  testID="code-index-rebuild"
                  disabled={actionBusy() || loading()}
                  class={`${ICON_BUTTON} h-6 w-6`}
                  accessibilityLabel={t("inspector.codeIndex.rebuild")}
                  tooltip={<Hint text={t("inspector.codeIndex.rebuild")} />}
                  onPress={() => { void handleStart(true); }}
                >
                  <Icon name="rotateCcw" size={12} />
                </Button>
              )}
              <Button
                testID="code-index-refresh"
                disabled={loading() || actionBusy()}
                class={`${ICON_BUTTON} h-6 w-6`}
                accessibilityLabel={t("inspector.codeIndex.refresh")}
                tooltip={<Hint text={t("inspector.codeIndex.refresh")} />}
                onPress={() => {
                  actionError.set("");
                  refresh.set(refresh() + 1);
                }}
              >
                <Icon name="refresh" size={12} class={loading() ? "animate-spin" : ""} />
              </Button>
              {hasIndex() && (
                <Button
                  testID="code-index-clear"
                  disabled={actionBusy() || loading()}
                  class={`${ICON_BUTTON} h-6 w-6 hover:text-destructive`}
                  accessibilityLabel={t("inspector.codeIndex.clear")}
                  tooltip={<Hint text={t("inspector.codeIndex.clear")} />}
                  onPress={() => { void runAction(() => clearProjectIndex(pid)); }}
                >
                  <Icon name="trash" size={12} />
                </Button>
              )}
            </>
          )}
        </View>
      </View>

      {/* Inline error strip */}
      {(!!error() || !!status()?.error) && (
        <View role="alert" class="shrink-0 border-b border-destructive/30 bg-destructive/10 px-3 py-2">
          <Text class="text-xs leading-4 text-destructive">{error() || status()?.error}</Text>
        </View>
      )}

      {/* Inline active indexing progress strip */}
      {isIndexing() && status()?.progress && (
        <View testID="code-index-progress" class="shrink-0 gap-1.5 border-b border-border bg-primary/5 px-3 py-2">
          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-[11px] font-medium text-foreground">
              {phaseLabel(status()!.progress!.phase)}
            </Text>
            <Text class="font-mono text-[10px] text-muted-foreground">
              {t("inspector.codeIndex.progressCount", {
                scanned: status()!.progress!.scannedFiles,
                total: status()!.progress!.totalFiles,
                indexed: status()!.progress!.indexedFiles,
              })}
            </Text>
          </View>
          <Progress
            value={progressRatio()}
            indeterminate={!status()?.progress?.totalFiles}
            accessibilityLabel={phaseLabel(status()!.progress!.phase)}
            trackClass="h-1 w-full overflow-hidden rounded-full bg-muted"
            indicatorClass={status()?.progress?.totalFiles ? "h-full rounded-full bg-primary" : "h-full w-1/3 rounded-full bg-primary"}
          />
        </View>
      )}

      {/* Inline stale files notice strip */}
      {!isIndexing() && hasIndex() && staleCount() > 0 && (
        <View class="shrink-0 flex-row items-center gap-2 border-b border-amber-500/20 bg-amber-500/10 px-3 py-1.5">
          <Icon name="circleAlert" size={12} class="shrink-0 text-amber-600 dark:text-amber-400" />
          <Text class="min-w-0 flex-1 truncate text-[11px] text-amber-800 dark:text-amber-300">
            {t("inspector.codeIndex.staleFiles", { count: staleCount() })}
          </Text>
          <Button
            testID="code-index-update-now"
            class="h-6 shrink-0 flex-row items-center justify-center rounded border border-amber-500/30 bg-background/80 px-2 text-[10px] font-medium text-amber-700 hover:bg-background dark:text-amber-300"
            disabled={actionBusy()}
            onPress={() => { void handleStart(false); }}
          >
            <Text testID="code-index-update-label" class="text-[10px] leading-4">{t("inspector.codeIndex.updateNow")}</Text>
          </Button>
        </View>
      )}

      {/* Unindexed empty state */}
      {!hasIndex() && !isIndexing() && (
        <InspectorEmptyState
          testID="code-index-unindexed-empty"
          icon="inspectorIndex"
          message={t("inspector.codeIndex.emptyBody")}
        >
          <Button
            testID="code-index-build"
            class={`${OUTLINE_BUTTON} h-7 flex-row gap-1.5 px-3`}
            disabled={actionBusy() || loading()}
            onPress={() => { void handleStart(false); }}
          >
            <Icon name="play" size={12} />
            <Text class="text-xs">{t("inspector.codeIndex.build")}</Text>
          </Button>
        </InspectorEmptyState>
      )}

      {/* Single-page Overview */}
      {(hasIndex() || isIndexing()) && (
        <Scroll class="min-h-0 min-w-0 flex-1" contentClass="gap-3 p-3">
          {/* Metrics grid */}
          <View class="gap-1.5">
            <View class="flex-row gap-1.5">
              <View class="min-w-0 flex-1 rounded-md border border-border/70 bg-muted/30 px-2.5 py-2">
                <Text class="text-[10px] text-muted-foreground">{t("inspector.codeIndex.files")}</Text>
                <Text testID="code-index-stat-files" class="mt-0.5 font-mono text-sm font-semibold">
                  {(status()?.totalFiles ?? 0).toLocaleString()}
                </Text>
              </View>
              <View class="min-w-0 flex-1 rounded-md border border-border/70 bg-muted/30 px-2.5 py-2">
                <Text class="text-[10px] text-muted-foreground">{t("inspector.codeIndex.symbols")}</Text>
                <Text testID="code-index-stat-symbols" class="mt-0.5 font-mono text-sm font-semibold">
                  {(status()?.totalSymbols ?? 0).toLocaleString()}
                </Text>
              </View>
            </View>
            <View class="flex-row gap-1.5">
              <View class="min-w-0 flex-1 rounded-md border border-border/70 bg-muted/30 px-2.5 py-2">
                <Text class="text-[10px] text-muted-foreground">{t("inspector.codeIndex.edges")}</Text>
                <Text class="mt-0.5 font-mono text-sm font-semibold">
                  {(status()?.totalEdges ?? 0).toLocaleString()}
                </Text>
              </View>
              <View class="min-w-0 flex-1 rounded-md border border-border/70 bg-muted/30 px-2.5 py-2">
                <Text class="text-[10px] text-muted-foreground">{t("inspector.codeIndex.lines")}</Text>
                <Text class="mt-0.5 font-mono text-sm font-semibold">
                  {(status()?.totalLines ?? 0).toLocaleString()}
                </Text>
              </View>
            </View>
          </View>

          {/* Build metadata strip */}
          <View class="gap-1 rounded-md border border-border/60 bg-background/60 px-2.5 py-2">
            <View class="flex-row items-center justify-between gap-2">
              <Text class="text-[11px] text-muted-foreground">{t("inspector.codeIndex.dbSize")}</Text>
              <Text class="font-mono text-[11px] text-foreground">{formatBytes(status()?.dbBytes ?? 0)}</Text>
            </View>
            <View class="flex-row items-center justify-between gap-2">
              <Text class="text-[11px] text-muted-foreground">{t("inspector.codeIndex.duration")}</Text>
              <Text class="font-mono text-[11px] text-foreground">{formatDuration(status()?.lastDurationMs ?? 0)}</Text>
            </View>
            <View class="flex-row items-center justify-between gap-2">
              <Text class="text-[11px] text-muted-foreground">{t("inspector.codeIndex.lastUpdated")}</Text>
              <Text class="font-mono text-[11px] text-foreground">{formatTimestamp(status()?.lastIndexedAt ?? 0)}</Text>
            </View>
          </View>

          {/* Language distribution */}
          {(status()?.languages.length ?? 0) > 0 && (
            <View class="gap-1.5">
              <Text class="text-[11px] font-medium text-muted-foreground">
                {t("inspector.codeIndex.languages")}
              </Text>
              <View class="gap-1.5 rounded-md border border-border/60 bg-background/60 p-2.5">
                <Each of={status()?.languages.slice(0, 8) ?? []} key={(lang) => lang.language}>
                  {(lang) => (
                    <View class="gap-1">
                      <View class="flex-row items-center justify-between gap-2">
                        <Text class="text-[11px] font-medium text-foreground">{lang().language}</Text>
                        <Text class="font-mono text-[10px] text-muted-foreground">
                          {lang().files} · {lang().symbols.toLocaleString()} {t("inspector.codeIndex.symbols")}
                        </Text>
                      </View>
                      <Progress
                        value={lang().files / topLangFiles() * 100}
                        accessibilityLabel={lang().language}
                        trackClass="h-1 w-full overflow-hidden rounded-full bg-muted"
                        indicatorClass="h-full rounded-full bg-primary/70"
                      />
                    </View>
                  )}
                </Each>
              </View>
            </View>
          )}
        </Scroll>
      )}
    </View>
  );
}
