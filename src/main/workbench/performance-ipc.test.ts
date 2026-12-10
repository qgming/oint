import { describe, expect, it, vi } from "vitest";
import { RENDERER_PERFORMANCE_METRICS } from "@/shared/workbench-performance";
import { WorkbenchPerformance } from "./performance";
import { recordRendererPerformance } from "./performance-ipc";

function sample(overrides: Record<string, unknown> = {}) {
  return {
    name: "renderer.workspace.first_paint",
    durationMs: 42,
    dimensions: { sessions: 2, messages: 5 },
    ...overrides,
  };
}

function diagnostics() {
  const collector = new WorkbenchPerformance({ enabled: true, wallClock: () => 100 });
  const record = vi.spyOn(collector, "record");
  return { collector, record };
}

describe("renderer performance IPC validation", () => {
  it("does no inspection or recording when diagnostics are disabled", () => {
    const collector = new WorkbenchPerformance({ enabled: false });
    const record = vi.spyOn(collector, "record");
    const input = {
      get name() {
        throw new Error("Disabled diagnostics must not inspect input.");
      },
    };
    expect(() => recordRendererPerformance(input, collector)).not.toThrow();
    expect(record).not.toHaveBeenCalled();
    expect(collector.snapshot().metrics).toEqual({});
  });

  it("accepts the fixed renderer timings and retains only numerical aggregates", () => {
    const { collector, record } = diagnostics();
    const samples = RENDERER_PERFORMANCE_METRICS.map((name, index) =>
      sample({ name, durationMs: index + 1 }),
    );
    recordRendererPerformance(samples, collector);
    expect(record).toHaveBeenCalledTimes(RENDERER_PERFORMANCE_METRICS.length);
    const report = collector.snapshot();
    expect(Object.keys(report.metrics)).toEqual(RENDERER_PERFORMANCE_METRICS);
    expect(report.metrics["renderer.workspace.first_paint"]).toMatchObject({
      count: 1,
      totalMs: 2,
      dimensions: { sessions: { total: 2 }, messages: { total: 5 } },
    });
    expect(report).not.toHaveProperty("samples");
  });

  it("accepts boundary values and an omitted dimensions object", () => {
    const { collector, record } = diagnostics();
    recordRendererPerformance(
      [
        sample({ durationMs: 0, dimensions: { sessions: 0, messages: 10_000_000 } }),
        sample({ durationMs: 3_600_000, dimensions: undefined }),
      ],
      collector,
    );
    expect(record).toHaveBeenCalledTimes(2);
    expect(collector.snapshot().metrics["renderer.workspace.first_paint"]).toMatchObject({
      count: 2,
      minMs: 0,
      maxMs: 3_600_000,
    });
  });

  it("allows at most 64 samples per batch", () => {
    const { collector, record } = diagnostics();
    recordRendererPerformance(
      Array.from({ length: 64 }, () => sample()),
      collector,
    );
    expect(record).toHaveBeenCalledTimes(64);
    record.mockClear();
    expect(() =>
      recordRendererPerformance(
        Array.from({ length: 65 }, () => sample()),
        collector,
      ),
    ).toThrow("无效的性能样本");
    expect(record).not.toHaveBeenCalled();
    expect(collector.snapshot().metrics["renderer.workspace.first_paint"]?.count).toBe(64);
  });

  it.each(
    [undefined, null, 0, "private conversation", {}, [null], [[]]].map((input) => ({ input })),
  )("rejects a malformed sample batch: $input", ({ input }) => {
    const { collector, record } = diagnostics();
    expect(() => recordRendererPerformance(input, collector)).toThrow("无效的性能样本");
    expect(record).not.toHaveBeenCalled();
  });

  it.each(["renderer.unlisted_metric", "D:/private/project", "private conversation", 123, null])(
    "rejects an unapproved metric name: %s",
    (name) => {
      const { collector, record } = diagnostics();
      expect(() => recordRendererPerformance([sample({ name })], collector)).toThrow(
        "无效的性能样本",
      );
      expect(record).not.toHaveBeenCalled();
    },
  );

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY, 3_600_001, "42", null])(
    "rejects an invalid duration: %s",
    (durationMs) => {
      const { collector, record } = diagnostics();
      expect(() => recordRendererPerformance([sample({ durationMs })], collector)).toThrow(
        "无效的性能样本",
      );
      expect(record).not.toHaveBeenCalled();
    },
  );

  it.each([null, [], "private conversation"])(
    "rejects dimensions that are not a count object: %s",
    (dimensions) => {
      const { collector, record } = diagnostics();
      expect(() => recordRendererPerformance([sample({ dimensions })], collector)).toThrow(
        "无效的性能计数",
      );
      expect(record).not.toHaveBeenCalled();
    },
  );

  it.each([
    -1,
    0.5,
    10_000_001,
    Number.MAX_SAFE_INTEGER + 1,
    Number.POSITIVE_INFINITY,
    "D:/private/project",
  ])("rejects a noninteger or out-of-range count: %s", (messages) => {
    const { collector, record } = diagnostics();
    expect(() =>
      recordRendererPerformance([sample({ dimensions: { messages } })], collector),
    ).toThrow("无效的性能计数");
    expect(record).not.toHaveBeenCalled();
  });

  it.each([{ path: "D:/private/project" }, { text: "private conversation" }, { bytes: 42 }])(
    "rejects extra dimensions that could contain content or paths: %s",
    (dimensions) => {
      const { collector, record } = diagnostics();
      expect(() => recordRendererPerformance([sample({ dimensions })], collector)).toThrow(
        "无效的性能计数",
      );
      expect(record).not.toHaveBeenCalled();
    },
  );

  it.each([{ path: "D:/private/project" }, { text: "private conversation" }, { payload: 42 }])(
    "rejects undeclared sample fields: %s",
    (fields) => {
      const { collector, record } = diagnostics();
      expect(() => recordRendererPerformance([sample(fields)], collector)).toThrow(
        "无效的性能样本",
      );
      expect(record).not.toHaveBeenCalled();
    },
  );

  it("validates the entire batch before changing existing aggregates", () => {
    const { collector, record } = diagnostics();
    recordRendererPerformance([sample()], collector);
    const previous = collector.snapshot();
    record.mockClear();
    expect(() =>
      recordRendererPerformance(
        [
          sample({ durationMs: 1 }),
          sample({ dimensions: { messages: "private conversation" } }),
          sample({ durationMs: 2 }),
        ],
        collector,
      ),
    ).toThrow("无效的性能计数");
    expect(record).not.toHaveBeenCalled();
    expect(collector.snapshot()).toEqual(previous);
    expect(JSON.stringify(collector.snapshot())).not.toContain("private conversation");
  });

  it("rejects a sparse batch before recording its valid samples", () => {
    const { collector, record } = diagnostics();
    const sparse: unknown[] = Array(2);
    sparse[0] = sample();
    expect(() => recordRendererPerformance(sparse, collector)).toThrow("无效的性能样本");
    expect(record).not.toHaveBeenCalled();
    expect(collector.snapshot().metrics).toEqual({});
  });
});
