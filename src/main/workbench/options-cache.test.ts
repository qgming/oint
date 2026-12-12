import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BackendId, BackendInfo, BackendOptions } from "@/shared/workbench";
import * as nativeProcesses from "./adapters/process";
import { BackendMetadataCache, configureBackendMetadataCache } from "./backend-metadata-cache";
import { CommandSourceWatcher } from "./command-sources";
import { backendInfo } from "./discovery";
import * as contexts from "./metadata-context";
import {
  configureMetadataScheduler,
  MetadataScheduler,
  sharedMetadataScheduler,
} from "./metadata-scheduler";
import {
  type BackendOptionSourcesState,
  cachedBackendOptions,
  captureBackendOptionRecovery,
  disposeBackendOptions,
  readBackendOptions,
  subscribeBackendOptions,
} from "./options";
import { defaultWorkbenchSettings } from "./store";

const DAY = 24 * 60 * 60 * 1000;
const directories: string[] = [];
const caches: BackendMetadataCache[] = [];
const gates = new Set<string>();
const releases = new Set<() => void>();
const subscriptions: Array<() => void> = [];

const protocol = String.raw`
const fs=require('node:fs');const path=require('node:path');
const root=__dirname;const log=path.join(root,'launches.jsonl');
const runs=fs.existsSync(log)?fs.readFileSync(log,'utf8').trim().split('\n').filter(Boolean).length:0;
const run=runs+1;
fs.appendFileSync(log,JSON.stringify({run,cwd:process.cwd()})+'\n');
const config=path.join(process.cwd(),'.pi','settings.json');
const selected=JSON.parse(fs.readFileSync(config,'utf8')).model;
if(fs.existsSync(path.join(root,'touch-config')))fs.writeFileSync(config,JSON.stringify({model:selected+'-native-'+run}));
if(fs.existsSync(path.join(root,'touch-auth')))fs.writeFileSync(path.join(process.env.PI_CODING_AGENT_DIR,'auth.json'),'native-token-'+run);
const send=m=>process.stdout.write(JSON.stringify(m)+'\n');
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);
 const response=data=>send({id:m.id,type:'response',success:true,data});
 if(m.type==='get_state')response({model:{provider:'native',id:selected}});
 if(m.type==='get_available_models'){
  const finish=()=>{
   if(fs.existsSync(path.join(root,'fail')))send({id:m.id,type:'response',success:false,error:'Catalog offline'});
   else response({models:[{provider:'native',id:selected,name:selected,headers:{Authorization:'do-not-cache'}}]});
  };
  const gate=path.join(root,'hold-'+run);
  if(!fs.existsSync(gate))finish();
  else{const timer=setInterval(()=>{if(!fs.existsSync(gate)){clearInterval(timer);finish();}},10);}
 }
});
`;

interface Launch {
  run: number;
  cwd: string;
  overlapping: boolean;
}

async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-options-cache-"));
  directories.push(directory);
  const executable = path.join(directory, "cli.cjs");
  const project = path.join(directory, "project");
  const worktree = path.join(directory, "worktree");
  const piHome = path.join(directory, "pi-home");
  const cacheDirectory = path.join(directory, "metadata");
  await Promise.all(
    [path.join(project, ".pi"), path.join(worktree, ".pi"), piHome].map((target) =>
      mkdir(target, { recursive: true }),
    ),
  );
  await Promise.all([
    writeFile(executable, protocol),
    writeFile(path.join(project, ".pi", "settings.json"), '{"model":"initial"}'),
    writeFile(path.join(worktree, ".pi", "settings.json"), '{"model":"worktree"}'),
  ]);
  vi.stubEnv("PI_CODING_AGENT_DIR", piHome);
  vi.stubEnv("CODEX_HOME", path.join(directory, "codex-home"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(directory, "claude-home"));
  vi.stubEnv("XDG_CONFIG_HOME", path.join(directory, "config-home"));
  vi.stubEnv("XDG_DATA_HOME", path.join(directory, "data-home"));
  const cache = await BackendMetadataCache.open(cacheDirectory);
  caches.push(cache);
  configureBackendMetadataCache(cache);
  const active = new Set<ChildProcessWithoutNullStreams>();
  const overlapping: boolean[] = [];
  const spawnOwned = nativeProcesses.spawnOwned;
  vi.spyOn(nativeProcesses, "spawnOwned").mockImplementation((...args) => {
    // Track the exact owned child through close, not a PID the OS can recycle.
    const overlap = active.size > 0;
    const child = spawnOwned(...args);
    active.add(child);
    overlapping.push(overlap);
    child.once("close", () => active.delete(child));
    return child;
  });
  return {
    directory,
    executable,
    project,
    worktree,
    piHome,
    cacheDirectory,
    cache,
    async launches(): Promise<Launch[]> {
      const contents = await readFile(path.join(directory, "launches.jsonl"), "utf8").catch(
        () => "",
      );
      return contents
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const launch: Omit<Launch, "overlapping"> = JSON.parse(line);
          const overlap = overlapping[launch.run - 1];
          if (overlap === undefined) throw new Error("Missing owned catalog process observation");
          return { ...launch, overlapping: overlap };
        });
    },
    async hold(run: number) {
      const gate = path.join(directory, `hold-${run}`);
      gates.add(gate);
      await writeFile(gate, "");
      return async () => {
        gates.delete(gate);
        await rm(gate, { force: true });
      };
    },
    model(value: string, cwd = project) {
      return writeFile(path.join(cwd, ".pi", "settings.json"), JSON.stringify({ model: value }));
    },
  };
}

function watch(listener: Parameters<typeof subscribeBackendOptions>[0]) {
  const stop = subscribeBackendOptions(listener);
  subscriptions.push(stop);
  return stop;
}

function options(id: string): BackendOptions {
  return {
    models: [{ id, label: id }],
    defaultModel: id,
    permissionModes: [],
    defaultPermission: "",
  };
}

function waitFor<T>(callback: () => T | Promise<T>) {
  return vi.waitFor(callback, { timeout: 12_000 });
}

function pause() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = () => {
      releases.delete(release);
      resolve();
    };
  });
  releases.add(release);
  return { promise, release };
}

function sourceState(
  test: { executable: string; project: string; worktree: string },
  backend: BackendId = "pi",
  launch: Partial<BackendInfo> = {},
): BackendOptionSourcesState {
  const settings = defaultWorkbenchSettings();
  if (backend === "antigravity") {
    settings.backends.antigravity.launchMode = launch.launchMode;
    settings.backends.antigravity.magpieExecutable = launch.magpieExecutable;
  }
  return {
    backends: [{ ...backendInfo(backend), available: true, path: test.executable, ...launch }],
    projects: [{ path: test.project }],
    sessions: [{ cwd: test.worktree }],
    settings,
  };
}

async function drainForRecovery() {
  await Promise.all([disposeBackendOptions(), sharedMetadataScheduler().close()]);
  configureMetadataScheduler();
}

afterEach(async () => {
  for (const stop of subscriptions.splice(0)) stop();
  for (const release of releases) release();
  const disposed = disposeBackendOptions();
  await Promise.all([...gates].map((gate) => rm(gate, { force: true })));
  gates.clear();
  await Promise.all([disposed, sharedMetadataScheduler().close()]);
  configureMetadataScheduler();
  configureBackendMetadataCache(undefined);
  await Promise.all(caches.splice(0).map((cache) => cache.close().catch(() => undefined)));
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const target of directories.splice(0)) {
    const resolved = path.resolve(target);
    if (
      path.dirname(resolved) !== path.resolve(os.tmpdir()) ||
      !path.basename(resolved).startsWith("oint-options-cache-")
    )
      throw new Error("Unexpected options cache cleanup target");
    await rm(resolved, { recursive: true, force: true });
  }
});

describe("persistent CLI option catalogs", () => {
  it("persists the first success and returns it after restart without a native query", async () => {
    const test = await fixture();
    const first = await readBackendOptions("pi", test.executable, test.project);
    expect(first.defaultModel).toBe("native/initial");
    const persisted = JSON.parse(await readFile(test.cache.filePath, "utf8"));
    expect(persisted.entries).toHaveLength(1);
    expect(persisted.entries[0].value.defaultModel).toBe("native/initial");
    expect(JSON.stringify(persisted)).not.toContain("do-not-cache");
    expect(persisted.entries[0].value.metadata).toBeUndefined();

    disposeBackendOptions();
    await test.cache.close();
    const reopened = await BackendMetadataCache.open(test.cacheDirectory);
    caches.push(reopened);
    configureBackendMetadataCache(reopened);
    const validation = vi.spyOn(contexts, "metadataContext");
    const cached = await readBackendOptions("pi", test.executable, test.project);
    expect(cached.models).toEqual(first.models);
    expect(cached.metadata).toMatchObject({ stale: false, refreshing: false });
    expect(validation).toHaveBeenCalledOnce();
    await validation.mock.results[0]?.value;
    await Promise.resolve();
    expect(await test.launches()).toHaveLength(1);
  }, 20_000);

  it("detects genuinely overlapping owned catalog processes", async () => {
    const test = await fixture();
    const start = () =>
      new nativeProcesses.OwnedProcess(
        nativeProcesses.spawnOwned(process.execPath, [test.executable], test.project, process.env),
      );
    const first = start();
    let second: nativeProcesses.OwnedProcess | undefined;
    try {
      await waitFor(async () => expect(await test.launches()).toHaveLength(1));
      second = start();
      await waitFor(async () => expect(await test.launches()).toHaveLength(2));
      expect((await test.launches()).map((launch) => launch.overlapping)).toEqual([false, true]);
    } finally {
      await Promise.all([first.stop(), second?.stop()]);
    }
  }, 20_000);

  it("does not mistake a stale PID reused by another process for an overlapping read", async () => {
    const test = await fixture();
    await readBackendOptions("pi", test.executable, test.project);
    // Simulate the old CLI PID being recycled by a process that is still alive.
    await writeFile(path.join(test.directory, "previous-pid"), String(process.pid));
    await readBackendOptions("pi", test.executable, test.project, true);
    expect((await test.launches()).map((launch) => launch.overlapping)).toEqual([false, false]);
  }, 20_000);

  it("shows the old project result immediately and publishes changed configuration in the background", async () => {
    const test = await fixture();
    const updates = vi.fn();
    watch(updates);
    await readBackendOptions("pi", test.executable, test.project);
    const worktree = await readBackendOptions("pi", test.executable, test.worktree);
    updates.mockClear();
    await test.model("configured");
    const old = await readBackendOptions("pi", test.executable, test.project);
    expect(old.defaultModel).toBe("native/initial");
    await waitFor(() =>
      expect(cachedBackendOptions("pi", test.executable, test.project)).toMatchObject({
        defaultModel: "native/configured",
        metadata: { stale: false, refreshing: false },
      }),
    );
    expect(cachedBackendOptions("pi", test.executable, test.worktree)?.models).toEqual(
      worktree.models,
    );
    expect(updates).toHaveBeenCalledWith(
      expect.objectContaining({
        backend: "pi",
        cwd: test.project,
        options: expect.objectContaining({ defaultModel: "native/configured" }),
      }),
    );
    expect(await test.launches()).toHaveLength(3);
    const key = contexts.metadataScopeKey("pi", test.executable, test.project);
    expect(test.cache.peek("options", key)?.value.defaultModel).toBe("native/configured");
  }, 20_000);

  it("invalidates same-path version and installation changes while retaining old choices", async () => {
    const test = await fixture();
    await readBackendOptions("pi", test.executable, test.project, false, { version: "1.8.0" });
    const prior = await readBackendOptions("pi", test.executable, test.project, false, {
      version: "1.9.0",
    });
    expect(prior.defaultModel).toBe("native/initial");
    expect(prior.metadata?.stale).toBe(true);
    await waitFor(() =>
      expect(cachedBackendOptions("pi", test.executable, test.project)?.metadata?.stale).toBe(
        false,
      ),
    );
    expect(await test.launches()).toHaveLength(2);
    await writeFile(test.executable, `${protocol}\n// upgraded installation\n`);
    await readBackendOptions("pi", test.executable, test.project, false, { version: "1.9.0" });
    await waitFor(async () => expect(await test.launches()).toHaveLength(3));
  }, 20_000);

  it("revalidates an expired catalog only when its context is read", async () => {
    const test = await fixture();
    let clock = Date.now() - DAY - 1_000;
    await test.cache.close();
    const cache = await BackendMetadataCache.open(test.cacheDirectory, { now: () => clock });
    caches.push(cache);
    configureBackendMetadataCache(cache);
    const [active, idle] = await Promise.all([
      contexts.metadataContext("pi", test.executable, test.project),
      contexts.metadataContext("pi", test.executable, test.worktree),
    ]);
    await cache.put("options", active.key, active.identity, options("native/expired"));
    await cache.put("options", idle.key, idle.identity, options("native/idle"));
    clock = Date.now();
    expect(await test.launches()).toHaveLength(0);
    const cached = await readBackendOptions("pi", test.executable, test.project);
    expect(cached.defaultModel).toBe("native/expired");
    expect(cached.metadata?.stale).toBe(true);
    await waitFor(() =>
      expect(cachedBackendOptions("pi", test.executable, test.project)).toMatchObject({
        defaultModel: "native/initial",
        metadata: { stale: false, refreshing: false },
      }),
    );
    expect((await test.launches()).map((launch) => launch.cwd)).toEqual([test.project]);
    expect(cache.peek("options", idle.key)?.value.defaultModel).toBe("native/idle");
  }, 20_000);

  it("keeps last-good choices after an offline refresh and observes background retry backoff", async () => {
    const test = await fixture();
    const first = await readBackendOptions("pi", test.executable, test.project);
    await writeFile(path.join(test.directory, "fail"), "");
    await expect(readBackendOptions("pi", test.executable, test.project, true)).rejects.toThrow(
      "Catalog offline",
    );
    const validation = vi.spyOn(contexts, "metadataContext");
    const cached = await readBackendOptions("pi", test.executable, test.project);
    expect(cached.models).toEqual(first.models);
    expect(cached.metadata).toMatchObject({
      stale: true,
      refreshing: false,
      error: "Catalog offline",
    });
    await validation.mock.results[0]?.value;
    await Promise.resolve();
    expect(await test.launches()).toHaveLength(2);
  }, 20_000);

  it("merges repeated manual refresh into one sequential follow-up and cannot persist the old query", async () => {
    const test = await fixture();
    const release = await test.hold(1);
    const ordinary = readBackendOptions("pi", test.executable, test.project);
    const completed = ordinary.catch(() => undefined);
    await waitFor(async () => expect(await test.launches()).toHaveLength(1));
    const forced = readBackendOptions("pi", test.executable, test.project, true);
    const repeated = readBackendOptions("pi", test.executable, test.project, true);
    expect(repeated).toBe(forced);
    await test.model("latest");
    const updates = vi.fn();
    watch(updates);
    await release();
    await completed;
    expect((await forced).defaultModel).toBe("native/latest");
    expect((await test.launches()).map((launch) => launch.overlapping)).toEqual([false, false]);
    expect(
      updates.mock.calls.some(([update]) => update.options.defaultModel === "native/initial"),
    ).toBe(false);
    const key = contexts.metadataScopeKey("pi", test.executable, test.project);
    expect(test.cache.peek("options", key)?.value.defaultModel).toBe("native/latest");
  }, 20_000);

  it("retries a failed cache save without another native query", async () => {
    const test = await fixture();
    await writeFile(test.cacheDirectory, "block-directory-creation");
    const first = await readBackendOptions("pi", test.executable, test.project);
    expect(first.defaultModel).toBe("native/initial");
    expect(first.metadata).toMatchObject({ stale: false, refreshing: false });
    expect(first.metadata?.error).toContain("could not be cached");
    const validation = vi.spyOn(contexts, "metadataContext");
    await readBackendOptions("pi", test.executable, test.project);
    await validation.mock.results[0]?.value;
    await Promise.resolve();
    expect(await test.launches()).toHaveLength(1);
    await rm(test.cacheDirectory);
    const later = Date.now() + 31_000;
    vi.spyOn(Date, "now").mockReturnValue(later);
    await readBackendOptions("pi", test.executable, test.project);
    await waitFor(() =>
      expect(cachedBackendOptions("pi", test.executable, test.project)?.metadata?.error).toBe(
        undefined,
      ),
    );
    expect(
      JSON.parse(await readFile(test.cache.filePath, "utf8")).entries[0].value.defaultModel,
    ).toBe("native/initial");
    expect(await test.launches()).toHaveLength(1);
  }, 20_000);

  it("rechecks configuration edited while the first catalog waits for disk persistence", async () => {
    const test = await fixture();
    watch(vi.fn());
    const observed = vi.spyOn(CommandSourceWatcher.prototype, "update");
    const saving = pause();
    const put = test.cache.put.bind(test.cache);
    const writes = vi.spyOn(test.cache, "put").mockImplementationOnce(async (...args) => {
      await saving.promise;
      return put(...args);
    });
    const first = readBackendOptions("pi", test.executable, test.project);
    await waitFor(() => expect(writes).toHaveBeenCalledOnce());
    const observations = observed.mock.calls.length;
    expect(observations).toBeGreaterThan(0);
    await test.model("edited-during-save");
    // Wait for the real debounced filesystem notification before completing save.
    await waitFor(() => expect(observed.mock.calls.length).toBeGreaterThan(observations));
    saving.release();
    await first;
    await waitFor(() =>
      expect(cachedBackendOptions("pi", test.executable, test.project)).toMatchObject({
        defaultModel: "native/edited-during-save",
        metadata: { stale: false, refreshing: false },
      }),
    );
    expect((await test.launches()).map((launch) => launch.overlapping)).toEqual([false, false]);
    const key = contexts.metadataScopeKey("pi", test.executable, test.project);
    const context = await contexts.metadataContext("pi", test.executable, test.project);
    expect(test.cache.peek("options", key)).toMatchObject({
      identity: context.identity,
      value: { defaultModel: "native/edited-during-save" },
    });
  }, 20_000);

  it("rechecks an edit delivered while an earlier validation is still walking sources", async () => {
    const test = await fixture();
    watch(vi.fn());
    await readBackendOptions("pi", test.executable, test.project);
    const observed = vi.spyOn(CommandSourceWatcher.prototype, "update");
    const walking = pause();
    const inspect = contexts.metadataContext;
    let inspected = false;
    vi.spyOn(contexts, "metadataContext").mockImplementationOnce(async (...args) => {
      const context = await inspect(...args);
      inspected = true;
      await walking.promise;
      return context;
    });
    expect((await readBackendOptions("pi", test.executable, test.project)).defaultModel).toBe(
      "native/initial",
    );
    await waitFor(() => expect(inspected).toBe(true));
    const observations = observed.mock.calls.length;
    await test.model("edited-during-validation");
    await waitFor(() => expect(observed.mock.calls.length).toBeGreaterThan(observations));
    walking.release();
    await waitFor(() =>
      expect(cachedBackendOptions("pi", test.executable, test.project)).toMatchObject({
        defaultModel: "native/edited-during-validation",
        metadata: { stale: false, refreshing: false },
      }),
    );
    expect(await test.launches()).toHaveLength(2);
    const key = contexts.metadataScopeKey("pi", test.executable, test.project);
    expect(test.cache.peek("options", key)?.value.defaultModel).toBe(
      "native/edited-during-validation",
    );
  }, 20_000);

  it("discards a catalog whose strict configuration changes mid-read and re-reads once", async () => {
    const test = await fixture();
    watch(vi.fn());
    const observed = vi.spyOn(CommandSourceWatcher.prototype, "update");
    const release = await test.hold(1);
    const ordinary = readBackendOptions("pi", test.executable, test.project);
    const rejected = ordinary.catch((error: unknown) => error);
    await waitFor(async () => expect(await test.launches()).toHaveLength(1));
    const observations = observed.mock.calls.length;
    await test.model("changed-during-query");
    await waitFor(() => expect(observed.mock.calls.length).toBeGreaterThan(observations));
    await release();
    expect(await rejected).toMatchObject({
      message: expect.stringContaining("configuration changed"),
    });
    await waitFor(() =>
      expect(cachedBackendOptions("pi", test.executable, test.project)).toMatchObject({
        defaultModel: "native/changed-during-query",
        metadata: { refreshing: false, stale: false },
      }),
    );
    expect(await test.launches()).toHaveLength(2);
    const key = contexts.metadataScopeKey("pi", test.executable, test.project);
    expect(test.cache.peek("options", key)?.value.defaultModel).toBe("native/changed-during-query");
  }, 20_000);

  it("bounds immediate retries even when the native reader rewrites strict configuration every time", async () => {
    const test = await fixture();
    watch(vi.fn());
    await readBackendOptions("pi", test.executable, test.project);
    await writeFile(path.join(test.directory, "touch-config"), "");
    await expect(readBackendOptions("pi", test.executable, test.project, true)).rejects.toThrow(
      "configuration changed",
    );
    await waitFor(() =>
      expect(cachedBackendOptions("pi", test.executable, test.project)?.metadata).toMatchObject({
        stale: true,
        refreshing: false,
        error: expect.stringContaining("configuration changed"),
      }),
    );
    // Let the debounced watcher deliver the two native writes as well.
    await new Promise((resolve) => setTimeout(resolve, 750));
    expect(await test.launches()).toHaveLength(3);
    const key = contexts.metadataScopeKey("pi", test.executable, test.project);
    expect(test.cache.peek("options", key)?.value.defaultModel).toBe("native/initial");
  }, 20_000);

  it("accepts native authentication self-writes without a refresh loop or credentials in the cache", async () => {
    const test = await fixture();
    watch(vi.fn());
    await writeFile(path.join(test.directory, "touch-auth"), "");
    await readBackendOptions("pi", test.executable, test.project);
    const key = contexts.metadataScopeKey("pi", test.executable, test.project);
    const after = await contexts.metadataContext("pi", test.executable, test.project);
    expect(test.cache.peek("options", key)?.identity).toBe(after.identity);
    await readBackendOptions("pi", test.executable, test.project);
    await new Promise((resolve) => setTimeout(resolve, 650));
    expect(await test.launches()).toHaveLength(1);
    expect(await readFile(test.cache.filePath, "utf8")).not.toContain("native-token");
  }, 20_000);

  it("recovers loaded scopes after installation failure and watches edits without rereading unchanged models", async () => {
    const test = await fixture();
    const launch = { version: "1.0.0", catalogIdentity: "confirmed-installation" };
    const updates = vi.fn();
    watch(updates);
    const first = await readBackendOptions("pi", test.executable, test.project, false, launch);
    const recover = captureBackendOptionRecovery();
    await drainForRecovery();
    expect(cachedBackendOptions("pi", test.executable, test.project)).toBeUndefined();
    updates.mockClear();
    const observed = vi.spyOn(CommandSourceWatcher.prototype, "update");
    const validated = vi.spyOn(contexts, "metadataContext");
    const state = sourceState(test, "pi", launch);
    recover(state);
    expect(cachedBackendOptions("pi", test.executable, test.project)).toMatchObject({
      models: first.models,
      metadata: first.metadata,
    });
    await waitFor(() => expect(observed).toHaveBeenCalled());
    await observed.mock.results[0]?.value;
    expect(validated.mock.calls.every((args) => args[2] === test.project)).toBe(true);
    expect(cachedBackendOptions("pi", test.executable, test.worktree)).toBeUndefined();
    expect(await test.launches()).toHaveLength(1);
    const checks = validated.mock.calls.length;
    recover(state);
    expect(validated).toHaveBeenCalledTimes(checks);

    await test.model("edited-after-recovery");
    await waitFor(() =>
      expect(cachedBackendOptions("pi", test.executable, test.project)).toMatchObject({
        defaultModel: "native/edited-after-recovery",
        metadata: { stale: false, refreshing: false },
      }),
    );
    expect(updates).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: test.project,
        options: expect.objectContaining({ defaultModel: "native/edited-after-recovery" }),
      }),
    );
    expect((await test.launches()).map((item) => item.cwd)).toEqual([test.project, test.project]);
    await drainForRecovery();
    recover(state);
    expect(cachedBackendOptions("pi", test.executable, test.project)).toBeUndefined();
  }, 20_000);

  it("recovers in-memory successful choices when the disk cache cannot supply them", async () => {
    const test = await fixture();
    await writeFile(test.cacheDirectory, "block-directory-creation");
    watch(vi.fn());
    const first = await readBackendOptions("pi", test.executable, test.project);
    expect(first.metadata?.error).toContain("could not be cached");
    const recover = captureBackendOptionRecovery();
    await drainForRecovery();
    const emptyCache = await BackendMetadataCache.open(test.cacheDirectory);
    caches.push(emptyCache);
    expect(emptyCache.entries("options")).toHaveLength(0);
    configureBackendMetadataCache(emptyCache);
    const observed = vi.spyOn(CommandSourceWatcher.prototype, "update");
    const state = sourceState(test);
    state.backends[0]!.available = false;
    recover(state);
    expect(cachedBackendOptions("pi", test.executable, test.project)).toMatchObject({
      models: first.models,
      metadata: first.metadata,
    });
    await waitFor(() => expect(observed).toHaveBeenCalled());
    await observed.mock.results[0]?.value;
    expect(await test.launches()).toHaveLength(1);
  }, 20_000);

  it("recovers last-good choices and failed-refresh backoff before retrying a new edit", async () => {
    const test = await fixture();
    const updates = vi.fn();
    watch(updates);
    const first = await readBackendOptions("pi", test.executable, test.project);
    const offline = path.join(test.directory, "fail");
    await writeFile(offline, "");
    await expect(readBackendOptions("pi", test.executable, test.project, true)).rejects.toThrow(
      "Catalog offline",
    );
    const recover = captureBackendOptionRecovery();
    await drainForRecovery();
    const observed = vi.spyOn(CommandSourceWatcher.prototype, "update");
    recover(sourceState(test));
    expect(cachedBackendOptions("pi", test.executable, test.project)).toMatchObject({
      models: first.models,
      metadata: {
        identity: first.metadata?.identity,
        updatedAt: first.metadata?.updatedAt,
        stale: true,
        refreshing: false,
        error: "Catalog offline",
      },
    });
    await waitFor(() => expect(observed).toHaveBeenCalled());
    await observed.mock.results[0]?.value;
    expect(await test.launches()).toHaveLength(2);

    await rm(offline);
    await test.model("online-after-recovery");
    await waitFor(() =>
      expect(cachedBackendOptions("pi", test.executable, test.project)).toMatchObject({
        defaultModel: "native/online-after-recovery",
        metadata: { stale: false, refreshing: false },
      }),
    );
    expect(await test.launches()).toHaveLength(3);
  }, 20_000);

  it.each([
    "disabled",
    "removed",
    "unresolved path",
    "path",
    "configured path",
    "version",
    "identity",
    "launch mode",
    "launcher",
  ] as const)("does not recover a scope invalidated by %s", async (change) => {
    const test = await fixture();
    const backend = change === "launch mode" || change === "launcher" ? "antigravity" : "pi";
    const launch = {
      version: "1.0.0",
      catalogIdentity: "confirmed-installation",
      ...(change === "launcher"
        ? { launchMode: "magpie" as const, magpieExecutable: test.executable }
        : {}),
    };
    const context = await contexts.metadataContext(backend, test.executable, test.project, launch);
    await test.cache.put("options", context.key, context.identity, options("native/retained"));
    await readBackendOptions(backend, test.executable, test.project, false, launch);
    const recover = captureBackendOptionRecovery();
    await drainForRecovery();
    const validated = vi.spyOn(contexts, "metadataContext");
    const state = sourceState(test, backend, launch);
    const info = state.backends[0]!;
    if (change === "disabled") state.settings.backends[backend].enabled = false;
    else if (change === "removed") state.projects = [];
    else if (change === "unresolved path") info.path = null;
    else if (change === "path") info.path = path.join(test.directory, "different-cli.cjs");
    else if (change === "configured path")
      state.settings.backends[backend].executable = path.join(test.directory, "different-cli.cjs");
    else if (change === "version") info.version = "2.0.0";
    else if (change === "identity") info.catalogIdentity = "changed-installation";
    else if (change === "launch mode") state.settings.backends.antigravity.launchMode = "magpie";
    else info.magpieExecutable = path.join(test.directory, "different-magpie.exe");
    recover(state);
    expect(cachedBackendOptions(backend, test.executable, test.project, launch)).toBeUndefined();
    expect(validated).not.toHaveBeenCalled();
    expect(await test.launches()).toHaveLength(0);
  });

  it("recovers a context whose first read was cancelled without publishing the retired result", async () => {
    const test = await fixture();
    const updates = vi.fn();
    watch(updates);
    const release = await test.hold(1);
    const original = readBackendOptions("pi", test.executable, test.project);
    const rejected = original.catch((error: unknown) => error);
    await waitFor(async () => expect(await test.launches()).toHaveLength(1));
    const recover = captureBackendOptionRecovery();
    await drainForRecovery();
    expect(await rejected).toMatchObject({ name: "AbortError" });
    await release();
    await test.model("resumed-first-read");
    recover(sourceState(test));
    await waitFor(() =>
      expect(cachedBackendOptions("pi", test.executable, test.project)).toMatchObject({
        defaultModel: "native/resumed-first-read",
        metadata: { stale: false, refreshing: false },
      }),
    );
    expect(
      updates.mock.calls.some(([update]) => update.options.defaultModel === "native/initial"),
    ).toBe(false);
    expect((await test.launches()).map((item) => item.overlapping)).toEqual([false, false]);
    const key = contexts.metadataScopeKey("pi", test.executable, test.project);
    expect(test.cache.peek("options", key)?.value.defaultModel).toBe("native/resumed-first-read");
  }, 20_000);

  it("cancels an in-flight native read and drains it before disposal completes", async () => {
    const test = await fixture();
    const updates = vi.fn();
    watch(updates);
    await test.hold(1);
    const request = readBackendOptions("pi", test.executable, test.project);
    const rejected = request.catch((error: unknown) => error);
    await waitFor(async () => expect(await test.launches()).toHaveLength(1));
    await disposeBackendOptions();
    expect(await rejected).toMatchObject({ name: "AbortError" });
    expect(updates).not.toHaveBeenCalled();
    expect(cachedBackendOptions("pi", test.executable, test.project)).toBeUndefined();
    expect(test.cache.entries("options")).toHaveLength(0);
  }, 20_000);

  it("retires queued contexts before they can start another native process", async () => {
    const test = await fixture();
    await sharedMetadataScheduler().close();
    configureMetadataScheduler(new MetadataScheduler(1));
    await test.hold(1);
    const first = readBackendOptions("pi", test.executable, test.project);
    const firstRejected = first.catch((error: unknown) => error);
    await waitFor(async () => expect(await test.launches()).toHaveLength(1));
    const queued = readBackendOptions("pi", test.executable, test.worktree);
    const queuedRejected = queued.catch((error: unknown) => error);
    await disposeBackendOptions();
    for (const error of await Promise.all([firstRejected, queuedRejected]))
      expect(error).toMatchObject({ name: "AbortError" });
    expect(await test.launches()).toHaveLength(1);
    expect(test.cache.entries("options")).toHaveLength(0);
  }, 20_000);

  it("cancels an OpenCode model probe without waiting for session disposal RPC", async () => {
    const test = await fixture();
    await writeFile(
      test.executable,
      String.raw`
const fs=require('node:fs');const path=require('node:path');
const send=m=>process.stdout.write(JSON.stringify({...m,jsonrpc:'2.0'})+'\n');
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);fs.appendFileSync(path.join(__dirname,'requests.jsonl'),line+'\n');
 const reply=result=>send({id:m.id,result});
 if(m.method==='initialize')reply({protocolVersion:1,agentCapabilities:{sessionCapabilities:{delete:{}}}});
 if(m.method==='session/new')reply({sessionId:'empty',configOptions:[{id:'model',category:'model',type:'select',currentValue:'first',options:[{value:'first',name:'First'},{value:'second',name:'Second'}]}]});
});
`,
    );
    const request = readBackendOptions("opencode", test.executable, test.project);
    const rejected = request.catch((error: unknown) => error);
    const requests = () =>
      readFile(path.join(test.directory, "requests.jsonl"), "utf8").catch(() => "");
    await waitFor(async () => expect(await requests()).toContain("session/set_config_option"));
    await disposeBackendOptions();
    expect(await rejected).toMatchObject({ name: "AbortError" });
    expect(await requests()).not.toContain("session/delete");
    expect(test.cache.entries("options")).toHaveLength(0);
  }, 20_000);

  it("cancels and drains Codex's independent version probe with the app-server process", async () => {
    const test = await fixture();
    await writeFile(
      test.executable,
      `
const fs=require('node:fs');const path=require('node:path');
if(process.argv.includes('--version')){
 fs.writeFileSync(path.join(__dirname,'version-pid'),String(process.pid));setInterval(()=>{},1000);
}else{
 fs.writeFileSync(path.join(__dirname,'server-pid'),String(process.pid));
 require('node:readline').createInterface({input:process.stdin}).on('line',()=>{});
}
`,
    );
    const request = readBackendOptions("codex", test.executable, test.project);
    const rejected = request.catch((error: unknown) => error);
    const pidFiles = ["version-pid", "server-pid"].map((file) => path.join(test.directory, file));
    // Both child entrypoints must have started before testing their cancellation.
    await waitFor(async () => {
      for (const file of pidFiles) expect(await readFile(file, "utf8")).toMatch(/^\d+$/);
    });
    await disposeBackendOptions();
    expect(await rejected).toMatchObject({ name: "AbortError" });
    for (const file of pidFiles) {
      const pid = Number(await readFile(file, "utf8"));
      expect(() => process.kill(pid, 0)).toThrow();
    }
    expect(test.cache.entries("options")).toHaveLength(0);
  }, 20_000);

  it("cancels OpenCode session cleanup while its delete RPC does not respond", async () => {
    const test = await fixture();
    await writeFile(
      test.executable,
      String.raw`
const fs=require('node:fs');const path=require('node:path');
const send=m=>process.stdout.write(JSON.stringify({...m,jsonrpc:'2.0'})+'\n');
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);fs.appendFileSync(path.join(__dirname,'requests.jsonl'),line+'\n');
 const reply=result=>send({id:m.id,result});
 if(m.method==='initialize')reply({protocolVersion:1,agentCapabilities:{sessionCapabilities:{delete:{}}}});
 if(m.method==='session/new')reply({sessionId:'empty',configOptions:[{id:'model',category:'model',type:'select',currentValue:'first',options:[{value:'first',name:'First'}]}]});
});
`,
    );
    const request = readBackendOptions("opencode", test.executable, test.project);
    const rejected = request.catch((error: unknown) => error);
    await waitFor(async () =>
      expect(await readFile(path.join(test.directory, "requests.jsonl"), "utf8")).toContain(
        "session/delete",
      ),
    );
    await disposeBackendOptions();
    expect(await rejected).toMatchObject({ name: "AbortError" });
    expect(test.cache.entries("options")).toHaveLength(0);
  }, 20_000);
});
