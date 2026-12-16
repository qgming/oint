import { List, signal, Text, View } from "nsh";
import { Button, DiffView } from "nsh/base";
import { IconButton, ROW } from "../../design/controls";
import { Icon } from "../../design/icons";
import type { ChangeStats, Project } from "../../workbench";
import { createGitView } from "./controller";

function Counts(props: { value?: ChangeStats | null }) {
  return <View class="shrink-0 flex-row gap-1.5 text-[11px]">
    {props.value?.binary ? <Text class="text-muted-foreground">二进制</Text> : props.value && <>
      <Text class="text-emerald-600 dark:text-emerald-400">+{props.value.added}</Text>
      <Text class="text-destructive">−{props.value.removed}</Text>
    </>}
  </View>;
}

export function GitSurface(props: { project?: Project | null; grouped: boolean }) {
  const view = createGitView(() => props.project?.id ?? "", () => props.grouped);
  const { selected, busy, summary, error, patch, rows } = view;
  const split = signal(false);
  const caption = () => selected()?.file.path ?? summary()?.branch ?? props.project?.name ?? "Git";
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
      {selected() ? <IconButton testID="git-back" icon="chevronLeft" label="返回更改列表" onPress={view.back} /> : <Icon name="git" size={15} />}
      <Text class="min-w-0 flex-1 line-clamp-1 text-xs" accessibilityLabel={caption()}>{caption()}</Text>
      {selected() && <>
        <Counts value={selected()?.stats} />
        <IconButton testID="git-layout" icon="panelRight" selected={split()} label={split() ? "统一视图" : "并排视图"} onPress={() => split.set(!split())} />
      </>}
      <IconButton testID="git-refresh" label="刷新更改" icon="refresh" disabled={!props.project || busy()} onPress={view.refresh} />
    </View>
    {!!notice() && <Text testID="git-notice" accessibilityLiveRegion="polite" class={"px-3 py-3 text-xs " + (error() ? "text-destructive" : "text-muted-foreground")}>{notice()}</Text>}
    {selected() ? !notice() && <DiffView testID="git-patch" class="min-h-0 flex-1" patch={patch()} language={selected()!.file.path} layout={split() ? "split" : "unified"} fontSize={12} lineHeight={19} softWrap />
      : <List testID="git-files" class="min-h-0 flex-1" contentClass="px-2 pb-4" each={rows()} keyExtractor={(item) => item.mode + ":" + item.file.path}>
        {(item) => <View class="min-w-0">
          {!!item().group && <Text class="px-1.5 pb-1 pt-3 text-xs font-medium text-muted-foreground">{item().group}</Text>}
          <View class="min-w-0 flex-row items-center">
            {props.grouped && !item().file.conflicted && <IconButton testID={"git-toggle-" + item().mode + "-" + item().file.path}
              icon={item().mode === "staged" ? "check" : "plus"} selected={item().mode === "staged"} disabled={busy()}
              label={(item().mode === "staged" ? "取消暂存 " : "暂存 ") + item().file.path} onPress={() => view.stage(item())} />}
            <Button testID={"git-file-" + item().mode + "-" + item().file.path} class={ROW + " min-w-0 flex-1"} disabled={busy()}
              tooltip={item().file.oldPath ? item().file.oldPath + " → " + item().file.path : item().file.path} onPress={() => view.preview(item())}>
              <Text class="w-4 text-xs font-medium text-muted-foreground">{item().code}</Text>
              <Text class="min-w-0 flex-1 line-clamp-1 text-xs">{item().file.path}</Text>
              <Counts value={item().stats} />
            </Button>
          </View>
        </View>}
      </List>}
    {!selected() && summary()?.truncated && <Text class="px-3 pb-2 text-xs text-muted-foreground">仅显示前 500 个文件。</Text>}
  </View>;
}
