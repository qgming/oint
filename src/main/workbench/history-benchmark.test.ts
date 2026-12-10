import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { expect, it } from "vitest";
import { WorkbenchPerformance } from "./performance";
import { emptyWorkbenchData, type WorkbenchData, WorkbenchStore } from "./store";

interface BenchmarkScale {
  name: string;
  sessions: number;
  messagesPerSession: number;
  messageBytes: number;
}

interface Measurement {
  durationMs: number;
  heapUsedBeforeBytes: number;
  heapUsedAfterBytes: number;
}

const scales: BenchmarkScale[] = [
  { name: "small", sessions: 5, messagesPerSession: 20, messageBytes: 512 },
  { name: "medium", sessions: 25, messagesPerSession: 120, messageBytes: 1024 },
  { name: "large", sessions: 80, messagesPerSession: 300, messageBytes: 2048 },
];
const iterations = 3;

function rounded(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function measureSync<T>(operation: () => T): { value: T; measurement: Measurement } {
  const heapUsedBeforeBytes = process.memoryUsage().heapUsed;
  const started = performance.now();
  const value = operation();
  const durationMs = performance.now() - started;
  const heapUsedAfterBytes = process.memoryUsage().heapUsed;
  return { value, measurement: { durationMs, heapUsedBeforeBytes, heapUsedAfterBytes } };
}

async function measure<T>(
  operation: () => Promise<T>,
): Promise<{ value: T; measurement: Measurement }> {
  const heapUsedBeforeBytes = process.memoryUsage().heapUsed;
  const started = performance.now();
  const value = await operation();
  const durationMs = performance.now() - started;
  const heapUsedAfterBytes = process.memoryUsage().heapUsed;
  return { value, measurement: { durationMs, heapUsedBeforeBytes, heapUsedAfterBytes } };
}

function summary(samples: Measurement[]) {
  const durations = samples.map((sample) => sample.durationMs).sort((a, b) => a - b);
  return {
    medianMs: rounded(durations[Math.floor(durations.length / 2)] ?? 0),
    minMs: rounded(durations[0] ?? 0),
    maxMs: rounded(durations[durations.length - 1] ?? 0),
    samples: samples.map((sample) => ({ ...sample, durationMs: rounded(sample.durationMs) })),
  };
}

function dataset(scale: BenchmarkScale, directory: string): WorkbenchData {
  const data = emptyWorkbenchData();
  data.projects.push({ id: "project", name: "Synthetic history", path: directory, createdAt: 1 });
  const body = "a".repeat(scale.messageBytes);
  for (let sessionIndex = 0; sessionIndex < scale.sessions; sessionIndex++) {
    const sessionId = `session-${sessionIndex}`;
    data.sessions.push({
      id: sessionId,
      projectId: "project",
      backend: "codex",
      title: `Synthetic session ${sessionIndex}`,
      titleSource: "manual",
      model: "",
      permissionMode: "auto-edit",
      status: "idle",
      createdAt: 1,
      updatedAt: 1,
      messages: Array.from({ length: scale.messagesPerSession }, (_, messageIndex) => {
        const prefix = `${sessionId}/message-${messageIndex}:`;
        return {
          id: `${sessionId}-message-${messageIndex}`,
          role: messageIndex % 2 === 0 ? ("user" as const) : ("assistant" as const),
          text: prefix + body.slice(0, scale.messageBytes - prefix.length),
          createdAt: messageIndex + 1,
        };
      }),
    });
  }
  return data;
}

/** Validation is outside measured intervals and checks every retained message. */
function verify(expected: WorkbenchData, restored: WorkbenchData): void {
  if (restored.sessions.length !== expected.sessions.length)
    throw new Error("Benchmark lost a session");
  for (let sessionIndex = 0; sessionIndex < expected.sessions.length; sessionIndex++) {
    const session = expected.sessions[sessionIndex]!;
    const loaded = restored.sessions[sessionIndex]!;
    if (loaded.id !== session.id || loaded.messages.length !== session.messages.length)
      throw new Error(`Benchmark changed session ${sessionIndex}`);
    for (let messageIndex = 0; messageIndex < session.messages.length; messageIndex++) {
      const message = session.messages[messageIndex]!;
      const retained = loaded.messages[messageIndex]!;
      if (
        retained.id !== message.id ||
        retained.role !== message.role ||
        retained.text !== message.text ||
        retained.createdAt !== message.createdAt
      )
        throw new Error(`Benchmark changed session ${sessionIndex} message ${messageIndex}`);
    }
  }
}

async function loadSample(
  directory: string,
  diagnostics: WorkbenchPerformance,
  expected: WorkbenchData,
): Promise<Measurement> {
  const result = await measure(() => new WorkbenchStore(directory, diagnostics).load());
  verify(expected, result.value);
  return result.measurement;
}

function cloneSample(data: WorkbenchData): Measurement {
  const result = measureSync(() => structuredClone(data));
  verify(data, result.value);
  return result.measurement;
}

function serializationSample(data: WorkbenchData, expectedFileBytes: number): Measurement {
  const result = measureSync(() => JSON.stringify(data));
  if (Buffer.byteLength(result.value, "utf8") + 1 !== expectedFileBytes)
    throw new Error("Benchmark serialization changed snapshot size");
  return result.measurement;
}

async function benchmarkScale(scale: BenchmarkScale) {
  const directory = path.resolve(await mkdtemp(path.join(os.tmpdir(), "oint-history-benchmark-")));
  if (
    path.dirname(directory) !== path.resolve(os.tmpdir()) ||
    !path.basename(directory).startsWith("oint-history-benchmark-")
  )
    throw new Error("Unexpected history benchmark cleanup target");
  try {
    const data = dataset(scale, directory);
    // Creating the dataset and seeding the file are excluded from timings.
    const seed = new WorkbenchStore(directory, new WorkbenchPerformance({ enabled: false }));
    await seed.save(data);
    const fileBytes = (await stat(seed.filePath)).size;
    const heapUsedBaselineBytes = process.memoryUsage().heapUsed;
    const diagnostics = new WorkbenchPerformance({ enabled: true });
    const firstLoad: Measurement[] = [];
    const nextLoad: Measurement[] = [];
    const save: Measurement[] = [];
    const clone: Measurement[] = [];
    const serialize: Measurement[] = [];
    for (let iteration = 0; iteration < iterations; iteration++) {
      firstLoad.push(await loadSample(directory, diagnostics, data));
      nextLoad.push(await loadSample(directory, diagnostics, data));
      const write = await measure(() => new WorkbenchStore(directory, diagnostics).save(data));
      save.push(write.measurement);
      clone.push(cloneSample(data));
      serialize.push(serializationSample(data, fileBytes));
    }
    // Check the actual persisted file after the final save, outside measured intervals.
    verify(data, await seed.load());
    const measurements = [...firstLoad, ...nextLoad, ...save, ...clone, ...serialize];
    return {
      scale: scale.name,
      sessions: scale.sessions,
      messages: scale.sessions * scale.messagesPerSession,
      messageBytes: scale.messageBytes,
      fileBytes,
      fileMiB: rounded(fileBytes / 1024 ** 2),
      heapUsedBaselineBytes,
      heapUsedMaxSampleBytes: Math.max(
        heapUsedBaselineBytes,
        ...measurements.flatMap((sample) => [
          sample.heapUsedBeforeBytes,
          sample.heapUsedAfterBytes,
        ]),
      ),
      firstLoad: summary(firstLoad),
      nextLoad: summary(nextLoad),
      save: summary(save),
      structuredClone: summary(clone),
      serialization: summary(serialize),
      storeMetrics: diagnostics.snapshot().metrics,
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

it.skipIf(process.env.OINT_HISTORY_BENCHMARK !== "1")(
  "measures synthetic history persistence without changing production storage",
  async () => {
    const results = [];
    for (const scale of scales) results.push(await benchmarkScale(scale));
    const report = {
      schemaVersion: 1,
      capturedAt: new Date().toISOString(),
      runtime: process.version,
      platform: process.platform,
      architecture: process.arch,
      logicalCpus: os.cpus().length,
      iterations,
      method: {
        dataset: "Synthetic ASCII user/assistant text; no tools or attachments",
        firstLoad: "Fresh WorkbenchStore instance after file seeding; OS page cache is not cleared",
        nextLoad: "Another fresh WorkbenchStore instance reading the same file",
        timings: "Setup, message verification, heap sampling and report I/O are excluded",
        diagnostics: "Opt-in store phase metrics enabled for measured persistence",
        heap: "V8 heap samples in a Vitest Node process; automatic GC, not guaranteed peak memory",
        scope:
          "Main-process persistence only; does not measure Electron first paint or IPC cloning",
      },
      results,
    };
    const destination = path.resolve(
      process.env.OINT_HISTORY_BENCHMARK_REPORT || ".slim/history-benchmark/report.json",
    );
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    expect(results.map((result) => result.messages)).toEqual([100, 3000, 24000]);
    for (const result of results) {
      expect(result.fileBytes).toBeGreaterThan(0);
      expect(result.firstLoad.samples).toHaveLength(iterations);
      expect(result.storeMetrics["store.save.serialize"]?.count).toBe(iterations);
    }
  },
  120_000,
);
