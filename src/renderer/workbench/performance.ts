import type { WorkbenchApi } from "@/shared/workbench";
import type { RendererPerformanceSample } from "@/shared/workbench-performance";

interface RendererDiagnostics {
  samples: RendererPerformanceSample[];
  timer?: ReturnType<typeof setTimeout>;
}
const diagnostics = new WeakMap<WorkbenchApi, RendererDiagnostics>();

export function afterWorkspacePaint(callback: () => void): () => void {
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(callback);
  });
  return () => cancelAnimationFrame(frame);
}

export function flushRendererPerformance(api: WorkbenchApi): void {
  const state = diagnostics.get(api);
  if (!state) return;
  if (state.timer) clearTimeout(state.timer);
  state.timer = undefined;
  if (!state.samples.length) return;
  const samples = state.samples.splice(0, 64);
  void api.recordPerformance?.(samples).catch(() => undefined);
}

/** Batch timings away from paint; disabled mode allocates no recorder and sends no IPC. */
export function recordRendererPerformance(api: WorkbenchApi, sample: RendererPerformanceSample) {
  if (!api.performanceEnabled || !api.recordPerformance) return;
  let state = diagnostics.get(api);
  if (!state) {
    state = { samples: [] };
    diagnostics.set(api, state);
  }
  if (state.samples.length < 64) state.samples.push(sample);
  if (!state.timer) state.timer = setTimeout(() => flushRendererPerformance(api), 1_000);
}
