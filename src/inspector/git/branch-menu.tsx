import { cleanup, linkedSignal, resource, Scroll, signal, Text, View } from "nsh";
import { Button, Input, Popover } from "nsh/base";
import { FOCUS, ICON_BUTTON } from "../../design/controls";
import { Icon } from "../../design/icons";
import {
  gitBranches, gitCheckout, gitCreateBranch, gitSync,
  type GitBranchItem, type GitOverview, type GitSyncAction,
} from "../../workbench";
import { Hint } from "../../design/hint";
import { createPopupMotion, spinnerClass } from "../../design/motion";
import { gitSource } from "../../git-source";
import { locale, t } from "../../i18n";

interface GitBranchMenuProps {
  projectId: string;
  branch: string;
  upstream: string;
  ahead: number;
  behind: number;
  disabled: boolean;
  onError(message: string): void;
}

function formatDate(timestamp: number) {
  if (!timestamp) return "";
  try {
    return new Intl.DateTimeFormat(locale(), { month: "short", day: "numeric" }).format(timestamp);
  } catch {
    return "";
  }
}

export function GitBranchMenu(props: GitBranchMenuProps) {
  const open = signal(false);
  const popupMotion = createPopupMotion(open);
  const revision = linkedSignal(() => { props.projectId; return 0; });
  const busy = linkedSignal(() => { props.projectId; return false; });
  const branches = resource(() => open() && props.projectId ? { projectId: props.projectId, revision: revision() } : undefined,
    async ({ projectId }) => ({ projectId, value: await gitBranches(projectId) }));
  const data = () => branches()?.projectId === props.projectId ? branches()?.value ?? null : null;
  const loading = () => branches.loading() && !data();
  const query = signal("");
  const actionError = signal("");
  const error = () => {
    const reason = branches.error();
    return actionError() || (reason instanceof Error ? reason.message : String(reason ?? ""));
  };
  const expanded = signal({ local: true, remote: false, tags: false });
  let disposed = false;
  let actionRequest = 0;
  cleanup(() => { disposed = true; });

  const load = () => {
    if (!props.projectId) return;
    actionError.set("");
    revision.update((value) => value + 1);
  };

  const toggleOpen = (next: boolean) => {
    open.set(next);
    if (next) query.set("");
  };

  const runAction = async (action: () => Promise<GitOverview>, closeAfter = true) => {
    const id = props.projectId;
    if (busy() || !id) return;
    const token = ++actionRequest;
    busy.set(true);
    actionError.set("");
    try {
      await gitSource.write(id, action);
      if (disposed || token !== actionRequest || props.projectId !== id) return;
      props.onError("");
      if (closeAfter) open.set(false);
      else load();
    } catch (reason) {
      if (disposed || token !== actionRequest || props.projectId !== id) return;
      const msg = reason instanceof Error ? reason.message : String(reason);
      actionError.set(msg);
      props.onError(msg);
    } finally {
      if (token === actionRequest) busy.set(false);
    }
  };

  const filterItems = (items: GitBranchItem[]) => {
    const q = query().trim().toLowerCase();
    return q ? items.filter((item) => item.name.toLowerCase().includes(q)) : items;
  };
  const trimmedQuery = () => query().trim();
  const canCreate = () => {
    const name = trimmedQuery();
    if (!name || /\s/.test(name) || name.startsWith("-")) return false;
    return !(data()?.local.some((item) => item.name === name) ?? false);
  };
  const toggleSection = (key: "local" | "remote" | "tags") => {
    expanded.update((current) => ({ ...current, [key]: !current[key] }));
  };
  const syncLabel = () => {
    const parts: string[] = [];
    if (props.ahead > 0) parts.push(`↑${props.ahead}`);
    if (props.behind > 0) parts.push(`↓${props.behind}`);
    return parts.join(" ");
  };

  const renderSection = (key: "local" | "remote" | "tags", title: string, items: GitBranchItem[]) => {
    const filtered = filterItems(items);
    const isExpanded = () => expanded()[key] || !!trimmedQuery();
    return (
      <View class="gap-0.5">
        <Button
          class="h-7 flex-row items-center gap-1.5 rounded-md px-2 text-left text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
          accessibilityLabel={title}
          onPress={() => toggleSection(key)}
        >
          <Icon name={isExpanded() ? "chevronDown" : "chevronRight"} size={12} />
          <Text class="flex-1 text-[11px] font-medium">{title}</Text>
          <Text class="text-[10px] text-muted-foreground">{filtered.length}</Text>
        </Button>
        {isExpanded() && (
          filtered.length > 0 ? filtered.map((item) => (
            <Button
              testID={`git-branch-${key}-${item.name}`}
              class={`min-h-7 flex-row items-center gap-2 rounded-md px-2.5 py-1 text-left text-xs hover:bg-accent focus-visible:bg-accent disabled:opacity-40 ${item.current ? "bg-muted font-medium text-foreground" : "text-foreground"}`}
              disabled={busy() || item.current}
              tooltip={<Hint text={item.name} />}
              onPress={() => { void runAction(() => gitCheckout(props.projectId, item.name, item.kind)); }}
            >
              <Icon name={item.current ? "check" : key === "tags" ? "tag" : "git"} size={13} class={item.current ? "text-primary" : "text-muted-foreground"} />
              <Text class="min-w-0 flex-1 truncate text-xs">{item.name}</Text>
              <Text class="shrink-0 text-[10px] text-muted-foreground">{item.current && item.upstream ? item.upstream : formatDate(item.updatedAt)}</Text>
            </Button>
          )) : <Text class="px-3 py-1 text-[11px] text-muted-foreground">{t("inspector.branch.noMatches")}</Text>
        )}
      </View>
    );
  };

  return (
    <Popover
      open={open()}
      onOpenChange={({ open: next }) => toggleOpen(next)}
      placement="bottom"
      align="start"
      offset={6}
      margin={10}
      popupClass={`w-[272px] max-h-[380px] overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-xl ${popupMotion.popupClass()}`}
      popupStartingClass={popupMotion.popupStartingClass()}
      popupEndingClass={popupMotion.popupEndingClass()}
      trigger={
        <Button
          testID="git-branch-trigger"
          class={`h-7 max-w-[190px] flex-row items-center gap-1.5 rounded-md px-2 text-xs text-foreground hover:bg-accent focus-visible:bg-accent disabled:opacity-40 ${FOCUS}`}
          disabled={props.disabled || !props.projectId}
          accessibilityLabel={t("inspector.branch.switch", { branch: props.branch || "HEAD" })}
          tooltip={<Hint text={props.upstream ? `${props.branch} → ${props.upstream}` : props.branch} />}
        >
          <Icon name="git" size={14} class="shrink-0 text-muted-foreground" />
          <Text class="min-w-0 flex-1 truncate text-xs font-medium">{props.branch || "HEAD"}</Text>
          {!!syncLabel() && <Text class="shrink-0 text-[10px] text-muted-foreground">{syncLabel()}</Text>}
          <Icon name="chevronDown" size={12} class="shrink-0 text-muted-foreground" />
        </Button>
      }
    >
      <View class="min-h-0 flex-1 flex-col">
        <View class="flex-row items-center gap-1.5 border-b border-border bg-composer px-2.5 py-2">
          <Icon name="search" size={13} class="text-muted-foreground" />
          <Input
            testID="git-branch-search"
            autoCorrect={false}
            class="min-w-0 flex-1 text-xs"
            placeholder={t("inspector.branch.searchPlaceholder")}
            value={query()}
            onChange={({ value }) => query.set(value)}
            disabled={busy()}
          />
          <Button
            testID="git-sync-fetch"
            class={ICON_BUTTON}
            accessibilityLabel={t("inspector.branch.fetch")}
            tooltip={<Hint text={t("inspector.branch.fetch")} />}
            disabled={busy()}
            onPress={() => { void runAction(() => gitSync(props.projectId, "fetch" as GitSyncAction), false); }}
          >
            <Icon name="refresh" size={13} class={busy() ? spinnerClass() : ""} />
          </Button>
          <Button
            testID="git-sync-pull"
            class={ICON_BUTTON}
            accessibilityLabel={t("inspector.branch.pull")}
            tooltip={<Hint text={t("inspector.branch.pull")} />}
            disabled={busy()}
            onPress={() => { void runAction(() => gitSync(props.projectId, "pull" as GitSyncAction), false); }}
          >
            <Icon name="pull" size={13} />
          </Button>
          <Button
            testID="git-sync-push"
            class={ICON_BUTTON}
            accessibilityLabel={t("inspector.branch.push")}
            tooltip={<Hint text={t("inspector.branch.push")} />}
            disabled={busy()}
            onPress={() => { void runAction(() => gitSync(props.projectId, "push" as GitSyncAction), false); }}
          >
            <Icon name="push" size={13} />
          </Button>
        </View>
        {!!error() && <Text class="px-3 py-1.5 text-[11px] text-destructive">{error()}</Text>}
        {canCreate() && (
          <Button
            testID="git-branch-create"
            class="mx-2 mt-1.5 min-h-7 flex-row items-center gap-1.5 rounded-md bg-muted/60 px-2.5 text-left text-xs text-foreground hover:bg-accent"
            disabled={busy()}
            onPress={() => { void runAction(() => gitCreateBranch(props.projectId, trimmedQuery())); }}
          >
            <Icon name="plus" size={13} />
            <Text class="min-w-0 flex-1 truncate text-xs">{t("inspector.branch.create", { name: trimmedQuery() })}</Text>
          </Button>
        )}
        <Scroll class="min-h-0 max-h-[270px]" contentClass="gap-1 p-1.5">
          {loading() ? (
            <View class="flex-row items-center gap-2 px-2 py-3">
              <Icon name="loader" size={13} class={`${spinnerClass()} text-muted-foreground`} />
              <Text class="text-xs text-muted-foreground">{t("inspector.branch.reading")}</Text>
            </View>
          ) : data() && (
            <>
              {renderSection("local", t("inspector.branch.local"), data()!.local)}
              {data()!.remote.length > 0 && renderSection("remote", t("inspector.branch.remote"), data()!.remote)}
              {data()!.tags.length > 0 && renderSection("tags", t("inspector.branch.tags"), data()!.tags)}
            </>
          )}
        </Scroll>
      </View>
    </Popover>
  );
}
