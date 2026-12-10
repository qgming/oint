import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkbenchPerformance } from "./performance";

const directories: string[] = [];

async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-performance-"));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const directory of directories.splice(0)) {
    const resolved = path.resolve(directory);
    if (
      path.dirname(resolved) !== path.resolve(os.tmpdir()) ||
      !path.basename(resolved).startsWith("oint-performance-")
    )
      throw new Error("Unexpected performance cleanup target");
    await rm(resolved, { recursive: true, force: true });
  }
});

describe("opt-in workbench performance diagnostics", () => {
  it("executes disabled operations without sampling clocks or writing a diagnostic file", async () => {
    const directory = await fixture();
    const now = vi.fn(() => 1);
    const wallClock = vi.fn(() => 2);
    const diagnostics = new WorkbenchPerformance({ enabled: false, now, wallClock });
    const value = {};
    const pending = Promise.resolve(value);
    expect(diagnostics.measureSync("disabled.sync", () => value)).toBe(value);
    expect(diagnostics.measure("disabled.async", () => pending)).toBe(pending);
    diagnostics.record("disabled.record", 5, { bytes: 100 });
    diagnostics.count("disabled.counter");
    await diagnostics.flush(path.join(directory, "never-created"));
    expect(diagnostics.snapshot()).toMatchObject({ enabled: false, metrics: {}, counters: {} });
    expect(await readdir(directory)).toEqual([]);
    expect(now).not.toHaveBeenCalled();
    expect(wallClock).not.toHaveBeenCalled();
  });

  it("aggregates elapsed durations and numerical dimensions without retaining individual samples", () => {
    const diagnostics = new WorkbenchPerformance({ enabled: true, wallClock: () => 100 });
    diagnostics.record("store.load", 5, { bytes: 100, sessions: 2 });
    diagnostics.record("store.load", 2, { bytes: 300, sessions: 4 });
    diagnostics.count("snapshot.publish");
    diagnostics.count("snapshot.publish", 2);
    expect(diagnostics.snapshot()).toMatchObject({
      schemaVersion: 1,
      startedAt: 100,
      capturedAt: 100,
      metrics: {
        "store.load": {
          count: 2,
          totalMs: 7,
          minMs: 2,
          maxMs: 5,
          lastMs: 2,
          dimensions: {
            bytes: { count: 2, total: 400, min: 100, max: 300, last: 300 },
            sessions: { count: 2, total: 6, min: 2, max: 4, last: 4 },
          },
        },
      },
      counters: { "snapshot.publish": 3 },
    });
  });

  it("preserves original sync and async errors while measuring failed work", async () => {
    let tick = 0;
    const diagnostics = new WorkbenchPerformance({ enabled: true, now: () => ++tick });
    const failure = new Error("operation failed");
    expect(() =>
      diagnostics.measureSync("failed.sync", () => {
        throw failure;
      }),
    ).toThrow(failure);
    expect(() =>
      diagnostics.measure("failed.before_promise", () => {
        throw failure;
      }),
    ).toThrow(failure);
    await expect(diagnostics.measure("failed.async", () => Promise.reject(failure))).rejects.toBe(
      failure,
    );
    expect(diagnostics.measureSync("success.sync", () => 42)).toBe(42);
    expect(await diagnostics.measure("success.async", async () => 43)).toBe(43);
    for (const metric of Object.values(diagnostics.snapshot().metrics))
      expect(metric).toMatchObject({ count: 1, totalMs: 1 });
  });

  it("handles inherited object property names as ordinary dimension labels", () => {
    const diagnostics = new WorkbenchPerformance({ enabled: true });
    diagnostics.record("constructor", 1, { constructor: 2, toString: 3 });
    diagnostics.record("constructor", 1, { constructor: 4, toString: 5 });
    const metric = Object.values(diagnostics.snapshot().metrics)[0];
    expect(metric?.dimensions.constructor).toEqual({
      count: 2,
      total: 6,
      min: 2,
      max: 4,
      last: 4,
    });
    expect(metric?.dimensions.toString).toEqual({ count: 2, total: 8, min: 3, max: 5, last: 5 });
  });

  it("bounds metric and dimension counts and rejects nonnumeric or invalid labels", () => {
    const diagnostics = new WorkbenchPerformance({ enabled: true, maxMetrics: 2 });
    const dimensions: Record<string, number> = {
      "private/path": 10,
      "Bearer secret": 20,
      invalid: "secret conversation" as never,
      infinite: Number.POSITIVE_INFINITY,
    };
    for (let index = 0; index < 10; index++) dimensions[`dimension${index}`] = index;
    diagnostics.record("valid", 1, dimensions);
    diagnostics.record("also-valid", 2);
    diagnostics.record("over-limit", 3);
    diagnostics.record("private/path", 1);
    diagnostics.record("invalid-duration", Number.NaN);
    diagnostics.record("negative-duration", -1);
    diagnostics.count("first");
    diagnostics.count("second");
    diagnostics.count("third");
    diagnostics.count("private/path");
    diagnostics.count("first", Number.POSITIVE_INFINITY);
    diagnostics.count("first", -1);
    const report = diagnostics.snapshot();
    expect(Object.keys(report.metrics)).toEqual(["valid", "also-valid"]);
    expect(Object.keys(report.metrics.valid!.dimensions)).toHaveLength(8);
    expect(report.counters).toEqual({ first: 1, second: 1 });
    expect(JSON.stringify(report)).not.toContain("secret");
  });

  it("returns independent snapshots and only enables the default collector with OINT_PERF=1", () => {
    vi.stubEnv("OINT_PERF", "0");
    expect(new WorkbenchPerformance().enabled).toBe(false);
    vi.stubEnv("OINT_PERF", "1");
    const diagnostics = new WorkbenchPerformance();
    expect(diagnostics.enabled).toBe(true);
    diagnostics.record("clone", 1, { bytes: 2 });
    diagnostics.count("count");
    const report = diagnostics.snapshot();
    report.metrics.clone!.dimensions.bytes!.total = 99;
    report.metrics.clone!.count = 99;
    report.counters.count = 99;
    expect(diagnostics.snapshot().metrics.clone).toMatchObject({
      count: 1,
      dimensions: { bytes: { total: 2 } },
    });
    expect(diagnostics.snapshot().counters.count).toBe(1);
  });

  it("atomically replaces a bounded report and captures each flush before later measurements", async () => {
    const directory = await fixture();
    const diagnostics = new WorkbenchPerformance({ enabled: true });
    diagnostics.record("first", 1);
    const first = diagnostics.flush(directory);
    diagnostics.record("second", 2);
    await first;
    const file = path.join(directory, "workbench-performance.json");
    expect(Object.keys(JSON.parse(await readFile(file, "utf8")).metrics)).toEqual(["first"]);
    await diagnostics.flush(directory);
    expect(Object.keys(JSON.parse(await readFile(file, "utf8")).metrics)).toEqual([
      "first",
      "second",
    ]);
    expect(await readdir(directory)).toEqual(["workbench-performance.json"]);
  });

  it("allows another report flush after a diagnostic filesystem failure", async () => {
    const directory = await fixture();
    const diagnostics = new WorkbenchPerformance({ enabled: true });
    const blocked = path.join(directory, "existing-file");
    await writeFile(blocked, "preserved");
    await expect(diagnostics.flush(blocked)).rejects.toThrow();
    expect(await readFile(blocked, "utf8")).toBe("preserved");
    const destination = path.join(directory, "reports");
    await mkdir(destination);
    diagnostics.count("recovered");
    await diagnostics.flush(destination);
    expect(
      JSON.parse(await readFile(path.join(destination, "workbench-performance.json"), "utf8")),
    ).toMatchObject({ counters: { recovered: 1 } });
  });
});
