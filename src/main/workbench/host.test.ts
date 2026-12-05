import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BACKEND_IDS,
  type BackendId,
  type BackendInfo,
  type ProjectAppearance,
  type WorkbenchSession,
} from "@/shared/workbench";
import type { BackendAdapter, BackendHooks, BackendRunInput, BackendRunResult } from "./backend";
import { createWorkbenchHost, type WorkbenchHost } from "./host";
import { WorkbenchStore } from "./store";

type Script = (input: BackendRunInput, hooks: BackendHooks) => Promise<BackendRunResult>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function until(check: () => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const poll = () => {
      if (check()) resolve();
      else if (Date.now() - started > 3000) reject(new Error("Condition not reached"));
      else setTimeout(poll, 5);
    };
    poll();
  });
}

const infos: BackendInfo[] = BACKEND_IDS.map((id) => ({
  id,
  label: id,
  path: `${id}.exe`,
  version: "test",
  available: true,
  capabilities: { images: true, resume: true, delegation: true },
}));

const temporary: string[] = [];
const hosts: WorkbenchHost[] = [];
const projectIcon =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNO0AAAAASUVORK5CYII=";

async function fixture(
  script: Script,
  lifecycle: {
    abort?: (input: BackendRunInput | undefined) => Promise<void>;
    dispose?: (input: BackendRunInput | undefined) => Promise<void>;
    created?: (backend: BackendId, info: BackendInfo) => void;
  } = {},
) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-host-"));
  temporary.push(directory);
  const calls: BackendRunInput[] = [];
  const aborted: string[] = [];
  const host = await createWorkbenchHost({
    dataDir: path.join(directory, "state"),
    factory: (backend, info): BackendAdapter => {
      lifecycle.created?.(backend, info);
      let activeSession = "";
      let activeInput: BackendRunInput | undefined;
      return {
        run(input, hooks) {
          activeSession = input.sessionId;
          activeInput = input;
          calls.push(input);
          return script(input, hooks);
        },
        async abort() {
          aborted.push(activeSession);
          await lifecycle.abort?.(activeInput);
        },
        async dispose() {
          await lifecycle.dispose?.(activeInput);
        },
      };
    },
  });
  hosts.push(host);
  host.setBackends(infos);
  const project = await host.addProject(directory);
  const session = async (backend: BackendId = "claude") =>
    host.createSession({ projectId: project.id, backend });
  return { directory, host, calls, aborted, project, session };
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const host of hosts.splice(0)) await host.dispose();
  for (const directory of temporary.splice(0)) {
    // Each target is a fresh mkdtemp fixture owned by this test.
    if (!path.basename(directory).startsWith("oint-host-"))
      throw new Error("Unexpected fixture path");
    await rm(directory, { recursive: true, force: true });
  }
});

describe("WorkbenchHost", () => {
  it("persists custom project names and icons while keeping legacy directory imports idempotent", async () => {
    const { host, directory, project } = await fixture(async () => ({ text: "unused" }));
    const target = path.join(directory, "actual-folder");
    await mkdir(target);
    const custom = await host.addProject(target, { name: "  My workspace  ", icon: projectIcon });
    expect(custom).toMatchObject({ name: "My workspace", icon: projectIcon, path: target });
    expect(await host.addProject(target)).toEqual(custom);
    await expect(host.addProject(target, { name: "Accidental replacement" })).rejects.toThrow(
      "already a project",
    );
    expect(host.snapshot().projects).toEqual([project, custom]);
    const saved = await new WorkbenchStore(path.join(directory, "state")).load();
    expect(saved.projects).toEqual([project, custom]);
    expect(saved.projects[0]).not.toHaveProperty("icon");
  });

  it("edits project appearance without changing the directory, saved session or native resume identity", async () => {
    const { host, directory, project, session, calls } = await fixture(async () => ({
      text: "Saved answer",
      nativeSessionId: "saved-project-session",
    }));
    const current = await session();
    await host.send({ sessionId: current.id, text: "Keep this history" });
    await host.waitForIdle();
    const before = host.snapshot();
    const updated = await host.updateProject(project.id, {
      name: "  Display name  ",
      icon: projectIcon,
    });
    expect(updated).toEqual({ ...project, name: "Display name", icon: projectIcon });
    expect(host.snapshot().sessions).toEqual(before.sessions);
    expect(host.snapshot().tasks).toEqual(before.tasks);
    expect(calls).toHaveLength(1);
    await host.dispose();
    const restored = await createWorkbenchHost({
      dataDir: path.join(directory, "state"),
      factory: () => {
        throw new Error("Appearance edits do not start a CLI");
      },
    });
    hosts.push(restored);
    expect(restored.snapshot().projects).toEqual([updated]);
    expect(restored.snapshot().sessions).toEqual(before.sessions);
    const reset = await restored.updateProject(project.id, { name: "Default icon again" });
    expect(reset).toEqual({ ...project, name: "Default icon again" });
    const saved = await new WorkbenchStore(path.join(directory, "state")).load();
    expect(saved.projects).toEqual([reset]);
    expect(saved.sessions).toEqual(before.sessions);
  });

  it("allows project appearance changes during execution without interrupting the running session", async () => {
    const finished = deferred<BackendRunResult>();
    const { host, project, session, aborted, calls } = await fixture(async () => finished.promise);
    const current = await session();
    await host.send({ sessionId: current.id, text: "Long task" });
    await until(() => host.snapshot().sessions[0]?.status === "running");
    const running = host.snapshot().sessions;
    await host.updateProject(project.id, { name: "Work in progress", icon: projectIcon });
    expect(host.snapshot().sessions).toEqual(running);
    expect(calls).toHaveLength(1);
    expect(aborted).toEqual([]);
    finished.resolve({ text: "Finished normally" });
    await host.waitForIdle();
    expect(host.snapshot().sessions[0]?.messages.at(-1)?.text).toBe("Finished normally");
    expect(host.snapshot().projects[0]?.name).toBe("Work in progress");
  });

  it("rejects invalid project appearance without mutating existing projects or adding new ones", async () => {
    const { host, directory, project } = await fixture(async () => ({ text: "unused" }));
    const target = path.join(directory, "new-folder");
    await mkdir(target);
    const before = host.snapshot();
    for (const invalid of [
      null,
      {},
      { name: " \n\t " },
      { name: "a".repeat(161) },
      { name: "Icon", icon: "https://example.com/icon.png" },
      { name: "Icon", icon: "data:image/svg+xml,<svg/>" },
      { name: "Icon", icon: "data:image/png;base64,iVBORw0KGgo=" },
      { name: "Icon", icon: `data:image/png;base64,${"A".repeat(200_000)}` },
      { name: "Icon", icon: null },
    ]) {
      await expect(host.updateProject(project.id, invalid as ProjectAppearance)).rejects.toThrow();
      await expect(host.addProject(target, invalid as ProjectAppearance)).rejects.toThrow();
      expect(host.snapshot()).toEqual(before);
    }
    await expect(host.updateProject("missing", { name: "Valid" })).rejects.toThrow("项目不存在");
    const valid = await host.addProject(target, { name: "a".repeat(160) });
    expect(valid.name).toHaveLength(160);
  });

  it("preserves a damaged store instead of accepting unsafe project icon URLs", async () => {
    const { host, directory } = await fixture(async () => ({ text: "unused" }));
    await host.dispose();
    const store = new WorkbenchStore(path.join(directory, "state"));
    const saved = JSON.parse(await readFile(store.filePath, "utf8"));
    saved.projects[0].icon = "https://example.com/tracking.png";
    const damaged = JSON.stringify(saved);
    await writeFile(store.filePath, damaged, "utf8");
    await expect(store.load()).rejects.toThrow("项目记录损坏");
    expect(await readFile(store.filePath, "utf8")).toBe(damaged);
  });

  it("uses current Magpie preferences for Antigravity launches and persists them without changing a saved session", async () => {
    const created = vi.fn();
    const { host, session, directory } = await fixture(
      async () => ({ text: "Done", nativeSessionId: "saved-agy" }),
      { created },
    );
    const current = await session("antigravity");
    await host.configureSession(current.id, {
      model: "saved-model",
      permissionMode: "plan",
      reasoningEffort: "high",
    });
    const settings = structuredClone(host.snapshot().settings);
    settings.backends.antigravity.launchMode = "magpie";
    settings.backends.antigravity.magpieExecutable = "D:\\Magpie Apps\\magpie.exe";
    await host.saveSettings(settings);
    await host.send({ sessionId: current.id, text: "First turn" });
    await until(() => host.snapshot().sessions[0]?.status === "idle");
    expect(created).toHaveBeenLastCalledWith(
      "antigravity",
      expect.objectContaining({
        path: "antigravity.exe",
        launchMode: "magpie",
        magpieExecutable: "D:\\Magpie Apps\\magpie.exe",
      }),
    );
    expect(host.snapshot().sessions[0]).toMatchObject({
      model: "saved-model",
      permissionMode: "plan",
      reasoningEffort: "high",
      nativeSessionId: "saved-agy",
    });
    const loaded = await new WorkbenchStore(path.join(directory, "state")).load();
    expect(loaded.settings.backends.antigravity).toMatchObject({
      launchMode: "magpie",
      magpieExecutable: "D:\\Magpie Apps\\magpie.exe",
    });
    const direct = structuredClone(settings);
    direct.backends.antigravity.launchMode = "direct";
    await host.saveSettings(direct);
    await host.send({ sessionId: current.id, text: "Continue saved session" });
    await until(() => host.snapshot().sessions[0]?.status === "idle");
    expect(created).toHaveBeenLastCalledWith(
      "antigravity",
      expect.objectContaining({ launchMode: "direct" }),
    );
    expect(host.snapshot().sessions[0]).toMatchObject({
      model: "saved-model",
      permissionMode: "plan",
      reasoningEffort: "high",
      nativeSessionId: "saved-agy",
    });
  });

  it("adds new backends to an existing version 1 store without changing saved conversations", async () => {
    const { host, session, directory } = await fixture(async () => ({
      text: "Saved answer",
      nativeSessionId: "saved-native",
    }));
    const current = await session();
    await host.configureSession(current.id, {
      model: "saved-model",
      permissionMode: "plan",
      reasoningEffort: "high",
    });
    await host.send({ sessionId: current.id, text: "Saved prompt" });
    await host.waitForIdle();
    await host.dispose();
    const statePath = path.join(directory, "state", "workbench-v1.json");
    const legacy = JSON.parse(await readFile(statePath, "utf8"));
    delete legacy.settings.backends.antigravity;
    delete legacy.settings.backends.opencode;
    legacy.settings.backends.codex.model = "custom-default";
    const source = JSON.stringify(legacy);
    await writeFile(statePath, source, "utf8");
    const store = new WorkbenchStore(path.dirname(statePath));
    const loaded = await store.load();
    expect(loaded.sessions).toEqual(legacy.sessions);
    expect(loaded.projects).toEqual(legacy.projects);
    expect(loaded.tasks).toEqual(legacy.tasks);
    expect(loaded.settings.backends.codex).toEqual(legacy.settings.backends.codex);
    expect(loaded.settings.backends.antigravity).toEqual({
      executable: "",
      model: "",
      permissionMode: "",
    });
    expect(loaded.settings.backends.opencode).toEqual({
      executable: "",
      model: "",
      permissionMode: "",
      agent: "",
    });
    expect(await readFile(statePath, "utf8")).toBe(source);
    await store.save(loaded);
    expect((await store.load()).sessions[0]).toMatchObject({
      id: current.id,
      model: "saved-model",
      permissionMode: "plan",
      reasoningEffort: "high",
      nativeSessionId: "saved-native",
    });
  });

  it("persists OpenCode native agent selection, effort and transport independently of permission settings", async () => {
    const { host, project, calls, directory } = await fixture(async () => ({
      text: "Native response",
      nativeSessionId: "ses_opencode",
    }));
    const settings = structuredClone(host.snapshot().settings);
    settings.backends.opencode.agent = "reviewer";
    settings.backends.opencode.model = "provider/model";
    await host.saveSettings(settings);
    const current = await host.createSession({
      projectId: project.id,
      backend: "opencode",
      reasoningEffort: "high",
    });
    expect(current).toMatchObject({
      agent: "reviewer",
      model: "provider/model",
      permissionMode: "",
    });
    await host.send({ sessionId: current.id, text: "Review this" });
    await host.waitForIdle();
    expect(calls[0]).toMatchObject({
      agent: "reviewer",
      reasoningEffort: "high",
      permissionMode: "",
    });
    await host.configureSession(current.id, {
      model: "",
      permissionMode: "",
      reasoningEffort: "",
      agent: "",
    });
    await host.send({ sessionId: current.id, text: "Continue using CLI defaults" });
    await host.waitForIdle();
    expect(calls[1]).toMatchObject({
      agent: "",
      reasoningEffort: "",
      nativeSessionId: "ses_opencode",
    });
    const saved = (await new WorkbenchStore(path.join(directory, "state")).load()).sessions[0];
    expect(saved).toMatchObject({
      agent: "",
      nativeSessionId: "ses_opencode",
      nativeConnection: { backend: "opencode", transport: "opencode-acp" },
    });
  });

  it("prevents OpenCode's plan agent from gaining write access through delegation", async () => {
    const { host, project, calls } = await fixture(async (input, hooks) => {
      expect(input.agent).toBe("plan");
      expect(input.permissionMode).toBe("");
      expect(input.allowDelegation).toBe(false);
      await expect(hooks.delegate({ backend: "codex", task: "edit files" })).rejects.toThrow(
        "计划或只读模式",
      );
      return { text: "Plan remains read-only" };
    });
    const current = await host.createSession({
      projectId: project.id,
      backend: "opencode",
      agent: "plan",
    });
    await host.send({ sessionId: current.id, text: "Plan a change" });
    await host.waitForIdle();
    expect(calls).toHaveLength(1);
    expect(host.snapshot().tasks).toHaveLength(0);
    expect(host.snapshot().sessions[0]?.messages.at(-1)?.text).toBe("Plan remains read-only");
  });

  it("persists actual native titles without creating messages and keeps manual names", async () => {
    let currentHooks: BackendHooks | undefined;
    const done = deferred<BackendRunResult>();
    const { host, session, directory } = await fixture(async (_input, hooks) => {
      currentHooks = hooks;
      hooks.event({ type: "native-session", id: "native-title-session" });
      hooks.event({ type: "session-title", title: "  CLI generated\nconversation title  " });
      return done.promise;
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "A prompt that is not the native title" });
    await until(() => currentHooks !== undefined);
    expect(host.snapshot().sessions[0]).toMatchObject({
      title: "CLI generated conversation title",
      titleSource: "native",
      messages: [expect.objectContaining({ role: "user" })],
    });
    currentHooks!.event({ type: "session-title", title: "  " });
    expect(host.snapshot().sessions[0]?.title).toBe("CLI generated conversation title");
    await host.renameSession(current.id, "My own name");
    currentHooks!.event({ type: "session-title", title: "Late CLI title" });
    expect(host.snapshot().sessions[0]).toMatchObject({
      title: "My own name",
      titleSource: "manual",
    });
    done.resolve({ text: "Native answer" });
    await host.waitForIdle();
    currentHooks!.event({ type: "session-title", title: "Stale completed-run title" });
    const saved = (await new WorkbenchStore(path.join(directory, "state")).load()).sessions[0]!;
    expect(saved.title).toBe("My own name");
    expect(saved.titleSource).toBe("manual");
    expect(host.snapshot().sessions[0]?.title).toBe("My own name");
  });

  it("does not replace an empty conversation's manual name with its first prompt", async () => {
    const { host, session } = await fixture(async (_input, hooks) => {
      hooks.event({ type: "session-title", title: "CLI automatic title" });
      return { text: "Answer" };
    });
    const current = await session();
    await host.renameSession(current.id, "Name before first send");
    await host.send({ sessionId: current.id, text: "First prompt" });
    await host.waitForIdle();
    expect(host.snapshot().sessions[0]).toMatchObject({
      title: "Name before first send",
      titleSource: "manual",
    });
  });

  it("refreshes only matching known native sessions without reordering their history", async () => {
    const { host, session, directory } = await fixture(async () => ({
      text: "Answer",
      nativeSessionId: "known-native-session",
    }));
    const current = await session("codex");
    await host.send({ sessionId: current.id, text: "Initial fallback" });
    await host.waitForIdle();
    const before = host.snapshot().sessions[0]!;
    const read = vi.fn(async () => new Map([[current.id, "Native persisted name"]]));
    await host.refreshSessionTitles(read);
    expect(read).toHaveBeenCalledWith([
      {
        sessionId: current.id,
        backend: "codex",
        nativeSessionId: "known-native-session",
        nativeSessionFile: undefined,
        cwd: directory,
        executable: "codex.exe",
      },
    ]);
    const saved = (await new WorkbenchStore(path.join(directory, "state")).load()).sessions[0]!;
    expect(saved).toMatchObject({
      title: "Native persisted name",
      titleSource: "native",
      updatedAt: before.updatedAt,
      messages: before.messages,
    });

    await host.renameSession(current.id, "Keep local rename");
    read.mockClear();
    await host.refreshSessionTitles(read);
    expect(read).not.toHaveBeenCalled();
    expect(host.snapshot().sessions[0]?.title).toBe("Keep local rename");

    const other = await session("pi");
    await host.send({ sessionId: other.id, text: "Pi prompt" });
    await host.waitForIdle();
    host.setBackends(
      infos.map((info) => (info.id === "pi" ? { ...info, path: "new-pi.exe" } : info)),
    );
    await host.refreshSessionTitles(read);
    expect(read).not.toHaveBeenCalled();
  });

  it("keeps a manual rename or deletion that happens while native metadata is loading", async () => {
    const { host, session } = await fixture(async () => ({
      text: "Answer",
      nativeSessionId: "known-native-session",
    }));
    const current = await session();
    await host.send({ sessionId: current.id, text: "Initial fallback" });
    await host.waitForIdle();
    const titles = deferred<Map<string, string>>();
    const refresh = host.refreshSessionTitles(() => titles.promise);
    await host.renameSession(current.id, "User renamed while reading");
    titles.resolve(new Map([[current.id, "Stale CLI name"]]));
    await refresh;
    expect(host.snapshot().sessions[0]?.title).toBe("User renamed while reading");

    const removed = await session();
    await host.send({ sessionId: removed.id, text: "Another fallback" });
    await host.waitForIdle();
    const late = deferred<Map<string, string>>();
    const pending = host.refreshSessionTitles(() => late.promise);
    await host.deleteSession(removed.id);
    late.resolve(new Map([[removed.id, "Deleted CLI name"]]));
    await pending;
    expect(host.snapshot().sessions).toHaveLength(1);
  });

  it("keeps the latest native title refresh even when its result is unchanged", async () => {
    const { host, session, directory } = await fixture(async (_input, hooks) => {
      hooks.event({ type: "session-title", title: "Current native name" });
      return { text: "Answer", nativeSessionId: "known-native-session" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "Initial fallback" });
    await host.waitForIdle();
    const before = host.snapshot().sessions[0]!;
    const older = deferred<Map<string, string>>();
    const newer = deferred<Map<string, string>>();
    const read = vi.fn().mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const oldRefresh = host.refreshSessionTitles(read);
    const latestRefresh = host.refreshSessionTitles(read);
    expect(read).toHaveBeenCalledTimes(2);

    newer.resolve(new Map([[current.id, "Current native name"]]));
    await latestRefresh;
    older.resolve(new Map([[current.id, "Outdated native name"]]));
    await oldRefresh;

    expect(host.snapshot().sessions[0]).toEqual(before);
    const saved = (await new WorkbenchStore(path.join(directory, "state")).load()).sessions[0]!;
    expect(saved).toMatchObject({
      title: "Current native name",
      titleSource: "native",
      updatedAt: before.updatedAt,
      messages: before.messages,
    });
  });

  it("preserves unavailable native names and rejects stale run metadata", async () => {
    let count = 0;
    let latest: BackendHooks | undefined;
    const next = deferred<BackendRunResult>();
    const { host, session } = await fixture(async (_input, hooks) => {
      latest = hooks;
      if (++count === 1) return { text: "Answer", nativeSessionId: "known-session" };
      return next.promise;
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "Fallback title" });
    await host.waitForIdle();
    await host.refreshSessionTitles(async () => {
      throw new Error("Unsupported native metadata");
    });
    expect(host.snapshot().sessions[0]?.title).toBe("Fallback title");
    const old = latest!;
    await host.send({ sessionId: current.id, text: "Second prompt" });
    await until(() => count === 2);
    old.event({ type: "session-title", title: "Wrong previous run" });
    expect(host.snapshot().sessions[0]?.title).toBe("Fallback title");
    latest!.event({ type: "session-title", title: "Current CLI title" });
    next.resolve({ text: "Second answer" });
    await host.waitForIdle();
    expect(host.snapshot().sessions[0]?.title).toBe("Current CLI title");
  });

  it("persists actual assistant completion time independently of later session changes", async () => {
    let now = 1_800_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const firstResult = deferred<BackendRunResult>();
    const started = deferred<void>();
    let turn = 0;
    const { host, session, directory } = await fixture(async (_input, hooks) => {
      hooks.event({ type: "text", text: "Native answer" });
      started.resolve();
      return ++turn === 1 ? firstResult.promise : { text: "Next answer" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "First task" });
    await started.promise;
    const pending = host
      .snapshot()
      .sessions[0]!.messages.find((item) => item.role === "assistant")!;
    expect(pending.createdAt).toBe(now);
    expect(pending.completedAt).toBeUndefined();

    now += 131_000;
    firstResult.resolve({ text: "Native answer" });
    await host.waitForIdle();
    const completedAt = now;
    const first = host.snapshot().sessions[0]!.messages.find((item) => item.id === pending.id)!;
    expect(first).toMatchObject({ outcome: "completed", completedAt });
    expect(completedAt - first.createdAt).toBe(131_000);

    now += 5_000;
    await host.renameSession(current.id, "Renamed after completion");
    now += 10_000;
    await host.send({ sessionId: current.id, text: "Second task" });
    await host.waitForIdle();
    const saved = (await new WorkbenchStore(path.join(directory, "state")).load()).sessions[0]!;
    expect(saved.messages.find((item) => item.id === first.id)?.completedAt).toBe(completedAt);
    expect(saved.messages.filter((item) => item.role === "assistant").at(-1)?.completedAt).toBe(
      now,
    );
    expect(saved.updatedAt).toBeGreaterThan(completedAt);
  });

  it.each(["cancelled", "error"] as const)(
    "records the actual end of an existing assistant for a %s outcome",
    async (outcome) => {
      let now = 1_800_000_000_000;
      vi.spyOn(Date, "now").mockImplementation(() => now);
      const result = deferred<BackendRunResult>();
      const started = deferred<void>();
      const { host, session, directory } = await fixture((_input, hooks) => {
        hooks.event({ type: "text", text: "Native partial answer" });
        started.resolve();
        return result.promise;
      });
      const current = await session();
      await host.send({ sessionId: current.id, text: "Go" });
      await started.promise;
      now += 75_000;
      if (outcome === "cancelled") {
        const stopping = host.stop(current.id);
        result.resolve({ text: "" });
        await stopping;
      } else {
        result.reject(new Error("Native failure"));
      }
      await host.waitForIdle();
      const saved = (await new WorkbenchStore(path.join(directory, "state")).load()).sessions[0]!;
      expect(saved.messages.find((item) => item.role === "assistant")).toMatchObject({
        text: "Native partial answer",
        completedAt: now,
        outcome,
      });
    },
  );

  it("preserves native text phases and corrects a late snapshot by its own source identity", async () => {
    const { host, session, directory } = await fixture(async (_input, hooks) => {
      hooks.event({ type: "text", text: "Inspecting ", sourceId: "comment" });
      hooks.event({
        type: "tool",
        id: "read",
        name: "read",
        input: "parser.ts",
        status: "running",
      });
      hooks.event({ type: "text", text: "the parser.", sourceId: "comment" });
      hooks.event({
        type: "text",
        text: "Partial answer",
        sourceId: "partial",
        phase: "partial_answer",
      });
      // The phase arrives after another item's body: it belongs to both
      // segments of this exact source, never to the most recent text part.
      hooks.event({
        type: "text",
        text: "Inspecting the parser.",
        sourceId: "comment",
        phase: "commentary",
        replace: true,
      });
      hooks.event({
        type: "text",
        text: "Corrected partial",
        sourceId: "partial",
        phase: "partial_answer",
        replace: true,
      });
      hooks.event({ type: "text", text: "Final", sourceId: "answer", phase: "final_answer" });
      hooks.event({ type: "text", text: " answer", sourceId: "answer", phase: "final_answer" });
      hooks.event({
        type: "text",
        text: "Final answer.",
        sourceId: "answer",
        phase: "final_answer",
        replace: true,
      });
      hooks.event({ type: "text", text: "Unknown phase body", sourceId: "unknown" });
      return { text: "Inspecting the parser.Corrected partialFinal answer.Unknown phase body" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "Go" });
    await host.waitForIdle();
    const assistant = host
      .snapshot()
      .sessions[0]!.messages.find((message) => message.role === "assistant")!;
    expect(assistant.text).toBe(
      "Inspecting the parser.Corrected partialFinal answer.Unknown phase body",
    );
    expect(assistant.parts).toEqual([
      { type: "text", sourceId: "comment", text: "Inspecting ", phase: "commentary" },
      { type: "tool", toolId: "read" },
      { type: "text", sourceId: "comment", text: "the parser.", phase: "commentary" },
      { type: "text", sourceId: "partial", text: "Corrected partial", phase: "partial_answer" },
      { type: "text", sourceId: "answer", text: "Final answer.", phase: "final_answer" },
      { type: "text", sourceId: "unknown", text: "Unknown phase body" },
    ]);
    const saved = (await new WorkbenchStore(path.join(directory, "state")).load()).sessions[0]!;
    expect(saved.messages.find((message) => message.role === "assistant")?.parts).toEqual(
      assistant.parts,
    );
  });

  it("keeps native process status outside assistant content and clears it after every outcome", async () => {
    const done = deferred<BackendRunResult>();
    let currentHooks: BackendHooks | undefined;
    const { host, session, directory } = await fixture((_input, hooks) => {
      currentHooks = hooks;
      return done.promise;
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "Go" });
    await until(() => currentHooks !== undefined);
    currentHooks!.event({ type: "process-status", status: { phase: "compacting" } });
    expect(host.snapshot().sessions[0]?.processStatus).toEqual({ phase: "compacting" });
    expect(host.snapshot().sessions[0]?.messages.map((message) => message.role)).toEqual(["user"]);
    currentHooks!.event({
      type: "process-status",
      status: { phase: "retrying", label: "Native connection error" },
    });
    expect(host.snapshot().sessions[0]?.processStatus).toEqual({
      phase: "retrying",
      label: "Native connection error",
    });
    currentHooks!.event({ type: "process-status", status: null });
    expect(host.snapshot().sessions[0]?.processStatus).toBeUndefined();
    currentHooks!.event({ type: "process-status", status: { phase: "requesting" } });
    done.resolve({ text: "" });
    await host.waitForIdle();
    expect(host.snapshot().sessions[0]?.processStatus).toBeUndefined();
    expect(host.snapshot().sessions[0]?.messages).toHaveLength(1);
    expect(
      (await new WorkbenchStore(path.join(directory, "state")).load()).sessions[0]?.processStatus,
    ).toBeUndefined();
    // The completed run cannot publish a late lifecycle signal into a later turn.
    currentHooks!.event({ type: "process-status", status: { phase: "compacting" } });
    expect(host.snapshot().sessions[0]?.processStatus).toBeUndefined();
  });

  it("clears a native process status on failure without creating an assistant", async () => {
    const { host, session } = await fixture(async (_input, hooks) => {
      hooks.event({ type: "process-status", status: { phase: "retrying" } });
      throw new Error("Native request failed");
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "Go" });
    await host.waitForIdle();
    expect(host.snapshot().sessions[0]?.processStatus).toBeUndefined();
    expect(host.snapshot().sessions[0]?.status).toBe("error");
    expect(
      host.snapshot().sessions[0]?.messages.some((message) => message.role === "assistant"),
    ).toBe(false);
  });

  it("persists next-turn configuration and keeps streaming parts in native order", async () => {
    const { host, session, calls, directory } = await fixture(async (_input, hooks) => {
      hooks.event({ type: "reasoning", text: "Think first" });
      hooks.event({ type: "text", text: "Before" });
      hooks.event({ type: "tool", id: "tool", name: "read", input: "a.ts", status: "running" });
      hooks.event({
        type: "tool",
        id: "tool",
        name: "read",
        output: "contents",
        status: "completed",
      });
      hooks.event({ type: "text", text: "After" });
      hooks.event({
        type: "usage",
        usage: { contextTokens: 600, contextWindow: 10000, inputTokens: Number.NaN },
      });
      return { text: "BeforeAfter" };
    });
    const current = await session();
    const config = { model: "native-model", reasoningEffort: "high", permissionMode: "plan" };
    await host.configureSession(current.id, config);
    await host.send({ sessionId: current.id, text: "Go" });
    await host.waitForIdle();
    expect(calls[0]).toMatchObject(config);
    const saved = (await new WorkbenchStore(path.join(directory, "state")).load()).sessions[0]!;
    expect(saved.contextUsage).toEqual({ contextTokens: 600, contextWindow: 10000 });
    expect(saved.messages[1]).toMatchObject({
      outcome: "completed",
      text: "BeforeAfter",
      parts: [
        { type: "reasoning", text: "Think first" },
        { type: "text", text: "Before" },
        { type: "tool", toolId: "tool" },
        { type: "text", text: "After" },
      ],
    });
    await host.configureSession(current.id, { model: "", reasoningEffort: "", permissionMode: "" });
    expect(host.snapshot().sessions[0]?.contextUsage).toBeUndefined();
  });

  it("rejects configuration changes while a turn is running", async () => {
    const done = deferred<BackendRunResult>();
    const { host, session } = await fixture(() => done.promise);
    const current = await session();
    await host.send({ sessionId: current.id, text: "Go" });
    await expect(
      host.configureSession(current.id, {
        model: "different",
        reasoningEffort: "",
        permissionMode: "",
      }),
    ).rejects.toThrow("任务结束");
    done.resolve({ text: "Done" });
    await host.waitForIdle();
    expect(host.snapshot().sessions[0]?.model).toBe(current.model);
  });
  it.each(["claude", "codex", "pi"] as const)(
    "passes only images natively to %s while preserving file references in prompt and history",
    async (backend) => {
      const { host, session, directory, calls } = await fixture(async () => ({ text: "received" }));
      const current = await session(backend);
      const attachments = [
        {
          id: "text",
          name: "notes.txt",
          path: path.join(directory, "notes.txt"),
          mimeType: "text/plain",
          size: 12,
        },
        {
          id: "image",
          name: "screen.png",
          path: path.join(directory, "screen.png"),
          mimeType: "image/png",
          size: 20,
        },
      ];
      await host.send({ sessionId: current.id, text: "Inspect these files", attachments });
      await host.waitForIdle();
      expect(calls[0]?.attachments).toEqual([attachments[1]]);
      expect(calls[0]?.prompt).toContain(JSON.stringify(attachments[0]!.path));
      expect(calls[0]?.prompt).toContain("notes.txt");
      const message = host.snapshot().sessions[0]?.messages[0];
      expect(message?.attachments).toEqual(attachments);
      expect(message?.text).toBe("Inspect these files");
    },
  );

  it("runs a real adapter contract and persists native identity without appending final text twice", async () => {
    const { host, session, directory } = await fixture(async (_input, hooks) => {
      hooks.event({ type: "native-session", id: "native-a", file: "C:/sessions/a.jsonl" });
      hooks.event({ type: "text", text: "Hello" });
      hooks.event({ type: "text", text: " world" });
      hooks.event({ type: "tool", id: "t1", name: "read", input: "file.ts", status: "running" });
      hooks.event({ type: "tool", id: "t1", name: "read", output: "data", status: "completed" });
      return { text: "Hello world" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "Explain code" });
    await host.waitForIdle();
    const saved = host.snapshot().sessions[0]!;
    expect(saved.status).toBe("idle");
    expect(saved.nativeSessionId).toBe("native-a");
    expect(saved.messages.filter((message) => message.role === "assistant")).toHaveLength(1);
    expect(saved.messages[1]?.text).toBe("Hello world");
    expect(saved.messages[1]?.tools).toEqual([
      { id: "t1", name: "read", input: "file.ts", output: "data", status: "completed" },
    ]);
    const disk = JSON.parse(
      await readFile(path.join(directory, "state/workbench-v1.json"), "utf8"),
    );
    expect(disk.sessions[0].nativeSessionId).toBe("native-a");
    expect(disk.sessions[0].nativeConnection).toMatchObject({
      backend: "claude",
      executable: "claude.exe",
      transport: "claude-agent-sdk",
      createdVersion: "test",
      lastVersion: "test",
    });
  });

  it("refuses to resume a native session through a different CLI installation", async () => {
    const { host, session, calls } = await fixture(async () => ({
      text: "done",
      nativeSessionId: "native-original",
    }));
    const current = await session();
    await host.send({ sessionId: current.id, text: "first" });
    await host.waitForIdle();
    host.setBackends(
      infos.map((info) => (info.id === "claude" ? { ...info, path: "other-claude.exe" } : info)),
    );
    await host.send({ sessionId: current.id, text: "continue" });
    await host.waitForIdle();
    expect(calls).toHaveLength(1);
    expect(host.snapshot().sessions[0]?.error).toContain("CLI 路径已改变");
    expect(host.snapshot().sessions[0]?.nativeSessionId).toBe("native-original");
    host.setBackends(infos);
    await host.send({ sessionId: current.id, text: "restored path" });
    await host.waitForIdle();
    expect(calls).toHaveLength(2);
    expect(calls[1]?.nativeSessionId).toBe("native-original");
  });

  it("allows an in-place CLI version upgrade while recording both versions", async () => {
    const { host, session, directory, calls } = await fixture(async () => ({
      text: "done",
      nativeSessionId: "native-original",
    }));
    const current = await session();
    await host.send({ sessionId: current.id, text: "first" });
    await host.waitForIdle();
    host.setBackends(infos.map((info) => ({ ...info, version: "upgraded" })));
    await host.send({ sessionId: current.id, text: "continue" });
    await host.waitForIdle();
    expect(calls).toHaveLength(2);
    const disk = JSON.parse(
      await readFile(path.join(directory, "state/workbench-v1.json"), "utf8"),
    );
    expect(disk.sessions[0].nativeConnection).toMatchObject({
      createdVersion: "test",
      lastVersion: "upgraded",
    });
  });

  it("serializes independent sessions sharing a directory", async () => {
    const first = deferred<void>();
    let entered = 0;
    const { host, session } = await fixture(async () => {
      entered++;
      if (entered === 1) await first.promise;
      return { text: "done" };
    });
    const a = await session();
    const b = await session("codex");
    await host.send({ sessionId: a.id, text: "first" });
    await until(() => entered === 1);
    await host.send({ sessionId: b.id, text: "second" });
    expect(host.snapshot().sessions.find((item) => item.id === b.id)?.status).toBe("queued");
    expect(entered).toBe(1);
    first.resolve();
    await host.waitForIdle();
    expect(entered).toBe(2);
  });

  it("executes sessions in different project directories independently", async () => {
    const gate = deferred<void>();
    const { host, session, directory, calls } = await fixture(async () => {
      await gate.promise;
      return { text: "done" };
    });
    const otherDirectory = path.join(directory, "other-project");
    await mkdir(otherDirectory);
    const otherProject = await host.addProject(otherDirectory);
    const first = await session();
    const second = await host.createSession({ projectId: otherProject.id, backend: "codex" });
    await host.send({ sessionId: first.id, text: "one" });
    await host.send({ sessionId: second.id, text: "two" });
    await until(() => calls.length === 2);
    expect(host.snapshot().sessions.map((item) => item.status)).toEqual(["running", "running"]);
    gate.resolve();
    await host.waitForIdle();
  });

  it("cancels a queued turn without starting its backend", async () => {
    const gate = deferred<void>();
    const { host, session, calls } = await fixture(async () => {
      await gate.promise;
      return { text: "done" };
    });
    const a = await session();
    const b = await session("codex");
    await host.send({ sessionId: a.id, text: "first" });
    await until(() => calls.length === 1);
    await host.send({ sessionId: b.id, text: "second" });
    await host.stop(b.id);
    expect(calls).toHaveLength(1);
    expect(host.snapshot().sessions.find((item) => item.id === b.id)?.status).toBe("idle");
    gate.resolve();
    await host.waitForIdle();
  });

  it("preserves the last native tool status and output when its turn is cancelled", async () => {
    const { host, session, directory } = await fixture(async (_input, hooks) => {
      hooks.event({
        type: "tool",
        id: "native-running",
        name: "shell",
        input: "build",
        output: "Native partial output\n",
        status: "running",
      });
      hooks.event({
        type: "tool",
        id: "native-empty",
        name: "read",
        input: "parser.ts",
        status: "running",
      });
      hooks.event({
        type: "tool",
        id: "native-failed",
        name: "read",
        input: "missing.ts",
        output: "Native file not found",
        status: "error",
      });
      await new Promise<void>((_resolve, reject) =>
        hooks.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
      );
      return { text: "unreachable" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "Go" });
    await until(
      () =>
        host.snapshot().sessions[0]?.messages.some((message) => message.tools?.length === 3) ??
        false,
    );
    const nativeTools = host
      .snapshot()
      .sessions[0]!.messages.find((message) => message.role === "assistant")!.tools;
    await host.stop(current.id);
    await host.waitForIdle();
    const saved = host.snapshot().sessions[0]!;
    const assistant = saved.messages.find((message) => message.role === "assistant")!;
    expect(saved.status).toBe("idle");
    expect(assistant.outcome).toBe("cancelled");
    expect(assistant.tools).toEqual(nativeTools);
    expect(assistant.tools?.map((tool) => [tool.status, tool.output])).toEqual([
      ["running", "Native partial output\n"],
      ["running", ""],
      ["error", "Native file not found"],
    ]);
    expect(saved.messages.at(-1)).toMatchObject({
      role: "system",
      text: expect.stringContaining("执行已取消"),
    });
    const persisted = (await new WorkbenchStore(path.join(directory, "state")).load()).sessions[0]!;
    expect(persisted.messages.find((message) => message.role === "assistant")?.tools).toEqual(
      nativeTools,
    );
  });

  it.each(
    BACKEND_IDS.flatMap((parent) =>
      BACKEND_IDS.filter((child) => child !== parent).map((child) => [parent, child] as const),
    ),
  )("delegates %s → %s and returns results through the parent hook", async (parent, target) => {
    const { host, session, calls } = await fixture(async (input, hooks) => {
      if (input.allowDelegation) {
        const result = await hooks.delegate({
          backend: target,
          task: "Review file",
          context: "Only the relevant context",
          requestId: "tool-1",
        });
        return { text: `Parent received: ${result.text}` };
      }
      expect(input.prompt).toContain("Only the relevant context");
      return { text: "Child result", nativeSessionId: `native-${target}` };
    });
    const current = await session(parent);
    await host.send({ sessionId: current.id, text: "Delegate review" });
    await host.waitForIdle();
    expect(calls).toHaveLength(2);
    expect(calls[1]?.allowDelegation).toBe(false);
    expect(calls[0]?.cwd).toBe(calls[1]?.cwd);
    const state = host.snapshot();
    expect(state.tasks[0]?.status).toBe("completed");
    expect(state.sessions.find((item) => item.id === current.id)?.messages.at(-1)?.text).toBe(
      "Parent received: Child result",
    );
    expect(
      state.sessions.find((item) => item.parentSessionId === current.id)?.nativeSessionId,
    ).toBe(`native-${target}`);
  });

  it("deduplicates concurrent delivery of one native tool call", async () => {
    const { host, session, calls } = await fixture(async (input, hooks) => {
      if (!input.allowDelegation) return { text: "once" };
      const task = { backend: "codex" as const, task: "Review", requestId: "native-call-1" };
      const [one, two] = await Promise.all([hooks.delegate(task), hooks.delegate(task)]);
      expect(one.taskId).toBe(two.taskId);
      const afterCompletion = await hooks.delegate(task);
      expect(afterCompletion.taskId).toBe(one.taskId);
      return { text: "done" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "delegate" });
    await host.waitForIdle();
    expect(calls).toHaveLength(2);
    expect(host.snapshot().tasks).toHaveLength(1);
  });

  it("retains a completed child's deduplication record until the parent turn ends", async () => {
    const parentGate = deferred<void>();
    let childId = "";
    const { host, session, calls } = await fixture(async (input, hooks) => {
      if (!input.allowDelegation) return { text: "once" };
      const task = { backend: "codex" as const, task: "review", requestId: "native-call" };
      childId = (await hooks.delegate(task)).childSessionId;
      await parentGate.promise;
      await hooks.delegate(task);
      return { text: "done" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "delegate" });
    await until(() => !!childId);
    await expect(host.deleteSession(childId)).rejects.toThrow("父会话仍在执行");
    parentGate.resolve();
    await host.waitForIdle();
    expect(calls).toHaveLength(2);
    await host.deleteSession(childId);
    expect(host.snapshot().sessions).toHaveLength(1);
  });

  it("rejects overlapping child tasks and mutation of an existing native request", async () => {
    const childGate = deferred<void>();
    const { host, session } = await fixture(async (input, hooks) => {
      if (!input.allowDelegation) {
        await childGate.promise;
        return { text: "done" };
      }
      const first = hooks.delegate({ backend: "codex", task: "review", requestId: "same" });
      await expect(
        hooks.delegate({ backend: "pi", task: "second", requestId: "other" }),
      ).rejects.toThrow("已有子任务");
      await expect(
        hooks.delegate({ backend: "codex", task: "changed", requestId: "same" }),
      ).rejects.toThrow("不能改变任务内容");
      childGate.resolve();
      await first;
      return { text: "done" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "delegate" });
    await host.waitForIdle();
    expect(host.snapshot().tasks).toHaveLength(1);
    expect(host.snapshot().sessions[0]?.status).toBe("idle");
  });

  it("returns a child failure to its live parent", async () => {
    const { host, session } = await fixture(async (input, hooks) => {
      if (!input.allowDelegation) throw new Error("child unavailable");
      const result = await hooks.delegate({ backend: "codex", task: "review" });
      return { text: `${result.status}: ${result.text}` };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "delegate" });
    await host.waitForIdle();
    expect(host.snapshot().tasks[0]?.status).toBe("failed");
    expect(host.snapshot().sessions[0]?.messages.at(-1)?.text).toBe("failed: child unavailable");
    expect(host.snapshot().sessions[0]?.status).toBe("idle");
  });

  it("reuses a child conversation with a new task and its native identity", async () => {
    let childId = "";
    const { host, session, calls } = await fixture(async (input, hooks) => {
      if (!input.allowDelegation)
        return {
          text: input.nativeSessionId ? "continued" : "first",
          nativeSessionId: "native-child",
        };
      const result = await hooks.delegate({
        backend: "codex",
        task: "Review",
        childSessionId: childId || undefined,
        requestId: "tool-1",
      });
      childId = result.childSessionId;
      return { text: result.text };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "first" });
    await host.waitForIdle();
    await host.send({ sessionId: current.id, text: "continue" });
    await host.waitForIdle();
    expect(host.snapshot().sessions).toHaveLength(2);
    expect(host.snapshot().tasks).toHaveLength(2);
    expect(calls[3]?.nativeSessionId).toBe("native-child");
  });

  it("rejects grandchildren in the host even when the adapter exposes a hook", async () => {
    const { host, session } = await fixture(async (input, hooks) => {
      if (input.allowDelegation) {
        const result = await hooks.delegate({ backend: "codex", task: "review" });
        expect(result.status).toBe("completed");
        return { text: result.text };
      }
      await expect(hooks.delegate({ backend: "pi", task: "grandchild" })).rejects.toThrow(
        "子代理不能再次派遣",
      );
      return { text: "rejected" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "delegate" });
    await host.waitForIdle();
    expect(host.snapshot().tasks).toHaveLength(1);
  });

  it.each([
    ["claude", "plan"],
    ["codex", "read-only"],
    ["antigravity", "plan"],
  ] as const)(
    "prevents %s %s mode from gaining write access through delegation",
    async (backend, permissionMode) => {
      const { host, project, calls } = await fixture(async (input, hooks) => {
        expect(input.allowDelegation).toBe(false);
        await expect(hooks.delegate({ backend: "pi", task: "modify files" })).rejects.toThrow(
          "计划或只读模式",
        );
        return { text: "restricted" };
      });
      const current = await host.createSession({ projectId: project.id, backend, permissionMode });
      await host.send({ sessionId: current.id, text: "delegate" });
      await host.waitForIdle();
      expect(calls).toHaveLength(1);
      expect(host.snapshot().tasks).toHaveLength(0);
      expect(host.snapshot().sessions[0]?.messages.at(-1)?.text).toBe("restricted");
    },
  );

  it("cancels a child independently and lets its parent handle the result", async () => {
    const { host, session } = await fixture(async (input, hooks) => {
      if (input.allowDelegation) {
        const result = await hooks.delegate({ backend: "codex", task: "wait" });
        return { text: `Child ${result.status}` };
      }
      await new Promise<void>((_resolve, reject) =>
        hooks.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
      );
      return { text: "unreachable" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "delegate" });
    await until(() => host.snapshot().tasks[0]?.status === "running");
    await host.stop(host.snapshot().tasks[0]!.childSessionId);
    await host.waitForIdle();
    const state = host.snapshot();
    expect(state.tasks[0]?.status).toBe("cancelled");
    expect(state.sessions.find((item) => item.id === current.id)?.messages.at(-1)?.text).toBe(
      "Child cancelled",
    );
  });

  it("cancels the whole chain and ignores events after a parent has been cancelled", async () => {
    let parentHooks: BackendHooks | undefined;
    const { host, session, aborted } = await fixture(async (input, hooks) => {
      if (input.allowDelegation) {
        parentHooks = hooks;
        await hooks.delegate({ backend: "codex", task: "wait" });
        hooks.event({ type: "text", text: "late text" });
        return { text: "late final text" };
      }
      await new Promise<void>((_resolve, reject) =>
        hooks.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
      );
      return { text: "" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "delegate" });
    await until(() => host.snapshot().tasks[0]?.status === "running");
    await host.stop(current.id);
    await host.waitForIdle();
    parentHooks?.event({ type: "text", text: "later still" });
    expect(aborted).toHaveLength(2);
    expect(host.snapshot().tasks[0]?.status).toBe("cancelled");
    expect(
      host
        .snapshot()
        .sessions.find((item) => item.id === current.id)
        ?.messages.some((message) => message.text.includes("late")),
    ).toBe(false);
  });

  it("holds the directory until both turn completion and abort confirmation", async () => {
    const stopGate = deferred<void>();
    const { host, session, calls, aborted } = await fixture(
      async (input, hooks) => {
        if (input.prompt === "first") {
          await new Promise<void>((resolve) =>
            hooks.signal.addEventListener("abort", () => resolve(), { once: true }),
          );
        }
        return { text: "done" };
      },
      {
        abort: async () => {
          await stopGate.promise;
        },
      },
    );
    const first = await session();
    const second = await session("codex");
    await host.send({ sessionId: first.id, text: "first" });
    await until(() => calls.length === 1);
    await host.send({ sessionId: second.id, text: "second" });
    const stopping = host.stop(first.id);
    await until(() => aborted.length === 1);
    expect(host.snapshot().sessions.find((item) => item.id === first.id)?.status).toBe("stopping");
    expect(host.snapshot().sessions.find((item) => item.id === second.id)?.status).toBe("queued");
    expect(calls).toHaveLength(1);
    stopGate.resolve();
    await stopping;
    await host.waitForIdle();
    expect(calls).toHaveLength(2);
  });

  it("blocks queued and future execution when process cleanup is unconfirmed", async () => {
    const gate = deferred<void>();
    let unconfirmed = true;
    const { host, session, calls } = await fixture(
      async () => {
        await gate.promise;
        return { text: "done" };
      },
      {
        dispose: async (input) => {
          if (unconfirmed && input?.prompt === "first") throw new Error("process still alive");
        },
      },
    );
    const first = await session();
    const second = await session("codex");
    await host.send({ sessionId: first.id, text: "first" });
    await until(() => calls.length === 1);
    await host.send({ sessionId: second.id, text: "second" });
    gate.resolve();
    await host.waitForIdle();
    expect(host.snapshot().sessions.find((item) => item.id === first.id)?.status).toBe(
      "interrupted",
    );
    expect(host.snapshot().sessions.find((item) => item.id === second.id)?.error).toContain(
      "停止尚未确认",
    );
    await host.send({ sessionId: second.id, text: "try again" });
    await host.waitForIdle();
    expect(calls).toHaveLength(1);
    await expect(host.dispose()).rejects.toThrow("process still alive");
    unconfirmed = false;
    await host.dispose();
  });

  it("retains an interrupted outcome after a failed abort confirmation", async () => {
    const { host, session, calls } = await fixture(
      async (input, hooks) => {
        if (input.prompt === "first") {
          await new Promise<void>((resolve) =>
            hooks.signal.addEventListener("abort", () => resolve(), { once: true }),
          );
        }
        return { text: "done" };
      },
      {
        abort: async () => {
          throw new Error("no exit confirmation");
        },
      },
    );
    const first = await session();
    const second = await session("codex");
    await host.send({ sessionId: first.id, text: "first" });
    await until(() => calls.length === 1);
    await host.send({ sessionId: second.id, text: "second" });
    await expect(host.stop(first.id)).rejects.toThrow("停止尚未确认");
    await host.waitForIdle();
    expect(host.snapshot().sessions.find((item) => item.id === first.id)?.status).toBe(
      "interrupted",
    );
    expect(calls).toHaveLength(1);
  });

  it("interrupts the parent when its child's process cleanup is unconfirmed", async () => {
    let parentSignal: AbortSignal | undefined;
    let unconfirmed = true;
    const { host, session } = await fixture(
      async (input, hooks) => {
        if (!input.allowDelegation) return { text: "child result" };
        parentSignal = hooks.signal;
        await hooks.delegate({ backend: "codex", task: "review" });
        return { text: "parent must not continue" };
      },
      {
        dispose: async (input) => {
          if (unconfirmed && input && !input.allowDelegation) throw new Error("child alive");
        },
      },
    );
    const current = await session();
    await host.send({ sessionId: current.id, text: "delegate" });
    await host.waitForIdle();
    expect(parentSignal?.aborted).toBe(true);
    expect(host.snapshot().tasks[0]?.status).toBe("interrupted");
    expect(host.snapshot().sessions.find((item) => item.id === current.id)?.status).toBe(
      "interrupted",
    );
    expect(
      host
        .snapshot()
        .sessions.find((item) => item.id === current.id)
        ?.messages.some((message) => message.text === "parent must not continue"),
    ).toBe(false);
    unconfirmed = false;
  });

  it("routes approval to the correct turn and invalidates it on cancellation", async () => {
    const { host, session } = await fixture(async (_input, hooks) => {
      await hooks.approve({
        title: "Run",
        description: "command",
        kind: "permission",
        choices: [
          { id: "allow", label: "允许" },
          { id: "deny", label: "拒绝" },
        ],
      });
      return { text: "approved" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "run" });
    await until(() => host.snapshot().approvals.length === 1);
    const request = host.snapshot().approvals[0]!;
    expect(request.sessionId).toBe(current.id);
    await host.stop(current.id);
    await host.waitForIdle();
    await expect(host.respondApproval(request.id, { choice: "allow" })).rejects.toThrow("失效");
    expect(host.snapshot().approvals).toHaveLength(0);
  });

  it("validates approval choices and returns a valid native answer", async () => {
    const { host, session } = await fixture(async (_input, hooks) => {
      const answer = await hooks.approve({
        title: "Run",
        description: "command",
        kind: "permission",
        choices: [
          { id: "allow", label: "允许" },
          { id: "deny", label: "拒绝" },
        ],
      });
      return { text: `choice:${answer.choice}` };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "run" });
    await until(() => host.snapshot().approvals.length === 1);
    const request = host.snapshot().approvals[0]!;
    await expect(host.respondApproval(request.id, { choice: "forged" })).rejects.toThrow("无效");
    expect(host.snapshot().approvals).toHaveLength(1);
    await host.respondApproval(request.id, { choice: "deny" });
    await host.waitForIdle();
    expect(host.snapshot().sessions[0]?.messages.at(-1)?.text).toBe("choice:deny");
    expect(host.snapshot().approvals).toHaveLength(0);
  });

  it("stays in waiting-approval while another native request remains pending", async () => {
    const { host, session } = await fixture(async (_input, hooks) => {
      const request = {
        title: "Run",
        description: "command",
        kind: "permission" as const,
        choices: [{ id: "allow", label: "允许" }],
      };
      await Promise.all([hooks.approve(request), hooks.approve(request)]);
      return { text: "both answered" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "run" });
    await until(() => host.snapshot().approvals.length === 2);
    await host.respondApproval(host.snapshot().approvals[0]!.id, { choice: "allow" });
    expect(host.snapshot().sessions[0]?.status).toBe("waiting-approval");
    await host.respondApproval(host.snapshot().approvals[0]!.id, { choice: "allow" });
    await host.waitForIdle();
    expect(host.snapshot().sessions[0]?.messages.at(-1)?.text).toBe("both answered");
  });

  it("rejects an approval and halts the run when its state cannot be saved", async () => {
    const { host, session } = await fixture(async (_input, hooks) => {
      await hooks.approve({
        title: "Run",
        description: "command",
        kind: "permission",
        choices: [{ id: "allow", label: "允许" }],
      });
      return { text: "should never run" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "run" });
    await until(() => host.snapshot().approvals.length === 1);
    const save = vi
      .spyOn(WorkbenchStore.prototype, "save")
      .mockRejectedValueOnce(new Error("disk full"));
    await expect(
      host.respondApproval(host.snapshot().approvals[0]!.id, { choice: "allow" }),
    ).rejects.toThrow("disk full");
    save.mockRestore();
    await host.waitForIdle();
    expect(host.hasActiveRuns()).toBe(false);
    expect(
      host.snapshot().sessions[0]?.messages.some((message) => message.text === "should never run"),
    ).toBe(false);
    await expect(host.send({ sessionId: current.id, text: "again" })).rejects.toThrow("无法保存");
  });

  it("resumes persisted interrupted records without automatically starting execution", async () => {
    const { host, session, directory, calls } = await fixture(async () => ({ text: "unused" }));
    const current = await session();
    await host.dispose();
    const statePath = path.join(directory, "state/workbench-v1.json");
    const state = JSON.parse(await readFile(statePath, "utf8"));
    state.sessions[0].status = "running";
    state.sessions[0].activeTurnId = "old-turn";
    state.sessions[0].nativeSessionId = "old-native";
    state.sessions[0].processStatus = { phase: "compacting" };
    const nativeTools = [
      {
        id: "native-running",
        name: "shell",
        input: "build",
        output: "Native partial output\n",
        status: "running",
      },
      { id: "native-empty", name: "read", input: "parser.ts", output: "", status: "running" },
      {
        id: "native-failed",
        name: "read",
        input: "missing.ts",
        output: "Native file not found",
        status: "error",
      },
    ];
    state.sessions[0].messages.push({
      id: "old-assistant",
      role: "assistant",
      text: "",
      createdAt: 1,
      turnId: "old-turn",
      tools: nativeTools,
    });
    await writeFile(statePath, JSON.stringify(state), "utf8");
    const resumed = await createWorkbenchHost({
      dataDir: path.join(directory, "state"),
      factory: () => {
        throw new Error("Must not automatically execute");
      },
    });
    hosts.push(resumed);
    expect(resumed.snapshot().sessions.find((item) => item.id === current.id)?.status).toBe(
      "interrupted",
    );
    expect(resumed.snapshot().sessions[0]?.nativeSessionId).toBe("old-native");
    expect(resumed.snapshot().sessions[0]?.activeTurnId).toBeUndefined();
    expect(resumed.snapshot().sessions[0]?.processStatus).toBeUndefined();
    expect(
      resumed.snapshot().sessions[0]?.messages.find((message) => message.id === "old-assistant"),
    ).toMatchObject({ outcome: "error", tools: nativeTools });
    expect(
      resumed.snapshot().sessions[0]?.messages.find((message) => message.id === "old-assistant")
        ?.completedAt,
    ).toBeUndefined();
    const persisted = (await new WorkbenchStore(path.join(directory, "state")).load()).sessions[0]!;
    expect(persisted.messages.find((message) => message.id === "old-assistant")?.tools).toEqual(
      nativeTools,
    );
    expect(
      persisted.messages.find((message) => message.id === "old-assistant")?.completedAt,
    ).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it.each([-1, "not-a-timestamp"])(
    "rejects an invalid stored completion time %s",
    async (completedAt) => {
      const { host, session, directory } = await fixture(async () => ({ text: "Native answer" }));
      const current = await session();
      await host.send({ sessionId: current.id, text: "Go" });
      await host.waitForIdle();
      await host.dispose();
      const statePath = path.join(directory, "state/workbench-v1.json");
      const state = JSON.parse(await readFile(statePath, "utf8"));
      state.sessions[0].messages.find(
        (item: { role: string }) => item.role === "assistant",
      ).completedAt = completedAt;
      const corrupted = JSON.stringify(state);
      await writeFile(statePath, corrupted, "utf8");
      await expect(new WorkbenchStore(path.join(directory, "state")).load()).rejects.toThrow(
        "消息记录损坏",
      );
      expect(await readFile(statePath, "utf8")).toBe(corrupted);
    },
  );

  it("preserves and rejects a corrupt state file instead of silently resetting", async () => {
    const { host, directory } = await fixture(async () => ({ text: "unused" }));
    await host.dispose();
    const statePath = path.join(directory, "state/workbench-v1.json");
    const corrupt = '{"version":1,"sessions":broken}';
    await writeFile(statePath, corrupt, "utf8");
    await expect(
      createWorkbenchHost({
        dataDir: path.join(directory, "state"),
        factory: () => {
          throw new Error("unused");
        },
      }),
    ).rejects.toThrow("无法读取工作台数据");
    expect(await readFile(statePath, "utf8")).toBe(corrupt);
  });

  it("rejects an unrelated parent attempting to continue another parent's child", async () => {
    let child: WorkbenchSession | undefined;
    let firstParent = "";
    const { host, session } = await fixture(async (input, hooks) => {
      if (!input.allowDelegation) return { text: "done" };
      if (input.sessionId === firstParent)
        return { text: (await hooks.delegate({ backend: "codex", task: "first" })).text };
      await expect(
        hooks.delegate({ backend: "codex", task: "steal", childSessionId: child!.id }),
      ).rejects.toThrow("只能继续当前父会话");
      return { text: "rejected" };
    });
    const first = await session();
    firstParent = first.id;
    await host.send({ sessionId: first.id, text: "first" });
    await host.waitForIdle();
    child = host.snapshot().sessions.find((item) => item.parentSessionId === first.id);
    const second = await session("pi");
    await host.send({ sessionId: second.id, text: "steal" });
    await host.waitForIdle();
    expect(host.snapshot().tasks).toHaveLength(1);
  });
});
