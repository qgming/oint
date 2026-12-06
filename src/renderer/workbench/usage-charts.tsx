import { type PointerEvent, useLayoutEffect, useRef, useState } from "react";
import { addDays, dayKeyToDate } from "@/shared/local-day";
import {
  HEAT_LEVEL_CLASSES,
  type HeatCell,
  heatLevel,
  type SeriesColor,
  seriesColorAt,
} from "./usage-series";

/* ── Heatmap ─────────────────────────────────────────────────────────────── */

const GAP = 3;
const WEEKS = 53;
const DAY_ROWS = 7;
/** Cell edge range: readable at ~1000px wide, never larger than a chip. */
const MIN_CELL = 4;
const MAX_CELL = 16;
const HEAT_FALLBACK_WIDTH = 860;

export interface HeatGraphProps {
  cells: readonly HeatCell[];
  today: string;
  /** Accessible summary of the whole image. */
  summary: string;
  renderTooltip: (date: string, value: number) => string;
  renderMonth: (date: string) => string;
}

interface HoverState {
  date: string;
  value: number;
  x: number;
  y: number;
}

/**
 * Year calendar: one cell per day, one column per week. The image is a single
 * `role="img"` — 371 focusable cells would trap keyboard users in the chart.
 * Cells scale with the container width, so the calendar always fits the card.
 */
export function HeatGraph({ cells, today, summary, renderTooltip, renderMonth }: HeatGraphProps) {
  const [hover, setHover] = useState<HoverState | null>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const target = wrapperRef.current;
    if (target === null) return undefined;
    const measure = () => setWidth(target.getBoundingClientRect().width);
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  const available = (width > 0 ? width : HEAT_FALLBACK_WIDTH) - (WEEKS - 1) * GAP;
  const cell = Math.min(MAX_CELL, Math.max(MIN_CELL, Math.floor(available / WEEKS)));
  const step = cell + GAP;
  const values = new Map(cells.map((entry) => [entry.date, entry.value]));
  const max = cells.reduce((best, entry) => Math.max(best, entry.value), 0);
  // Start at the Monday of today's week, then step back 52 whole weeks.
  const start = addDays(mondayOf(today), -(WEEKS - 1) * DAY_ROWS);

  return (
    <div ref={wrapperRef} className="relative w-full" onPointerLeave={() => setHover(null)}>
      <div role="img" aria-label={summary} className="flex flex-col">
        <div className="flex" style={{ gap: GAP }}>
          {Array.from({ length: WEEKS }, (_, column) => (
            <div
              key={addDays(start, column * DAY_ROWS)}
              className="flex flex-col"
              style={{ gap: GAP }}
            >
              {Array.from({ length: DAY_ROWS }, (_, row) => {
                const date = addDays(start, column * DAY_ROWS + row);
                const future = date > today;
                const value = values.get(date) ?? 0;
                const level = future ? -1 : heatLevel(value, max);
                return (
                  <div
                    key={date}
                    aria-hidden="true"
                    data-slot="heat-cell"
                    data-date={date}
                    data-value={value}
                    data-level={level}
                    className={`rounded-[3px] ${
                      level < 0 ? "bg-transparent" : HEAT_LEVEL_CLASSES[level]
                    }`}
                    style={{ width: cell, height: cell }}
                    onPointerEnter={
                      future
                        ? undefined
                        : () => setHover({ date, value, x: column * step, y: row * step })
                    }
                  />
                );
              })}
            </div>
          ))}
        </div>

        <div className="relative mt-1 h-4">
          {monthColumns(start, today).map((entry) => (
            <span
              key={entry.date}
              aria-hidden="true"
              data-slot="heat-month"
              className="text-ink-4 absolute top-0 text-[10px] leading-none"
              style={{ left: entry.column * step }}
            >
              {renderMonth(entry.date)}
            </span>
          ))}
        </div>
      </div>

      {hover !== null && (
        <div
          role="tooltip"
          data-slot="heat-tooltip"
          className="bg-popover text-popover-foreground pointer-events-none absolute z-10 rounded-md border border-border/60 px-2 py-1 text-[11px] whitespace-nowrap shadow-md"
          style={{ left: hover.x + 20, top: Math.max(0, hover.y - 28) }}
        >
          {renderTooltip(hover.date, hover.value)}
        </div>
      )}
    </div>
  );
}

export function HeatLegend({ less, more }: { less: string; more: string }) {
  return (
    <div className="text-ink-4 flex items-center gap-1.5 text-[10px]">
      <span>{less}</span>
      {HEAT_LEVEL_CLASSES.map((className) => (
        <span
          key={className}
          aria-hidden="true"
          className={`size-2.5 rounded-[3px] ${className}`}
        />
      ))}
      <span>{more}</span>
    </div>
  );
}

function mondayOf(date: string): string {
  const offset = (dayKeyToDate(date).getDay() + 6) % 7;
  return addDays(date, -offset);
}

export function monthColumns(
  start: string,
  today: string,
  weeks = WEEKS,
): { date: string; column: number }[] {
  const out: { date: string; column: number }[] = [];
  let lastColumn = -3;
  for (let offset = 0; offset < weeks * DAY_ROWS; offset += 1) {
    const date = addDays(start, offset);
    if (date > today) break;
    if (!date.endsWith("-01")) continue;
    const column = Math.floor(offset / DAY_ROWS);
    if (column - lastColumn < 2) continue;
    lastColumn = column;
    out.push({ date, column });
  }
  return out;
}

/* ── Trend chart ─────────────────────────────────────────────────────────── */

export interface TrendSeriesInput {
  key: string;
  label: string;
  points: readonly number[];
  colorIndex: number;
}

export interface TokenTrendChartProps {
  dates: readonly string[];
  series: readonly TrendSeriesInput[];
  renderValue: (value: number) => string;
  renderDate: (date: string) => string;
  emptyLabel: string;
}

const HEIGHT = 208;
const MARGIN = { top: 14, right: 12, bottom: 26, left: 58 };
const FALLBACK_WIDTH = 760;
const MIN_PLOT_WIDTH = 240;
const MAX_X_LABELS = 8;

/**
 * Daily tokens per model. Drawn at real pixel sizes (ResizeObserver) so axis
 * labels keep their proportions, and smoothed with Fritsch–Carlson monotone
 * interpolation so a 0 → large → 0 spike cannot dip below zero.
 */
export function TokenTrendChart({
  dates,
  series,
  renderValue,
  renderDate,
  emptyLabel,
}: TokenTrendChartProps) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  useLayoutEffect(() => {
    const target = wrapperRef.current;
    if (target === null) return undefined;
    const measure = () => setWidth(target.getBoundingClientRect().width);
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  const totalWidth = width > 0 ? width : FALLBACK_WIDTH;
  const plotWidth = Math.max(MIN_PLOT_WIDTH, totalWidth - MARGIN.left - MARGIN.right);
  const plotHeight = HEIGHT - MARGIN.top - MARGIN.bottom;
  const peak = series.reduce(
    (best, entry) => entry.points.reduce((inner, value) => Math.max(inner, value), best),
    0,
  );
  const hasData = peak > 0;
  const scale = niceScale(peak);
  const stepX = dates.length > 1 ? plotWidth / (dates.length - 1) : 0;
  const x = (index: number) => MARGIN.left + index * stepX;
  const y = (value: number) => MARGIN.top + plotHeight * (1 - value / scale.max);

  const onPointerMove = (event: PointerEvent<SVGRectElement>) => {
    if (dates.length === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const offset = event.clientX - rect.left + MARGIN.left;
    const index =
      stepX === 0
        ? 0
        : Math.min(dates.length - 1, Math.max(0, Math.round((offset - MARGIN.left) / stepX)));
    setHoverIndex(index);
  };

  const hoveredDate = hoverIndex === null ? null : (dates[hoverIndex] ?? null);
  const xLabels = pickLabels(dates);

  return (
    <div ref={wrapperRef} className="relative w-full">
      <svg
        width={totalWidth}
        height={HEIGHT}
        role="img"
        aria-label={hasData ? undefined : emptyLabel}
        className="block"
      >
        {scale.ticks.map((tick) => (
          <g key={tick}>
            <line
              x1={MARGIN.left}
              x2={MARGIN.left + plotWidth}
              y1={y(tick)}
              y2={y(tick)}
              className="stroke-border"
              strokeWidth={1}
              strokeDasharray={tick === 0 ? undefined : "3 4"}
            />
            <text
              x={MARGIN.left - 8}
              y={y(tick) + 3}
              textAnchor="end"
              className="fill-ink-4 text-[10px]"
            >
              {renderValue(tick)}
            </text>
          </g>
        ))}

        {xLabels.map((index, position) => (
          <text
            key={dates[index] ?? index}
            x={x(index)}
            y={HEIGHT - 8}
            textAnchor={
              position === 0 ? "start" : position === xLabels.length - 1 ? "end" : "middle"
            }
            className="fill-ink-4 text-[10px]"
          >
            {renderDate(dates[index] as string)}
          </text>
        ))}

        {hoverIndex !== null && (
          <line
            x1={x(hoverIndex)}
            x2={x(hoverIndex)}
            y1={MARGIN.top}
            y2={MARGIN.top + plotHeight}
            className="stroke-foreground/25"
            strokeWidth={1}
          />
        )}

        {hasData &&
          series.map((entry) => (
            <path
              key={entry.key}
              data-slot="trend-line"
              data-model={entry.key}
              d={monotoneCubicPath(
                entry.points.map((value, index) => [x(index), y(value)] as const),
              )}
              fill="none"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
              className={seriesColorAt(entry.colorIndex).stroke}
            />
          ))}

        {hoverIndex !== null &&
          hasData &&
          series.map((entry) => (
            <circle
              key={entry.key}
              cx={x(hoverIndex)}
              cy={y(entry.points[hoverIndex] ?? 0)}
              r={2.5}
              className={seriesColorAt(entry.colorIndex).fill}
            />
          ))}

        <rect
          x={MARGIN.left}
          y={MARGIN.top}
          width={plotWidth}
          height={plotHeight}
          fill="transparent"
          onPointerMove={onPointerMove}
          onPointerLeave={() => setHoverIndex(null)}
        />
      </svg>

      {hoveredDate !== null && hasData && (
        <div
          role="tooltip"
          data-slot="trend-tooltip"
          className="bg-popover text-popover-foreground pointer-events-none absolute z-10 min-w-40 rounded-md border border-border/60 px-2.5 py-2 text-[11px] shadow-md"
          style={{
            left: clamp(x(hoverIndex ?? 0) + 12, 0, Math.max(0, totalWidth - 190)),
            top: MARGIN.top,
          }}
        >
          <div className="text-ink-3 mb-1.5">{renderDate(hoveredDate)}</div>
          <div className="flex flex-col gap-1">
            {series
              .map((entry) => ({ entry, value: entry.points[hoverIndex ?? 0] ?? 0 }))
              .sort((left, right) => right.value - left.value)
              .map(({ entry, value }) => (
                <div key={entry.key} className="flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className={`size-2 shrink-0 rounded-full ${seriesColorAt(entry.colorIndex).dot}`}
                  />
                  <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                  <span className="tabular-nums">{renderValue(value)}</span>
                </div>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function niceScale(
  max: number,
  segments = 4,
): { max: number; step: number; ticks: number[] } {
  if (!Number.isFinite(max) || max <= 0) {
    return { max: 1, step: 1 / segments, ticks: range(0, 1, segments) };
  }
  const rough = max / segments;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step =
    [1, 2, 2.5, 5, 10].map((factor) => factor * magnitude).find((value) => value >= rough) ??
    10 * magnitude;
  const top = step * segments;
  return { max: top, step, ticks: range(0, top, segments) };
}

function range(from: number, to: number, segments: number): number[] {
  return Array.from(
    { length: segments + 1 },
    (_, index) => from + ((to - from) * index) / segments,
  );
}

export function pickLabels(dates: readonly string[], max = MAX_X_LABELS): number[] {
  const count = dates.length;
  if (count === 0) return [];
  if (count <= max) return dates.map((_, index) => index);
  const stride = Math.ceil((count - 1) / (max - 1));
  const out: number[] = [];
  for (let index = 0; index < count; index += stride) out.push(index);
  if (out[out.length - 1] !== count - 1) out.push(count - 1);
  return out;
}

/** Fritsch–Carlson monotone cubic SVG path. */
export function monotoneCubicPath(points: readonly (readonly [number, number])[]): string {
  const count = points.length;
  if (count === 0) return "";
  const first = points[0] as readonly [number, number];
  if (count === 1) return `M ${round(first[0])} ${round(first[1])}`;
  if (count === 2) {
    const last = points[1] as readonly [number, number];
    return `M ${round(first[0])} ${round(first[1])} L ${round(last[0])} ${round(last[1])}`;
  }

  const xs = points.map((point) => point[0]);
  const ys = points.map((point) => point[1]);
  const secants: number[] = [];
  for (let index = 0; index < count - 1; index += 1) {
    const dx = (xs[index + 1] as number) - (xs[index] as number);
    secants.push(dx === 0 ? 0 : ((ys[index + 1] as number) - (ys[index] as number)) / dx);
  }

  const tangents = new Array<number>(count).fill(0);
  tangents[0] = secants[0] as number;
  tangents[count - 1] = secants[count - 2] as number;
  for (let index = 1; index < count - 1; index += 1) {
    const before = secants[index - 1] as number;
    const after = secants[index] as number;
    tangents[index] = before * after <= 0 ? 0 : (before + after) / 2;
  }
  for (let index = 0; index < count - 1; index += 1) {
    const secant = secants[index] as number;
    if (secant === 0) {
      tangents[index] = 0;
      tangents[index + 1] = 0;
      continue;
    }
    const alpha = (tangents[index] as number) / secant;
    const beta = (tangents[index + 1] as number) / secant;
    const magnitude = alpha * alpha + beta * beta;
    if (magnitude > 9) {
      const scale = 3 / Math.sqrt(magnitude);
      tangents[index] = scale * alpha * secant;
      tangents[index + 1] = scale * beta * secant;
    }
  }

  let path = `M ${round(first[0])} ${round(first[1])}`;
  for (let index = 0; index < count - 1; index += 1) {
    const x0 = xs[index] as number;
    const x1 = xs[index + 1] as number;
    const y0 = ys[index] as number;
    const y1 = ys[index + 1] as number;
    const dx = (x1 - x0) / 3;
    path +=
      ` C ${round(x0 + dx)} ${round(y0 + (tangents[index] as number) * dx)}` +
      ` ${round(x1 - dx)} ${round(y1 - (tangents[index + 1] as number) * dx)}` +
      ` ${round(x1)} ${round(y1)}`;
  }
  return path;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/* ── Model donut ─────────────────────────────────────────────────────────── */

const SIZE = 176;
const RADIUS = 62;
const THICKNESS = 22;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const GAP_LENGTH = 2;

export interface DonutSlice {
  key: string;
  label: string;
  tokens: number;
  share: number;
  colorIndex: number;
}

export interface UsageDonutProps {
  slices: readonly DonutSlice[];
  totalLabel: string;
  totalCaption: string;
  summary: string;
  colorOf: (colorIndex: number) => SeriesColor;
}

/** Standalone share ring with a center total; used by every ranking section. */
export function UsageDonut({
  slices,
  totalLabel,
  totalCaption,
  summary,
  colorOf,
}: UsageDonutProps) {
  let offset = 0;
  const drawn = slices.map((slice) => {
    const length = CIRCUMFERENCE * clamp01(slice.share);
    const segment = Math.max(0.5, length - GAP_LENGTH);
    const entry = { slice, segment, offset };
    offset += length;
    return entry;
  });

  return (
    <svg
      role="img"
      aria-label={summary}
      width={SIZE}
      height={SIZE}
      className="shrink-0"
      data-slot="usage-donut"
    >
      <circle
        cx={SIZE / 2}
        cy={SIZE / 2}
        r={RADIUS}
        fill="none"
        strokeWidth={THICKNESS}
        className="stroke-foreground/[0.06] dark:stroke-foreground/[0.09]"
      />
      <g transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}>
        {drawn.map(({ slice, segment, offset: start }) => (
          <circle
            key={slice.key}
            data-slot="donut-segment"
            data-slice={slice.key}
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={RADIUS}
            fill="none"
            strokeWidth={THICKNESS}
            strokeDasharray={`${segment} ${CIRCUMFERENCE - segment}`}
            strokeDashoffset={-start}
            className={colorOf(slice.colorIndex).stroke}
          />
        ))}
      </g>
      <text
        x={SIZE / 2}
        y={SIZE / 2 - 2}
        textAnchor="middle"
        className="fill-foreground text-[19px] font-medium tabular-nums"
      >
        {totalLabel}
      </text>
      <text x={SIZE / 2} y={SIZE / 2 + 16} textAnchor="middle" className="fill-ink-4 text-[11px]">
        {totalCaption}
      </text>
    </svg>
  );
}

export interface ModelUsageDonutProps {
  slices: readonly DonutSlice[];
  totalLabel: string;
  totalCaption: string;
  renderTokens: (tokens: number) => string;
  renderShare: (share: number) => string;
  summary: string;
  colorOf: (colorIndex: number) => SeriesColor;
}

/** Model donut with a legend; segments are dashed arcs. */
export function ModelUsageDonut({
  slices,
  totalLabel,
  totalCaption,
  renderTokens,
  renderShare,
  summary,
  colorOf,
}: ModelUsageDonutProps) {
  return (
    <div className="flex flex-wrap items-center gap-6">
      <UsageDonut
        slices={slices}
        totalLabel={totalLabel}
        totalCaption={totalCaption}
        summary={summary}
        colorOf={colorOf}
      />

      <ul className="min-w-0 flex-1" data-slot="model-legend">
        {slices.map((slice) => (
          <li
            key={slice.key}
            data-slot="model-legend-row"
            data-model={slice.key}
            className="flex flex-col gap-1 border-border/50 py-2.5 not-first:border-t"
          >
            <div className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className={`size-2.5 shrink-0 rounded-full ${colorOf(slice.colorIndex).dot}`}
              />
              <span className="min-w-0 flex-1 truncate text-[13px]" title={slice.label}>
                {slice.label}
              </span>
              <span className="text-ink-2 shrink-0 text-[13px] tabular-nums">
                {renderShare(slice.share)}
              </span>
            </div>
            <div className="text-ink-4 ps-[18px] text-[11px] tabular-nums">
              {renderTokens(slice.tokens)}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
