import { computed, effect, linkedSignal, signal, Text, View } from "nsh";
import { Button, Popover } from "nsh/base";
import { FOCUS } from "../design/controls";
import { Hint } from "../design/hint";
import { Icon } from "../design/icons";
import { t } from "../i18n";
import { gitOverview, type GitOverview, type Project, type SessionPage } from "../workbench";

const STATUS_POLL_MS = 2_500;
const STATUS_BUTTON = "h-7 min-w-0 flex-row items-center gap-1 rounded-md px-1.5 text-muted-foreground hover:bg-hover hover:text-foreground " + FOCUS;

type Usage = Pick<SessionPage,
  "tokensPerSecond" | "tokensPerSecondEstimated" | "cacheRate" | "contextUsed" | "contextSize"
  | "contextEstimated" | "inputTokens" | "outputTokens" | "cachedReadTokens" | "cachedWriteTokens"
>;

function folderName(path: string): string {
  return path.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

function gitChangeCounts(git: GitOverview | null) {
  let added = 0;
  let removed = 0;
  for (const file of git?.files ?? []) {
    const stats = file.combined ?? file.staged ?? file.changes;
    added += stats?.added ?? 0;
    removed += stats?.removed ?? 0;
  }
  return { added, removed };
}

function formatted(value: number | null | undefined, suffix: string, prefix = ""): string {
  return value == null ? "—" : prefix + String(Math.round(value * 10) / 10) + suffix;
}

function outputSpeed(usage?: Usage | null): string {
  return formatted(usage?.tokensPerSecond, " tok/s", usage?.tokensPerSecondEstimated ? "≈" : "");
}

function tokenCount(value: number | null | undefined): string {
  return value == null ? "—" : String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function UsageRow(props: { label: string; value: string; testID?: string }) {
  return (
    <View class="min-w-0 flex-row items-center justify-between gap-3">
      <Text class="min-w-0 shrink text-xs text-muted-foreground">{props.label}</Text>
      <Text testID={props.testID} class="shrink-0 text-xs tabular-nums text-foreground">{props.value}</Text>
    </View>
  );
}

function UsageDetails(props: { usage?: Usage | null }) {
  const usage = () => props.usage;
  const hasTokenCounts = () => usage()?.inputTokens != null || usage()?.outputTokens != null
    || usage()?.cachedReadTokens != null || usage()?.cachedWriteTokens != null;
  const hasMissing = () => usage()?.tokensPerSecond == null || usage()?.cacheRate == null
    || usage()?.contextUsed == null || usage()?.contextSize == null;
  const speedLabel = () => usage()?.tokensPerSecond != null && usage()?.tokensPerSecondEstimated
    ? `${t("conversation.composer.metricsThroughput")} · ${t("conversation.composer.metricsThroughputEstimated")}`
    : t("conversation.composer.metricsThroughput");
  const contextLabel = () => usage()?.contextEstimated
    ? `${t("conversation.composer.metricsContext")} · ${t("conversation.composer.metricsContextEstimated")}`
    : t("conversation.composer.metricsContext");
  return (
    <View testID="composer-api-metrics-popover" class="gap-2.5 px-3.5 py-3" style={{ width: 280 }}>
      <Text class="text-sm font-medium text-foreground">{t("conversation.composer.metricsTitle")}</Text>
      <View class="gap-1.5">
        <UsageRow testID="composer-api-speed-detail" label={speedLabel()} value={outputSpeed(usage())} />
        <UsageRow label={t("conversation.composer.metricsCacheRate")} value={formatted(usage()?.cacheRate, "%")} />
        <UsageRow testID="composer-context-usage-detail" label={contextLabel()} value={tokenCount(usage()?.contextUsed) + " / " + tokenCount(usage()?.contextSize)} />
      </View>
      {hasTokenCounts() && (
        <View class="gap-1.5 border-t border-border pt-2.5">
          {usage()?.inputTokens != null && <UsageRow label={t("conversation.composer.metricsInput")} value={tokenCount(usage()?.inputTokens)} />}
          {usage()?.outputTokens != null && <UsageRow label={t("conversation.composer.metricsOutput")} value={tokenCount(usage()?.outputTokens)} />}
          {usage()?.cachedReadTokens != null && <UsageRow label={t("conversation.composer.metricsCachedRead")} value={tokenCount(usage()?.cachedReadTokens)} />}
          {usage()?.cachedWriteTokens != null && <UsageRow label={t("conversation.composer.metricsCachedWrite")} value={tokenCount(usage()?.cachedWriteTokens)} />}
        </View>
      )}
      {hasMissing() && <Text class="text-[11px] leading-4 text-muted-foreground">{t("conversation.composer.metricsUnavailable")}</Text>}
    </View>
  );
}

export function ComposerWorkspaceStatus(props: {
  sessionId: string;
  project?: Project;
  telemetry?: Usage | null;
  onOpenFiles(projectId: string): void;
  onOpenGit(projectId: string): void;
}) {
  const gitResult = signal<{ projectId: string; overview: GitOverview | null }>({ projectId: "", overview: null });
  const metricsOpen = linkedSignal(() => { props.sessionId; return false; });
  const metricsSnapshot = signal<Usage | null | undefined>(undefined);
  const displayedUsage = () => metricsOpen() ? metricsSnapshot() : props.telemetry;
  const projectId = computed(() => props.project?.id ?? "");
  const git = computed(() => gitResult().projectId === projectId() ? gitResult().overview : null);
  const changes = computed(() => gitChangeCounts(git()));
  const branch = () => git()?.detached ? "HEAD" : git()?.branch || "HEAD";
  const cache = () => formatted(props.telemetry?.cacheRate, "%");
  const context = () => {
    const used = props.telemetry?.contextUsed;
    const size = props.telemetry?.contextSize;
    return used != null && size != null && size > 0 ? formatted(used / size * 100, "%") : tokenCount(used);
  };

  effect(() => {
    const id = projectId();
    if (!id) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      let overview: GitOverview | null = null;
      try { overview = await gitOverview(id); } catch { /* The folder may not be a Git repository. */ }
      if (!active) return;
      gitResult.set({ projectId: id, overview });
      timer = setTimeout(() => { void refresh(); }, STATUS_POLL_MS);
    }
    void refresh();
    return () => { active = false; if (timer != null) clearTimeout(timer); };
  });

  return (
    <View testID="composer-workspace-status" class="mx-4 min-h-8 min-w-0 flex-row items-center justify-between gap-1 rounded-b-2xl bg-composer-status px-2.5">
      <View class="min-w-0 flex-1 flex-row items-center">
        <If when={props.project?.path}>
          <Button testID="composer-project-folder"
            class={STATUS_BUTTON + (git() ? " max-w-[46%]" : " max-w-full")}
            accessibilityLabel={t("conversation.composer.openFiles", { path: props.project!.path })}
            tooltip={<Hint text={props.project!.path} />}
            onPress={() => props.onOpenFiles(projectId())}>
            <Icon name="folder" size={13} />
            <Text class="min-w-0 shrink truncate text-xs">{folderName(props.project!.path)}</Text>
          </Button>
        </If>
        <If when={git()}>
          <Button testID="composer-git-status" class={STATUS_BUTTON}
            accessibilityLabel={t("conversation.composer.openGit", { branch: branch() })}
            tooltip={<Hint text={branch()} />}
            onPress={() => props.onOpenGit(projectId())}>
            <Icon name="gitBranch" size={13} />
            <Text testID="composer-git-branch" class="min-w-0 shrink truncate text-xs">{branch()}</Text>
            {(changes().added > 0 || changes().removed > 0) && (
              <View testID="composer-git-diff" class="shrink-0 flex-row items-center gap-1">
                <Text class="text-[11px] tabular-nums text-success">+{changes().added}</Text>
                <Text class="text-[11px] tabular-nums text-destructive">−{changes().removed}</Text>
              </View>
            )}
          </Button>
        </If>
      </View>
      <Popover
        open={metricsOpen()}
        onOpenChange={({ open, reason }) => {
          if (!open && reason === "focus") return;
          metricsSnapshot.set(open ? props.telemetry ?? null : undefined);
          metricsOpen.set(open);
        }}
        placement="top"
        align="end"
        offset={8}
        margin={12}
        popupClass="rounded-xl border border-border bg-popover text-popover-foreground shadow-lg"
        trigger={
          <Button testID="composer-api-metrics" class={STATUS_BUTTON + " shrink-0 gap-2"}
            accessibilityLabel={t("conversation.composer.metricsLabel")}
            tooltip={<Hint text={t("conversation.composer.metricsLabel")} />}>
            <View class="flex-row items-center gap-1">
              <Icon name="activity" size={13} />
              <Text testID="composer-api-speed" class="text-xs tabular-nums">{outputSpeed(props.telemetry)}</Text>
            </View>
            <View class="flex-row items-center gap-1">
              <Icon name="database" size={13} />
              <Text testID="composer-cache-rate" class="text-xs tabular-nums">{cache()}</Text>
            </View>
            <View class="flex-row items-center gap-1">
              <Icon name="layers" size={13} />
              <Text testID="composer-context-usage" class="text-xs tabular-nums">{context()}</Text>
            </View>
          </Button>
        }
      >
        <UsageDetails usage={displayedUsage()} />
      </Popover>
    </View>
  );
}
