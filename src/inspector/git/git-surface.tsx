import { List, signal, Text, View } from "nsh";
import { Button, Checkbox, DiffView, Input } from "nsh/base";
import { FOCUS, IconButton, PRIMARY_BUTTON, ROW } from "../../design/controls";
import { Icon } from "../../design/icons";
import type { ChangeStats, Project } from "../../workbench";
import { GitBranchMenu } from "./branch-menu";
import { createGitView } from "./controller";

function Counts(props: { value?: ChangeStats | null }) {
  return <View class="shrink-0 flex-row gap-1.5 text-[11px]">
    {props.value?.binary ? <Text class="text-muted-foreground">二进制</Text> : props.value && <>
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

export function GitSurface(props: { project?: Project | null; grouped: boolean }) {
  const view = createGitView(() => props.project?.id ?? "", () => props.grouped);
  const { selected, busy, summary, error, patch, rows, commitMessage, amend } = view;
  const split = signal(false);
  const caption = () => selected()?.file.path ?? summary()?.branch ?? props.project?.name ?? "Git";
  const stagedCount = () => (summary()?.files ?? []).filter((file) => !file.conflicted && ![" ", "?"].includes(file.index)).length;
  const unstagedCount = () => (summary()?.files ?? []).filter((file) => !file.conflicted && (![" ", "?"].includes(file.worktree) || file.index === "?")).length;
  const totals = () => {
    const files = summary()?.files ?? [];
    let added = 0;
    let removed = 0;
    for (const file of files) {
      const stats = props.grouped ? (file.combined ?? file.changes ?? file.staged) : file.combined;
      if (stats && !stats.binary) {
        added += stats.added;
        removed += stats.removed;
      }
    }
    return { added, removed };
  };
  const canCommit = () => !!props.project && !busy() && commitMessage().trim().length > 0 && (stagedCount() > 0 || amend());
  const notice = () => {
    if (!props.project) return "请先选择项目。";
    if (error()) return error();
    if (busy()) return "正在读取…";
    if (selected()?.file.conflicted) return "请先在项目中解决合并冲突。";
    if (selected()?.stats?.binary) return "二进制文件无法显示文本差异。";
    if (selected() && !patch().includes("@@ ")) return "没有可显示的文本差异。";
    if (!selected() && !summary()?.files.length) return "没有文件更改。";
    return "";
  };

  return <View testID="git-surface" class="min-h-0 min-w-0 flex-1">
    <View class="min-h-10 min-w-0 flex-row items-center gap-1.5 border-b border-border px-2">
      {selected() ? (
        <>
          <IconButton testID="git-back" icon="arrowLeft" label="返回更改列表" onPress={view.back} />
          <Text class="min-w-0 flex-1 line-clamp-1 text-xs font-medium" accessibilityLabel={caption()} tooltip={caption()}>{caption()}</Text>
          <Counts value={selected()?.stats} />
          <IconButton testID="git-layout" icon="panelRight" selected={split()} label={split() ? "统一视图" : "并排视图"} onPress={() => split.set(!split())} />
        </>
      ) : props.grouped && props.project && summary() ? (
        <>
          <GitBranchMenu
            projectId={props.project.id}
            branch={summary()!.branch}
            upstream={summary()!.upstream}
            ahead={summary()!.ahead}
            behind={summary()!.behind}
            disabled={busy()}
            onUpdated={view.applyOverview}
            onError={view.setError}
          />
          <View class="min-w-0 flex-1" />
          {unstagedCount() > 0 && (
            <Button
              testID="git-stage-all"
              class={`h-6 rounded px-1.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground ${FOCUS}`}
              tooltip="全部暂存"
              disabled={busy()}
              onPress={() => view.stageAll(true)}
            >
              全部暂存
            </Button>
          )}
          {stagedCount() > 0 && (
            <Button
              testID="git-unstage-all"
              class={`h-6 rounded px-1.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground ${FOCUS}`}
              tooltip="取消暂存"
              disabled={busy()}
              onPress={() => view.stageAll(false)}
            >
              取消暂存
            </Button>
          )}
        </>
      ) : (
        <>
          <Icon name={props.grouped ? "git" : "inspectorDiff"} size={15} class="text-muted-foreground" />
          <Text class="min-w-0 flex-1 line-clamp-1 text-xs font-medium" accessibilityLabel={caption()}>{caption()}</Text>
          {!props.grouped && (totals().added > 0 || totals().removed > 0) && (
            <View class="shrink-0 flex-row items-center gap-1.5 text-[11px]">
              <Text class="text-emerald-600 dark:text-emerald-400">+{totals().added}</Text>
              <Text class="text-destructive">−{totals().removed}</Text>
            </View>
          )}
        </>
      )}
      <IconButton testID="git-refresh" label="刷新更改" icon="refresh" disabled={!props.project || busy()} onPress={view.refresh} />
    </View>

    {props.grouped && !selected() && props.project && summary() && (
      <View class="shrink-0 gap-2 border-b border-border px-2.5 py-2.5">
        <Input
          testID="git-commit-message"
          multiline
          class="min-h-14 max-h-28 rounded-lg border border-input bg-card px-2.5 py-2 text-xs leading-4"
          placeholder="输入提交信息…"
          accessibilityLabel="提交信息"
          value={commitMessage()}
          onChange={({ value }) => commitMessage.set(value)}
          disabled={busy()}
        />
        <View class="flex-row items-center justify-between gap-2">
          <View class="flex-row items-center gap-1.5">
            <Checkbox
              testID="git-commit-amend"
              checked={amend()}
              disabled={busy()}
              class="flex-row items-center gap-1.5"
              indicatorClass="h-4 w-4 items-center justify-center rounded border border-input bg-background checked:border-primary checked:bg-primary"
              indicator={amend() ? <Icon name="check" size={11} class="text-primary-foreground" /> : undefined}
              accessibilityLabel="修补上次提交 (Amend)"
              onChange={({ checked }) => amend.set(checked)}
            >
              <Text class="text-[11px] text-muted-foreground">修补上次提交</Text>
            </Checkbox>
          </View>
          <Button
            testID="git-commit-submit"
            class={`${PRIMARY_BUTTON} min-h-7 px-2.5`}
            disabled={!canCommit()}
            onPress={view.commit}
          >
            {stagedCount() > 0 ? `提交 (${stagedCount()})` : "提交"}
          </Button>
        </View>
      </View>
    )}

    {!!notice() && <Text testID="git-notice" accessibilityLiveRegion="polite" class={"px-3 py-3 text-xs " + (error() ? "text-destructive" : "text-muted-foreground")}>{notice()}</Text>}
    {selected() ? !notice() && <DiffView testID="git-patch" class="min-h-0 flex-1" patch={patch()} language={selected()!.file.path} layout={split() ? "split" : "unified"} fontSize={12} lineHeight={19} softWrap />
      : <List testID="git-files" class="min-h-0 flex-1" contentClass="px-2 pb-4" each={rows()} keyExtractor={(item) => item.mode + ":" + item.file.path}>
        {(item) => {
          const parts = splitPath(item().file.path);
          return <View class="min-w-0">
            {!!item().group && <Text class="px-1.5 pb-1 pt-3 text-[11px] font-medium text-muted-foreground">{item().group}</Text>}
            <View class="min-w-0 flex-row items-center">
              {props.grouped && !item().file.conflicted && <IconButton testID={"git-toggle-" + item().mode + "-" + item().file.path}
                icon={item().mode === "staged" ? "check" : "plus"} label={(item().mode === "staged" ? "取消暂存：" : "暂存：") + item().file.path}
                disabled={busy()} onPress={() => view.stage(item())} />}
              <Button testID={"git-file-" + item().mode + "-" + item().file.path} class={ROW + " min-w-0 flex-1 gap-1.5"}
                tooltip={item().file.oldPath ? `${item().file.oldPath} → ${item().file.path}` : item().file.path}
                onPress={() => view.preview(item())}>
                <View class="min-w-0 flex-1 flex-row items-baseline gap-1.5">
                  <Text class="shrink-0 text-xs font-medium text-foreground">{parts.name}</Text>
                  {!!parts.dir && <Text class="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">{parts.dir}</Text>}
                </View>
                <Counts value={item().stats} />
                <Text class={`w-3.5 shrink-0 text-right font-mono text-[11px] font-medium ${statusTone(item().code)}`}>{item().code}</Text>
              </Button>
            </View>
          </View>;
        }}
      </List>}
  </View>;
}
