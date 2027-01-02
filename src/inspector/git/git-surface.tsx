import { computed, effect, inputModality, linkedSignal, List, signal, Text, View, type ListRef, type ScrollEvent, type ViewRef } from "nsh";
import { Button, Checkbox, DiffView, Input, type DiffStats, type DiffViewRef } from "nsh/base";
import { IconButton, OUTLINE_BUTTON, PRIMARY_BUTTON, ROW } from "../../design/controls";
import { Icon } from "../../design/icons";
import type { ChangeStats, Project } from "../../workbench";
import { GitBranchMenu } from "./branch-menu";
import { createGitView } from "./controller";
import { Hint } from "../../design/hint";
import { t } from "../../i18n";
import { InspectorEmptyState } from "../empty-state";
import { spinnerClass } from "../../design/motion";

function isMissingGitRepoError(error: string): boolean {
  const trimmed = error.trim();
  if (!trimmed) return false;
  return trimmed.includes("无法打开 Git 仓库") || /not a git repository/i.test(trimmed);
}

function Counts(props: { value?: ChangeStats | null }) {
  return <View class="shrink-0 flex-row gap-1.5 text-[11px]">
    {props.value?.binary ? <Text class="text-muted-foreground">{t("inspector.git.binary")}</Text> : props.value && <>
      <Text class="text-emerald-600 dark:text-emerald-400">+{props.value.added}</Text>
      <Text class="text-destructive">−{props.value.removed}</Text>
    </>}
  </View>;
}

function splitPath(path: string) {
  const slash = path.lastIndexOf("/");
  return slash < 0
    ? { name: path, dir: "" }
    : { name: path.slice(slash + 1), dir: path.slice(0, slash + 1) };
}

function statusTone(code: string) {
  if (code === "A" || code === "U") return "text-emerald-600 dark:text-emerald-400";
  if (code === "D" || code === "!") return "text-destructive";
  if (code === "R") return "text-sky-600 dark:text-sky-400";
  return "text-amber-600 dark:text-amber-400";
}

export function GitSurface(props: { project?: Project | null; readOnly?: boolean }) {
  const grouped = signal(true);
  const laidOut = signal(false);
  const view = createGitView(() => props.project?.id ?? "", grouped, laidOut);
  const { selected, busy, initializing, summary, error, patch, rows, commitMessage, amend } = view;
  const split = signal(false);
  type ListPosition = { index: number; offset: number };
  type ListRestore = { key: string; position?: ListPosition; capture?: Promise<ListPosition | null>; generation: number };
  const listPositions = new Map<string, ListPosition>();
  const pendingPositions = new Map<string, Promise<ListPosition | null>>();
  const latestPositionRead = new Map<string, number>();
  const currentListKey = () => `${props.project?.id ?? ""}:${grouped() ? "grouped" : "flat"}`;
  let listRef: ListRef | undefined;
  let selectedListKey = "";
  let selectedRowKey = "";
  let focusListOnReturn = false;
  let pendingFocusRowKey = "";
  let restoreOnMount: ListRestore | undefined;
  let positionProjectId = props.project?.id ?? "";
  let positionGeneration = 0;
  effect(() => {
    const projectId = props.project?.id ?? "";
    if (projectId === positionProjectId) return;
    positionProjectId = projectId;
    positionGeneration += 1;
    listPositions.clear();
    pendingPositions.clear();
    latestPositionRead.clear();
    selectedListKey = "";
    selectedRowKey = "";
    focusListOnReturn = false;
    pendingFocusRowKey = "";
    restoreOnMount = undefined;
    listRef = undefined;
  });
  const attachList = (ref: ListRef) => {
    listRef = ref;
    const restore = restoreOnMount;
    if (!restore || restore.key !== currentListKey()) return;
    restoreOnMount = undefined;
    void Promise.resolve(restore.position ?? restore.capture).then((position) => {
      if (!position || restore.generation !== positionGeneration || listRef !== ref || selected() || restore.key !== currentListKey()) return;
      ref.scrollToIndex({ index: position.index, viewOffset: -position.offset, animated: false });
    });
  };
  const previewRow = (row: ReturnType<typeof rows>[number]) => {
    const key = currentListKey();
    selectedListKey = key;
    selectedRowKey = `${row.mode}:${row.file.path}`;
    focusListOnReturn = inputModality() === "keyboard";
    const list = listRef;
    const generation = positionGeneration;
    if (list) {
      const readId = (latestPositionRead.get(key) ?? 0) + 1;
      latestPositionRead.set(key, readId);
      const capture = list.measureScrollPosition().then((position) => {
        if (!position || generation !== positionGeneration || latestPositionRead.get(key) !== readId || key !== currentListKey()) return null;
        listPositions.set(key, position);
        return position;
      }).catch(() => null);
      pendingPositions.set(key, capture);
    }
    void view.preview(row);
  };
  const backToList = () => {
    const key = selectedListKey;
    const position = key ? listPositions.get(key) : undefined;
    const capture = key ? pendingPositions.get(key) : undefined;
    restoreOnMount = position || capture ? { key, position, capture, generation: positionGeneration } : undefined;
    pendingFocusRowKey = focusListOnReturn ? selectedRowKey : "";
    view.back();
  };
  const captureListPosition = (_event: ScrollEvent) => {
    const list = listRef;
    if (!list || selected()) return;
    const key = currentListKey();
    const projectId = props.project?.id ?? "";
    const readId = (latestPositionRead.get(key) ?? 0) + 1;
    latestPositionRead.set(key, readId);
    void list.measureScrollPosition().then((position) => {
      if (position && latestPositionRead.get(key) === readId && positionProjectId === projectId && key === currentListKey() && !selected()) listPositions.set(key, position);
    }).catch(() => {});
  };
  const diffStats = linkedSignal<DiffStats | null>(() => {
    selected();
    patch();
    return null;
  });
  let diffView: DiffViewRef | undefined;
  const hunkCount = () => diffStats()?.hunks ?? 0;
  const caption = () => selected()?.file.path ?? summary()?.branch ?? props.project?.name ?? "Git";
  const stagedCount = computed(() => (summary()?.files ?? []).filter((file) => !file.conflicted && ![" ", "?"].includes(file.index)).length);
  const hasChangesGroup = computed(() => rows().some((row) => row.groupKind === "changes"));
  const totals = computed(() => {
    const files = [...(summary()?.files ?? []), ...(summary()?.committed ?? [])];
    let added = 0;
    let removed = 0;
    for (const file of files) {
      const stats = file.combined ?? file.changes ?? file.staged;
      if (stats && !stats.binary) {
        added += stats.added;
        removed += stats.removed;
      }
    }
    return { added, removed };
  });
  const missingRepo = computed(() => !selected() && !!props.project && isMissingGitRepoError(error()));
  const canCommit = () => !!props.project && !busy() && commitMessage().trim().length > 0 && (stagedCount() > 0 || amend());
  const notice = () => {
    if (!props.project) return t("inspector.git.selectProject");
    if (missingRepo()) return t("inspector.git.notARepo");
    if (error()) return error();
    if (busy()) return t("inspector.git.reading");
    if (selected()?.file.conflicted) return t("inspector.git.conflicts");
    if (selected()?.stats?.binary) return t("inspector.git.binaryDiff");
    if (selected() && !patch().includes("@@ ")) return t("inspector.git.noTextDiff");
    if (!selected() && !rows().length) return t("inspector.git.noChanges");
    return "";
  };

  const emptyCentered = () => !selected() && !busy() && (missingRepo() || (!error() && (!props.project || !rows().length)));

  return <View testID="git-surface" class="min-h-0 min-w-0 flex-1"
    onLayout={({ bounds }) => laidOut.set(bounds.size.width > 0 && bounds.size.height > 0)}>
    <View class="min-h-10 min-w-0 flex-row items-center gap-1.5 border-b border-border px-2">
      {selected() ? (
        <>
          <IconButton testID="git-back" icon="arrowLeft" label={t("inspector.git.back")} onPress={backToList} />
          <Text class="min-w-0 flex-1 line-clamp-1 text-xs font-medium" accessibilityLabel={caption()} tooltip={<Hint text={caption()} />}>{caption()}</Text>
          <Counts value={selected()?.stats} />
          {!notice() && <>
            {hunkCount() > 0 && <Text testID="git-hunk-count" class="shrink-0 text-[11px] text-muted-foreground">{t("inspector.git.hunkCount", { count: hunkCount() })}</Text>}
            <IconButton testID="git-prev-hunk" icon="arrowUp" label={t("inspector.git.previousHunk")} disabled={busy() || (diffStats() !== null && hunkCount() === 0)} onPress={() => { void diffView?.previousHunk(); }} />
            <IconButton testID="git-next-hunk" icon="arrowDown" label={t("inspector.git.nextHunk")} disabled={busy() || (diffStats() !== null && hunkCount() === 0)} onPress={() => { void diffView?.nextHunk(); }} />
          </>}
          <IconButton testID="git-layout" icon="panelRight" selected={split()} label={split() ? t("inspector.git.unified") : t("inspector.git.split")} onPress={() => split.set(!split())} />
        </>
      ) : props.project && summary() ? (
        <>
          {props.readOnly ? <Text testID="git-read-only-branch" class="min-w-0 truncate text-xs font-medium">{summary()!.branch}</Text> : <GitBranchMenu
            projectId={props.project.id}
            branch={summary()!.branch}
            upstream={summary()!.upstream}
            ahead={summary()!.ahead}
            behind={summary()!.behind}
            disabled={busy()}
            onError={view.setError}
          />}
          <View class="min-w-0 flex-1" />
          {(totals().added > 0 || totals().removed > 0) && (
            <View testID="git-totals" class="shrink-0 flex-row items-center gap-1.5 text-[11px]">
              <Text class="tabular-nums text-emerald-600 dark:text-emerald-400">+{totals().added}</Text>
              <Text class="tabular-nums text-destructive">−{totals().removed}</Text>
            </View>
          )}
          <IconButton
            testID="git-view-mode"
            icon={grouped() ? "inspectorDiff" : "layers"}
            selected={!grouped()}
            label={grouped() ? t("inspector.git.flatView") : t("inspector.git.groupedView")}
            onPress={() => grouped.set(!grouped())}
          />
        </>
      ) : (
        <>
          <Icon name="git" size={15} class="text-muted-foreground" />
          <Text class="min-w-0 flex-1 line-clamp-1 text-xs font-medium" accessibilityLabel={caption()}>{caption()}</Text>
        </>
      )}
      <IconButton testID="git-refresh" label={t("inspector.git.refresh")} icon="refresh" disabled={!props.project || busy()} onPress={view.refresh} />
    </View>

    {!!notice() && !emptyCentered() && <Text testID="git-notice" accessibilityLiveRegion="polite" class={"px-3 py-3 text-xs " + (error() ? "text-destructive" : "text-muted-foreground")}>{notice()}</Text>}
    {selected() ? !notice() && <DiffView
      testID="git-patch"
      ref={(ref) => { diffView = ref; }}
      class="min-h-0 flex-1"
      patch={patch()}
      language={selected()!.file.path}
      layout={split() ? "split" : "unified"}
      fontSize={12}
      lineHeight={19}
      softWrap
      onStatsChange={({ stats }) => diffStats.set(stats)}
    />
      : emptyCentered() ? (
        <InspectorEmptyState
          icon={grouped() ? "git" : "inspectorDiff"}
          message={notice()}
          messageTestID="git-notice"
          liveRegion="polite"
        >
          {!props.readOnly && missingRepo() && (
            <Button
              testID="git-init-repo"
              class={`${OUTLINE_BUTTON} min-h-7 px-3`}
              disabled={initializing()}
              onPress={() => { void view.initRepository(); }}
            >
              <Icon name={initializing() ? "loader" : "git"} size={13} class={initializing() ? spinnerClass() : ""} />
              <Text class="text-xs">{initializing() ? t("inspector.git.initializingRepo") : t("inspector.git.initRepo")}</Text>
            </Button>
          )}
        </InspectorEmptyState>
      )
      : <List ref={attachList} onScroll={captureListPosition} scrollEventThrottle={80} testID="git-files" class="min-h-0 flex-1" contentClass="px-2 pb-4" each={rows()} keyExtractor={(item) => item.mode + ":" + item.file.path}>
        {(item) => {
          const rowKey = () => `${item().mode}:${item().file.path}`;
          const focusRow = (ref: ViewRef) => {
            if (pendingFocusRowKey !== rowKey()) return;
            pendingFocusRowKey = "";
            queueMicrotask(() => ref.focus());
          };
          const parts = () => splitPath(item().file.path);
          const showUnstageAll = () => !props.readOnly && grouped() && item().groupKind === "staged";
          const showStageAll = () => !props.readOnly && grouped() && (item().groupKind === "changes" || (item().groupKind === "untracked" && !hasChangesGroup()));
          return <View class="min-w-0">
            {!!item().group && (
              <View class="flex-row items-center justify-between px-1.5 pb-1 pt-3">
                <Text class="text-[11px] font-medium text-muted-foreground">{item().group}</Text>
                {showUnstageAll() && (
                  <Button
                    testID="git-unstage-all"
                    class="h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
                    accessibilityLabel={t("inspector.git.unstageAll")}
                    tooltip={<Hint text={t("inspector.git.unstageAll")} />}
                    disabled={busy()}
                    onPress={() => view.stageAll(false)}
                  >
                    <Icon name="minus" size={12} />
                  </Button>
                )}
                {showStageAll() && (
                  <Button
                    testID="git-stage-changes"
                    class="h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
                    accessibilityLabel={t("inspector.git.stageAll")}
                    tooltip={<Hint text={t("inspector.git.stageAll")} />}
                    disabled={busy()}
                    onPress={() => view.stageAll(true)}
                  >
                    <Icon name="plus" size={12} />
                  </Button>
                )}
              </View>
            )}
            <View class="min-w-0 flex-row items-center">
              {!props.readOnly && grouped() && item().mode !== "committed" && !item().file.conflicted && <Button testID={"git-toggle-" + item().mode + "-" + item().file.path}
                class="h-8 w-8 shrink-0 items-center justify-center rounded-md hover:bg-accent" accessibilityLabel={item().mode === "staged" ? t("inspector.git.unstage", { path: item().file.path }) : t("inspector.git.stage", { path: item().file.path })}
                disabled={busy()} onPress={() => view.stage(item())}>
                <View class={`h-4 w-4 items-center justify-center rounded border ${item().mode === "staged" ? "border-primary-fill bg-primary-fill text-primary-foreground" : "border-input bg-background text-muted-foreground"}`}>
                  {item().mode === "staged" ? <Icon name="check" size={11} /> : <Icon name="plus" size={10} />}
                </View>
              </Button>}
              <Button ref={focusRow} testID={"git-file-" + item().mode + "-" + item().file.path} class={ROW + " min-w-0 flex-1 gap-1.5"}
                tooltip={<Hint text={item().file.oldPath ? `${item().file.oldPath} → ${item().file.path}` : item().file.path} />}
                onPress={() => previewRow(item())}>
                <View class="min-w-0 flex-1 flex-row items-baseline gap-1.5">
                  <Text class="shrink-0 text-xs font-medium text-foreground">{parts().name}</Text>
                  {!!parts().dir && <Text class="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">{parts().dir}</Text>}
                </View>
                <Counts value={item().stats} />
                <Text class={`w-3.5 shrink-0 text-right font-mono text-[11px] font-medium ${statusTone(item().code)}`}>{item().code}</Text>
              </Button>
            </View>
          </View>;
        }}
      </List>}
    {!props.readOnly && grouped() && !selected() && props.project && summary() && (
      <View class="shrink-0 gap-2 border-t border-border bg-background px-2.5 py-2.5">
        <Input
          testID="git-commit-message"
          multiline
          autoCorrect={false}
          class="min-h-14 max-h-28 rounded-lg border border-input bg-composer px-2.5 py-2 text-xs leading-4"
          placeholder={t("inspector.git.commitPlaceholder")}
          accessibilityLabel={t("inspector.git.commitMessage")}
          value={commitMessage()}
          onChange={({ value }) => commitMessage.set(value)}
          disabled={busy()}
        />
        <View class="flex-row items-center justify-between gap-2">
          <Checkbox
            testID="git-commit-amend"
            checked={amend()}
            disabled={busy()}
            class="flex-row items-center gap-1.5"
            indicatorClass="h-4 w-4 items-center justify-center rounded border border-input bg-background checked:border-primary-fill checked:bg-primary-fill"
            indicator={amend() ? <Icon name="check" size={11} class="text-primary-foreground" /> : undefined}
            accessibilityLabel={t("inspector.git.amendAccessibility")}
            onChange={({ checked }) => amend.set(checked)}
          >
            <Text class="text-[11px] text-muted-foreground">{t("inspector.git.amend")}</Text>
          </Checkbox>
          <Button
            testID="git-commit-submit"
            class={`${PRIMARY_BUTTON} min-h-7 px-2.5`}
            disabled={!canCommit()}
            onPress={view.commit}
          >
            {stagedCount() > 0 ? t("inspector.git.commitWithCount", { count: stagedCount() }) : t("inspector.git.commit")}
          </Button>
        </View>
      </View>
    )}
  </View>;
}
