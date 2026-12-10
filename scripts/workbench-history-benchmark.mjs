import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";

const repository = path.resolve(import.meta.dirname, "..");
const runner = path.join(repository, "node_modules", "vitest", "vitest.mjs");
const report = path.join(repository, ".slim", "history-benchmark", "report.json");
const child = spawn(
  process.execPath,
  [
    runner,
    "run",
    "--project=node",
    "src/main/workbench/history-benchmark.test.ts",
    "--maxWorkers=1",
  ],
  {
    cwd: repository,
    env: {
      ...process.env,
      OINT_PERF: "1",
      OINT_HISTORY_BENCHMARK: "1",
      OINT_HISTORY_BENCHMARK_REPORT: report,
    },
    stdio: "inherit",
    windowsHide: true,
  },
);

child.once("error", (error) => {
  console.error(`Unable to start history benchmark: ${error.message}`);
  process.exitCode = 1;
});
child.once("exit", async (code, signal) => {
  if (signal) console.error(`History benchmark interrupted by ${signal}`);
  process.exitCode = code ?? 1;
  if (code !== 0) return;
  try {
    const summary = JSON.parse(await readFile(report, "utf8"));
    if (summary.schemaVersion !== 1 || !Array.isArray(summary.results))
      throw new Error("The history benchmark did not produce a valid report");
    console.table(
      summary.results.map((result) => ({
        scale: result.scale,
        sessions: result.sessions,
        messages: result.messages,
        fileMiB: result.fileMiB,
        firstLoadMs: result.firstLoad.medianMs,
        nextLoadMs: result.nextLoad.medianMs,
        saveMs: result.save.medianMs,
        cloneMs: result.structuredClone.medianMs,
        serializeMs: result.serialization.medianMs,
        sampledHeapMiB: Math.round((result.heapUsedMaxSampleBytes / 1024 ** 2) * 1000) / 1000,
      })),
    );
    console.log(`History benchmark report: ${report}`);
  } catch (error) {
    console.error(`Unable to read history benchmark report: ${error.message}`);
    process.exitCode = 1;
  }
});
