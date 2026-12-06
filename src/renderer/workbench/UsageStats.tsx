import {
  ArrowDownToLine,
  ArrowUpFromLine,
  BrainCircuit,
  ChartColumn,
  Database,
  LoaderCircle,
  MoreHorizontal,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/renderer/components/ui/button";
import {
  BACKEND_LABELS,
  type BackendId,
  type UsageStatsInput,
  type UsageStatsReport,
  type WorkbenchApi,
} from "@/shared/workbench";
import { AgentIcon } from "./AgentIcon";
import { Modal } from "./Modal";
import type { UIStrings } from "./strings";
import {
  type DonutSlice,
  HeatGraph,
  HeatLegend,
  ModelUsageDonut,
  TokenTrendChart,
  UsageDonut,
} from "./usage-charts";
import {
  formatDayLabel,
  formatDuration,
  formatFullDate,
  formatGeneratedAt,
  formatMonthLabel,
  formatPercent,
  formatTokens,
  type HeatMode,
  heatCells,
  modelLabel,
  modelLegendRows,
  OTHER_MODELS_KEY,
  rangeDates,
  seriesColorAt,
  trendSeries,
} from "./usage-series";

type TrendRange = "7" | "30";
/**
 * default = usage from conversations this app launched, across its projects;
 * native = every CLI's files on disk, including sessions run outside the app.
 */
type Scope = "default" | "native";
/** Four trend lines; the fifth palette slot is reserved for the "other" legend row. */
const TREND_SERIES_LIMIT = 4;
/** Agent/project/model rankings show at most this many rows. */
const RANK_LIMIT = 10;
const card =
  "rounded-xl border border-border/60 bg-foreground/[0.02] p-4 dark:bg-foreground/[0.03]";

interface AgentRow {
  key: string;
  label: string;
  tokens: number;
  share: number;
  sessions: number;
  models: number;
  colorIndex: number;
  backend?: BackendId;
}

interface ProjectRow {
  key: string;
  label: string;
  tokens: number;
  share: number;
  sessions: number;
  colorIndex: number;
}

/** Keep `limit - 1` rows and return the rest for the aggregated "other" row. */
function splitRanking<T>(items: readonly T[], limit: number): { head: T[]; tail: T[] } {
  if (items.length <= limit) return { head: [...items], tail: [] };
  return { head: items.slice(0, limit - 1), tail: items.slice(limit - 1) };
}

function sumBy<T>(items: readonly T[], pick: (item: T) => number): number {
  return items.reduce((sum, item) => sum + pick(item), 0);
}

/**
 * Usage statistics modal.
 *
 * The host returns one complete report per scope; the 7/30-day range and the
 * heatmap mode are local slices. Both reports load as soon as the modal opens,
 * so switching tabs is instant; the native scan is incremental and cached in
 * the host after its first run.
 */
export function UsageStatsDialog({
  api,
  text,
  language,
  onClose,
}: {
  api: WorkbenchApi;
  text: UIStrings;
  language: string;
  onClose(): void;
}) {
  const [scope, setScope] = useState<Scope>("default");
  const [reports, setReports] = useState<Partial<Record<Scope, UsageStatsReport>>>({});
  const [errors, setErrors] = useState<Partial<Record<Scope, string>>>({});
  const [attempt, setAttempt] = useState(0);
  const [heatMode, setHeatMode] = useState<HeatMode>("daily");
  const [range, setRange] = useState<TrendRange>("7");

  const report = reports[scope] ?? null;
  const error = errors[scope] ?? "";
  const scopeOptions: { value: Scope; label: string }[] = [
    { value: "default", label: text.usageScopeDefault },
    { value: "native", label: text.usageScopeAll },
  ];

  // biome-ignore lint/correctness/useExhaustiveDependencies: The retry button bumps attempt to reload both reports.
  useEffect(() => {
    let active = true;
    setErrors({});
    const inputs: Record<Scope, UsageStatsInput> = {
      // The default scope covers only conversations this app launched.
      default: { source: "app" },
      native: { source: "native" },
    };
    for (const key of ["default", "native"] as const) {
      api.usageStats(inputs[key]).then(
        (next) => {
          if (active) setReports((current) => ({ ...current, [key]: next }));
        },
        (reason: unknown) => {
          if (!active) return;
          const message = reason instanceof Error ? reason.message : String(reason);
          setErrors((current) => ({ ...current, [key]: message }));
        },
      );
    }
    return () => {
      active = false;
    };
  }, [api, attempt]);

  return (
    <Modal
      title={text.usageStats}
      closeLabel={text.close}
      className="wb-usage-modal"
      onClose={onClose}
      actions={
        <Segments<Scope>
          label={text.usageScopeLabel}
          value={scope}
          onChange={setScope}
          options={scopeOptions}
        />
      }
    >
      <div className="wb-usage-body" data-slot="usage-stats">
        {error ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-5 py-10">
            <p className="text-[13px] text-muted-foreground">{error}</p>
            <Button
              variant="unstyled"
              size="unstyled"
              type="button"
              className="wb-button"
              onClick={() => setAttempt((value) => value + 1)}
            >
              {text.retry}
            </Button>
          </div>
        ) : report === null ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-5 py-10 text-muted-foreground">
            <span className="flex items-center gap-2">
              <LoaderCircle size={16} className="wb-spinning" />
              <span className="text-[13px]">
                {scope === "native" ? text.usageScanning : text.usageLoading}
              </span>
            </span>
            {scope === "native" && (
              <p className="text-center text-[11px]">{text.usageScanningHint}</p>
            )}
          </div>
        ) : report.empty ? (
          <div className="wb-usage-empty">
            <ChartColumn size={28} aria-hidden="true" />
            <h2>{text.usageEmptyTitle}</h2>
            <p>{scope === "native" ? text.usageEmptyNative : text.usageEmptyDescription}</p>
          </div>
        ) : (
          <UsagePanel
            report={report}
            text={text}
            language={language}
            heatMode={heatMode}
            onHeatMode={setHeatMode}
            range={range}
            onRange={setRange}
          />
        )}
      </div>
    </Modal>
  );
}

function UsagePanel({
  report,
  text,
  language,
  heatMode,
  onHeatMode,
  range,
  onRange,
}: {
  report: UsageStatsReport;
  text: UIStrings;
  language: string;
  heatMode: HeatMode;
  onHeatMode(mode: HeatMode): void;
  range: TrendRange;
  onRange(range: TrendRange): void;
}) {
  const todayTokens = report.days.find((day) => day.date === report.today)?.tokens ?? 0;
  const cells = useMemo(
    () => heatCells(report.days, heatMode, report.today),
    [report.days, report.today, heatMode],
  );
  const trendDates = useMemo(() => rangeDates(report.today, Number(range)), [report.today, range]);
  const trendLegend = useMemo(
    () => modelLegendRows(report.models, TREND_SERIES_LIMIT),
    [report.models],
  );
  // Ten rows total: nine models plus an "other" row when more exist.
  const modelLegend = useMemo(
    () =>
      modelLegendRows(
        report.models,
        report.models.length > RANK_LIMIT ? RANK_LIMIT - 1 : RANK_LIMIT,
      ),
    [report.models],
  );
  const trend = useMemo(
    () =>
      trendSeries(
        report.days,
        trendDates,
        trendLegend.filter((row) => row.key !== OTHER_MODELS_KEY).map((row) => row.key),
      ),
    [report.days, trendDates, trendLegend],
  );
  const modelByKey = useMemo(
    () => new Map(report.models.map((model) => [model.key, model])),
    [report.models],
  );
  const labelOf = (key: string): string => {
    if (key === OTHER_MODELS_KEY) return text.usageOtherModels;
    const model = modelByKey.get(key);
    if (!model) return modelLabel(key);
    return `${BACKEND_LABELS[model.backend]} · ${model.model || text.usageDefaultModel}`;
  };
  const slices: DonutSlice[] = modelLegend.map((row) => ({
    key: row.key,
    label: labelOf(row.key),
    tokens: row.tokens,
    share: row.share,
    colorIndex: row.colorIndex,
  }));
  // The top rows stay individual; everything past the cap is rolled into one
  // "other" row so the ranking always shows the full share, like models do.
  const agentRank = splitRanking(report.agents, RANK_LIMIT);
  const projectRank = splitRanking(report.projects, RANK_LIMIT);
  const agentRows: AgentRow[] = [
    ...agentRank.head.map((agent, index) => ({
      key: agent.backend,
      label: BACKEND_LABELS[agent.backend],
      tokens: agent.tokens,
      share: agent.share,
      sessions: agent.sessions,
      models: agent.models,
      colorIndex: index,
      backend: agent.backend,
    })),
    ...(agentRank.tail.length === 0
      ? []
      : [
          {
            key: "other",
            label: text.usageOtherAgents,
            tokens: sumBy(agentRank.tail, (agent) => agent.tokens),
            share: sumBy(agentRank.tail, (agent) => agent.share),
            sessions: sumBy(agentRank.tail, (agent) => agent.sessions),
            models: sumBy(agentRank.tail, (agent) => agent.models),
            colorIndex: agentRank.head.length,
          },
        ]),
  ];
  const projectRows: ProjectRow[] = [
    ...projectRank.head.map((project, index) => ({
      key: project.projectId,
      label: project.name || text.usageDeletedProject,
      tokens: project.tokens,
      share: project.share,
      sessions: project.sessions,
      colorIndex: index,
    })),
    ...(projectRank.tail.length === 0
      ? []
      : [
          {
            key: "other",
            label: text.usageOtherProjects,
            tokens: sumBy(projectRank.tail, (project) => project.tokens),
            share: sumBy(projectRank.tail, (project) => project.share),
            sessions: sumBy(projectRank.tail, (project) => project.sessions),
            colorIndex: projectRank.head.length,
          },
        ]),
  ];
  const agentSlices: DonutSlice[] = agentRows.map((row) => ({
    key: row.key,
    label: row.label,
    tokens: row.tokens,
    share: row.share,
    colorIndex: row.colorIndex,
  }));
  const projectSlices: DonutSlice[] = projectRows.map((row) => ({
    key: row.key,
    label: row.label,
    tokens: row.tokens,
    share: row.share,
    colorIndex: row.colorIndex,
  }));
  const hasTrend = trend.some((entry) => entry.points.some((value) => value > 0));
  const peakProject = projectRows[0]?.tokens ?? 0;
  const peakAgent = agentRows[0]?.tokens ?? 0;
  const longest = report.longestSession;
  const { inputTokens, outputTokens, cachedInputTokens, reasoningTokens } = report.totals;
  const totalTokens = report.totals.totalTokens;
  // Four disjoint parts: the two input halves plus reasoning split out of the
  // output, so the shares add up to the whole and no token is counted twice.
  const composition = [
    {
      key: "cached",
      label: text.usageCompositionCached,
      tokens: cachedInputTokens,
      className: "bg-chart-1/40",
      icon: Database,
    },
    {
      key: "input",
      label: text.usageCompositionInput,
      tokens: Math.max(0, inputTokens - cachedInputTokens),
      className: "bg-chart-1",
      icon: ArrowDownToLine,
    },
    {
      key: "reasoning",
      label: text.usageCompositionReasoning,
      tokens: reasoningTokens,
      className: "bg-chart-3",
      icon: BrainCircuit,
    },
    {
      key: "output",
      label: text.usageCompositionOutput,
      tokens: Math.max(0, outputTokens - reasoningTokens),
      className: "bg-chart-2",
      icon: ArrowUpFromLine,
    },
  ].map((part) => ({ ...part, share: totalTokens > 0 ? part.tokens / totalTokens : 0 }));

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-4 pb-5">
      <div
        data-slot="usage-summary"
        className={`${card} grid grid-cols-3 gap-y-4 sm:grid-cols-6 sm:gap-y-0`}
      >
        <StatCell
          value={formatTokens(report.totals.totalTokens, language)}
          label={text.usageTotalTokens}
        />
        <StatCell value={formatTokens(todayTokens, language)} label={text.usageToday} />
        <StatCell value={formatTokens(report.peak.tokens, language)} label={text.usagePeak} />
        <StatCell
          value={text.usageDays.replace("{count}", String(report.activeDays))}
          label={text.usageActiveDays}
        />
        <StatCell
          value={text.usageDays.replace("{count}", String(report.streak.current))}
          label={text.usageCurrentStreak}
        />
        <StatCell
          value={text.usageDays.replace("{count}", String(report.streak.longest))}
          label={text.usageLongestStreak}
        />
      </div>

      <section data-slot="usage-composition" className="mt-4">
        <h3 className="text-[15px] font-semibold">{text.usageTokenComposition}</h3>
        <div className="mt-2.5 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {composition.map((part) => (
            <div
              key={part.key}
              data-slot="composition-part"
              data-part={part.key}
              className={`${card} flex min-w-0 flex-col gap-2 p-3`}
              title={`${part.label} · ${formatTokens(part.tokens, language)}`}
            >
              <span className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-[11px]">
                <part.icon size={13} className="shrink-0" aria-hidden="true" />
                <span className="truncate">{part.label}</span>
              </span>
              <span className="text-[16px] leading-5 font-medium tabular-nums">
                {formatTokens(part.tokens, language)}
              </span>
              <span className="flex items-center gap-2">
                <span className="bg-foreground/[0.06] h-1.5 min-w-0 flex-1 overflow-hidden rounded-full">
                  <span
                    className={`block h-full rounded-full ${part.className}`}
                    style={{ width: `${part.share * 100}%` }}
                  />
                </span>
                <span className="text-muted-foreground shrink-0 text-[11px] tabular-nums">
                  {formatPercent(part.share, language)}
                </span>
              </span>
            </div>
          ))}
        </div>
      </section>

      <section data-slot="usage-activity" className={`${card} mt-4`}>
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-[15px] font-semibold">{text.usageTokenActivity}</h3>
          <Segments<HeatMode>
            label={text.usageTokenActivity}
            value={heatMode}
            onChange={onHeatMode}
            options={[
              { value: "daily", label: text.usageModeDaily },
              { value: "weekly", label: text.usageModeWeekly },
              { value: "cumulative", label: text.usageModeCumulative },
            ]}
          />
        </div>

        <div className="mt-3.5">
          <HeatGraph
            cells={cells}
            today={report.today}
            summary={text.usageHeatSummary
              .replace("{tokens}", formatTokens(report.totals.totalTokens, language))
              .replace("{days}", String(report.activeDays))}
            renderTooltip={(date, value) =>
              text.usageHeatCell
                .replace("{tokens}", formatTokens(value, language))
                .replace("{date}", formatFullDate(date, language))
            }
            renderMonth={(date) => formatMonthLabel(date, language)}
          />
        </div>

        <div className="mt-2 flex justify-end">
          <HeatLegend less={text.usageHeatLess} more={text.usageHeatMore} />
        </div>
      </section>

      {agentRows.length > 0 && (
        <section data-slot="usage-agents" className={`${card} mt-4`}>
          <h3 className="text-[15px] font-semibold">{text.usageAgents}</h3>
          <div className="mt-3 flex flex-wrap items-center gap-6">
            <UsageDonut
              slices={agentSlices}
              totalLabel={formatTokens(report.totals.totalTokens, language)}
              totalCaption={text.usageTokensUnit}
              summary={text.usageAgentsSummary}
              colorOf={seriesColorAt}
            />
            <div className="flex min-w-0 flex-1 flex-col gap-3">
              {agentRows.map((agent) => (
                <div key={agent.key} className="flex items-center gap-3">
                  <span
                    aria-hidden="true"
                    className={`size-2 shrink-0 rounded-full ${seriesColorAt(agent.colorIndex).dot}`}
                  />
                  {agent.backend ? (
                    <AgentIcon backend={agent.backend} size={16} />
                  ) : (
                    <MoreHorizontal
                      size={16}
                      aria-hidden="true"
                      className="text-muted-foreground shrink-0"
                    />
                  )}
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <div className="flex items-baseline gap-3 text-[13px]">
                      <span className="min-w-0 flex-1 truncate">{agent.label}</span>
                      <span className="text-muted-foreground shrink-0 text-[11px] tabular-nums">
                        {text.usageAgentMeta
                          .replace("{sessions}", String(agent.sessions))
                          .replace("{models}", String(agent.models))}
                      </span>
                      <span className="shrink-0 tabular-nums">
                        {formatTokens(agent.tokens, language)}
                      </span>
                      <span className="text-muted-foreground w-12 shrink-0 text-right text-[11px] tabular-nums">
                        {formatPercent(agent.share, language)}
                      </span>
                    </div>
                    <div className="bg-foreground/[0.06] h-1.5 overflow-hidden rounded-full">
                      <div
                        className={`${seriesColorAt(agent.colorIndex).dot} h-full rounded-full`}
                        style={{
                          width: `${peakAgent > 0 ? Math.max(2, (agent.tokens / peakAgent) * 100) : 0}%`,
                        }}
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {projectRows.length > 0 && (
        <section data-slot="usage-projects" className={`${card} mt-4`}>
          <h3 className="text-[15px] font-semibold">{text.usageProjects}</h3>
          <div className="mt-3 flex flex-wrap items-center gap-6">
            <UsageDonut
              slices={projectSlices}
              totalLabel={formatTokens(report.totals.totalTokens, language)}
              totalCaption={text.usageTokensUnit}
              summary={text.usageProjectsSummary}
              colorOf={seriesColorAt}
            />
            <div className="flex min-w-0 flex-1 flex-col gap-3">
              {projectRows.map((project) => (
                <div key={project.key} className="flex items-center gap-3">
                  <span
                    aria-hidden="true"
                    className={`size-2 shrink-0 rounded-full ${seriesColorAt(project.colorIndex).dot}`}
                  />
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <div className="flex items-baseline gap-3 text-[13px]">
                      <span className="min-w-0 flex-1 truncate" title={project.label}>
                        {project.label}
                      </span>
                      <span className="text-muted-foreground shrink-0 text-[11px] tabular-nums">
                        {text.usageProjectSessions.replace("{count}", String(project.sessions))}
                      </span>
                      <span className="shrink-0 tabular-nums">
                        {formatTokens(project.tokens, language)}
                      </span>
                      <span className="text-muted-foreground w-12 shrink-0 text-right text-[11px] tabular-nums">
                        {formatPercent(project.share, language)}
                      </span>
                    </div>
                    <div className="bg-foreground/[0.06] h-1.5 overflow-hidden rounded-full">
                      <div
                        className={`${seriesColorAt(project.colorIndex).dot} h-full rounded-full`}
                        style={{
                          width: `${peakProject > 0 ? Math.max(2, (project.tokens / peakProject) * 100) : 0}%`,
                        }}
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      <section data-slot="usage-models" className={`${card} mt-4`}>
        <h3 className="text-[15px] font-semibold">{text.usageModelUsage}</h3>
        <div className="mt-3">
          <ModelUsageDonut
            slices={slices}
            totalLabel={formatTokens(report.totals.totalTokens, language)}
            totalCaption={text.usageTokensUnit}
            renderTokens={(tokens) => `${formatTokens(tokens, language)} ${text.usageTokensUnit}`}
            renderShare={(share) => formatPercent(share, language)}
            summary={text.usageDonutSummary}
            colorOf={seriesColorAt}
          />
        </div>
      </section>

      <section data-slot="usage-trend" className={`${card} mt-4`}>
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-[15px] font-semibold">{text.usageDailyTrend}</h3>
          <Segments<TrendRange>
            label={text.usageDailyTrend}
            value={range}
            onChange={onRange}
            options={[
              { value: "7", label: text.usageRange7 },
              { value: "30", label: text.usageRange30 },
            ]}
          />
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5">
          {trendLegend.map((row) => (
            <span key={row.key} className="flex items-center gap-1.5 text-xs">
              <span
                aria-hidden="true"
                className={`size-2 rounded-full ${seriesColorAt(row.colorIndex).dot}`}
              />
              <span className="text-ink-2 max-w-40 truncate" title={labelOf(row.key)}>
                {labelOf(row.key)}
              </span>
            </span>
          ))}
        </div>

        <div className="mt-2">
          {hasTrend ? (
            <TokenTrendChart
              dates={trendDates}
              series={trend.map((entry) => ({
                key: entry.key,
                label: labelOf(entry.key),
                points: entry.points,
                colorIndex: entry.colorIndex,
              }))}
              renderValue={(value) => formatTokens(value, language)}
              renderDate={(date) => formatDayLabel(date, language)}
              emptyLabel={text.usageEmptyTrend}
            />
          ) : (
            <p className="text-muted-foreground py-10 text-center text-[13px]">
              {text.usageEmptyTrend}
            </p>
          )}
        </div>
      </section>

      <p
        data-slot="usage-scope"
        className="text-muted-foreground mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]"
      >
        <span>{text.usageScopeSessions.replace("{count}", String(report.sessions.total))}</span>
        {report.sessions.subagent.sessions > 0 && (
          <span>
            {text.usageScopeSubagents
              .replace("{count}", String(report.sessions.subagent.sessions))
              .replace("{tokens}", formatTokens(report.sessions.subagent.tokens, language))}
          </span>
        )}
        <span>{text.usageScopeActiveDays.replace("{count}", String(report.activeDays))}</span>
        {longest.sessionId !== null && longest.ms > 0 && (
          <span>
            {text.usageLongestSession.replace("{duration}", formatDuration(longest.ms, language))}
          </span>
        )}
        <span className="ms-auto">
          {text.usageScopeCache.replace(
            "{tokens}",
            formatTokens(report.totals.cachedInputTokens, language),
          )}
        </span>
        <span>
          {text.usageScopeGenerated.replace(
            "{time}",
            formatGeneratedAt(report.generatedAt, language),
          )}
        </span>
      </p>
    </div>
  );
}

function StatCell({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex flex-col items-center px-2 text-center sm:border-border/50 sm:not-first:border-s">
      <span className="text-[17px] leading-6 font-medium tabular-nums">{value}</span>
      <span className="text-muted-foreground mt-1 text-[11px]">{label}</span>
    </div>
  );
}

function Segments<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange(value: T): void;
  options: readonly { value: T; label: string }[];
}) {
  return (
    <fieldset className="wb-usage-segments" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className={`wb-usage-segment${value === option.value ? " is-selected" : ""}`}
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </fieldset>
  );
}
