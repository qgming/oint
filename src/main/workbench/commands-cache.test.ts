import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentCommandCatalogUpdate, BackendInfo } from "@/shared/workbench";
import {
  BackendMetadataCache,
  type BackendMetadataCacheOptions,
  configureBackendMetadataCache,
} from "./backend-metadata-cache";
import { CommandSourceWatcher } from "./command-sources";
import {
  type BackendCommandSourcesState,
  captureBackendCommandRecovery,
  disposeBackendCommands,
  readBackendCommands,
  seedBackendCommands,
  subscribeBackendCommands,
  syncBackendCommandSources,
} from "./commands";
import { metadataContext, metadataScopeKey } from "./metadata-context";
import { configureMetadataScheduler, sharedMetadataScheduler } from "./metadata-scheduler";
import { defaultWorkbenchSettings } from "./store";

const directories: string[] = [];
const caches: BackendMetadataCache[] = [];
const subscriptions: (() => void)[] = [];

afterEach(async () => {
  for (const unsubscribe of subscriptions.splice(0)) unsubscribe();
  await disposeBackendCommands();
  configureMetadataScheduler();
  vi.restoreAllMocks();
  configureBackendMetadataCache(undefined);
  for (const cache of caches.splice(0)) await cache.close();
  vi.unstubAllEnvs();
  for (const directory of directories.splice(0)) {
    const resolved = path.resolve(directory);
    if (
      path.dirname(resolved) !== path.resolve(os.tmpdir()) ||
      !path.basename(resolved).startsWith("oint-command-cache-")
    )
      throw new Error("Unexpected command cache test cleanup target");
    await rm(resolved, { recursive: true, force: true });
  }
});

async function fixture(action = "send();") {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-command-cache-"));
  directories.push(directory);
  const executable = path.join(directory, "cli.cjs");
  const nativeHome = path.join(directory, "native-home");
  await mkdir(nativeHome);
  vi.stubEnv("PI_CODING_AGENT_DIR", nativeHome);
  await writeFile(
    executable,
    `
const fs=require('node:fs'),path=require('node:path');
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);
 if(m.type!=='get_commands')return;
 const log=path.join(__dirname,'requests.jsonl');fs.appendFileSync(log,line+'\\n');
 const count=fs.readFileSync(log,'utf8').trim().split('\\n').length;
 const config=path.join(process.cwd(),'.pi','settings.json');
 const name=fs.existsSync(config)?JSON.parse(fs.readFileSync(config,'utf8')).command:'native-'+count;
 const send=()=>process.stdout.write(JSON.stringify({id:m.id,type:'response',success:true,data:{commands:[{name,source:'extension'}]}})+'\\n');
 ${action}
});
`,
  );
  const info: BackendInfo = {
    id: "pi",
    label: "Pi fixture",
    path: executable,
    version: "1.8.0",
    available: true,
    capabilities: { images: true, resume: true, delegation: true },
  };
  return {
    directory,
    executable,
    nativeHome,
    info,
    cacheDirectory: path.join(directory, "cache"),
    requests: async () =>
      (
        await readFile(path.join(directory, "requests.jsonl"), "utf8").catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return "";
            throw error;
          },
        )
      )
        .trim()
        .split("\n")
        .filter(Boolean),
  };
}

async function openCache(directory: string, options?: BackendMetadataCacheOptions) {
  const cache = await BackendMetadataCache.open(directory, options);
  caches.push(cache);
  configureBackendMetadataCache(cache);
  return cache;
}

function updates() {
  const values: AgentCommandCatalogUpdate[] = [];
  subscriptions.push(subscribeBackendCommands((update) => values.push(update)));
  return values;
}

async function settings(directory: string, command: string) {
  const root = path.join(directory, ".pi");
  await mkdir(root, { recursive: true });
  await writeFile(path.join(root, "settings.json"), JSON.stringify({ command }));
}

function sourceState(info: BackendInfo, directory: string): BackendCommandSourcesState {
  return {
    backends: [info],
    projects: [{ path: directory }],
    sessions: [],
    settings: defaultWorkbenchSettings(),
  };
}

async function suspendCatalogs() {
  await Promise.all([disposeBackendCommands(), sharedMetadataScheduler().close()]);
  return configureMetadataScheduler();
}

describe("persistent native command catalogs", () => {
  it("backs off after an initial failure while allowing an immediate manual retry", async () => {
    const test = await fixture(`
if(count===1){process.stdout.write(JSON.stringify({id:m.id,type:'response',success:false,error:'Initial catalog failure'})+'\\n');return;}
send();`);
    await openCache(test.cacheDirectory);
    await expect(readBackendCommands("pi", test.info, test.directory)).rejects.toThrow(
      "Initial catalog failure",
    );
    await expect(readBackendCommands("pi", test.info, test.directory)).rejects.toThrow(
      "Initial catalog failure",
    );
    expect(await test.requests()).toHaveLength(1);
    const fresh = await readBackendCommands("pi", test.info, test.directory, true);
    expect(fresh.commands[0]?.invocation).toBe("/native-2");
    expect(fresh.metadata?.error).toBeUndefined();
    expect(await test.requests()).toHaveLength(2);
  }, 30_000);

  it("retries an initially failed catalog when its observed configuration changes", async () => {
    const test = await fixture(`
if(!fs.existsSync(config)){process.stdout.write(JSON.stringify({id:m.id,type:'response',success:false,error:'Project configuration missing'})+'\\n');return;}
send();`);
    await openCache(test.cacheDirectory);
    const observed = updates();
    await expect(readBackendCommands("pi", test.info, test.directory)).rejects.toThrow(
      "Project configuration missing",
    );
    await settings(test.directory, "configured");
    await vi.waitFor(
      () => expect(observed.at(-1)?.catalog.commands[0]?.invocation).toBe("/configured"),
      { timeout: 15_000 },
    );
    expect(observed.at(-1)?.catalog.metadata).toMatchObject({ stale: false, refreshing: false });
    expect(await test.requests()).toHaveLength(2);
  }, 30_000);

  it("reopens the last successful catalog without starting another native query", async () => {
    const test = await fixture();
    const cache = await openCache(test.cacheDirectory);
    const first = await readBackendCommands("pi", test.info, test.directory);
    const key = metadataScopeKey("pi", test.executable, test.directory, test.info);
    expect(cache.peek("commands", key)?.value.commands).toEqual(first.commands);
    await disposeBackendCommands();
    await cache.close();
    await openCache(test.cacheDirectory);
    seedBackendCommands("pi", test.info, test.directory, {
      commands: [
        { name: "old-session", invocation: "/old-session", description: "", kind: "command" },
      ],
    });
    const restored = await readBackendCommands("pi", test.info, test.directory);
    expect(restored.commands).toEqual(first.commands);
    expect(restored.metadata).toMatchObject({ stale: false, refreshing: false });
    await delay(500);
    expect(await test.requests()).toHaveLength(1);
  }, 20_000);

  it("keeps cached commands visible while changed project configuration refreshes in the background", async () => {
    const test = await fixture();
    await settings(test.directory, "before");
    const cache = await openCache(test.cacheDirectory);
    await readBackendCommands("pi", test.info, test.directory);
    await disposeBackendCommands();
    await cache.close();
    await settings(test.directory, "after-configuration-change");
    const reopened = await openCache(test.cacheDirectory);
    const observed = updates();
    const restored = await readBackendCommands("pi", test.info, test.directory);
    expect(restored.commands[0]?.invocation).toBe("/before");
    await vi.waitFor(
      () =>
        expect(observed.at(-1)?.catalog.commands[0]?.invocation).toBe(
          "/after-configuration-change",
        ),
      { timeout: 15_000 },
    );
    expect(observed.some((update) => update.catalog.metadata?.refreshing)).toBe(true);
    expect(observed.at(-1)?.catalog.metadata).toMatchObject({ stale: false, refreshing: false });
    const key = metadataScopeKey("pi", test.executable, test.directory, test.info);
    expect(reopened.peek("commands", key)?.value.commands[0]?.invocation).toBe(
      "/after-configuration-change",
    );
    expect(await test.requests()).toHaveLength(2);
  }, 30_000);

  it("retains the last good result after refresh fails and bypasses backoff on manual retry", async () => {
    const test = await fixture(`
if(fs.existsSync(path.join(__dirname,'fail'))){process.stdout.write(JSON.stringify({id:m.id,type:'response',success:false,error:'Offline catalog'})+'\\n');return;}
send();`);
    await openCache(test.cacheDirectory);
    const first = await readBackendCommands("pi", test.info, test.directory);
    await writeFile(path.join(test.directory, "fail"), "offline");
    await expect(readBackendCommands("pi", test.info, test.directory, true)).rejects.toThrow(
      "Offline catalog",
    );
    const retained = await readBackendCommands("pi", test.info, test.directory);
    expect(retained.commands).toEqual(first.commands);
    expect(retained.metadata?.error).toContain("Offline catalog");
    await rm(path.join(test.directory, "fail"));
    const fresh = await readBackendCommands("pi", test.info, test.directory, true);
    expect(fresh.commands[0]?.invocation).toBe("/native-3");
    expect(fresh.metadata?.error).toBeUndefined();
    expect(await test.requests()).toHaveLength(3);
  }, 30_000);

  it("scopes catalogs to worktrees and refreshes a changed CLI version without losing the old list", async () => {
    const test = await fixture();
    await openCache(test.cacheDirectory);
    const first = await readBackendCommands("pi", test.info, test.directory);
    const nextInfo = { ...test.info, version: "1.9.0" };
    const observed = updates();
    const pending = await readBackendCommands("pi", nextInfo, test.directory);
    expect(pending.commands).toEqual(first.commands);
    await vi.waitFor(
      () => expect(observed.at(-1)?.catalog.commands[0]?.invocation).toBe("/native-2"),
      { timeout: 15_000 },
    );
    const worktree = path.join(test.directory, "worktree");
    await mkdir(worktree);
    const other = await readBackendCommands("pi", nextInfo, worktree);
    expect(other.commands[0]?.invocation).toBe("/native-3");
    expect(await test.requests()).toHaveLength(3);
  }, 30_000);

  it("refreshes expired catalogs only when their context is active", async () => {
    const test = await fixture();
    const cache = await openCache(test.cacheDirectory, { now: () => Date.now() - 2 * 86_400_000 });
    const context = await metadataContext("pi", test.executable, test.directory, test.info);
    const old = {
      commands: [
        { name: "cached", invocation: "/cached", description: "", kind: "command" as const },
      ],
    };
    await cache.put("commands", context.key, context.identity, old);
    const unused = path.join(test.directory, "unused-worktree");
    await mkdir(unused);
    const unusedContext = await metadataContext("pi", test.executable, unused, test.info);
    await cache.put("commands", unusedContext.key, unusedContext.identity, old);
    const observed = updates();
    const restored = await readBackendCommands("pi", test.info, test.directory);
    expect(restored.commands[0]?.invocation).toBe("/cached");
    expect(restored.metadata?.stale).toBe(true);
    await vi.waitFor(
      () => expect(observed.at(-1)?.catalog.commands[0]?.invocation).toBe("/native-1"),
      { timeout: 15_000 },
    );
    expect(await test.requests()).toHaveLength(1);
    expect(cache.peek("commands", unusedContext.key)?.value.commands[0]?.invocation).toBe(
      "/cached",
    );
  }, 30_000);

  it("re-reads configuration changed during a query before saving a fresh result", async () => {
    const test = await fixture(`
if(count===1){const timer=setInterval(()=>{if(fs.existsSync(path.join(__dirname,'release'))){clearInterval(timer);send();}},20);}else send();`);
    await settings(test.directory, "before");
    const cache = await openCache(test.cacheDirectory);
    const request = readBackendCommands("pi", test.info, test.directory);
    await vi.waitFor(async () => expect(await test.requests()).toHaveLength(1), {
      timeout: 10_000,
    });
    await settings(test.directory, "after-during-query");
    await writeFile(path.join(test.directory, "release"), "released");
    const fresh = await request;
    expect(fresh.commands[0]?.invocation).toBe("/after-during-query");
    expect(fresh.metadata?.stale).toBe(false);
    const key = metadataScopeKey("pi", test.executable, test.directory, test.info);
    expect(cache.peek("commands", key)?.value.commands[0]?.invocation).toBe("/after-during-query");
    expect(await test.requests()).toHaveLength(2);
  }, 30_000);

  it("accepts native authentication bookkeeping without causing a watcher refresh loop", async () => {
    const test = await fixture(`
fs.writeFileSync(path.join(process.env.PI_CODING_AGENT_DIR,'auth.json'),JSON.stringify({updated:count,secret:'native-secret-must-stay-native'}));send();`);
    await openCache(test.cacheDirectory);
    const observed = updates();
    const first = await readBackendCommands("pi", test.info, test.directory);
    expect(first.commands[0]?.invocation).toBe("/native-1");
    await delay(700);
    expect(await test.requests()).toHaveLength(1);
    expect(observed.at(-1)?.catalog.metadata?.stale).toBe(false);
    const source = await readFile(
      path.join(test.cacheDirectory, "backend-metadata-cache.json"),
      "utf8",
    );
    expect(source).not.toContain("native-secret-must-stay-native");
    expect(source).not.toContain('"updated":');
  }, 20_000);

  it("preserves known offline contexts and can resume reads after native disposal", async () => {
    const test = await fixture(`
if(count===2){setInterval(()=>{},1000);}else send();`);
    await openCache(test.cacheDirectory);
    const first = await readBackendCommands("pi", test.info, test.directory);
    const offline = { ...test.info, available: false, detecting: true, error: "Offline" };
    syncBackendCommandSources({
      backends: [offline],
      projects: [{ path: test.directory }],
      sessions: [],
      settings: defaultWorkbenchSettings(),
    });
    expect((await readBackendCommands("pi", offline, test.directory)).commands).toEqual(
      first.commands,
    );
    const pending = readBackendCommands("pi", test.info, test.directory, true);
    void pending.catch(() => undefined);
    await vi.waitFor(async () => expect(await test.requests()).toHaveLength(2), {
      timeout: 10_000,
    });
    await disposeBackendCommands();
    await expect(pending).rejects.toThrow();
    const resumed = await readBackendCommands("pi", test.info, test.directory, true);
    expect(resumed.commands[0]?.invocation).toBe("/native-3");
  }, 30_000);
});

describe("failed installation command recovery", () => {
  it("restores fresh catalogs and source watches once without another native query", async () => {
    const test = await fixture();
    await openCache(test.cacheDirectory);
    await settings(test.directory, "before");
    const observed = updates();
    const watched = vi.spyOn(CommandSourceWatcher.prototype, "update");
    const first = await readBackendCommands("pi", test.info, test.directory);
    const recover = captureBackendCommandRecovery();
    await suspendCatalogs();
    watched.mockClear();
    const state = sourceState(test.info, test.directory);
    recover(state);
    await vi.waitFor(() => expect(watched).toHaveBeenCalled());
    const watchCount = watched.mock.calls.length;
    recover(state);
    expect(watched).toHaveBeenCalledTimes(watchCount);
    expect((await readBackendCommands("pi", test.info, test.directory)).metadata).toEqual(
      first.metadata,
    );
    await settings(test.directory, "after-recovery");
    await vi.waitFor(
      () => expect(observed.at(-1)?.catalog.commands[0]?.invocation).toBe("/after-recovery"),
      { timeout: 15_000 },
    );
    expect(observed.at(-1)?.catalog.metadata).toMatchObject({ stale: false, refreshing: false });
    expect(await test.requests()).toHaveLength(2);
  }, 30_000);

  it("retains an offline last-good catalog when disk persistence is unavailable", async () => {
    const test = await fixture();
    const cache = await openCache(test.cacheDirectory);
    vi.spyOn(cache, "put").mockRejectedValue(new Error("Metadata cache unavailable"));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const observed = updates();
    const watched = vi.spyOn(CommandSourceWatcher.prototype, "update");
    const first = await readBackendCommands("pi", test.info, test.directory);
    const recover = captureBackendCommandRecovery();
    expect(cache.peek("commands", metadataScopeKey("pi", test.executable, test.directory))).toBe(
      undefined,
    );
    await suspendCatalogs();
    configureBackendMetadataCache(undefined);
    watched.mockClear();
    const offline = { ...test.info, available: false, error: "Offline" };
    recover(sourceState(offline, test.directory));
    const restored = await readBackendCommands("pi", offline, test.directory);
    expect(restored).toEqual(first);
    await vi.waitFor(() => expect(watched).toHaveBeenCalled());
    expect(observed.at(-1)?.catalog).toEqual(first);
    await delay(300);
    expect(await test.requests()).toHaveLength(1);
  }, 20_000);

  it("restores the remaining TTL without loading other cached worktrees", async () => {
    const test = await fixture();
    const cache = await openCache(test.cacheDirectory);
    const observed = updates();
    const first = await readBackendCommands("pi", test.info, test.directory);
    const unused = path.join(test.directory, "unused-worktree");
    await mkdir(unused);
    const unusedContext = await metadataContext("pi", test.executable, unused, test.info);
    await cache.put("commands", unusedContext.key, unusedContext.identity, first);
    const recover = captureBackendCommandRecovery();
    const scheduler = await suspendCatalogs();
    const scheduled = vi.spyOn(scheduler, "run");
    const realNow = Date.now;
    const offset = (first.metadata?.updatedAt ?? 0) + 86_400_000 - realNow() - 150;
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + offset);
    recover(sourceState(test.info, test.directory));
    const restored = await readBackendCommands("pi", test.info, test.directory);
    expect(restored.commands).toEqual(first.commands);
    expect(restored.metadata).toMatchObject({ stale: false, refreshing: false });
    await vi.waitFor(
      () => expect(observed.at(-1)?.catalog.commands[0]?.invocation).toBe("/native-2"),
      { timeout: 15_000 },
    );
    expect(await test.requests()).toHaveLength(2);
    expect(cache.peek("commands", unusedContext.key)?.value.commands).toEqual(first.commands);
    expect(scheduled).toHaveBeenCalledTimes(1);
    expect(scheduled.mock.calls[0]?.[2]?.force).toBe(false);
  }, 30_000);

  it.each(["during installation", "after restoration"])(
    "preserves failed refresh backoff and detects configuration changes %s",
    async (when) => {
      const test = await fixture(`
if(fs.existsSync(path.join(__dirname,'fail'))){process.stdout.write(JSON.stringify({id:m.id,type:'response',success:false,error:'Offline catalog'})+'\\n');return;}
send();`);
      const cache = await openCache(test.cacheDirectory, { now: () => Date.now() + 10_000 });
      await settings(test.directory, "before");
      const observed = updates();
      const first = await readBackendCommands("pi", test.info, test.directory);
      expect(first.metadata?.updatedAt).toBe(
        cache.peek("commands", metadataScopeKey("pi", test.executable, test.directory))?.updatedAt,
      );
      await writeFile(path.join(test.directory, "fail"), "offline");
      await expect(readBackendCommands("pi", test.info, test.directory, true)).rejects.toThrow(
        "Offline catalog",
      );
      const recover = captureBackendCommandRecovery();
      await suspendCatalogs();
      await rm(path.join(test.directory, "fail"));
      if (when === "during installation") await settings(test.directory, "after-change");
      recover(sourceState(test.info, test.directory));
      const restored = await readBackendCommands("pi", test.info, test.directory);
      expect(restored.commands).toEqual(first.commands);
      expect(restored.metadata?.updatedAt).toBe(first.metadata?.updatedAt);
      if (when === "after restoration") {
        expect(restored.metadata?.error).toContain("Offline catalog");
        await delay(300);
        expect(await test.requests()).toHaveLength(2);
        await settings(test.directory, "after-change");
      }
      await vi.waitFor(
        () => expect(observed.at(-1)?.catalog.commands[0]?.invocation).toBe("/after-change"),
        { timeout: 15_000 },
      );
      expect(observed.at(-1)?.catalog.metadata).toMatchObject({
        stale: false,
        refreshing: false,
      });
      expect(observed.at(-1)?.catalog.metadata?.error).toBeUndefined();
      expect(await test.requests()).toHaveLength(3);
    },
    30_000,
  );

  it("restores an initially failed catalog's remaining backoff and ordinary retry", async () => {
    const test = await fixture(`
if(count===1){process.stdout.write(JSON.stringify({id:m.id,type:'response',success:false,error:'Initial catalog failure'})+'\\n');return;}
send();`);
    await openCache(test.cacheDirectory);
    const observed = updates();
    const watched = vi.spyOn(CommandSourceWatcher.prototype, "update");
    await expect(readBackendCommands("pi", test.info, test.directory)).rejects.toThrow(
      "Initial catalog failure",
    );
    const failedAt = Date.now();
    const recover = captureBackendCommandRecovery();
    const scheduler = await suspendCatalogs();
    const scheduled = vi.spyOn(scheduler, "run");
    watched.mockClear();
    const realNow = Date.now;
    const offset = failedAt + 30_000 - realNow() - 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + offset);
    recover(sourceState(test.info, test.directory));
    expect(watched).toHaveBeenCalled();
    await expect(readBackendCommands("pi", test.info, test.directory)).rejects.toThrow(
      "Initial catalog failure",
    );
    expect(await test.requests()).toHaveLength(1);
    await vi.waitFor(
      () => expect(observed.at(-1)?.catalog.commands[0]?.invocation).toBe("/native-2"),
      { timeout: 15_000 },
    );
    expect(observed.at(-1)?.catalog.metadata).toMatchObject({
      stale: false,
      refreshing: false,
    });
    expect(observed.at(-1)?.catalog.metadata?.error).toBeUndefined();
    expect(await test.requests()).toHaveLength(2);
    expect(scheduled).toHaveBeenCalledTimes(1);
    expect(scheduled.mock.calls[0]?.[2]?.force).toBe(false);
  }, 30_000);

  it("keeps a newer live catalog even when it shares the captured timestamp", async () => {
    const test = await fixture();
    await openCache(test.cacheDirectory);
    const first = await readBackendCommands("pi", test.info, test.directory);
    const recover = captureBackendCommandRecovery();
    await suspendCatalogs();
    vi.spyOn(Date, "now").mockReturnValue(first.metadata?.updatedAt ?? Date.now());
    const newer = await readBackendCommands("pi", test.info, test.directory, true);
    expect(newer.commands[0]?.invocation).toBe("/native-2");
    recover(sourceState(test.info, test.directory));
    const restored = await readBackendCommands("pi", test.info, test.directory);
    expect(restored).toEqual(newer);
    expect(await test.requests()).toHaveLength(2);
  }, 30_000);

  it("captures against the latest cache owner instead of retired global entries", async () => {
    const test = await fixture();
    await openCache(test.cacheDirectory);
    seedBackendCommands("pi", test.info, test.directory, {
      commands: [{ name: "old", invocation: "/old", description: "", kind: "command" }],
    });
    await openCache(path.join(test.directory, "replacement-cache"));
    const recover = captureBackendCommandRecovery();
    await suspendCatalogs();
    const watched = vi.spyOn(CommandSourceWatcher.prototype, "update");
    updates();
    recover(sourceState(test.info, test.directory));
    expect(watched).not.toHaveBeenCalled();
    expect(await test.requests()).toHaveLength(0);
  });

  it.each([
    "disabled",
    "removed directory",
    "removed backend",
    "unknown path",
    "changed installation path",
    "changed configured executable",
    "changed version",
    "changed catalog identity",
    "changed launch mode",
    "changed Magpie launcher",
    "changed configured Magpie launcher",
  ])("does not recover a context with %s", async (change) => {
    const test = await fixture();
    const magpie = change.includes("Magpie");
    const antigravity = magpie || change === "changed launch mode";
    const info: BackendInfo = {
      ...test.info,
      id: antigravity ? "antigravity" : "pi",
      catalogIdentity: "original-installation",
      ...(magpie
        ? { launchMode: "magpie", magpieExecutable: path.join(test.directory, "magpie.cjs") }
        : {}),
    };
    seedBackendCommands(info.id, info, test.directory, {
      commands: [{ name: "old", invocation: "/old", description: "", kind: "command" }],
    });
    const recover = captureBackendCommandRecovery();
    await suspendCatalogs();
    const state = sourceState(info, test.directory);
    const preference = state.settings.backends[info.id];
    if (magpie) preference.launchMode = "magpie";
    if (change === "disabled") preference.enabled = false;
    if (change === "removed directory") state.projects = [];
    if (change === "removed backend") state.backends = [];
    if (change === "unknown path") state.backends = [{ ...info, path: null }];
    if (change === "changed installation path")
      state.backends = [{ ...info, path: path.join(test.directory, "replacement.cjs") }];
    if (change === "changed configured executable")
      preference.executable = path.join(test.directory, "replacement.cjs");
    if (change === "changed version") state.backends = [{ ...info, version: "2.0.0" }];
    if (change === "changed catalog identity")
      state.backends = [{ ...info, catalogIdentity: "replacement-installation" }];
    if (change === "changed launch mode") preference.launchMode = "magpie";
    if (change === "changed Magpie launcher")
      state.backends = [{ ...info, magpieExecutable: path.join(test.directory, "new-magpie.cjs") }];
    if (change === "changed configured Magpie launcher")
      preference.magpieExecutable = path.join(test.directory, "new-magpie.cjs");
    const watched = vi.spyOn(CommandSourceWatcher.prototype, "update");
    updates();
    recover(state);
    expect(watched).not.toHaveBeenCalled();
    expect(await test.requests()).toHaveLength(0);
  });
});
