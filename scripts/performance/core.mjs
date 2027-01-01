import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { cpus, totalmem } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { summarizeSamples } from "./statistics.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const argumentsByName = new Map(process.argv.slice(2).map((argument) => {
  const [name, ...value] = argument.replace(/^--/, "").split("=");
  return [name, value.join("=")];
}));
if (argumentsByName.has("help")) {
  process.stdout.write("node --expose-gc scripts/performance/core.mjs [--baseline=v1.2.0] [--samples=9] [--scale=1] [--output=logs/performance/core.json]\n");
  process.exit(0);
}
const baseline = argumentsByName.get("baseline") || "v1.2.0";
const samples = Number(argumentsByName.get("samples") || 9);
const scale = Number(argumentsByName.get("scale") || 1);
assert(Number.isInteger(samples) && samples >= 3 && samples <= 101, "--samples must be an integer from 3 to 101");
assert(Number.isFinite(scale) && scale > 0, "--scale must be positive");
const output = path.resolve(root, argumentsByName.get("output") || `logs/performance/core-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
const git = (...argumentsList) => execFileSync("git", argumentsList, { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
const baselineCommit = git("rev-parse", "--verify", "--end-of-options", `${baseline}^{commit}`).trim();
const baselines = JSON.parse(await readFile(new URL("./baselines.json", import.meta.url), "utf8"));
const comparisonKind = baselineCommit === baselines.code.commit ? "current-round-start" : baselineCommit === baselines.historicalMicrobenchmark.commit ? "historical-reference-not-current-round" : "custom-reference";
const workingTreeHead = git("rev-parse", "HEAD").trim();
const baselineHasUtf8Helper = git("ls-tree", "--name-only", baselineCommit, "--", "src/utf8.ts").trim() === "src/utf8.ts";
const sourceCache = new Map();
const sourceHashes = { baseline: {}, workingTree: {} };
const nativeTextEncoder = globalThis.TextEncoder;
let counters;

const resetCounters = () => {
  counters = { maps: 0, mapEntriesWritten: 0, objectKeysArrays: 0, objectEntriesArrays: 0, objectEntriesTuples: 0, encoders: 0, encodedBuffers: 0, encodedBytes: 0, taskChildReads: 0 };
};
resetCounters();
class CountingMap extends Map {
  constructor(...values) {
    super(...values);
    counters.maps += 1;
  }
  set(key, value) {
    counters.mapEntriesWritten += 1;
    return super.set(key, value);
  }
}
class CountingTextEncoder extends nativeTextEncoder {
  constructor() {
    super();
    counters.encoders += 1;
  }
  encode(value) {
    const bytes = super.encode(value);
    counters.encodedBuffers += 1;
    counters.encodedBytes += bytes.length;
    return bytes;
  }
}
globalThis.__ointBenchmarkConstructors = {
  Map: CountingMap,
  TextEncoder: CountingTextEncoder,
  Object: new Proxy(Object, {
    get(target, property) {
      if (property === "keys") return (value) => { counters.objectKeysArrays += 1; return Object.keys(value); };
      if (property === "entries") return (value) => {
        const entries = Object.entries(value);
        counters.objectEntriesArrays += 1;
        counters.objectEntriesTuples += entries.length;
        return entries;
      };
      return Reflect.get(target, property);
    },
  }),
};

async function sourceFor(variant, filename) {
  const key = `${variant}:${filename}`;
  if (!sourceCache.has(key)) {
    sourceCache.set(key, (async () => {
      const source = variant === "baseline" ? git("show", `${baselineCommit}:${filename}`) : await readFile(path.join(root, filename), "utf8");
      sourceHashes[variant][filename] = createHash("sha256").update(source).digest("hex");
      return source;
    })());
  }
  return sourceCache.get(key);
}

function dataModule(source, identity) {
  return `data:text/javascript;base64,${Buffer.from(source).toString("base64")}#${identity}`;
}

function instrumentation(source) {
  return ["Map", "Object", "TextEncoder"].filter((name) => new RegExp(`\\b${name}\\b`).test(source))
    .map((name) => `const ${name} = globalThis.__ointBenchmarkConstructors.${name};`).join("\n");
}

function createLoader(variant, instrumented = false) {
  const cache = new Map();
  const identity = `${variant}-${instrumented ? "counts" : "timing"}`;
  async function loadUrl(filename) {
    if (cache.has(filename)) return cache.get(filename);
    const pending = (async () => {
      if (filename === "src/i18n.ts") return dataModule('export const locale = () => "zh-CN"; export const t = (key) => key;', identity);
      const source = await sourceFor(variant, filename);
      if (filename === "src/workbench.ts") {
        const declaration = source.match(/export const NATIVE_TRANSCRIPT_MESSAGE_PREFIX = [^;]+;/)?.[0];
        assert(declaration, "workbench native prefix declaration was not found");
        return dataModule(declaration, identity);
      }
      let stripped = stripTypeScriptTypes(source, { mode: "strip" });
      const imports = [...stripped.matchAll(/(\b(?:import|export)\s+[^;]*?\s+from\s*)(["'])([^"']+)\2/g)];
      for (const imported of imports.reverse()) {
        const specifier = imported[3];
        assert(specifier.startsWith("."), `unsupported runtime import: ${specifier} in ${filename}`);
        let dependency = path.posix.normalize(path.posix.join(path.posix.dirname(filename), specifier));
        if (!path.posix.extname(dependency)) dependency += ".ts";
        const url = await loadUrl(dependency);
        stripped = stripped.slice(0, imported.index) + imported[1] + JSON.stringify(url) + stripped.slice(imported.index + imported[0].length);
      }
      if (instrumented) stripped = instrumentation(stripped) + "\n" + stripped;
      return dataModule(stripped, `${identity}-${filename}`);
    })();
    cache.set(filename, pending);
    return pending;
  }
  return async (filename) => import(await loadUrl(filename));
}

async function loadFunctions(variant, instrumented) {
  const load = createLoader(variant, instrumented);
  const records = await load("src/records.ts");
  const overview = await load("src/workspace/overview.ts");
  const agents = await load("src/workspace/status/agents.ts");
  let byteLength;
  if (variant === "baseline" && !baselineHasUtf8Helper) {
    const source = await sourceFor(variant, "src/collaboration/native/types.ts");
    const expression = source.match(/const size = ([^;]+);/)?.[1];
    assert(expression, "baseline nativeMessages UTF-8 size expression was not found");
    let stripped = stripTypeScriptTypes(`export const byteLength = ${expression};`, { mode: "strip" });
    if (instrumented) stripped = instrumentation(stripped) + "\n" + stripped;
    byteLength = (await import(dataModule(stripped, `baseline-byteLength-${instrumented}`))).byteLength;
  } else {
    byteLength = (await load("src/utf8.ts")).utf8Bytes;
  }
  return { reuseRows: records.reuseRows, reconcileOverview: overview.reconcileOverview, statusAgents: agents.statusAgents, byteLength };
}

function session(position) {
  return { id: `session-${position}`, projectId: `project-${position % 16}`, title: `Session ${position}`, backend: "codex", model: "gpt-5", reasoningEffort: "medium", permissionMode: "default", sessionMode: "default", executionMode: "native", status: "completed", createdAt: position, updatedAt: position + 1, archived: false, collaborationRootId: null };
}

function overviewFixture() {
  const previous = {
    runtimeId: "fixture-runtime", sequence: 1,
    projects: Array.from({ length: 16 }, (_, position) => ({ id: `project-${position}`, name: `Project ${position}`, path: `C:/fixture/${position}`, icon: "code" })),
    sessions: Array.from({ length: 4_000 }, (_, position) => session(position)),
    collaboration: Array.from({ length: 64 }, (_, position) => ({ rootId: "root", sessionId: `agent-${position}`, name: `Agent ${position}`, backend: "codex", member: true, stopped: false, status: "completed" })),
  };
  const incoming = structuredClone(previous);
  incoming.sequence += 1;
  incoming.sessions.at(-1).status = "running";
  incoming.sessions.at(-1).updatedAt += 1;
  return { previous, incoming };
}

function collaborationFixture(instrumented = false) {
  const agents = Array.from({ length: 256 }, (_, position) => ({ id: `agent-${position}`, parent: position < 16 ? "root" : `agent-${Math.floor(position / 16) - 1}`, name: `Agent ${position}`, backend: "codex", model: "gpt-5", member: true, stopped: false, cwd: "C:/fixture", status: position % 3 ? "completed" : "running" }));
  const tasks = Array.from({ length: 2_048 }, (_, position) => ({ taskId: `task-${position}`, parent: "root", childSessionId: `agent-${position % agents.length}`, requestId: `request-${position}`, task: "Review changes", status: "completed", result: "Done", turn: `turn-${position}`, createdAt: position, finishedAt: position + 1, notify: false, prompt: "Review changes", fingerprint: "fixture", freshContext: false, restart: false }));
  if (instrumented) {
    for (const task of tasks) {
      const child = task.childSessionId;
      Object.defineProperty(task, "childSessionId", { enumerable: true, get: () => { counters.taskChildReads += 1; return child; } });
    }
  }
  const nativeAgents = Array.from({ length: 128 }, (_, position) => ({ id: `native-${position}`, owner: `agent-${position}`, backend: "codex", model: "gpt-5", parentId: "", parentToolId: "", name: `Native ${position}`, instruction: "Review changes", status: position % 3 ? "completed" : "running", startedAt: position, updatedAt: position + 1, truncated: false }));
  return { root: "root", agents, tasks, nativeAgents, mailbox: [], board: [], receipts: [] };
}

const rows = Array.from({ length: 10_000 }, (_, position) => session(position));
const copiedRows = structuredClone(rows);
const workspace = overviewFixture();
const collaboration = collaborationFixture();
const countedCollaboration = collaborationFixture(true);
const mixedText = "中" + "x".repeat(8_191);
const fixtures = [
  { name: "reuseRows.unchanged-10000", sample: { rows: rows.length, fieldsPerRow: Object.keys(rows[0]).length, freshObjects: true }, iterations: 40, operation: (implementation) => () => implementation.reuseRows(rows, copiedRows, (row) => row.id), consume: (result) => result.length },
  { name: "reconcileOverview.one-change-4000", sample: { projects: 16, sessions: 4_000, memberships: 64, changedSessions: 1, freshObjects: true }, iterations: 80, operation: (implementation) => () => implementation.reconcileOverview(workspace.previous, workspace.incoming), consume: (result) => result.sessions.length },
  { name: "statusAgents.256-agents-2048-tasks", sample: { agents: 256, tasks: 2_048, nativeAgents: 128 }, iterations: 40, operation: (implementation, instrumented) => () => implementation.statusAgents(instrumented ? countedCollaboration : collaboration, "root"), consume: (result) => result.length },
  ...[256, 8_192].map((length) => {
    const text = "x".repeat(length);
    return { name: `utf8Bytes.ascii-${length}`, sample: { codeUnits: text.length, utf8Bytes: length, text: "ASCII" }, iterations: 10_000, operation: (implementation, variant) => () => implementation.byteLength(text, variant), consume: (result) => result };
  }),
  { name: "utf8Bytes.mixed-8192", sample: { codeUnits: mixedText.length, utf8Bytes: new nativeTextEncoder().encode(mixedText).length, text: "non-ASCII at start then ASCII" }, iterations: 10_000, operation: (implementation, variant) => () => implementation.byteLength(mixedText, variant), consume: (result) => result },
];

const implementations = {
  baseline: await loadFunctions("baseline", false),
  workingTree: await loadFunctions("workingTree", false),
};
const strategies = {
  baseline: { baseline: true, workingTree: false },
  workingTree: { baseline: false, workingTree: false },
  regexCandidate: { baseline: false, workingTree: true },
};
const countedImplementations = { baseline: await loadFunctions("baseline", true), workingTree: await loadFunctions("workingTree", true) };
for (const text of ["", "ASCII", "中文", "🙂", "a\ud800z", "a\udc00z", "é"]) {
  assert.equal(implementations.baseline.byteLength(text), implementations.workingTree.byteLength(text));
}
const singletonEncoder = new nativeTextEncoder();
function candidateUtf8Bytes(value, candidate) {
  if (candidate === "singleton") return singletonEncoder.encode(value).length;
  if (candidate === "regex") return !/[^\x00-\x7f]/.test(value) ? value.length : singletonEncoder.encode(value).length;
  return implementations.workingTree.byteLength(value);
}
for (const text of ["", "ASCII", "中文", "🙂", "a\ud800z", "a\udc00z", "é"]) {
  for (const candidate of ["regex", "singleton"]) {
    assert.equal(implementations.baseline.byteLength(text), candidateUtf8Bytes(text, candidate), `${candidate} UTF-8 bytes for ${JSON.stringify(text)}`);
  }
}

const median = (values) => summarizeSamples(values).p50;
const reduced = (before, after) => before === 0 ? null : (before - after) / before * 100;
let checksum = 0;
function timedBatch(operation, consume, iterations) {
  let consumed = 0;
  const start = performance.now();
  for (let iteration = 0; iteration < iterations; iteration += 1) consumed += consume(operation());
  const elapsed = performance.now() - start;
  checksum += consumed;
  return elapsed / iterations;
}
const results = [];
for (const fixture of fixtures) {
  const operations = Object.fromEntries(Object.entries(implementations).map(([variant, implementation]) => [variant, fixture.operation(implementation, strategies[variant].baseline)]));
  if (fixture.name.startsWith("utf8Bytes.")) {
    const value = fixture.name === "utf8Bytes.mixed-8192" ? mixedText : "x".repeat(fixture.sample.codeUnits);
    operations.regexCandidate = () => candidateUtf8Bytes(value, "regex");
    operations.singletonEncoder = () => candidateUtf8Bytes(value, "singleton");
  }
  if (!fixture.name.startsWith("utf8Bytes.")) assert.deepStrictEqual(operations.baseline(), operations.workingTree(), `${fixture.name} must preserve its output`);
  else for (const operation of Object.values(operations)) assert.equal(operation(), fixture.sample.utf8Bytes ?? fixture.sample.codeUnits, `${fixture.name} byte length`);
  const iterations = Math.max(1, Math.round(fixture.iterations * scale));
  const warmupIterations = Math.max(20, Math.min(iterations, 100));
  for (const variant of ["baseline", "workingTree"]) timedBatch(operations[variant], fixture.consume, warmupIterations);
  const timings = { baseline: [], workingTree: [], ...(fixture.name.startsWith("utf8Bytes.") ? { regexCandidate: [], singletonEncoder: [] } : {}) };
  for (let sample = 0; sample < samples; sample += 1) {
    const variants = Object.keys(timings);
    const order = sample % 2 ? variants.toReversed() : variants;
    for (const variant of order) {
      globalThis.gc?.();
      timings[variant].push(timedBatch(operations[variant], fixture.consume, iterations));
    }
  }
  const allocations = {};
  for (const [variant, implementation] of Object.entries(countedImplementations)) {
    resetCounters();
    const result = fixture.operation(implementation, true)();
    assert.deepStrictEqual(result, operations[variant]());
    allocations[variant] = { ...counters };
  }
  if (fixture.name.startsWith("utf8Bytes.")) {
    for (const candidate of ["regexCandidate", "singletonEncoder"]) {
      resetCounters();
      const value = fixture.name === "utf8Bytes.mixed-8192" ? mixedText : "x".repeat(fixture.sample.codeUnits);
      const strategy = candidate === "regexCandidate" ? "regex" : "singleton";
      assert.equal(candidateUtf8Bytes(value, strategy), fixture.sample.utf8Bytes ?? fixture.sample.codeUnits);
      allocations[candidate] = { ...counters };
      if (strategy === "singleton" || strategy === "regex" && fixture.name === "utf8Bytes.mixed-8192") {
        allocations[candidate].encodedBuffers = 1;
        allocations[candidate].encodedBytes = fixture.sample.utf8Bytes;
      }
    }
  }
  const before = median(timings.baseline);
  const after = median(timings.workingTree);
  const millisecondsPerOperation = Object.fromEntries(Object.entries(timings).map(([variant, values]) => [variant, summarizeSamples(values)]));
  const elapsedReductionPercent = Object.fromEntries(Object.entries(timings).filter(([variant]) => variant !== "baseline").map(([variant, values]) => [variant, reduced(before, median(values))]));
  const speedupAtP50 = Object.fromEntries(Object.entries(millisecondsPerOperation).filter(([variant]) => variant !== "baseline").map(([variant, measurement]) => [variant, measurement.p50 > 0 ? before / measurement.p50 : null]));
  const speedupAtP95 = Object.fromEntries(Object.entries(millisecondsPerOperation).filter(([variant]) => variant !== "baseline").map(([variant, measurement]) => [variant, measurement.p95 > 0 ? millisecondsPerOperation.baseline.p95 / measurement.p95 : null]));
  const result = { name: fixture.name, sample: fixture.sample, iterationsPerSample: iterations, warmupIterations, samples, millisecondsPerOperation, elapsedReductionPercent, speedupAtP50, speedupAtP95, nativeAllocationCountersPerOperation: allocations };
  results.push(result);
  process.stdout.write(`${fixture.name}: ${Object.entries(millisecondsPerOperation).map(([variant, measurement]) => `${variant}=${measurement.median.toFixed(6)} ms/op`).join("; ")}\n`);
}

const report = {
  schemaVersion: 2,
  createdAt: new Date().toISOString(),
  baseline: { ref: baseline, commit: baselineCommit, comparisonKind },
  workingTree: { head: workingTreeHead, sourceHashes: sourceHashes.workingTree },
  baselineSourceHashes: sourceHashes.baseline,
  environment: { node: process.version, platform: process.platform, architecture: process.arch, processor: cpus()[0]?.model, logicalProcessors: cpus().length, totalMemoryBytes: totalmem(), explicitGarbageCollection: typeof globalThis.gc === "function" },
  methodology: { order: "alternating baseline/working-tree batches", statistic: "p50 (median) and nearest-rank p95 of per-operation batch averages, not individual operation latency percentiles", p50: "middle observation; average of two middle observations for even sample counts", p95: "sorted observations at ceil(0.95 * n) - 1; a small n makes this close to or equal to the maximum", speedup: "baseline percentile / candidate percentile for the same fixture; not a whole-application speedup", counters: "separate untimed instrumented calls; native API calls and output buffer bytes, not heap size", baselineUtf8: baselineHasUtf8Helper ? "actual src/utf8.ts helper from baseline git source" : "size function expression extracted from nativeMessages in baseline git source", stubs: ["workbench native prefix only, sourced from each revision", "i18n fixed locale; generated names never use translated fallback"] },
  limitations: ["Node/V8 isolates TypeScript hotspots; this is not NSH VM, desktop startup, frame-rate, CLI, network or whole-app memory measurement.", "Source modules are loaded from git show and the working tree; type stripping and minimal unrelated bridge/i18n stubs run outside timing.", "Fresh incoming DTO fixtures are prepared before timing. Transport, cloning, native rendering and locale changes are excluded.", "Counters cover Map construction/writes, Object.keys/entries arrays and TextEncoder buffers only; they are not total JS allocations or process memory.", "ASCII TextEncoder buffer avoidance does not imply faster execution for every text length; negative reduction means a measured slowdown.", "Fixture sizes are benchmark samples, not new application defaults. Machine-specific timings are not portable guarantees."],
  checksum,
  results,
};
await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, JSON.stringify(report, null, 2) + "\n");
process.stdout.write(`Raw report: ${path.relative(root, output)}\n`);
