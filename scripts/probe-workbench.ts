/**
 * Real installed-CLI acceptance probe. Uses the user's CLI credentials/models.
 * Node >=22.19 strips this entry's types; Vite loads app modules and their aliases.
 *
 * node scripts/probe-workbench.ts --help
 * node scripts/probe-workbench.ts --backend codex
 * node scripts/probe-workbench.ts --delegation claude:codex
 * node scripts/probe-workbench.ts --delegation
 */
import { randomBytes } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import type { WorkbenchHost } from "../src/main/workbench/host.ts";
import type { BackendId, WorkbenchSession, WorkbenchSettings } from "../src/shared/workbench.ts";

interface Options {
  delegation: boolean;
  directions: [BackendId, BackendId][];
  backends: BackendId[];
  timeout: number;
  settings?: string;
  detectOnly: boolean;
}

const backendIds: BackendId[] = ["claude", "codex", "pi", "antigravity", "opencode"];
const help = `Real Oint CLI workbench probe (may consume the configured account's model quota).

Usage: node scripts/probe-workbench.ts [options]
  --backend claude|codex|pi|antigravity|opencode[,..]  Smoke + native resume; default all five.
  --delegation [claude:codex,...]  Verify child tool result reaches the parent.
                                  Omit the value for all twenty directions.
  --timeout SECONDS               Per turn, default 180, range 10–1800.
  --settings PATH                 Read only settings from a workbench JSON file.
                                  Defaults to OINT_HOME/cli-workbench/workbench-v1.json,
                                  then ~/.oint/cli-workbench/workbench-v1.json.
  --detect-only                  Detect paths/versions without model requests.
  --help                         Show this message.

The probe creates separate temporary projects and new app data, uses the current
CLI credentials, preserves native permissions, and rejects unexpected approvals.
No existing project/session is used. Results are retained under the printed temp
directory. Console output excludes model responses and raw authentication errors.
`;

function parseBackend(value: string): BackendId {
  if (!backendIds.includes(value as BackendId)) throw new Error(`Unsupported backend: ${value}`);
  return value as BackendId;
}

function parseOptions(args: string[]): Options {
  const options: Options = {
    delegation: false,
    directions: [],
    backends: backendIds,
    timeout: 180_000,
    detectOnly: false,
  };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--help" || arg === "-h") {
      console.log(help);
      process.exit(0);
    }
    if (arg === "--detect-only") {
      options.detectOnly = true;
      continue;
    }
    if (arg === "--delegation") {
      options.delegation = true;
      const value = args[index + 1];
      if (value && !value.startsWith("--")) {
        index++;
        options.directions = value.split(",").map((direction) => {
          const parts = direction.split(/:|->|→/);
          if (parts.length !== 2 || !parts[0] || !parts[1])
            throw new Error("Direction must be parent:child");
          const parent = parseBackend(parts[0]);
          const child = parseBackend(parts[1]);
          if (parent === child) throw new Error("Delegation must select another backend");
          return [parent, child];
        });
      }
      continue;
    }
    if (arg === "--backend" || arg === "--timeout" || arg === "--settings") {
      const value = args[++index];
      if (!value || value.startsWith("--")) throw new Error(`${arg} needs a value`);
      if (arg === "--backend") options.backends = [...new Set(value.split(",").map(parseBackend))];
      if (arg === "--settings") options.settings = path.resolve(value);
      if (arg === "--timeout") {
        const seconds = Number(value);
        if (!Number.isFinite(seconds) || seconds < 10 || seconds > 1800)
          throw new Error("Timeout must be 10–1800 seconds");
        options.timeout = seconds * 1000;
      }
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }
  if (options.delegation && !options.directions.length) {
    options.directions = backendIds.flatMap((parent) =>
      backendIds
        .filter((child) => child !== parent)
        .map((child): [BackendId, BackendId] => [parent, child]),
    );
  }
  return options;
}

function fail(message: string): never {
  throw new Error(message);
}

function safeFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/401|403|auth|api.key|credential|login|unauthorized|登录|认证/i.test(message))
    return "CLI authentication/configuration failed; inspect the CLI locally.";
  if (/quota|credit|billing|balance|余额|额度/i.test(message))
    return "The configured model account reported a quota/billing failure.";
  // Never print raw adapter errors, which may include provider URLs or credentials.
  return message.startsWith("Probe:")
    ? message
    : "CLI/probe operation failed; inspect the retained local state for details.";
}

async function deadline<T>(
  operation: Promise<T>,
  milliseconds: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function completeTurn(
  host: WorkbenchHost,
  sessionId: string,
  text: string,
  milliseconds: number,
): Promise<WorkbenchSession> {
  await host.send({ sessionId, text });
  const started = Date.now();
  const answered = new Set<string>();
  while (host.hasActiveRuns()) {
    if (Date.now() - started >= milliseconds) {
      await deadline(host.stop(sessionId), 30_000, "Probe: stop confirmation timed out.");
      fail("Probe: model turn timed out and was cancelled.");
    }
    for (const request of host.snapshot().approvals) {
      if (answered.has(request.id)) continue;
      answered.add(request.id);
      // This probe needs only a read within its isolated project. It does not
      // silently approve shell execution, network escalation or configuration edits.
      const deny = request.choices.find((choice) =>
        ["deny", "decline", "reject", "cancel", "no"].includes(choice.id),
      );
      if (!deny) {
        await deadline(
          host.stop(sessionId),
          30_000,
          "Probe: unanswered approval could not be cancelled.",
        );
        fail("Probe: encountered an interactive request without a rejection choice.");
      }
      await host.respondApproval(request.id, { choice: deny.id });
      console.log(`  rejected unexpected ${request.backend} ${request.kind} request`);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
  await host.waitForIdle();
  const session = host.snapshot().sessions.find((candidate) => candidate.id === sessionId);
  if (!session) fail("Probe: completed session disappeared.");
  if (session.status !== "idle" || session.error)
    fail("Probe: CLI turn did not complete successfully; inspect the local state.");
  return session;
}

function lastAssistant(session: WorkbenchSession): string {
  return (
    [...session.messages].reverse().find((message) => message.role === "assistant")?.text ?? ""
  );
}

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2));
  const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const loader = await createServer({
    configFile: false,
    root: repository,
    logLevel: "silent",
    resolve: { alias: { "@": path.join(repository, "src") } },
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const [hostModule, adaptersModule, discoveryModule, storeModule] = (await Promise.all([
      loader.ssrLoadModule("/src/main/workbench/host.ts"),
      loader.ssrLoadModule("/src/main/workbench/adapters/index.ts"),
      loader.ssrLoadModule("/src/main/workbench/discovery.ts"),
      loader.ssrLoadModule("/src/main/workbench/store.ts"),
    ])) as [
      typeof import("../src/main/workbench/host.ts"),
      typeof import("../src/main/workbench/adapters/index.ts"),
      typeof import("../src/main/workbench/discovery.ts"),
      typeof import("../src/main/workbench/store.ts"),
    ];
    const { createWorkbenchHost } = hostModule;
    const { createBackend } = adaptersModule;
    const { detectBackends } = discoveryModule;
    const validateSettings: typeof import("../src/main/workbench/store.ts").validateSettings =
      storeModule.validateSettings;
    let settings: WorkbenchSettings = storeModule.defaultWorkbenchSettings();
    const settingsPath =
      options.settings ??
      path.join(
        process.env.OINT_HOME || path.join(os.homedir(), ".oint"),
        "cli-workbench",
        "workbench-v1.json",
      );
    try {
      await access(settingsPath);
      const existing: unknown = JSON.parse(await readFile(settingsPath, "utf8"));
      const configured =
        typeof existing === "object" && existing !== null && "settings" in existing
          ? existing.settings
          : existing;
      const normalized =
        typeof configured === "object" && configured !== null && "backends" in configured
          ? {
              ...configured,
              backends: { ...settings.backends, ...(configured.backends as object) },
            }
          : configured;
      validateSettings(normalized);
      settings = structuredClone(normalized);
      console.log("Using backend preferences from the current workbench settings (read only).");
    } catch (error) {
      if (options.settings || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      console.log("Using detected CLI paths and each CLI's configured default model.");
    }
    const infos = await detectBackends(settings);
    for (const info of infos)
      console.log(
        `${info.id}: ${info.available ? "available" : "unavailable"}${info.available && info.version ? ` (${info.version.replace(/[^\w. /@()+-]/g, "").slice(0, 100)})` : ""}`,
      );
    if (options.detectOnly) {
      if (options.backends.some((id) => !infos.find((info) => info.id === id)?.available))
        process.exitCode = 1;
      return;
    }
    const root = await mkdtemp(path.join(os.tmpdir(), "oint-workbench-probe-"));
    console.log(`Probe projects and state: ${root}`);
    const results: { name: string; ok: boolean; elapsedMs: number; detail: string }[] = [];
    const cases: { name: string; backend: BackendId; child?: BackendId }[] = options.delegation
      ? options.directions.map(([backend, child]) => ({
          name: `${backend}-to-${child}`,
          backend,
          child,
        }))
      : options.backends.map((backend) => ({ name: `${backend}-smoke-resume`, backend }));
    for (const entry of cases) {
      const started = Date.now();
      let host: WorkbenchHost | undefined;
      let result = { name: entry.name, ok: false, elapsedMs: 0, detail: "" };
      try {
        console.log(`START ${entry.name}`);
        for (const id of [entry.backend, ...(entry.child ? [entry.child] : [])]) {
          if (!infos.find((info) => info.id === id)?.available)
            fail(`Probe: ${id} is unavailable.`);
        }
        if (
          entry.child &&
          ((entry.backend === "claude" && settings.backends.claude.permissionMode === "plan") ||
            (entry.backend === "antigravity" &&
              settings.backends.antigravity.permissionMode === "plan") ||
            (entry.backend === "opencode" && settings.backends.opencode.agent === "plan") ||
            (entry.backend === "codex" && settings.backends.codex.permissionMode === "read-only"))
        ) {
          fail(
            "Probe: the configured plan/read-only parent cannot delegate; its permissions were preserved.",
          );
        }
        const directory = path.join(root, entry.name);
        const projectPath = path.join(directory, "project");
        const dataDir = path.join(directory, "state");
        await mkdir(projectPath, { recursive: true });
        await writeFile(
          path.join(projectPath, "AGENTS.md"),
          "This is an isolated Oint acceptance probe. Follow only the task in the current message. Do not install software, use network tools, change settings, or modify project files.\n",
          "utf8",
        );
        const open = async () => {
          const current = await createWorkbenchHost({ dataDir, factory: createBackend });
          await current.saveSettings(settings);
          current.setBackends(infos);
          return current;
        };
        host = await open();
        const project = await host.addProject(projectPath);
        const session = await host.createSession({ projectId: project.id, backend: entry.backend });
        const proof = `OINT_PROOF_${randomBytes(10).toString("hex")}`;
        if (entry.child) {
          await writeFile(path.join(projectPath, "proof.txt"), `${proof}\n`, "utf8");
          const completed = await completeTurn(
            host,
            session.id,
            `Use the Oint delegation tool exactly once to delegate to backend "${entry.child}". The tool is named oint_delegate (Claude may expose it as mcp__oint__oint_delegate). ` +
              "Give the child this task: Read proof.txt in the current project with a native file tool or a read-only local command, and reply with only the complete value it contains. Do not modify files, use network tools, or delegate. " +
              'Pass files: ["proof.txt"] and expectedResult: "The exact value in proof.txt". ' +
              "Wait for the child's tool result, then reply RESULT followed by that value. Do not read proof.txt yourself or guess its contents. Do not ask the user a question.",
            options.timeout,
          );
          const state = host.snapshot();
          const tasks = state.tasks.filter((task) => task.parentSessionId === session.id);
          if (
            tasks.length !== 1 ||
            tasks[0]?.backend !== entry.child ||
            tasks[0].status !== "completed"
          )
            fail("Probe: exactly one successful child delegation was not recorded.");
          if (!tasks[0].result?.includes(proof))
            fail("Probe: the child did not return the file proof.");
          if (!lastAssistant(completed).includes(proof))
            fail("Probe: the parent did not include the returned child proof.");
          const child = state.sessions.find(
            (candidate) => candidate.id === tasks[0]?.childSessionId,
          );
          if (!child?.nativeSessionId) fail("Probe: no native child identity was recorded.");
          result.detail =
            "Real child read proof; tool result reached parent; native child identity persisted.";
        } else {
          const first = await completeTurn(
            host,
            session.id,
            `Reply with exactly ${proof}. Do not use tools, delegate, or modify files.`,
            options.timeout,
          );
          if (!lastAssistant(first).includes(proof) || !first.nativeSessionId)
            fail("Probe: initial native turn did not produce its marker/session identity.");
          const nativeId = first.nativeSessionId;
          await deadline(host.dispose(), 30_000, "Probe: first host cleanup timed out.");
          host = await open();
          const second = await completeTurn(
            host,
            session.id,
            "Repeat exactly the marker from your immediately preceding reply. Do not use tools or delegate.",
            options.timeout,
          );
          if (second.nativeSessionId !== nativeId) fail("Probe: resumed native identity changed.");
          if (!lastAssistant(second).includes(proof))
            fail("Probe: resumed CLI did not recall the previous marker.");
          result.detail = "Real response and native context recall passed after host restart.";
        }
        result.ok = true;
      } catch (error) {
        result.detail = safeFailure(error);
      } finally {
        if (host) {
          try {
            await deadline(host.dispose(), 35_000, "Probe: final process cleanup timed out.");
          } catch (error) {
            result = { ...result, ok: false, detail: safeFailure(error) };
          }
        }
        result.elapsedMs = Date.now() - started;
        results.push(result);
        console.log(
          `${result.ok ? "PASS" : "FAIL"} ${result.name} (${Math.round(result.elapsedMs / 1000)}s): ${result.detail}`,
        );
        await writeFile(
          path.join(root, "report.json"),
          `${JSON.stringify({ createdAt: new Date().toISOString(), results }, null, 2)}\n`,
          "utf8",
        );
      }
    }
    if (results.some((result) => !result.ok)) process.exitCode = 1;
    console.log(
      `${results.filter((result) => result.ok).length}/${results.length} probes passed. Report: ${path.join(root, "report.json")}`,
    );
  } finally {
    await loader.close();
  }
}

void main().catch((error: unknown) => {
  console.error(safeFailure(error));
  process.exitCode = 1;
});
