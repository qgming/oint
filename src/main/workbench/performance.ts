import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type {
  WorkbenchNumericAggregate,
  WorkbenchPerformanceMetric,
  WorkbenchPerformanceReport,
} from "@/shared/workbench-performance";

export interface WorkbenchPerformanceOptions {
  enabled?: boolean;
  now?: () => number;
  wallClock?: () => number;
  maxMetrics?: number;
}

const VALID_NAME = /^[a-z][a-z0-9_.-]{0,79}$/i;
const MAX_DIMENSIONS = 8;

function addDimension(existing: WorkbenchNumericAggregate | undefined, value: number) {
  return existing
    ? {
        count: existing.count + 1,
        total: existing.total + value,
        min: Math.min(existing.min, value),
        max: Math.max(existing.max, value),
        last: value,
      }
    : { count: 1, total: value, min: value, max: value, last: value };
}

/** Opt-in bounded aggregates keep ordinary startup and streamed messages free of diagnostic I/O. */
export class WorkbenchPerformance {
  readonly enabled: boolean;
  private readonly now: () => number;
  private readonly wallClock: () => number;
  private readonly startedAt: number;
  private readonly maxMetrics: number;
  private readonly metrics = new Map<string, WorkbenchPerformanceMetric>();
  private readonly counters = new Map<string, number>();
  private writes: Promise<void> = Promise.resolve();

  constructor(options: WorkbenchPerformanceOptions = {}) {
    this.enabled = options.enabled ?? process.env.OINT_PERF === "1";
    this.now = options.now ?? (() => performance.now());
    this.wallClock = options.wallClock ?? Date.now;
    this.startedAt = this.enabled ? this.wallClock() : 0;
    const maximum = options.maxMetrics;
    this.maxMetrics =
      maximum !== undefined && Number.isFinite(maximum)
        ? Math.min(1024, Math.max(1, Math.floor(maximum)))
        : 128;
  }

  record(name: string, durationMs: number, dimensions?: Record<string, number>): void {
    if (!this.enabled || !VALID_NAME.test(name) || !Number.isFinite(durationMs) || durationMs < 0)
      return;
    const existing = this.metrics.get(name);
    if (!existing && this.metrics.size >= this.maxMetrics) return;
    const metric: WorkbenchPerformanceMetric = existing ?? {
      count: 0,
      totalMs: 0,
      minMs: durationMs,
      maxMs: durationMs,
      lastMs: durationMs,
      dimensions: {},
    };
    metric.count++;
    metric.totalMs += durationMs;
    metric.minMs = Math.min(metric.minMs, durationMs);
    metric.maxMs = Math.max(metric.maxMs, durationMs);
    metric.lastMs = durationMs;
    if (dimensions)
      for (const [key, value] of Object.entries(dimensions)) {
        if (!VALID_NAME.test(key) || typeof value !== "number" || !Number.isFinite(value)) continue;
        const current = Object.hasOwn(metric.dimensions, key) ? metric.dimensions[key] : undefined;
        if (!current && Object.keys(metric.dimensions).length >= MAX_DIMENSIONS) continue;
        metric.dimensions[key] = addDimension(current, value);
      }
    this.metrics.set(name, metric);
  }

  count(name: string, amount = 1): void {
    if (!this.enabled || !VALID_NAME.test(name) || !Number.isFinite(amount) || amount < 0) return;
    if (!this.counters.has(name) && this.counters.size >= this.maxMetrics) return;
    this.counters.set(name, (this.counters.get(name) ?? 0) + amount);
  }

  measureSync<T>(name: string, operation: () => T, dimensions?: Record<string, number>): T {
    if (!this.enabled) return operation();
    const started = this.now();
    try {
      return operation();
    } finally {
      this.record(name, this.now() - started, dimensions);
    }
  }

  measure<T>(
    name: string,
    operation: () => Promise<T>,
    dimensions?: Record<string, number>,
  ): Promise<T> {
    if (!this.enabled) return operation();
    const started = this.now();
    const record = () => this.record(name, this.now() - started, dimensions);
    try {
      return operation().then(
        (value) => {
          record();
          return value;
        },
        (error: unknown) => {
          record();
          throw error;
        },
      );
    } catch (error) {
      record();
      throw error;
    }
  }

  snapshot(): WorkbenchPerformanceReport {
    return {
      schemaVersion: 1,
      enabled: this.enabled,
      startedAt: this.startedAt,
      capturedAt: this.enabled ? this.wallClock() : 0,
      metrics: Object.fromEntries(
        [...this.metrics].map(([name, metric]) => [name, structuredClone(metric)]),
      ),
      counters: Object.fromEntries(this.counters),
    };
  }

  flush(directory: string): Promise<void> {
    if (!this.enabled) return Promise.resolve();
    const filePath = path.join(directory, "workbench-performance.json");
    const payload = `${JSON.stringify(this.snapshot())}\n`;
    const write = this.writes.then(async () => {
      await mkdir(directory, { recursive: true });
      const temporary = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, payload, { encoding: "utf8", mode: 0o600 });
        for (let attempt = 0; ; attempt++) {
          try {
            await rename(temporary, filePath);
            break;
          } catch (error) {
            if (
              process.platform !== "win32" ||
              attempt >= 5 ||
              !["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")
            )
              throw error;
            await delay(100 * (attempt + 1));
          }
        }
      } catch (error) {
        await rm(temporary, { force: true }).catch(() => undefined);
        throw error;
      }
    });
    this.writes = write.catch(() => undefined);
    return write;
  }
}

export const workbenchPerformance = new WorkbenchPerformance();
