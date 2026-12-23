import { cleanup, computed, effect, Scroll, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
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
  const status = signal<ProjectIndexStatusView | null>(null);
  const loading = signal(false);
  const actionBusy = signal(false);
  const error = signal("");

  const projectId = () => props.project?.id ?? "";

  let statusRequest = 0;
  let disposed = false;

  const refreshStatus = async (pid: string, checkStale: boolean) => {
    const req = ++statusRequest;
    if (!status() || status()?.projectId !== pid) loading.set(true);
    error.set("");
    try {
      const next = await projectIndexStatus(pid, checkStale);
      if (disposed || req !== statusRequest) return;
      status.set(next);
    } catch (reason) {
      if (!disposed && req === statusRequest) {
        error.set(reason instanceof Error ? reason.message : String(reason));
      }
    } finally {
      if (!disposed && req === statusRequest) loading.set(false);
    }
  };

  effect(() => {
    const pid = projectId();
    queueMicrotask(() => {
      if (disposed) return;
      if (!pid) {
        status.set(null);
        return;
      }
      void refreshStatus(pid, true);
    });
  });

  // Live refresh whenever backend workspace state changes (progress ticks, agent reindex, completion)
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  const unwatch = watch(() => {
    const pid = projectId();
    if (!pid || disposed) return;
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      if (!disposed) {
        const current = projectId();
        if (current) void refreshStatus(current, false);
      }
    }, 120);
  }, "workspace", false);

  cleanup(() => {
    disposed = true;
    statusRequest += 1;
    if (refreshTimer) clearTimeout(refreshTimer);
    unwatch();
  });

  const handleStart = async (full: boolean) => {
    const pid = projectId();
    if (!pid || actionBusy()) return;
    actionBusy.set(true);
    error.set("");
    try {
      const next = await startProjectIndex(pid, full);
      if (!disposed) status.set(next);
    } catch (reason) {
      if (!disposed) error.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (!disposed) actionBusy.set(false);
    }
  };

  const handleCancel = async () => {
    const pid = projectId();
    if (!pid || actionBusy()) return;
    actionBusy.set(true);
    error.set("");
    try {
      await cancelProjectIndex(pid);
      if (!disposed) void refreshStatus(pid, false);
    } catch (reason) {
      if (!disposed) error.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (!disposed) actionBusy.set(false);
    }
  };

  const handleClear = async () => {
    const pid = projectId();
    if (!pid || actionBusy()) return;
    actionBusy.set(true);
    error.set("");
    try {
      const next = await clearProjectIndex(pid);
      if (!disposed) status.set(next);
    } catch (reason) {
      if (!disposed) error.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (!disposed) actionBusy.set(false);
    }
  };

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

  if (!props.project) {
    return (
      <InspectorEmptyState
        testID="inspector-code-index-empty"
        icon="inspectorIndex"
        message={t("inspector.codeIndex.noProject")}
      />
    );
  }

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
              onPress={() => { void handleCancel(); }}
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
                  const pid = projectId();
                  if (pid) void refreshStatus(pid, true);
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
                  onPress={() => { void handleClear(); }}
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
          <View class="h-1 w-full overflow-hidden rounded-full bg-muted">
            <View class="h-full rounded-full bg-primary" style={{ width: `${progressRatio()}%` }} />
          </View>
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
            class="h-6 shrink-0 rounded border border-amber-500/30 bg-background/80 px-2 text-[10px] font-medium text-amber-700 hover:bg-background dark:text-amber-300"
            disabled={actionBusy()}
            onPress={() => { void handleStart(false); }}
          >
            <Text class="text-[10px]">{t("inspector.codeIndex.updateNow")}</Text>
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
                {status()!.languages.slice(0, 8).map((lang) => {
                  const pct = Math.max(4, Math.min(100, Math.round((lang.files / topLangFiles()) * 100)));
                  return (
                    <View class="gap-1">
                      <View class="flex-row items-center justify-between gap-2">
                        <Text class="text-[11px] font-medium text-foreground">{lang.language}</Text>
                        <Text class="font-mono text-[10px] text-muted-foreground">
                          {lang.files} · {lang.symbols.toLocaleString()} {t("inspector.codeIndex.symbols")}
                        </Text>
                      </View>
                      <View class="h-1 w-full overflow-hidden rounded-full bg-muted">
                        <View class="h-full rounded-full bg-primary/70" style={{ width: `${pct}%` }} />
                      </View>
                    </View>
                  );
                })}
              </View>
            </View>
          )}
        </Scroll>
      )}
    </View>
  );
}
