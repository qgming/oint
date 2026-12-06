import { addDays, dayKeyToDate } from "@/shared/local-day";
import type { UsageDayPoint, UsageModelPoint } from "@/shared/workbench";

/**
 * Chart shaping and palette for the usage modal. Kept React-free so the
 * aggregation rules can be unit-tested without a DOM.
 */

export interface SeriesColor {
  /** SVG stroke for lines and donut segments. */
  stroke: string;
  /** SVG fill for hover dots. */
  fill: string;
  /** Legend swatch. */
  dot: string;
}

/** Data colors come from the `--wb-chart-*` palette, never the chrome grays. */
export const SERIES_COLORS: readonly SeriesColor[] = [
  { stroke: "stroke-chart-1", fill: "fill-chart-1", dot: "bg-chart-1" },
  { stroke: "stroke-chart-2", fill: "fill-chart-2", dot: "bg-chart-2" },
  { stroke: "stroke-chart-3", fill: "fill-chart-3", dot: "bg-chart-3" },
  { stroke: "stroke-chart-4", fill: "fill-chart-4", dot: "bg-chart-4" },
  { stroke: "stroke-chart-5", fill: "fill-chart-5", dot: "bg-chart-5" },
];

export function seriesColorAt(index: number): SeriesColor {
  const size = SERIES_COLORS.length;
  const slot = ((Math.trunc(index) % size) + size) % size;
  return SERIES_COLORS[slot] as SeriesColor;
}

/** Heatmap palette: index 0 is the empty slot, 1–4 climb with activity. */
export const HEAT_LEVEL_CLASSES: readonly string[] = [
  "bg-foreground/[0.05] dark:bg-foreground/[0.08]",
  "bg-chart-1/25",
  "bg-chart-1/45",
  "bg-chart-1/70",
  "bg-chart-1",
];

export const HEAT_LEVELS = 4;

export function heatLevel(value: number, max: number, levels = HEAT_LEVELS): number {
  if (value <= 0 || max <= 0) return 0;
  return Math.min(levels, Math.max(1, Math.ceil((value / max) * levels)));
}

export type HeatMode = "daily" | "weekly" | "cumulative";

export interface HeatCell {
  date: string;
  value: number;
}

/** Heatmap window: 53 weeks, matching `heat-graph.tsx`. */
export const HEAT_WINDOW_DAYS = 53 * 7;

export function mondayOf(date: string): string {
  const offset = (dayKeyToDate(date).getDay() + 6) % 7;
  return addDays(date, -offset);
}

/**
 * Spread daily usage over the heatmap under one of three readings:
 * the day itself, its natural week, or the running total through that day.
 */
export function heatCells(
  days: readonly UsageDayPoint[],
  mode: HeatMode,
  today: string,
): HeatCell[] {
  const sorted = [...days].sort((left, right) => (left.date < right.date ? -1 : 1));
  if (mode === "daily") return sorted.map((day) => ({ date: day.date, value: day.tokens }));

  const first = sorted[0];
  if (first === undefined) return [];
  const windowStart = addDays(today, -(HEAT_WINDOW_DAYS - 1));
  let cursor = first.date < windowStart ? windowStart : first.date;

  if (mode === "weekly") {
    const weekTotals = new Map<string, number>();
    for (const day of sorted) {
      const weekStart = mondayOf(day.date);
      weekTotals.set(weekStart, (weekTotals.get(weekStart) ?? 0) + day.tokens);
    }
    const cells: HeatCell[] = [];
    while (cursor <= today) {
      cells.push({ date: cursor, value: weekTotals.get(mondayOf(cursor)) ?? 0 });
      cursor = addDays(cursor, 1);
    }
    return cells;
  }

  const cells: HeatCell[] = [];
  let running = 0;
  let index = 0;
  while (cursor <= today) {
    while (index < sorted.length && (sorted[index]?.date ?? "") <= cursor) {
      running += sorted[index]?.tokens ?? 0;
      index += 1;
    }
    cells.push({ date: cursor, value: running });
    cursor = addDays(cursor, 1);
  }
  return cells;
}

/** Continuous dates ending today; the trend chart needs a slot for every day. */
export function rangeDates(today: string, count: number): string[] {
  const dates: string[] = [];
  for (let index = count - 1; index >= 0; index -= 1) dates.push(addDays(today, -index));
  return dates;
}

export interface TrendSeries {
  key: string;
  points: number[];
  colorIndex: number;
}

export function trendSeries(
  days: readonly UsageDayPoint[],
  dates: readonly string[],
  modelKeys: readonly string[],
): TrendSeries[] {
  const byDate = new Map(days.map((day) => [day.date, day]));
  return modelKeys.map((key, index) => ({
    key,
    colorIndex: index,
    points: dates.map((date) => byDate.get(date)?.models[key] ?? 0),
  }));
}

/** Fixed key for the overflow row; the label comes from the UI strings. */
export const OTHER_MODELS_KEY = "__other__";

export interface ModelLegendRow {
  key: string;
  tokens: number;
  share: number;
  members: string[];
  colorIndex: number;
}

export function modelLegendRows(
  models: readonly UsageModelPoint[],
  limit: number,
): ModelLegendRow[] {
  const sorted = [...models].sort((left, right) => right.tokens - left.tokens);
  const head = sorted.slice(0, limit);
  const tail = sorted.slice(limit);
  const rows: ModelLegendRow[] = head.map((model, index) => ({
    key: model.key,
    tokens: model.tokens,
    share: model.share,
    members: [model.key],
    colorIndex: index,
  }));
  if (tail.length > 0) {
    const tokens = tail.reduce((sum, model) => sum + model.tokens, 0);
    const share = tail.reduce((sum, model) => sum + model.share, 0);
    rows.push({
      key: OTHER_MODELS_KEY,
      tokens,
      share,
      members: tail.map((model) => model.key),
      colorIndex: head.length,
    });
  }
  return rows;
}

export function modelLabel(key: string): string {
  const at = key.indexOf("/");
  return at === -1 ? key : key.slice(at + 1) || key.slice(0, at);
}

/** Compact token counts follow the interface language (亿/万 vs B/M). */
export function formatTokens(value: number, language: string): string {
  if (!Number.isFinite(value)) return "0";
  const rounded = Math.round(value);
  if (Math.abs(rounded) < 1000) return String(rounded);
  return new Intl.NumberFormat(language, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(rounded);
}

export function formatPercent(share: number, language: string): string {
  const exact = Number.isFinite(share) ? Math.min(100, Math.max(0, share * 100)) : 0;
  if (exact > 0 && exact < 0.05) {
    return `<${new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(0.1)}%`;
  }
  const needsDecimal = (exact > 0 && exact < 10) || (exact > 99 && exact < 100);
  return `${new Intl.NumberFormat(language, {
    minimumFractionDigits: 0,
    maximumFractionDigits: needsDecimal ? 1 : 0,
  }).format(exact)}%`;
}

/** Days → hours → minutes → seconds, depending on the magnitude. */
export function formatDuration(ms: number, language: string): string {
  const chinese = language !== "en-US";
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  if (totalSeconds < 60) return chinese ? `${totalSeconds} 秒` : `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) return chinese ? `${totalMinutes} 分钟` : `${totalMinutes}m`;
  const totalHours = Math.floor(totalMinutes / 60);
  if (totalHours < 24)
    return chinese
      ? `${totalHours} 小时 ${totalMinutes % 60} 分`
      : `${totalHours}h ${totalMinutes % 60}m`;
  return chinese
    ? `${Math.floor(totalHours / 24)} 天 ${totalHours % 24} 小时`
    : `${Math.floor(totalHours / 24)}d ${totalHours % 24}h`;
}

export function formatDayLabel(dateKey: string, language: string): string {
  return new Intl.DateTimeFormat(language, { month: "short", day: "numeric" }).format(
    dayKeyToDate(dateKey),
  );
}

export function formatMonthLabel(dateKey: string, language: string): string {
  return new Intl.DateTimeFormat(language, { month: "short" }).format(dayKeyToDate(dateKey));
}

export function formatFullDate(dateKey: string, language: string): string {
  return new Intl.DateTimeFormat(language, {
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(dayKeyToDate(dateKey));
}

export function formatGeneratedAt(at: number, language: string): string {
  return new Intl.DateTimeFormat(language, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(at));
}

export function localeOf(language: string | undefined): string {
  return language === undefined || language === "" ? "en-US" : language;
}
