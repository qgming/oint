import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkbenchApi } from "@/shared/workbench";
import type { RendererPerformanceSample } from "@/shared/workbench-performance";
import {
  afterWorkspacePaint,
  flushRendererPerformance,
  recordRendererPerformance,
} from "./performance";

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function sample(durationMs = 25): RendererPerformanceSample {
  return {
    name: "renderer.workspace.first_paint",
    durationMs,
    dimensions: { sessions: 3, messages: 18 },
  };
}

function recorder(performanceEnabled?: boolean) {
  const recordPerformance = vi.fn().mockResolvedValue(undefined);
  const api = { performanceEnabled, recordPerformance } as unknown as WorkbenchApi;
  return { api, recordPerformance };
}

function frames() {
  let sequence = 0;
  const pending = new Map<number, FrameRequestCallback>();
  const request = vi.fn((callback: FrameRequestCallback) => {
    const id = ++sequence;
    pending.set(id, callback);
    return id;
  });
  const cancel = vi.fn((id: number) => {
    pending.delete(id);
  });
  vi.stubGlobal("requestAnimationFrame", request);
  vi.stubGlobal("cancelAnimationFrame", cancel);
  return {
    request,
    cancel,
    next() {
      const callbacks = [...pending.values()];
      pending.clear();
      for (const callback of callbacks) callback(16 * sequence);
    },
  };
}

describe("renderer performance collection", () => {
  it.each([undefined, false])("sends no IPC or timer when diagnostics are %s", async (enabled) => {
    vi.useFakeTimers();
    const { api, recordPerformance } = recorder(enabled);
    recordRendererPerformance(api, sample());
    flushRendererPerformance(api);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(recordPerformance).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not record when the enabled API has no performance handler", () => {
    vi.useFakeTimers();
    const api = { performanceEnabled: true } as WorkbenchApi;
    recordRendererPerformance(api, sample());
    expect(vi.getTimerCount()).toBe(0);
  });

  it("batches enabled numerical samples until the delayed flush", async () => {
    vi.useFakeTimers();
    const { api, recordPerformance } = recorder(true);
    const samples = [sample(12), sample(30)];
    for (const value of samples) recordRendererPerformance(api, value);
    expect(recordPerformance).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(recordPerformance).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(recordPerformance).toHaveBeenCalledExactlyOnceWith(samples);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("bounds each queued batch to 64 samples", async () => {
    vi.useFakeTimers();
    const { api, recordPerformance } = recorder(true);
    const samples = Array.from({ length: 100 }, (_, index) => sample(index));
    for (const value of samples) recordRendererPerformance(api, value);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(recordPerformance).toHaveBeenCalledExactlyOnceWith(samples.slice(0, 64));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(recordPerformance).toHaveBeenCalledOnce();
  });

  it("flushes on cleanup and cancels the delayed timer without sending an empty batch", async () => {
    vi.useFakeTimers();
    const { api, recordPerformance } = recorder(true);
    recordRendererPerformance(api, sample());
    flushRendererPerformance(api);
    expect(recordPerformance).toHaveBeenCalledExactlyOnceWith([sample()]);
    expect(vi.getTimerCount()).toBe(0);
    flushRendererPerformance(api);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(recordPerformance).toHaveBeenCalledOnce();
    recordRendererPerformance(api, sample(40));
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(recordPerformance.mock.calls[1]).toEqual([[sample(40)]]);
  });

  it("consumes a rejected diagnostics IPC without resending the same samples", async () => {
    vi.useFakeTimers();
    const { api, recordPerformance } = recorder(true);
    recordPerformance.mockRejectedValueOnce(new Error("Diagnostics unavailable"));
    recordRendererPerformance(api, sample());
    await vi.advanceTimersByTimeAsync(1_000);
    flushRendererPerformance(api);
    expect(recordPerformance).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("workspace paint scheduling", () => {
  it("waits for two animation frames before recording a painted workspace", () => {
    const raf = frames();
    const painted = vi.fn();
    afterWorkspacePaint(painted);
    expect(painted).not.toHaveBeenCalled();
    raf.next();
    expect(painted).not.toHaveBeenCalled();
    raf.next();
    expect(painted).toHaveBeenCalledOnce();
    raf.next();
    expect(painted).toHaveBeenCalledOnce();
  });

  it.each([0, 1])("cancels the pending paint callback after %i frames", (elapsed) => {
    const raf = frames();
    const painted = vi.fn();
    const cleanup = afterWorkspacePaint(painted);
    for (let index = 0; index < elapsed; index++) raf.next();
    cleanup();
    expect(raf.cancel).toHaveBeenCalledExactlyOnceWith(elapsed + 1);
    raf.next();
    raf.next();
    expect(painted).not.toHaveBeenCalled();
  });
});
