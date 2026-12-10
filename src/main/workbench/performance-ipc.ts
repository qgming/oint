import {
  RENDERER_PERFORMANCE_METRICS,
  type RendererPerformanceSample,
} from "@/shared/workbench-performance";
import { type WorkbenchPerformance, workbenchPerformance } from "./performance";

/** Only known timings and numeric counts can cross this diagnostics boundary. */
export function recordRendererPerformance(
  value: unknown,
  diagnostics: WorkbenchPerformance = workbenchPerformance,
): void {
  if (!diagnostics.enabled) return;
  if (!Array.isArray(value) || value.length > 64) throw new Error("无效的性能样本。");
  const samples: RendererPerformanceSample[] = Array.from(value, (sample: unknown) => {
    if (typeof sample !== "object" || sample === null || Array.isArray(sample))
      throw new Error("无效的性能样本。");
    const input = sample as Record<string, unknown>;
    if (
      !RENDERER_PERFORMANCE_METRICS.includes(input.name as RendererPerformanceSample["name"]) ||
      typeof input.durationMs !== "number" ||
      !Number.isFinite(input.durationMs) ||
      input.durationMs < 0 ||
      input.durationMs > 3_600_000 ||
      Object.keys(input).some((key) => !["name", "durationMs", "dimensions"].includes(key))
    )
      throw new Error("无效的性能样本。");
    const dimensions: RendererPerformanceSample["dimensions"] = {};
    if (input.dimensions !== undefined) {
      if (
        typeof input.dimensions !== "object" ||
        input.dimensions === null ||
        Array.isArray(input.dimensions)
      )
        throw new Error("无效的性能计数。");
      for (const [key, count] of Object.entries(input.dimensions)) {
        if (
          !["sessions", "messages"].includes(key) ||
          typeof count !== "number" ||
          !Number.isSafeInteger(count) ||
          count < 0 ||
          count > 10_000_000
        )
          throw new Error("无效的性能计数。");
        dimensions[key as keyof typeof dimensions] = count;
      }
    }
    return {
      name: input.name as RendererPerformanceSample["name"],
      durationMs: input.durationMs,
      dimensions,
    };
  });
  for (const sample of samples)
    diagnostics.record(sample.name, sample.durationMs, sample.dimensions);
}
