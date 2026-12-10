import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type AgentCommandCatalog,
  BACKEND_IDS,
  type BackendId,
  type BackendInfo,
  backendCatalogIdentity,
  backendCommandCatalogIdentity,
} from "@/shared/workbench";
import type { BackendAdapter, BackendHooks, BackendRunInput, BackendRunResult } from "./backend";
import { createWorkbenchHost, type WorkbenchHost } from "./host";
import { confirmedInstallation } from "./installation-metadata";
import { WorkbenchStore } from "./store";

type Script = (input: BackendRunInput, hooks: BackendHooks) => Promise<BackendRunResult>;

interface TraceEntry {
  kind: "verify" | "factory" | "run" | "dispose";
  backend: BackendId;
  signal?: AbortSignal;
  adapterId?: number;
}

const prefix = "oint-host-metadata-";
const temporary: Array<{ root: string; directory: string }> = [];
const hosts: WorkbenchHost[] = [];
const catalog: AgentCommandCatalog = {
  commands: [
    { name: "review", invocation: "/review", description: "Review changes", kind: "builtin" },
  ],
};

async function fixture(options: { script?: Script; persistent?: boolean; magpie?: boolean } = {}) {
  const root = await realpath(os.tmpdir());
  const directory = await realpath(await mkdtemp(path.join(root, prefix)));
  temporary.push({ root, directory });
  const trace: TraceEntry[] = [];
  const runs: Array<{
    backend: BackendId;
    adapterId: number;
    input: BackendRunInput;
    hooks: BackendHooks;
  }> = [];
  const creations: Array<{ backend: BackendId; info: BackendInfo; adapterId: number }> = [];
  const infos = BACKEND_IDS.map((id) =>
    confirmedInstallation(
      {
        id,
        label: id,
        path: path.join(directory, `${id}.exe`),
        version: id === "codex" ? "codex-cli 0.130.0" : "1.0.0",
        available: true,
        capabilities: { images: true, resume: true, delegation: true },
        ...(id === "antigravity" && options.magpie
          ? { launchMode: "magpie" as const, magpieExecutable: path.join(directory, "magpie.exe") }
          : {}),
      },
      `${id}-installation-1`,
    ),
  );
  const factory = vi.fn((backend: BackendId, info: BackendInfo): BackendAdapter => {
    const adapterId = creations.length + 1;
    creations.push({ backend, info: structuredClone(info), adapterId });
    trace.push({ kind: "factory", backend, adapterId });
    let alive = false;
    return {
      async run(input, hooks) {
        alive = true;
        runs.push({ backend, adapterId, input, hooks });
        trace.push({ kind: "run", backend, adapterId, signal: hooks.signal });
        const nativeSessionId = `fixture-${input.sessionId}`;
        hooks.event({ type: "native-session", id: nativeSessionId });
        const result: BackendRunResult = await (options.script?.(input, hooks) ??
          Promise.resolve({ text: "done" }));
        return { ...result, nativeSessionId: result.nativeSessionId ?? nativeSessionId };
      },
      async abort() {},
      async dispose() {
        trace.push({ kind: "dispose", backend, adapterId });
        alive = false;
      },
      ...(options.persistent ? { hasSession: () => alive, canReuse: () => alive } : {}),
    };
  });
  const dataDir = path.join(directory, "state");
  const host = await createWorkbenchHost({ dataDir, factory, nativeUsage: false });
  hosts.push(host);
  if (options.magpie) {
    const settings = host.snapshot().settings;
    settings.backends.antigravity.launchMode = "magpie";
    await host.saveSettings(settings);
  }
  host.setBackends(infos);
  const project = await host.addProject(directory);
  const session = (backend: BackendId = "codex") =>
    host.createSession({ projectId: project.id, backend });
  const info = (backend: BackendId) => infos.find((entry) => entry.id === backend)!;
  const replaceInfo = (next: BackendInfo) => {
    const index = infos.findIndex((entry) => entry.id === next.id);
    infos[index] = next;
    host.setBackends(infos);
  };
  return {
    directory,
    dataDir,
    host,
    factory,
    infos,
    info,
    replaceInfo,
    session,
    runs,
    creations,
    trace,
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

function verifier(
  test: Fixture,
  read: (backend: BackendId, signal?: AbortSignal) => Promise<BackendInfo> = async (backend) =>
    test.info(backend),
) {
  const verify = vi.fn(async (backend: BackendId, signal?: AbortSignal) => {
    test.trace.push({ kind: "verify", backend, signal });
    return read(backend, signal);
  });
  test.host.setBackendVerifier(verify);
  return verify;
}

function seedCatalog(test: Fixture, sessionId: string) {
  test.host.updateCommandCatalog({
    backend: "codex",
    identity: backendCommandCatalogIdentity(test.info("codex"), test.directory),
    catalog,
  });
  return test.host.snapshot().sessions.find((entry) => entry.id === sessionId)?.nativeCommands;
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const host of hosts.splice(0)) await host.dispose();
  for (const { root, directory } of temporary.splice(0)) {
    // Resolve and verify every recursive cleanup target against its owned mkdtemp root.
    const target = await realpath(directory);
    const relative = path.relative(root, target);
    if (
      !path.isAbsolute(target) ||
      target !== directory ||
      path.dirname(target) !== root ||
      path.isAbsolute(relative) ||
      relative !== path.basename(target) ||
      !relative.startsWith(prefix)
    )
      throw new Error("Unexpected metadata fixture cleanup target");
    await rm(target, { recursive: true, force: true });
  }
});

describe("host metadata recovery", () => {
  it.each(["codex", "antigravity"] as const)(
    "migrates a restored %s legacy command identity on the first confirmed installation",
    async (backend) => {
      const test = await fixture({ magpie: backend === "antigravity" });
      const session = await test.session(backend);
      const info = test.info(backend);
      const legacy =
        info.launchMode === "magpie"
          ? JSON.stringify([info.path, "magpie", info.magpieExecutable])
          : info.path!;
      await test.host.dispose();
      const store = new WorkbenchStore(test.dataDir);
      const data = await store.load();
      const stored = data.sessions.find((entry) => entry.id === session.id)!;
      stored.nativeCommands = { backend, identity: legacy, commands: catalog.commands };
      stored.nativeConnection = {
        backend,
        executable: info.path!,
        transport: backend === "codex" ? "codex-app-server" : "antigravity-acp",
        createdVersion: info.version,
        lastVersion: info.version,
        createdAt: session.createdAt,
      };
      await store.save(data);
      await store.flush();
      const resumed = await createWorkbenchHost({
        dataDir: test.dataDir,
        factory: test.factory,
        nativeUsage: false,
      });
      hosts.push(resumed);
      expect(resumed.snapshot().backends.find((entry) => entry.id === backend)?.detecting).toBe(
        true,
      );
      expect(resumed.snapshot().sessions[0]?.nativeCommands?.identity).toBe(legacy);
      resumed.setBackends(test.infos);
      await resumed.waitForIdle();
      const expected = {
        backend,
        identity: backendCatalogIdentity(info),
        commands: catalog.commands,
      };
      expect(resumed.snapshot().sessions[0]?.nativeCommands).toEqual(expected);
      expect((await store.load()).sessions[0]?.nativeCommands).toEqual(expected);
      expect(test.factory).not.toHaveBeenCalled();
    },
  );

  it("preserves last-good commands through detecting and offline states until the same installation returns", async () => {
    const test = await fixture();
    const session = await test.session();
    const previous = seedCatalog(test, session.id);
    for (const unavailable of [
      { ...test.info("codex"), path: null, version: null, available: false, detecting: true },
      { ...test.info("codex"), available: false, detecting: false, error: "Temporarily offline" },
    ]) {
      test.host.setBackends(test.infos.map((info) => (info.id === "codex" ? unavailable : info)));
      expect(test.host.snapshot().sessions[0]?.nativeCommands).toEqual(previous);
    }
    test.host.setBackends(test.infos);
    expect(test.host.snapshot().sessions[0]?.nativeCommands).toEqual(previous);
    expect(test.factory).not.toHaveBeenCalled();
  });

  it.each(["version", "installation bytes"])(
    "invalidates commands after a confirmed same-path change to %s",
    async (change) => {
      const test = await fixture();
      const session = await test.session();
      const previous = seedCatalog(test, session.id);
      expect(previous?.commands).toEqual(catalog.commands);
      const current = test.info("codex");
      const upgraded = confirmedInstallation(
        { ...current, ...(change === "version" ? { version: "codex-cli 0.131.0" } : {}) },
        change === "version" ? "codex-installation-1" : "codex-installation-2",
      );
      expect(upgraded.path).toBe(current.path);
      expect(backendCatalogIdentity(upgraded)).not.toBe(backendCatalogIdentity(current));
      test.replaceInfo(upgraded);
      expect(test.host.snapshot().sessions[0]?.nativeCommands).toBeUndefined();
      expect(test.factory).not.toHaveBeenCalled();
    },
  );
});

describe("host execution verification", () => {
  it("verifies ordinary and automatically queued turns before creating or reusing their adapter", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const test = await fixture({
      persistent: true,
      script: async (input, hooks) => {
        if (input.prompt === "first")
          await Promise.race([
            gate,
            new Promise<void>((resolve) =>
              hooks.signal.addEventListener("abort", () => resolve(), { once: true }),
            ),
          ]);
        return { text: "done" };
      },
    });
    const verify = verifier(test);
    const session = await test.session();
    await test.host.send({ sessionId: session.id, text: "first" });
    await vi.waitFor(() => expect(test.runs).toHaveLength(1));
    await test.host.send({ sessionId: session.id, text: "second", mode: "auto" });
    expect(test.runs).toHaveLength(1);
    expect(test.host.snapshot().sessions[0]?.pendingMessages?.[0]?.text).toBe("second");
    expect(verify).toHaveBeenCalledTimes(2);
    release();
    await test.host.waitForIdle();
    expect(test.runs.map(({ input }) => input.prompt)).toEqual(["first", "second"]);
    expect(test.factory).toHaveBeenCalledOnce();
    expect(test.trace.map(({ kind }) => kind)).toEqual([
      "verify",
      "verify",
      "factory",
      "run",
      "verify",
      "run",
    ]);
    expect(verify.mock.calls[0]?.[1]).toBeUndefined();
    expect(verify.mock.calls[1]?.[1]).toBe(test.runs[0]?.hooks.signal);
    expect(verify.mock.calls[2]?.[1]).toBe(test.runs[1]?.hooks.signal);
    expect(test.runs[0]?.hooks.signal).not.toBe(test.runs[1]?.hooks.signal);
    expect(test.runs.every(({ hooks }) => !hooks.signal.aborted)).toBe(true);
  });

  it.each(["delegated", "team"])(
    "verifies the %s child's own signal before its adapter is created",
    async (route) => {
      const test = await fixture({
        script: async (input, hooks) => {
          if (input.prompt === "orchestrate") {
            if (route === "delegated")
              await hooks.delegate({ backend: "codex", task: "Inspect metadata", mode: "wait" });
            else
              await hooks.team!({
                action: "spawn",
                cli: "codex",
                name: "reviewer",
                prompt: "Inspect metadata",
              });
          }
          return { text: "done" };
        },
      });
      const verify = verifier(test);
      const parent = await test.session("claude");
      await test.host.send({ sessionId: parent.id, text: "orchestrate" });
      await test.host.waitForIdle();
      expect(test.runs).toHaveLength(2);
      expect(test.runs.map(({ backend }) => backend)).toEqual(["claude", "codex"]);
      const executionChecks = verify.mock.calls.filter(([, signal]) => signal !== undefined);
      expect(executionChecks).toHaveLength(2);
      for (const run of test.runs) {
        expect(executionChecks).toContainEqual([run.backend, run.hooks.signal]);
        const checked = test.trace.findIndex(
          (entry) => entry.kind === "verify" && entry.signal === run.hooks.signal,
        );
        const created = test.trace.findIndex(
          (entry) => entry.kind === "factory" && entry.adapterId === run.adapterId,
        );
        const started = test.trace.findIndex(
          (entry) => entry.kind === "run" && entry.adapterId === run.adapterId,
        );
        expect(checked).toBeGreaterThanOrEqual(0);
        expect(created).toBeGreaterThan(checked);
        expect(started).toBeGreaterThan(created);
      }
      expect(test.runs[1]?.hooks.signal).not.toBe(test.runs[0]?.hooks.signal);
      expect(test.host.snapshot().sessions.every((session) => !session.error)).toBe(true);
      if (route === "delegated") expect(test.host.snapshot().tasks[0]?.status).toBe("completed");
      else expect(test.host.snapshot().teams[0]?.members).toHaveLength(2);
    },
  );

  it.each(["preflight", "execution"])(
    "does not create an adapter when the installation is missing during %s verification",
    async (stage) => {
      const test = await fixture();
      const verify = verifier(test, async (backend, signal) => {
        if (stage === "preflight" || signal) throw new Error("Fixture CLI installation is missing");
        return test.info(backend);
      });
      const session = await test.session();
      const sending = test.host.send({ sessionId: session.id, text: "Run safely" });
      if (stage === "preflight") {
        await expect(sending).rejects.toThrow("Fixture CLI installation is missing");
        expect(test.host.snapshot().sessions[0]?.turns ?? []).toHaveLength(0);
        expect(verify).toHaveBeenCalledOnce();
      } else {
        await sending;
        await test.host.waitForIdle();
        expect(test.host.snapshot().sessions[0]).toMatchObject({
          status: "error",
          error: "Fixture CLI installation is missing",
        });
        expect(test.host.snapshot().sessions[0]?.turns?.[0]?.status).toBe("failed");
        expect(verify.mock.calls[1]?.[1]).toBeInstanceOf(AbortSignal);
      }
      expect(test.factory).not.toHaveBeenCalled();
      expect(test.runs).toHaveLength(0);
    },
  );

  it("disposes a retained adapter before replacing a confirmed same-path installation", async () => {
    const test = await fixture({ persistent: true });
    verifier(test);
    const session = await test.session();
    await test.host.send({ sessionId: session.id, text: "first" });
    await test.host.waitForIdle();
    expect(test.factory).toHaveBeenCalledOnce();
    const original = test.info("codex");
    const updated = confirmedInstallation(original, "codex-installation-2");
    expect(updated.path).toBe(original.path);
    expect(updated.version).toBe(original.version);
    test.replaceInfo(updated);
    await test.host.send({ sessionId: session.id, text: "continue" });
    await test.host.waitForIdle();
    expect(test.factory).toHaveBeenCalledTimes(2);
    expect(test.creations[1]?.info.catalogIdentity).toBe(updated.catalogIdentity);
    expect(test.runs.map(({ adapterId }) => adapterId)).toEqual([1, 2]);
    const retired = test.trace.findIndex(
      (entry) => entry.kind === "dispose" && entry.adapterId === 1,
    );
    const replacement = test.trace.findIndex(
      (entry) => entry.kind === "factory" && entry.adapterId === 2,
    );
    expect(retired).toBeGreaterThanOrEqual(0);
    expect(replacement).toBeGreaterThan(retired);
    expect(test.host.snapshot().sessions[0]?.error).toBeUndefined();
  });

  it("passes the verifier's canonical Magpie launcher to the factory when its setting is blank", async () => {
    const test = await fixture();
    const settings = test.host.snapshot().settings;
    settings.backends.antigravity.launchMode = "magpie";
    settings.backends.antigravity.magpieExecutable = "";
    await test.host.saveSettings(settings);
    const automatic = confirmedInstallation(
      {
        ...test.info("antigravity"),
        launchMode: "magpie",
        magpieExecutable: path.join(test.directory, "automatic", "magpie.exe"),
      },
      "automatically-resolved-launcher",
    );
    verifier(test, async () => automatic);
    const session = await test.session("antigravity");
    await test.host.send({ sessionId: session.id, text: "Use automatic launcher" });
    await test.host.waitForIdle();
    expect(test.factory).toHaveBeenCalledExactlyOnceWith("antigravity", automatic);
    expect(test.host.snapshot().settings.backends.antigravity.magpieExecutable).toBe("");
    expect(test.runs).toHaveLength(1);
    expect(test.host.snapshot().sessions[0]?.error).toBeUndefined();
  });
});
