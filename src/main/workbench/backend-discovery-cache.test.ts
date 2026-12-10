import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BACKEND_IDS,
  type BackendId,
  type BackendInfo,
  type WorkbenchSettings,
} from "@/shared/workbench";
import { BackendDiscovery, type BackendProbe } from "./backend-discovery";
import { BackendMetadataCache } from "./backend-metadata-cache";
import { backendInfo } from "./discovery";
import {
  cachedInstallations,
  inspectInstallation,
  installationCacheKey,
} from "./installation-metadata";
import { configureMetadataScheduler, MetadataScheduler } from "./metadata-scheduler";
import { defaultWorkbenchSettings } from "./store";

const directories: string[] = [];
const caches: BackendMetadataCache[] = [];
const services: BackendDiscovery[] = [];
const schedulers: MetadataScheduler[] = [];
const settlePending: Array<() => void> = [];

function deferred<T>(fallback: T) {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  settlePending.push(() => resolve(fallback));
  return { promise, resolve, reject };
}

function available(id: BackendId, settings: WorkbenchSettings, version = "99.0.0"): BackendInfo {
  const preference = settings.backends[id];
  return {
    ...backendInfo(id),
    path: preference.executable,
    available: true,
    version,
    ...(id === "antigravity"
      ? {
          launchMode: preference.launchMode ?? "direct",
          ...(preference.launchMode === "magpie"
            ? { magpieExecutable: preference.magpieExecutable }
            : {}),
        }
      : {}),
  };
}

async function fixture(
  options: {
    probe?: BackendProbe;
    inspect?: typeof inspectInstallation;
    now?: () => number;
    concurrency?: number;
  } = {},
) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-discovery-cache-"));
  directories.push(directory);
  const settings = defaultWorkbenchSettings();
  for (const id of BACKEND_IDS) {
    settings.backends[id].executable = path.join(directory, `${id}.exe`);
    await writeFile(settings.backends[id].executable, `synthetic ${id} executable`);
  }
  const state = { settings, backends: BACKEND_IDS.map(backendInfo) };
  const publications: BackendInfo[][] = [];
  const host = {
    discoveryState: () => ({
      settings: structuredClone(state.settings),
      backends: structuredClone(state.backends),
      sessions: [],
    }),
    setBackends: vi.fn((backends: BackendInfo[]) => {
      state.backends = structuredClone(backends);
      publications.push(structuredClone(backends));
    }),
  };
  const cache = await BackendMetadataCache.open(directory);
  caches.push(cache);
  const scheduler = configureMetadataScheduler(new MetadataScheduler(options.concurrency ?? 2));
  schedulers.push(scheduler);
  const probe = vi.fn((id: BackendId, preferences: WorkbenchSettings, signal: AbortSignal) =>
    options.probe
      ? options.probe(id, preferences, signal)
      : Promise.resolve(available(id, preferences)),
  );
  const inspect = vi.fn(options.inspect ?? inspectInstallation);
  const service = new BackendDiscovery(host, probe, { cache, inspect, now: options.now });
  services.push(service);
  return {
    directory,
    settings,
    state,
    publications,
    host,
    cache,
    scheduler,
    probe,
    inspect,
    service,
  };
}

/** Queue tests isolate scheduler ordering from filesystem I/O latency. */
const virtualInspect: typeof inspectInstallation = async (id, settings, signal) => {
  signal?.throwIfAborted();
  return {
    info: { ...available(id, settings), available: false, version: null },
    fingerprint: JSON.stringify([id, settings.backends[id].executable]),
  };
};

afterEach(async () => {
  for (const service of services.splice(0)) service.dispose();
  for (const settle of settlePending.splice(0)) settle();
  for (const scheduler of schedulers.splice(0)) await scheduler.close();
  for (const cache of caches.splice(0)) await cache.close();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const directory of directories.splice(0)) {
    const resolved = path.resolve(directory);
    if (
      path.dirname(resolved) !== path.resolve(os.tmpdir()) ||
      !path.basename(resolved).startsWith("oint-discovery-cache-")
    )
      throw new Error("Unexpected discovery cache cleanup target");
    await rm(resolved, { recursive: true, force: true });
  }
});

describe("cached CLI installation discovery", () => {
  it("skips another native version probe after reopening an unchanged installation cache", async () => {
    const test = await fixture();
    expect(await test.service.detect(["codex"])).toMatchObject([
      { available: true, version: "99.0.0" },
    ]);
    expect(test.probe).toHaveBeenCalledOnce();
    test.service.dispose();
    await test.cache.close();
    const reopened = await BackendMetadataCache.open(test.directory);
    caches.push(reopened);
    test.state.backends = cachedInstallations(reopened, test.settings);
    const next = new BackendDiscovery(test.host, test.probe, {
      cache: reopened,
      inspect: test.inspect,
    });
    services.push(next);
    expect(await next.detect(["codex"])).toMatchObject([
      { available: true, detecting: false, version: "99.0.0" },
    ]);
    expect(test.probe).toHaveBeenCalledOnce();
    expect(test.inspect).toHaveBeenCalledTimes(3);
    await next.detect(["codex"], { force: true });
    expect(test.probe).toHaveBeenCalledTimes(2);
    expect(
      reopened.peek("installation", installationCacheKey("codex", test.settings))?.value.available,
    ).toBe(true);
  });

  it("reprobes a changed executable and rejects a deleted executable instead of trusting old cache", async () => {
    const test = await fixture();
    await test.service.detect(["codex"]);
    const original = test.state.backends.find((info) => info.id === "codex")!;
    await writeFile(test.settings.backends.codex.executable, "upgraded executable with a new size");
    const [updated] = await test.service.detect(["codex"]);
    expect(test.probe).toHaveBeenCalledTimes(2);
    expect(updated?.available).toBe(true);
    expect(updated?.catalogIdentity).not.toBe(original.catalogIdentity);
    await rm(test.settings.backends.codex.executable);
    const [missing] = await test.service.detect(["codex"]);
    expect(missing).toMatchObject({ available: false, detecting: false });
    expect(missing?.error).toContain("找不到指定的 CLI");
    await expect(test.service.verify("codex")).rejects.toThrow("找不到指定的 CLI");
    expect(test.probe).toHaveBeenCalledTimes(2);
  });

  it("invalidates a cached JavaScript CLI when its actual Node runtime changes or disappears", async () => {
    const test = await fixture();
    const entry = path.join(test.directory, "codex.mjs");
    const node = path.join(test.directory, process.platform === "win32" ? "node.exe" : "node");
    await writeFile(entry, "export {};");
    await writeFile(node, "synthetic node");
    vi.stubEnv("PATH", test.directory);
    test.settings.backends.codex.executable = entry;
    await test.service.detect(["codex"]);
    await test.service.detect(["codex"]);
    expect(test.probe).toHaveBeenCalledOnce();
    await writeFile(node, "replaced node executable with another size");
    await test.service.detect(["codex"]);
    expect(test.probe).toHaveBeenCalledTimes(2);
    await rm(node);
    await expect(test.service.verify("codex")).rejects.toThrow("Node.js");
    expect(test.probe).toHaveBeenCalledTimes(2);
  });

  it("reprobes a Magpie launcher change and does not execute a cached CLI without its launcher", async () => {
    const test = await fixture();
    const launcher = path.join(test.directory, "magpie.exe");
    await writeFile(launcher, "synthetic launcher");
    test.settings.backends.antigravity.launchMode = "magpie";
    test.settings.backends.antigravity.magpieExecutable = launcher;
    await test.service.detect(["antigravity"]);
    await test.service.detect(["antigravity"]);
    expect(test.probe).toHaveBeenCalledOnce();
    await writeFile(launcher, "upgraded launcher with changed file contents");
    await test.service.detect(["antigravity"]);
    expect(test.probe).toHaveBeenCalledTimes(2);
    await rm(launcher);
    await expect(test.service.verify("antigravity")).rejects.toThrow("Magpie");
    expect(test.probe).toHaveBeenCalledTimes(2);
  });

  it("backs off repeated missing installations and increases the delay after another failure", async () => {
    let now = 0;
    const inspect = vi.fn<typeof inspectInstallation>(async () => {
      throw new Error("missing installation");
    });
    const test = await fixture({ inspect, now: () => now });
    await test.service.detect(["codex"]);
    await test.service.detect(["codex"]);
    now = 14_999;
    await test.service.detect(["codex"]);
    expect(inspect).toHaveBeenCalledOnce();
    now = 15_000;
    await test.service.detect(["codex"]);
    expect(inspect).toHaveBeenCalledTimes(2);
    now = 44_999;
    await test.service.detect(["codex"]);
    expect(inspect).toHaveBeenCalledTimes(2);
    now = 45_000;
    await test.service.detect(["codex"]);
    expect(inspect).toHaveBeenCalledTimes(3);
    expect(test.probe).not.toHaveBeenCalled();
  });

  it("immediately rechecks a changed configured path and a manual force despite negative backoff", async () => {
    let missing = true;
    const inspect: typeof inspectInstallation = async (id, settings, signal) => {
      if (missing) throw new Error("missing installation");
      return virtualInspect(id, settings, signal);
    };
    const test = await fixture({ inspect, now: () => 1 });
    await test.service.detect(["codex"]);
    missing = false;
    await test.service.detect(["codex"]);
    expect(test.inspect).toHaveBeenCalledOnce();
    test.settings.backends.codex.executable = path.join(test.directory, "configured-new.exe");
    expect(await test.service.detect(["codex"])).toMatchObject([{ available: true }]);
    expect(test.probe).toHaveBeenCalledOnce();

    missing = true;
    await test.service.detect(["codex"], { force: true });
    const callsAfterFailure = test.inspect.mock.calls.length;
    missing = false;
    await test.service.detect(["codex"]);
    expect(test.inspect).toHaveBeenCalledTimes(callsAfterFailure);
    expect(await test.service.detect(["codex"], { force: true })).toMatchObject([
      { available: true },
    ]);
    expect(test.probe).toHaveBeenCalledTimes(2);
  });

  it("never persists a late version result for an obsolete configured executable", async () => {
    const first = deferred<BackendInfo>({ ...backendInfo("codex"), available: false });
    let reads = 0;
    const test = await fixture({
      probe: async (id, settings) => {
        reads++;
        return reads === 1 ? first.promise : available(id, settings, "100.0.0");
      },
    });
    const oldKey = installationCacheKey("codex", test.settings);
    const oldSettings = structuredClone(test.settings);
    const original = test.service.detect(["codex"]);
    await vi.waitFor(() => expect(test.probe).toHaveBeenCalledOnce());
    const newExecutable = path.join(test.directory, "replacement.exe");
    await writeFile(newExecutable, "replacement executable");
    test.settings.backends.codex.executable = newExecutable;
    const replacement = test.service.detect(["codex"]);
    expect(test.probe).toHaveBeenCalledOnce();
    first.resolve(available("codex", oldSettings));
    expect(await replacement).toMatchObject([
      { available: true, path: newExecutable, version: "100.0.0" },
    ]);
    expect(await original).toEqual(await replacement);
    expect(test.cache.peek("installation", oldKey)).toBeUndefined();
    expect(
      test.cache.peek("installation", installationCacheKey("codex", test.settings))?.value.version,
    ).toBe("100.0.0");
    const persisted = JSON.parse(await readFile(test.cache.filePath, "utf8"));
    expect(persisted.entries.filter((entry: { key: string }) => entry.key === oldKey)).toEqual([]);
  });

  it("does not certify an upgraded file using the previous file's in-flight version result", async () => {
    const oldVersion = deferred<BackendInfo>({ ...backendInfo("codex"), available: false });
    let reads = 0;
    const test = await fixture({
      probe: async (id, settings) => {
        reads++;
        return reads === 1 ? oldVersion.promise : available(id, settings, "100.0.0");
      },
    });
    const original = test.service.detect(["codex"]);
    await vi.waitFor(() => expect(test.probe).toHaveBeenCalledOnce());
    await writeFile(
      test.settings.backends.codex.executable,
      "new binary written during version probe",
    );
    oldVersion.resolve(available("codex", test.settings));
    const [rejected] = await original;
    expect(rejected?.available).toBe(false);
    expect(
      test.cache.peek("installation", installationCacheKey("codex", test.settings)),
    ).toBeUndefined();
    expect(await test.service.detect(["codex"], { force: true })).toMatchObject([
      { available: true, version: "100.0.0" },
    ]);
  });

  it("moves execution verification ahead of an already queued directory catalog read", async () => {
    const order: string[] = [];
    const test = await fixture({
      concurrency: 1,
      inspect: virtualInspect,
      probe: async (id, settings) => {
        order.push("verification");
        return available(id, settings);
      },
    });
    const gate = deferred<void>(undefined);
    const running = test.scheduler.run("running", () => gate.promise, { priority: -200 });
    const catalog = test.scheduler.run(
      "catalog",
      async () => {
        order.push("catalog");
      },
      { priority: 0 },
    );
    const schedule = vi.spyOn(test.scheduler, "run");
    const detection = test.service.detect(["codex"]);
    await vi.waitFor(() =>
      expect(schedule.mock.calls.some(([key]) => key === "installation:codex")).toBe(true),
    );
    const verification = test.service.verify("codex");
    gate.resolve(undefined);
    await Promise.all([running, catalog, detection, verification]);
    expect(order).toEqual(["verification", "catalog"]);
    expect(test.probe).toHaveBeenCalledOnce();
  });

  it("settles suspended checks, rejects late writes and can resume after native cancellation finishes", async () => {
    const oldVersion = deferred<BackendInfo>({ ...backendInfo("codex"), available: false });
    let reads = 0;
    const test = await fixture({
      inspect: virtualInspect,
      probe: async (id, settings) => {
        reads++;
        return reads === 1 ? oldVersion.promise : available(id, settings, "100.0.0");
      },
    });
    const pending = test.service.detect(["codex"]);
    await vi.waitFor(() => expect(test.probe).toHaveBeenCalledOnce());
    const oldSignal = test.probe.mock.calls[0]![2];
    const resume = test.service.suspend();
    expect(oldSignal.aborted).toBe(true);
    expect(await pending).toMatchObject([{ available: false, detecting: false }]);
    await expect(test.service.detect(["codex"])).rejects.toThrow("paused");
    resume();
    const retried = test.service.detect(["codex"]);
    expect(test.probe).toHaveBeenCalledOnce();
    oldVersion.resolve(available("codex", test.settings));
    expect(await retried).toMatchObject([
      { available: true, detecting: false, version: "100.0.0" },
    ]);
    expect(test.probe).toHaveBeenCalledTimes(2);
    expect(
      test.cache.peek("installation", installationCacheKey("codex", test.settings))?.value.version,
    ).toBe("100.0.0");
    expect(
      test.publications.flat().some((info) => info.available && info.version === "99.0.0"),
    ).toBe(false);
  });
});
