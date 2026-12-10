/** Numerical diagnostics only: no conversation text, file paths or native credentials. */
export interface WorkbenchNumericAggregate {
  count: number;
  total: number;
  min: number;
  max: number;
  last: number;
}

export interface WorkbenchPerformanceMetric {
  count: number;
  totalMs: number;
  minMs: number;
  maxMs: number;
  lastMs: number;
  dimensions: Record<string, WorkbenchNumericAggregate>;
}

export interface WorkbenchPerformanceReport {
  schemaVersion: 1;
  enabled: boolean;
  startedAt: number;
  capturedAt: number;
  metrics: Record<string, WorkbenchPerformanceMetric>;
  counters: Record<string, number>;
}

export const RENDERER_PERFORMANCE_METRICS = [
  "renderer.snapshot.first_receive",
  "renderer.workspace.first_paint",
  "renderer.session.switch_paint",
] as const;

export interface RendererPerformanceSample {
  name: (typeof RENDERER_PERFORMANCE_METRICS)[number];
  durationMs: number;
  dimensions?: { sessions?: number; messages?: number };
}
