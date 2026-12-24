import { Scroll, Text, View } from "nsh";
import { Icon } from "../../../design/icons";
import { t } from "../../../i18n";
import { CopyButton } from "../code-block";
import { MarkdownView } from "../markdown-view";
import type { ToolCheckpoint, ToolClock, ToolCompactionMeta, ToolSleep, ToolStatus } from "../tool-presentation";

function formatShortDuration(seconds?: number): string {
  if (seconds === undefined || !Number.isFinite(seconds)) return "—";
  const rounded = seconds < 10 && seconds > 0 && !Number.isInteger(seconds) ? Math.round(seconds * 10) / 10 : Math.max(0, Math.round(seconds));
  if (rounded < 60) return t("timeline.duration.seconds", { count: rounded });
  const total = Math.floor(rounded);
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const secs = total % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(t("timeline.duration.days", { count: days }));
  if (hours > 0) parts.push(t("timeline.duration.hours", { count: hours }));
  if (minutes > 0 && days === 0) parts.push(t("timeline.duration.minutes", { count: minutes }));
  if (secs > 0 && days === 0 && hours === 0) parts.push(t("timeline.duration.seconds", { count: secs }));
  return parts.join("") || t("timeline.duration.seconds", { count: 0 });
}

function formatUtcDisplay(iso: string): string {
  if (!iso) return "";
  return iso.replace("T", " ").replace(/Z$/, " UTC");
}

function checkpointStatusStyle(status: string): { label: string; cls: string } {
  const normalized = status.trim().toLowerCase();
  if (normalized === "completed" || normalized === "done") {
    return { label: t("timeline.detail.checkpointStatusCompleted"), cls: "bg-[#157347]/12 text-[#157347] dark:bg-[#3fb950]/16 dark:text-[#3fb950]" };
  }
  if (normalized === "blocked" || normalized === "failed") {
    return { label: t("timeline.detail.checkpointStatusBlocked"), cls: "bg-destructive/12 text-destructive" };
  }
  if (normalized === "waiting" || normalized === "paused") {
    return { label: t("timeline.detail.checkpointStatusWaiting"), cls: "bg-[#b2802d]/15 text-[#b2802d] dark:text-[#d4ad67]" };
  }
  return { label: t("timeline.detail.checkpointStatusInProgress"), cls: "bg-primary/12 text-primary" };
}

function wokenLabel(source: string): string {
  const normalized = source.trim().toLowerCase();
  if (normalized === "user" || normalized === "message" || normalized === "user_message") return t("timeline.detail.sleepWokenByUser");
  if (normalized === "stopped" || normalized === "cancel" || normalized === "cancelled") return t("timeline.detail.sleepWokenByStopped");
  if (normalized === "timeout") return t("timeline.detail.sleepWokenByTimeout");
  return t("timeline.detail.sleepWokenByOther", { source });
}

export function ClockCard(props: { id: string; clock: ToolClock }) {
  const totalBudget = () => Math.max(1, props.clock.budgetSeconds ?? 24 * 60 * 60);
  const remaining = () => props.clock.budgetRemainingSeconds ?? totalBudget();
  const usedPercent = () => Math.min(100, Math.max(0, Math.round(((totalBudget() - remaining()) / totalBudget()) * 100)));
  const remainingRatio = () => remaining() / totalBudget();
  const badgeTone = () => remainingRatio() < 0.1
    ? "bg-destructive/12 text-destructive"
    : remainingRatio() < 0.25
      ? "bg-[#b2802d]/15 text-[#b2802d] dark:text-[#d4ad67]"
      : "bg-[#157347]/12 text-[#157347] dark:bg-[#3fb950]/16 dark:text-[#3fb950]";
  const cpStatus = () => props.clock.checkpoint ? checkpointStatusStyle(props.clock.checkpoint.status) : null;

  return (
    <View testID={`tool-clock-${props.id}`} class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30">
      <View class="min-w-0 flex-row items-center gap-2 border-b border-border/50 px-2.5 py-1.5">
        <Icon name="clock" size={14} class="text-primary" />
        <Text class="min-w-0 flex-1 truncate font-mono text-xs font-medium text-foreground">
          {formatUtcDisplay(props.clock.currentTimeUtc) || t("timeline.detail.clockTitle")}
        </Text>
        {props.clock.budgetRemainingSeconds !== undefined && (
          <Text class={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] leading-3.5 font-medium tabular-nums ${badgeTone()}`}>
            {t("timeline.detail.clockBudgetRemainingBadge", { duration: formatShortDuration(props.clock.budgetRemainingSeconds) })}
          </Text>
        )}
      </View>

      <View class="min-w-0 gap-2 px-2.5 py-2">
        {props.clock.budgetRemainingSeconds !== undefined && (
          <View class="h-1.5 w-full overflow-hidden rounded-full bg-muted/80">
            <View class="h-full rounded-full bg-primary/80" style={{ width: `${Math.max(usedPercent(), 2)}%` }} />
          </View>
        )}

        <View class="min-w-0 flex-row flex-wrap gap-1.5">
          <View class="min-w-[88px] flex-1 gap-0.5 rounded-md bg-muted/40 px-2 py-1.5">
            <Text class="text-[10px] text-muted-foreground">{t("timeline.detail.clockElapsed")}</Text>
            <Text class="text-xs font-medium tabular-nums text-foreground">{formatShortDuration(props.clock.sessionElapsedSeconds)}</Text>
          </View>
          <View class="min-w-[88px] flex-1 gap-0.5 rounded-md bg-muted/40 px-2 py-1.5">
            <Text class="text-[10px] text-muted-foreground">{t("timeline.detail.clockTurn")}</Text>
            <Text class="text-xs font-medium tabular-nums text-foreground">{formatShortDuration(props.clock.turnElapsedSeconds)}</Text>
          </View>
          <View class="min-w-[88px] flex-1 gap-0.5 rounded-md bg-muted/40 px-2 py-1.5">
            <Text class="text-[10px] text-muted-foreground">{t("timeline.detail.clockCompactions")}</Text>
            <Text class="text-xs font-medium tabular-nums text-foreground">{String(props.clock.compactionsObserved ?? 0)}</Text>
          </View>
        </View>

        {!!props.clock.budgetDeadlineUtc && (
          <Text class="font-mono text-[11px] text-muted-foreground">
            {t("timeline.detail.clockDeadline", { time: formatUtcDisplay(props.clock.budgetDeadlineUtc) })}
          </Text>
        )}

        {props.clock.checkpoint && (
          <View class="min-w-0 gap-1 rounded-md border border-border/60 bg-background/40 px-2 py-1.5">
            <View class="min-w-0 flex-row items-center gap-1.5">
              <Icon name="notebook" size={12} class="text-muted-foreground" />
              <Text class="font-mono text-[11px] font-medium text-muted-foreground">#{props.clock.checkpoint.revision}</Text>
              {cpStatus() && (
                <Text class={`rounded-full px-1.5 py-0.5 text-[10px] leading-3 font-medium ${cpStatus()!.cls}`}>{cpStatus()!.label}</Text>
              )}
              <View class="min-w-0 flex-1" />
              <Text class="text-[10px] tabular-nums text-muted-foreground">
                {props.clock.checkpoint.completedCount}/{props.clock.checkpoint.completedCount + props.clock.checkpoint.nextStepsCount}
              </Text>
            </View>
            {!!props.clock.checkpoint.goal && (
              <Text class="line-clamp-2 text-xs leading-4 text-foreground">{props.clock.checkpoint.goal}</Text>
            )}
          </View>
        )}
      </View>
    </View>
  );
}

export function SleepCard(props: { id: string; sleep: ToolSleep; errorText: string }) {
  const badge = () => {
    if (props.sleep.state === "error" || props.errorText) {
      return { label: t("timeline.detail.sleepFailed"), cls: "bg-destructive/12 text-destructive" };
    }
    if (props.sleep.state === "woken") {
      return { label: t("timeline.detail.sleepWoken"), cls: "bg-[#b2802d]/15 text-[#b2802d] dark:text-[#d4ad67]" };
    }
    if (props.sleep.state === "completed") {
      return { label: t("timeline.detail.sleepCompleted"), cls: "bg-[#157347]/12 text-[#157347] dark:bg-[#3fb950]/16 dark:text-[#3fb950]" };
    }
    return { label: t("timeline.detail.sleepWaiting"), cls: "bg-primary/12 text-primary" };
  };
  const progress = () => {
    if (props.sleep.state === "completed") return 100;
    const req = props.sleep.requestedSeconds;
    const elapsed = props.sleep.elapsedSeconds;
    if (req && req > 0 && elapsed !== undefined) return Math.min(100, Math.max(4, Math.round((elapsed / req) * 100)));
    return props.sleep.state === "running" ? 28 : 0;
  };

  return (
    <View testID={`tool-sleep-${props.id}`} class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30">
      <View class="min-w-0 flex-row items-center gap-2 border-b border-border/50 px-2.5 py-1.5">
        <Icon
          name={props.sleep.state === "running" ? "loader" : "clock3"}
          size={14}
          class={props.sleep.state === "running" ? "animate-spin text-primary motion-reduce:animate-none" : "text-primary"}
        />
        <Text class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
          {t("timeline.tool.sleep")}
          {props.sleep.requestedSeconds !== undefined ? ` · ${formatShortDuration(props.sleep.requestedSeconds)}` : ""}
        </Text>
        <Text class={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] leading-3.5 font-medium ${badge().cls}`}>{badge().label}</Text>
      </View>

      <View class="min-w-0 gap-2 px-2.5 py-2">
        {!!props.sleep.reason && (
          <View class="min-w-0 rounded-md bg-muted/40 px-2 py-1.5">
            <Text class="text-xs leading-5 text-foreground">{props.sleep.reason}</Text>
          </View>
        )}

        {progress() > 0 && (
          <View class="h-1.5 w-full overflow-hidden rounded-full bg-muted/80">
            <View
              class={`h-full rounded-full ${props.sleep.state === "woken" ? "bg-[#b2802d] dark:bg-[#d4ad67]" : props.sleep.state === "completed" ? "bg-[#157347] dark:bg-[#3fb950]" : "bg-primary/80"}`}
              style={{ width: `${progress()}%` }}
            />
          </View>
        )}

        <View class="min-w-0 flex-row flex-wrap gap-1.5">
          {props.sleep.requestedSeconds !== undefined && (
            <View class="min-w-[88px] flex-1 gap-0.5 rounded-md bg-muted/40 px-2 py-1.5">
              <Text class="text-[10px] text-muted-foreground">{t("timeline.detail.sleepRequested")}</Text>
              <Text class="text-xs font-medium tabular-nums text-foreground">{formatShortDuration(props.sleep.requestedSeconds)}</Text>
            </View>
          )}
          {props.sleep.elapsedSeconds !== undefined && (
            <View class="min-w-[88px] flex-1 gap-0.5 rounded-md bg-muted/40 px-2 py-1.5">
              <Text class="text-[10px] text-muted-foreground">{t("timeline.detail.sleepElapsed")}</Text>
              <Text class="text-xs font-medium tabular-nums text-foreground">{formatShortDuration(props.sleep.elapsedSeconds)}</Text>
            </View>
          )}
          {props.sleep.budgetRemainingSeconds !== undefined && (
            <View class="min-w-[88px] flex-1 gap-0.5 rounded-md bg-muted/40 px-2 py-1.5">
              <Text class="text-[10px] text-muted-foreground">{t("timeline.detail.clockBudgetLeft")}</Text>
              <Text class="text-xs font-medium tabular-nums text-foreground">{formatShortDuration(props.sleep.budgetRemainingSeconds)}</Text>
            </View>
          )}
        </View>

        {!!props.sleep.wokenBy && (
          <Text class="text-[11px] text-[#b2802d] dark:text-[#d4ad67]">{wokenLabel(props.sleep.wokenBy)}</Text>
        )}

        {!!props.errorText && (
          <View class="min-w-0 flex-row items-start gap-1.5 rounded-md bg-destructive/10 px-2 py-1.5">
            <Icon name="circleAlert" size={13} class="mt-0.5 text-destructive" />
            <Text role="alert" class="min-w-0 flex-1 text-xs leading-4 text-destructive">{props.errorText}</Text>
          </View>
        )}
      </View>
    </View>
  );
}

export function CheckpointCard(props: { id: string; checkpoint: ToolCheckpoint; errorText: string }) {
  const actionLabel = () => props.checkpoint.action === "save"
    ? t("timeline.detail.checkpointSave")
    : props.checkpoint.action === "clear"
      ? t("timeline.detail.checkpointClear")
      : t("timeline.detail.checkpointRead");
  const hasBody = () => Boolean(
    props.checkpoint.goal ||
    props.checkpoint.completed.length ||
    props.checkpoint.nextSteps.length ||
    props.checkpoint.notes,
  );
  const statusPill = () => props.checkpoint.status ? checkpointStatusStyle(props.checkpoint.status) : null;

  return (
    <View testID={`tool-checkpoint-${props.id}`} class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30">
      <View class="min-w-0 flex-row items-center gap-2 border-b border-border/50 px-2.5 py-1.5">
        <Icon name="notebook" size={14} class="text-primary" />
        <Text class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{actionLabel()}</Text>
        {props.checkpoint.revision !== undefined && (
          <Text class="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] leading-3.5 text-muted-foreground">
            #{props.checkpoint.revision}
          </Text>
        )}
        {statusPill() && props.checkpoint.action !== "clear" && hasBody() && (
          <Text class={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] leading-3.5 font-medium ${statusPill()!.cls}`}>{statusPill()!.label}</Text>
        )}
      </View>

      <View class="min-w-0 gap-2 px-2.5 py-2">
        {!!props.errorText ? (
          <View class="min-w-0 flex-row items-start gap-1.5 rounded-md bg-destructive/10 px-2 py-1.5">
            <Icon name="circleAlert" size={13} class="mt-0.5 text-destructive" />
            <Text role="alert" class="min-w-0 flex-1 text-xs leading-4 text-destructive">{props.errorText}</Text>
          </View>
        ) : props.checkpoint.action === "clear" ? (
          <Text class="text-xs text-muted-foreground">
            {props.checkpoint.cleared === false ? t("timeline.detail.checkpointNothingToClear") : t("timeline.detail.checkpointCleared")}
          </Text>
        ) : !hasBody() ? (
          <Text class="text-xs text-muted-foreground">{t("timeline.detail.checkpointEmpty")}</Text>
        ) : (
          <>
            {!!props.checkpoint.goal && (
              <View class="min-w-0 gap-0.5 rounded-md bg-muted/40 px-2.5 py-1.5">
                <Text class="text-[10px] font-medium text-muted-foreground">{t("timeline.detail.checkpointGoal")}</Text>
                <Text class="text-xs leading-5 font-medium text-foreground">{props.checkpoint.goal}</Text>
              </View>
            )}

            {props.checkpoint.completed.length > 0 && (
              <View class="min-w-0 gap-1">
                <Text class="text-[10px] font-medium text-muted-foreground">
                  {`${t("timeline.detail.checkpointCompleted")} · ${props.checkpoint.completed.length}`}
                </Text>
                <View class="min-w-0 gap-1">
                  {props.checkpoint.completed.map((item) => (
                    <View class="min-w-0 flex-row items-start gap-1.5">
                      <Icon name="completed" size={13} class="mt-0.5 text-[#157347] dark:text-[#3fb950]" />
                      <Text class="min-w-0 flex-1 text-xs leading-4 text-foreground">{item}</Text>
                    </View>
                  ))}
                </View>
              </View>
            )}

            {props.checkpoint.nextSteps.length > 0 && (
              <View class="min-w-0 gap-1">
                <Text class="text-[10px] font-medium text-muted-foreground">
                  {`${t("timeline.detail.checkpointNextSteps")} · ${props.checkpoint.nextSteps.length}`}
                </Text>
                <View class="min-w-0 gap-1">
                  {props.checkpoint.nextSteps.map((item) => (
                    <View class="min-w-0 flex-row items-start gap-1.5">
                      <Icon name="circleDot" size={13} class="mt-0.5 text-primary" />
                      <Text class="min-w-0 flex-1 text-xs leading-4 text-foreground">{item}</Text>
                    </View>
                  ))}
                </View>
              </View>
            )}

            {!!props.checkpoint.notes && (
              <View class="min-w-0 gap-0.5 border-l-2 border-border pl-2">
                <Text class="text-[10px] font-medium text-muted-foreground">{t("timeline.detail.checkpointNotes")}</Text>
                <Text class="text-xs leading-5 text-muted-foreground">{props.checkpoint.notes}</Text>
              </View>
            )}

            {!!props.checkpoint.updatedAtUtc && (
              <Text class="font-mono text-[10px] text-muted-foreground/80">{formatUtcDisplay(props.checkpoint.updatedAtUtc)}</Text>
            )}
          </>
        )}
      </View>
    </View>
  );
}

function formatCompactTokens(tokens?: number): string {
  if (tokens === undefined || !Number.isFinite(tokens) || tokens <= 0) return "";
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return String(tokens);
}

export function CompactionCard(props: {
  id: string;
  text: string;
  status?: ToolStatus;
  loading?: boolean;
  meta?: ToolCompactionMeta;
}) {
  const triggerLabel = () => {
    const trigger = props.meta?.trigger?.toLowerCase();
    if (!trigger) return "";
    if (trigger === "auto") return t("timeline.detail.compactionTriggerAuto");
    if (trigger === "manual") return t("timeline.detail.compactionTriggerManual");
    return props.meta!.trigger!;
  };
  const tokenBadge = () => {
    const before = formatCompactTokens(props.meta?.tokensBefore);
    const after = formatCompactTokens(props.meta?.tokensAfter);
    if (before && after) return `${before} → ${after}`;
    if (before) return before;
    if (after) return after;
    return "";
  };
  const trimmed = () => props.text.trim();
  const pending = () => Boolean(props.loading || props.status === "running" || props.status === "pending");

  return (
    <View testID={`tool-compaction-${props.id}`} class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30">
      <View class="min-w-0 flex-row items-center gap-2 border-b border-border/50 px-2.5 py-1.5">
        <Icon name="brain" size={14} class="text-muted-foreground" />
        <Text class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{t("timeline.detail.compactionSummary")}</Text>
        {!!triggerLabel() && (
          <Text class="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] leading-3.5 font-medium text-muted-foreground">
            {triggerLabel()}
          </Text>
        )}
        {!!tokenBadge() && (
          <Text class="shrink-0 rounded-full bg-muted/70 px-1.5 py-0.5 font-mono text-[10px] leading-3.5 tabular-nums text-muted-foreground">
            {tokenBadge()}
          </Text>
        )}
        {!!trimmed() && <CopyButton value={props.text} class="-my-1 -mr-1" />}
      </View>
      {trimmed() ? (
        <Scroll class="max-h-72" contentClass="px-2.5 py-2">
          <MarkdownView markdown={props.text} muted />
        </Scroll>
      ) : (
        <View class="min-w-0 flex-row items-center gap-2 px-2.5 py-2">
          {pending() && <Icon name="loader" size={13} class="shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />}
          <Text class={`min-w-0 flex-1 text-xs leading-5 ${props.status === "error" ? "text-destructive" : "text-muted-foreground"}`}>
            {pending()
              ? t("timeline.detail.compactionLoading")
              : props.status === "error"
                ? t("timeline.detail.compactionFailed")
                : t("timeline.detail.compactionNoSummary")}
          </Text>
        </View>
      )}
    </View>
  );
}
