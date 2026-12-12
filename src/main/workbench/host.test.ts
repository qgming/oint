import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BACKEND_IDS,
  type BackendId,
  type BackendInfo,
  backendCatalogIdentity,
  backendCommandCatalogIdentity,
  type ProjectAppearance,
  type WorkbenchSession,
} from "@/shared/workbench";
import type { BackendAdapter, BackendHooks, BackendRunInput, BackendRunResult } from "./backend";
import { createWorkbenchHost, type WorkbenchHost } from "./host";
import { type WorkbenchData, WorkbenchStore } from "./store";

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
    steer?: (text: string, input: BackendRunInput | undefined) => Promise<boolean>;
    persistent?: boolean;
  } = {},
) {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "oint-host-")));
  temporary.push(directory);
  const calls: BackendRunInput[] = [];
  const aborted: string[] = [];
  const host = await createWorkbenchHost({
    dataDir: path.join(directory, "state"),
    // Usage tests must never read the developer's real CLI history.
    nativeUsage: false,
    factory: (backend, info): BackendAdapter => {
      lifecycle.created?.(backend, info);
      let activeSession = "";
      let activeInput: BackendRunInput | undefined;
      let alive = false;
      return {
        run(input, hooks) {
          alive = true;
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
          alive = false;
        },
        ...(lifecycle.persistent ? { hasSession: () => alive, canReuse: () => alive } : {}),
        ...(lifecycle.steer
          ? { steer: (text: string) => lifecycle.steer!(text, activeInput) }
          : {}),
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

describe("native session lifetime", () => {
  it("closes a retained CLI to unblock a turn that cannot acknowledge interruption", async () => {
    const ended = deferred<void>();
    const disposed = vi.fn(async () => {
      ended.resolve();
    });
    const { host, session, calls } = await fixture(
      async () => {
        await ended.promise;
        return { text: "interrupted" };
      },
      { persistent: true, abort: () => ended.promise, dispose: disposed },
    );
    const current = await session();
    await host.send({ sessionId: current.id, text: "wait" });
    await until(() => calls.length === 1);
    await host.dispose();
    expect(disposed).toHaveBeenCalled();
    expect(host.hasActiveRuns()).toBe(false);
  });
  it.each(BACKEND_IDS)(
    "retains %s across turns, stop, configuration changes and deletion until app exit",
    async (backend) => {
      const created = vi.fn();
      const disposed = vi.fn(async () => {});
      const { host, session, calls } = await fixture(
        async (input, hooks) => {
          hooks.event({ type: "native-session", id: `native-${input.sessionId}` });
          if (input.prompt === "wait")
            await new Promise<void>((resolve) =>
              hooks.signal.addEventListener("abort", () => resolve(), { once: true }),
            );
          return { text: "done", nativeSessionId: `native-${input.sessionId}` };
        },
        { persistent: true, created, dispose: disposed },
      );
      const current = await session(backend);
      for (const text of ["first", "second"]) {
        await host.send({ sessionId: current.id, text });
        await host.waitForIdle();
      }
      expect(created).toHaveBeenCalledTimes(1);
      expect(calls.every((input) => input.keepAlive)).toBe(true);
      expect(disposed).not.toHaveBeenCalled();
      await host.send({ sessionId: current.id, text: "wait" });
      await until(() => calls.length === 3);
      await host.stop(current.id);
      expect(disposed).not.toHaveBeenCalled();
      await host.send({ sessionId: current.id, text: "after-stop" });
      await host.waitForIdle();
      expect(created).toHaveBeenCalledTimes(1);
      await host.configureSession(current.id, {
        model: "changed",
        permissionMode: "",
        reasoningEffort: "",
      });
      await host.send({ sessionId: current.id, text: "after-config" });
      await host.waitForIdle();
      expect(created).toHaveBeenCalledTimes(2);
      expect(disposed).not.toHaveBeenCalled();
      await host.archiveSession(current.id);
      expect(disposed).not.toHaveBeenCalled();
      await host.deleteSession(current.id);
      expect(disposed).not.toHaveBeenCalled();
      expect(host.hasActiveRuns()).toBe(true);
      await host.dispose();
      expect(disposed).toHaveBeenCalledTimes(2);
      expect(host.hasActiveRuns()).toBe(false);
    },
  );

  it("preserves failed sessions and closes previous CLI sessions when a CLI switch takes effect", async () => {
    const disposed: string[] = [];
    const { host, session } = await fixture(
      async (input) => {
        if (input.prompt === "fail") throw new Error("provider failed");
        return { text: "done" };
      },
      {
        persistent: true,
        dispose: async (input) => {
          disposed.push(input?.prompt ?? "");
        },
      },
    );
    const current = await session("codex");
    await host.send({ sessionId: current.id, text: "fail" });
    await host.waitForIdle();
    expect(disposed).toEqual([]);
    await host.send({ sessionId: current.id, text: "retry" });
    await host.waitForIdle();
    expect(disposed).toEqual([]);
    await host.configureSession(current.id, {
      backend: "pi",
      model: "",
      permissionMode: "",
      reasoningEffort: "",
    });
    await host.send({ sessionId: current.id, text: "new-cli" });
    await host.waitForIdle();
    expect(disposed.sort()).toEqual(["fail", "retry"]);
    await host.dispose();
    expect(disposed).toHaveLength(3);
    expect(disposed[2]).toContain("new-cli");
  });
});

describe("conversation archive", () => {
  it.each(["archiveSession", "deleteSession"] as const)(
    "%s waits for descendants while the parent's completed turn is still being saved",
    async (action) => {
      const completeParent = deferred<void>();
      const finishSave = deferred<void>();
      const { host, session, calls, aborted } = await fixture(async (input, hooks) => {
        if (input.prompt === "parent") {
          await hooks.delegate({ task: "leaf" });
          await completeParent.promise;
        } else {
          await new Promise<void>((resolve) =>
            hooks.signal.addEventListener("abort", () => resolve(), { once: true }),
          );
        }
        return { text: "done" };
      });
      const parent = await session();
      await host.send({ sessionId: parent.id, text: "parent" });
      await until(() => calls.length === 2);
      const child = calls[1]!.sessionId;
      const original = WorkbenchStore.prototype.save;
      let savingCompletedTurn = false;
      vi.spyOn(WorkbenchStore.prototype, "save").mockImplementation(async function (
        this: WorkbenchStore,
        data: WorkbenchData,
      ) {
        if (
          !savingCompletedTurn &&
          data.sessions.find((item) => item.id === parent.id)?.turns?.at(-1)?.status === "completed"
        ) {
          savingCompletedTurn = true;
          await finishSave.promise;
        }
        return original.call(this, data);
      });
      completeParent.resolve();
      let finished = false;
      let operation: Promise<void> | undefined;
      try {
        await until(() => savingCompletedTurn);
        operation = host[action](parent.id).then(() => {
          finished = true;
        });
        await until(() => aborted.includes(child));
        expect(finished).toBe(false);
        expect(host.snapshot().sessions).toHaveLength(2);
      } finally {
        completeParent.resolve();
        finishSave.resolve();
        await operation;
      }
      await host.waitForIdle();
      expect(host.hasActiveRuns()).toBe(false);
      if (action === "archiveSession") {
        expect(host.snapshot().sessions.every((item) => item.archivedAt !== undefined)).toBe(true);
        expect(host.snapshot().tasks[0]?.status).toBe("cancelled");
      } else expect(host.snapshot().sessions).toEqual([]);
    },
  );

  it("round-trips the lead's current and retired members, nested agents and team history without launching tasks", async () => {
    const { host, session, directory, calls } = await fixture(async (input, hooks) => {
      if (input.prompt.startsWith("[Oint 团队 /"))
        await hooks.delegate({ task: "nested review", mode: "wait" });
      return { text: "History to retain" };
    });
    const lead = await session();
    const unrelated = await session();
    const { teamId } = await host.teamAction({
      action: "spawn",
      leadSessionId: lead.id,
      name: "worker",
      prompt: "work",
    });
    await host.waitForIdle();
    await host.teamAction({ action: "respawn", teamId, name: "worker" });
    await host.waitForIdle();
    await host.teamAction({ action: "task_create", teamId, subject: "Keep task board" });
    await host.teamAction({ action: "send", teamId, to: "lead", message: "Keep communication" });
    await host.waitForIdle();
    await host.teamAction({ action: "close", teamId });
    const detail = await host.teamDetail(teamId);
    const before = host.snapshot();
    const count = calls.length;

    await host.archiveSession(lead.id);
    await host.archiveSession(lead.id);
    expect(host.hasActiveRuns()).toBe(false);
    const archived = host.snapshot().sessions.filter((item) => item.id !== unrelated.id);
    expect(archived.length).toBeGreaterThanOrEqual(5);
    expect(new Set(archived.map((item) => item.archivedAt)).size).toBe(1);
    expect(
      archived.every((item) => Number.isFinite(item.archivedAt) && item.orchestrationPaused),
    ).toBe(true);
    expect(
      host.snapshot().sessions.find((item) => item.id === unrelated.id)?.archivedAt,
    ).toBeUndefined();
    expect(archived.map((item) => item.messages)).toEqual(
      before.sessions.filter((item) => item.id !== unrelated.id).map((item) => item.messages),
    );
    for (const target of archived) {
      await expect(host.send({ sessionId: target.id, text: "blocked" })).rejects.toThrow("归档");
      await expect(host.sendQueuedMessage(target.id, "missing", "next")).rejects.toThrow("归档");
    }
    await expect(
      host.teamAction({ action: "spawn", leadSessionId: lead.id, prompt: "blocked" }),
    ).rejects.toThrow("归档");
    const member = archived.find((item) => item.teamLeadSessionId)!;
    await expect(host.restoreSession(member.id)).rejects.toThrow("所属主会话");
    expect(calls).toHaveLength(count);

    await host.dispose();
    const reopened = await createWorkbenchHost({
      dataDir: path.join(directory, "state"),
      nativeUsage: false,
      factory: () => {
        throw new Error("unexpected launch");
      },
    });
    hosts.push(reopened);
    expect(
      reopened.snapshot().sessions.filter((item) => item.archivedAt !== undefined),
    ).toHaveLength(archived.length);
    await reopened.restoreSession(lead.id);
    expect(reopened.snapshot().sessions.every((item) => item.archivedAt === undefined)).toBe(true);
    expect(
      reopened.snapshot().sessions.find((item) => item.id === member.id)?.parentSessionId,
    ).toBeUndefined();
    expect(await reopened.teamDetail(teamId)).toEqual(detail);
    expect(reopened.snapshot().tasks).toEqual(before.tasks);
    expect(reopened.hasActiveRuns()).toBe(false);
    await reopened.archiveSession(lead.id);
    await reopened.deleteSession(lead.id);
    expect(reopened.snapshot().sessions.map((item) => item.id)).toEqual([unrelated.id]);
    expect(reopened.snapshot().tasks).toEqual([]);
    expect(reopened.snapshot().teams).toEqual([]);
    await expect(
      readFile(path.join(directory, "state", "teams", teamId, "messages.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("stops running members and their approvals, preserving queued input through exit and restore", async () => {
    const cleanup = deferred<void>();
    let leaf = "";
    const { host, session, directory, calls, aborted } = await fixture(
      async (input, hooks) => {
        if (input.prompt.startsWith("[Oint 团队 /")) {
          await hooks.delegate({ task: "approval", mode: "wait" });
        } else if (input.prompt.startsWith("任务：\napproval")) {
          leaf = input.sessionId;
          await hooks.approve({
            title: "Edit?",
            description: "edit",
            kind: "permission",
            choices: [{ id: "allow", label: "Allow" }],
          });
        }
        return { text: "done" };
      },
      {
        abort: async (input) => {
          if (input?.sessionId === leaf) await cleanup.promise;
        },
      },
    );
    const lead = await session();
    const { teamId } = await host.teamAction({
      action: "spawn",
      leadSessionId: lead.id,
      name: "worker",
      prompt: "work",
    });
    await until(() => host.snapshot().approvals.length === 1);
    const member = host.snapshot().teams[0]!.members[1]!;
    await host.send({ sessionId: member.sessionId, text: "keep member input", mode: "queue" });
    await host.send({ sessionId: leaf, text: "keep child input", mode: "queue" });
    const queue = new Map(host.snapshot().sessions.map((item) => [item.id, item.pendingMessages]));
    let completed = false;
    const operation = host.archiveSession(lead.id).then(() => {
      completed = true;
    });
    try {
      await until(() => aborted.includes(leaf));
      expect(completed).toBe(false);
      await expect(host.send({ sessionId: member.sessionId, text: "too late" })).rejects.toThrow(
        "归档",
      );
      await expect(host.teamAction({ action: "resume", teamId })).rejects.toThrow("归档");
      await expect(host.deleteSession(lead.id)).rejects.toThrow("归档");
    } finally {
      cleanup.resolve();
    }
    await operation;
    await host.waitForIdle();
    expect(host.hasActiveRuns()).toBe(false);
    expect(host.snapshot().approvals).toEqual([]);
    expect(calls).toHaveLength(2);
    for (const id of [member.sessionId, leaf])
      expect(host.snapshot().sessions.find((item) => item.id === id)?.pendingMessages).toEqual(
        queue.get(id),
      );
    await host.dispose();

    const restoredCalls: string[] = [];
    const reopened = await createWorkbenchHost({
      dataDir: path.join(directory, "state"),
      nativeUsage: false,
      factory: () => ({
        async run(input) {
          restoredCalls.push(input.prompt);
          return { text: "done" };
        },
        async abort() {},
        async dispose() {},
      }),
    });
    hosts.push(reopened);
    reopened.setBackends(infos);
    for (const id of [member.sessionId, leaf])
      expect(reopened.snapshot().sessions.find((item) => item.id === id)?.pendingMessages).toEqual(
        queue.get(id),
      );
    await expect(reopened.teamAction({ action: "resume", teamId })).rejects.toThrow("归档");
    await expect(reopened.stop(lead.id)).rejects.toThrow("归档");
    await reopened.restoreSession(lead.id);
    await reopened.waitForIdle();
    expect(restoredCalls).toEqual([]);
    await reopened.sendQueuedMessage(leaf, queue.get(leaf)![0]!.id, "next");
    await reopened.waitForIdle();
    expect(restoredCalls).toEqual(["keep child input"]);
    expect(
      reopened.snapshot().sessions.find((item) => item.id === member.sessionId)?.pendingMessages,
    ).toEqual(queue.get(member.sessionId));
  });

  it.each(["abort", "dispose"] as const)(
    "keeps conversations visible when %s cannot confirm stopping",
    async (failure) => {
      let fail = true;
      const { host, session, calls } = await fixture(
        async (_input, hooks) => {
          await new Promise<void>((resolve) =>
            hooks.signal.addEventListener("abort", () => resolve(), { once: true }),
          );
          return { text: "done" };
        },
        {
          [failure]: async () => {
            if (fail) throw new Error("stop unconfirmed");
          },
        },
      );
      const current = await session();
      await host.send({ sessionId: current.id, text: "run" });
      await until(() => calls.length === 1);
      await host.send({ sessionId: current.id, text: "keep queued", mode: "queue" });
      try {
        await expect(host.archiveSession(current.id)).rejects.toThrow(
          /stop unconfirmed|停止尚未确认/,
        );
        await host.waitForIdle();
        expect(host.snapshot().sessions[0]?.archivedAt).toBeUndefined();
        expect(host.snapshot().sessions[0]?.pendingMessages?.[0]?.text).toBe("keep queued");
      } finally {
        fail = false;
      }
    },
  );
});

describe("agent enable preferences", () => {
  it("reads isolated discovery priority metadata without reading full session history", async () => {
    const { host, session } = await fixture(async () => ({ text: "Previous reply" }));
    const current = await session("claude");
    await host.send({ sessionId: current.id, text: "Previous conversation" });
    await host.waitForIdle();
    const staged = await host.configureSession(current.id, {
      backend: "codex",
      model: "next-model",
      permissionMode: "",
      reasoningEffort: "",
    });
    const archived = await session("pi");
    await host.archiveSession(archived.id);
    const archivedState = host.snapshot().sessions.find((item) => item.id === archived.id)!;
    expect(staged.messages.length).toBeGreaterThan(0);
    const snapshot = vi.spyOn(host, "snapshot").mockImplementation(() => {
      throw new Error("Discovery metadata must not read full session history.");
    });
    const state = host.discoveryState();
    expect(Object.keys(state).sort()).toEqual(["backends", "sessions", "settings"]);
    expect(state.sessions).toEqual([
      {
        backend: "claude",
        createdAt: staged.createdAt,
        updatedAt: staged.updatedAt,
        archivedAt: undefined,
        pendingBackend: "codex",
      },
      {
        backend: "pi",
        createdAt: archivedState.createdAt,
        updatedAt: archivedState.updatedAt,
        archivedAt: archivedState.archivedAt,
        pendingBackend: undefined,
      },
    ]);
    state.sessions[0]!.backend = "opencode";
    state.sessions[0]!.pendingBackend = "antigravity";
    expect(host.discoveryState().sessions[0]).toMatchObject({
      backend: "claude",
      pendingBackend: "codex",
    });
    expect(snapshot).not.toHaveBeenCalled();
  });

  it("masks disabled discovery results and isolates settings and backend capabilities", async () => {
    const { host } = await fixture(async () => ({ text: "unused" }));
    const settings = host.settings();
    settings.backends.pi.enabled = false;
    await host.saveSettings(settings);
    host.setBackends(infos.map((info) => ({ ...info, detecting: true })));
    const publicState = host.snapshot();
    const state = host.discoveryState();
    expect(state.backends).toEqual(publicState.backends);
    expect(state.backends.find((info) => info.id === "pi")).toMatchObject({
      available: false,
      detecting: false,
    });
    expect(state.backends.find((info) => info.id === "codex")).toMatchObject({
      available: true,
      detecting: true,
    });
    state.settings.backends.pi.enabled = true;
    state.settings.backends.codex.executable = "mutated.exe";
    state.backends[0]!.capabilities.images = false;
    state.backends.pop();
    const next = host.discoveryState();
    expect(next.settings).toEqual(publicState.settings);
    expect(next.backends).toEqual(publicState.backends);
  });

  it("starts with every enabled CLI detecting and represents disabled integrations without an installation error", async () => {
    const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "oint-host-")));
    temporary.push(directory);
    const factory = vi.fn((): BackendAdapter => {
      throw new Error("unexpected CLI launch");
    });
    const host = await createWorkbenchHost({
      dataDir: path.join(directory, "state"),
      factory,
      nativeUsage: false,
    });
    hosts.push(host);
    expect(host.snapshot().backends.map((info) => info.id)).toEqual(BACKEND_IDS);
    expect(
      host
        .snapshot()
        .backends.every((info) => info.detecting === true && !info.available && !info.error),
    ).toBe(true);
    const project = await host.addProject(directory);
    const current = await host.createSession({ projectId: project.id, backend: "codex" });
    await expect(host.send({ sessionId: current.id, text: "Wait for discovery" })).rejects.toThrow(
      "detection is in progress",
    );
    expect(factory).not.toHaveBeenCalled();
    const settings = host.snapshot().settings;
    settings.backends.pi.enabled = false;
    await host.saveSettings(settings);
    const reopened = await createWorkbenchHost({
      dataDir: path.join(directory, "state"),
      factory,
      nativeUsage: false,
    });
    hosts.push(reopened);
    expect(reopened.snapshot().backends.find((info) => info.id === "pi")).toMatchObject({
      available: false,
      detecting: false,
      path: null,
    });
    expect(reopened.snapshot().backends.find((info) => info.id === "pi")?.error).toBeUndefined();
  });

  it("preserves matching native commands through a pending placeholder and invalidates only a confirmed changed CLI", async () => {
    const { host, session, directory } = await fixture(async () => ({ text: "unused" }));
    const current = await session("codex");
    const info = infos.find((entry) => entry.id === "codex")!;
    const catalog = {
      commands: [
        { name: "review", invocation: "/review", description: "Review", kind: "builtin" as const },
      ],
    };
    host.updateCommandCatalog({
      backend: "codex",
      identity: backendCommandCatalogIdentity(info, directory),
      catalog,
    });
    const commands = host
      .snapshot()
      .sessions.find((item) => item.id === current.id)?.nativeCommands;
    expect(commands?.commands).toEqual(catalog.commands);
    host.setBackends(
      infos.map((entry) =>
        entry.id === "codex"
          ? { ...entry, path: null, version: null, available: false, detecting: true }
          : entry,
      ),
    );
    expect(host.snapshot().sessions.find((item) => item.id === current.id)?.nativeCommands).toEqual(
      commands,
    );
    host.setBackends(infos);
    expect(host.snapshot().sessions.find((item) => item.id === current.id)?.nativeCommands).toEqual(
      commands,
    );
    host.setBackends(
      infos.map((entry) =>
        entry.id === "codex" ? { ...entry, version: "changed version" } : entry,
      ),
    );
    expect(
      host.snapshot().sessions.find((item) => item.id === current.id)?.nativeCommands,
    ).toBeUndefined();
  });

  it("ignores late discovery results after the host closes", async () => {
    const { host } = await fixture(async () => ({ text: "unused" }));
    await host.dispose();
    const before = host.snapshot();
    host.setBackends(infos.map((info) => ({ ...info, version: "late version" })));
    expect(host.snapshot()).toEqual(before);
  });

  it("uses one persisted default policy for every backend without changing existing conversations", async () => {
    const { host, session, directory } = await fixture(async () => ({ text: "done" }));
    const existing = await session();
    expect(existing.permissionMode).toBe("auto-edit");
    const settings = host.snapshot().settings;
    settings.defaultPermissionMode = "full-access";
    settings.backends.codex.permissionMode = "ask-for-approval";
    await host.saveSettings(settings);
    for (const backend of BACKEND_IDS)
      expect((await session(backend)).permissionMode).toBe("full-access");
    expect(host.snapshot().sessions.find((item) => item.id === existing.id)?.permissionMode).toBe(
      "auto-edit",
    );
    expect(
      (await new WorkbenchStore(path.join(directory, "state")).load()).settings
        .defaultPermissionMode,
    ).toBe("full-access");
    await expect(
      host.saveSettings({ ...settings, defaultPermissionMode: "plan" as never }),
    ).rejects.toThrow("设置格式无效");
  });

  it("persists disabled agents and blocks create, switch, send and queued delivery with stale discovery", async () => {
    const { host, session, project, directory, calls } = await fixture(async () => ({
      text: "done",
    }));
    const current = await session("codex");
    const other = await session("claude");
    const settings = host.snapshot().settings;
    settings.backends.codex.enabled = false;
    await host.saveSettings(settings);
    host.setBackends(infos);
    expect(host.snapshot().backends.find((item) => item.id === "codex")?.available).toBe(false);
    await expect(session("codex")).rejects.toThrow("disabled");
    await expect(
      host.configureSession(other.id, {
        backend: "codex",
        model: "",
        permissionMode: "",
        reasoningEffort: "",
      }),
    ).rejects.toThrow("disabled");
    await expect(
      host.send({ sessionId: current.id, text: "blocked", attachments: [] }),
    ).rejects.toThrow("disabled");
    await expect(host.sendQueuedMessage(current.id, "missing", "next")).rejects.toThrow("disabled");
    expect(calls).toHaveLength(0);
    const reopened = await createWorkbenchHost({
      dataDir: path.join(directory, "state"),
      factory: () => {
        throw Error("unexpected launch");
      },
    });
    hosts.push(reopened);
    expect(reopened.snapshot().settings.backends.codex.enabled).toBe(false);
    expect(
      reopened
        .snapshot()
        .sessions.some((item) => item.id === current.id && item.projectId === project.id),
    ).toBe(true);
    await expect(
      reopened.createSession({ projectId: project.id, backend: "codex" }),
    ).rejects.toThrow("disabled");
    settings.backends.codex.enabled = true;
    await host.saveSettings(settings);
    await host.send({ sessionId: current.id, text: "enabled", attachments: [] });
    await host.waitForIdle();
    expect(calls.map((input) => input.prompt)).toEqual(["enabled"]);
  });

  it("finishes the active turn and preserves the queue until explicitly resumed after re-enabling", async () => {
    const completion = deferred<BackendRunResult>();
    const { host, session, calls, aborted } = await fixture(async (input) =>
      input.prompt === "first" ? completion.promise : { text: "next done" },
    );
    const current = await session();
    await host.send({ sessionId: current.id, text: "first", attachments: [] });
    await until(() => calls.length === 1);
    await host.send({ sessionId: current.id, text: "second", attachments: [], mode: "queue" });
    const queuedId = host.snapshot().sessions[0]!.pendingMessages![0]!.id;
    const settings = host.snapshot().settings;
    settings.backends.claude.enabled = false;
    await host.saveSettings(settings);
    completion.resolve({ text: "first done" });
    await host.waitForIdle();
    expect(calls).toHaveLength(1);
    expect(aborted).toEqual([]);
    expect(host.snapshot().sessions[0]!.pendingMessages?.[0]?.id).toBe(queuedId);
    settings.backends.claude.enabled = true;
    await host.saveSettings(settings);
    await host.waitForIdle();
    expect(calls).toHaveLength(1);
    await host.sendQueuedMessage(current.id, queuedId, "next");
    await host.waitForIdle();
    expect(calls.map((input) => input.prompt)).toEqual(["first", "second"]);
  });

  it("rejects malformed enable preferences", async () => {
    const { host } = await fixture(async () => ({ text: "done" }));
    const settings = host.snapshot().settings;
    Object.assign(settings.backends.claude, { enabled: "false" });
    await expect(host.saveSettings(settings)).rejects.toThrow("设置格式无效");
    expect(host.snapshot().settings.backends.claude.enabled).toBeUndefined();
    delete settings.backends.claude.enabled;
    Object.assign(settings, { tools: { delegation: "false" } });
    await expect(host.saveSettings(settings)).rejects.toThrow("设置格式无效");
  });
});

describe("built-in tools", () => {
  it("withholds subagent delegation when disabled and restores it from the next turn", async () => {
    const { host, session, calls } = await fixture(async () => ({ text: "done" }));
    const settings = host.snapshot().settings;
    settings.tools = { delegation: false };
    await host.saveSettings(settings);
    const current = await session();
    await host.send({ sessionId: current.id, text: "without delegation" });
    await host.waitForIdle();
    expect(calls[0]).toMatchObject({ allowDelegation: false, registerDelegation: false });

    settings.tools = { delegation: true };
    await host.saveSettings(settings);
    await host.send({ sessionId: current.id, text: "with delegation" });
    await host.waitForIdle();
    expect(calls[1]).toMatchObject({ allowDelegation: true, registerDelegation: true });
  });

  it("defaults older settings without a tools block to enabled", async () => {
    const { host, session, calls } = await fixture(async () => ({ text: "done" }));
    const settings = host.snapshot().settings;
    delete settings.tools;
    await host.saveSettings(settings);
    const current = await session();
    await host.send({ sessionId: current.id, text: "enabled by default" });
    await host.waitForIdle();
    expect(calls[0]).toMatchObject({
      allowDelegation: true,
      registerDelegation: true,
      allowTeams: true,
      registerTeams: true,
    });
  });

  it("keeps both tools off when the user explicitly disabled them", async () => {
    const { host, session, calls } = await fixture(async () => ({ text: "done" }));
    const settings = host.snapshot().settings;
    settings.tools = { delegation: false, teams: false };
    await host.saveSettings(settings);
    const current = await session();
    await host.send({ sessionId: current.id, text: "explicitly disabled" });
    await host.waitForIdle();
    expect(calls[0]).toMatchObject({
      allowDelegation: false,
      registerDelegation: false,
      allowTeams: false,
      registerTeams: false,
    });
    await expect(
      host.teamAction({
        action: "spawn",
        leadSessionId: current.id,
        name: "blocked",
        cli: "pi",
        prompt: "Should not start",
      }),
    ).rejects.toThrow("团队工具未启用");
  });
});

describe("WorkbenchHost", () => {
  it("updates commands only for matching CLI identity and directory without running a model or reordering sessions", async () => {
    const { host, session, directory, calls } = await fixture(async () => ({ text: "unexpected" }));
    const codex = await session("codex");
    const claude = await session("claude");
    const worktree = path.join(directory, "worktree");
    await mkdir(worktree);
    const otherProject = await host.addProject(worktree);
    const other = await host.createSession({ projectId: otherProject.id, backend: "codex" });
    const info = infos.find((item) => item.id === "codex")!;
    const catalog = {
      commands: [
        { name: "updated", invocation: "$updated", description: "Native", kind: "skill" as const },
      ],
    };
    const update = {
      backend: "codex" as const,
      identity: backendCommandCatalogIdentity(info, directory),
      catalog,
    };
    const before = host.snapshot();
    host.updateCommandCatalog({
      ...update,
      identity: backendCommandCatalogIdentity({ ...info, version: "old" }, directory),
    });
    expect(host.snapshot().revision).toBe(before.revision);
    host.updateCommandCatalog(update);
    const changed = host.snapshot();
    expect(changed.sessions.find((item) => item.id === codex.id)).toMatchObject({
      nativeCommands: {
        backend: "codex",
        identity: backendCatalogIdentity(info),
        commands: catalog.commands,
      },
      updatedAt: codex.updatedAt,
    });
    for (const id of [claude.id, other.id])
      expect(changed.sessions.find((item) => item.id === id)?.nativeCommands).toBeUndefined();
    host.updateCommandCatalog(update);
    expect(host.snapshot().revision).toBe(changed.revision);
    const settings = changed.settings;
    settings.backends.codex.enabled = false;
    await host.saveSettings(settings);
    const disabled = host.snapshot().revision;
    host.updateCommandCatalog({ ...update, catalog: { commands: [] } });
    expect(host.snapshot().revision).toBe(disabled);
    expect(calls).toHaveLength(0);
  });
  it("keeps a native command intact after switching agents and hands history to the next ordinary message", async () => {
    const { host, session, calls } = await fixture(async (_input, hooks) => {
      hooks.event({ type: "native-session", id: "native-test" });
      return { text: "done", nativeSessionId: "native-test" };
    });
    const current = await session("claude");
    await host.send({ sessionId: current.id, text: "Keep the previous acceptance requirements" });
    await host.waitForIdle();
    await host.configureSession(current.id, {
      backend: "codex",
      model: "",
      permissionMode: "",
      reasoningEffort: "",
    });
    const command = { backend: "codex" as const, invocation: "/review" };
    await host.send({ sessionId: current.id, text: "/review inspect actual changes", command });
    await host.waitForIdle();
    expect(calls[1]).toMatchObject({
      prompt: "/review inspect actual changes",
      command,
      nativeSessionId: undefined,
    });
    await host.send({ sessionId: current.id, text: "Continue the task" });
    await host.waitForIdle();
    expect(calls[2]?.prompt).toContain("Keep the previous acceptance requirements");
    expect(calls[2]?.prompt).toContain("Continue the task");
    await host.send({ sessionId: current.id, text: "One last detail" });
    await host.waitForIdle();
    expect(calls[3]?.prompt).toBe("One last detail");
  });

  it("rejects stale command selection and queues native commands instead of steering them as text", async () => {
    const pending = deferred<BackendRunResult>();
    const steer = vi.fn(async () => true);
    const { host, session, calls } = await fixture(
      async () => (calls.length === 1 ? pending.promise : { text: "command done" }),
      { steer },
    );
    const current = await session("codex");
    await expect(
      host.send({
        sessionId: current.id,
        text: "$test",
        command: { backend: "pi", invocation: "$test" },
      }),
    ).rejects.toThrow("命令");
    await expect(
      host.send({
        sessionId: current.id,
        text: "different",
        command: { backend: "codex", invocation: "$test" },
      }),
    ).rejects.toThrow("命令");
    await host.send({ sessionId: current.id, text: "Start" });
    await until(() => calls.length === 1);
    const command = { backend: "codex" as const, invocation: "$test", path: "D:/project/SKILL.md" };
    await host.send({ sessionId: current.id, text: "$test check everything", command });
    expect(steer).not.toHaveBeenCalled();
    expect(host.snapshot().sessions[0]?.pendingMessages?.[0]?.command).toEqual(command);
    pending.resolve({ text: "done" });
    await host.waitForIdle();
    expect(calls[1]).toMatchObject({ prompt: "$test check everything", command });
  });
  it("stops and flushes tasks before an update, then accepts work again if installation fails", async () => {
    const { host, session, calls, aborted } = await fixture(async (_input, hooks) => {
      if (calls.length === 1)
        await new Promise<void>((resolve) =>
          hooks.signal.addEventListener("abort", () => resolve(), { once: true }),
        );
      return { text: "done" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "first task" });
    await until(() => calls.length === 1);
    const resume = await host.prepareForUpdate();
    expect(host.hasActiveRuns()).toBe(false);
    expect(aborted).toContain(current.id);
    await expect(host.send({ sessionId: current.id, text: "during install" })).rejects.toThrow(
      "准备安装更新",
    );
    resume();
    await host.send({ sessionId: current.id, text: "after failed install" });
    await host.waitForIdle();
    expect(calls).toHaveLength(2);
    expect(calls[1]?.prompt).toBe("after failed install");
  });

  it("switches agents with a fresh native session and carries existing dialogue into only its first run", async () => {
    const backends: BackendId[] = [];
    const { host, session, calls, directory } = await fixture(
      async (input) => ({
        text: `Reply to ${input.prompt}`,
        nativeSessionId: `native-${calls.length}`,
      }),
      { created: (backend) => backends.push(backend) },
    );
    const current = await session();
    await host.send({ sessionId: current.id, text: "Keep our earlier requirements" });
    await host.waitForIdle();
    const beforeSwitch = host.snapshot().sessions[0]!;
    const history = beforeSwitch.messages;
    const changed = await host.configureSession(current.id, {
      backend: "codex",
      model: "target",
      permissionMode: ":ask-for-approval",
      reasoningEffort: "high",
    });
    expect(changed.id).toBe(current.id);
    expect(changed.backend).toBe("claude");
    expect(changed.pendingConfiguration).toMatchObject({
      backend: "codex",
      model: "target",
      permissionMode: "ask-for-approval",
      reasoningEffort: "high",
    });
    expect(changed.messages).toEqual(history);
    expect(changed.nativeSessionId).toBe(beforeSwitch.nativeSessionId);
    expect(
      (await new WorkbenchStore(path.join(directory, "state")).load()).sessions[0]!
        .handoffMessageId,
    ).toBeUndefined();
    await host.send({ sessionId: current.id, text: "Continue on the new agent" });
    await host.waitForIdle();
    const switched = host.snapshot().sessions[0]!;
    expect(switched.backend).toBe("codex");
    expect(switched.messages.slice(0, history.length)).toEqual(history);
    expect(switched.messages[history.length]).toMatchObject({
      role: "system",
      notice: { kind: "agent", from: "Claude Code", to: "Codex" },
    });
    expect(switched.messages[history.length + 1]).toMatchObject({
      role: "user",
      text: "Continue on the new agent",
    });
    expect(switched.nativeSessionId).toBe("native-2");
    expect(calls[1]!.nativeSessionId).toBeUndefined();
    expect(calls[1]!.prompt).toContain("Keep our earlier requirements");
    expect(calls[1]!.prompt).toContain("Continue on the new agent");
    expect(calls[1]!.model).toBe("target");
    await host.send({ sessionId: current.id, text: "One more detail" });
    await host.waitForIdle();
    expect(calls[2]!.prompt).toBe("One more detail");
    expect(calls[2]!.nativeSessionId).toBe("native-2");
    expect(backends).toEqual(["claude", "codex", "codex"]);
  });

  it("records mid-conversation model switches once and skips unchanged configuration", async () => {
    const { host, session } = await fixture(async () => ({ text: "done" }));
    const current = await session();
    await host.send({ sessionId: current.id, text: "Start" });
    await host.waitForIdle();
    const before = host.snapshot().sessions[0]!.messages.length;
    await host.configureSession(current.id, {
      model: "next-model",
      permissionMode: "",
      reasoningEffort: "",
    });
    const staged = host.snapshot().sessions[0]!;
    expect(staged.messages).toHaveLength(before);
    expect(staged.model).not.toBe("next-model");
    expect(staged.pendingConfiguration).toMatchObject({ model: "next-model" });
    await host.send({ sessionId: current.id, text: "Use the new model" });
    await host.waitForIdle();
    const switched = host.snapshot().sessions[0]!;
    expect(switched.model).toBe("next-model");
    expect(switched.pendingConfiguration).toBeUndefined();
    expect(switched.messages[before]).toMatchObject({
      role: "system",
      notice: { kind: "model", from: "", to: "next-model" },
    });
    expect(switched.messages[before + 1]).toMatchObject({
      role: "user",
      text: "Use the new model",
    });
    const afterSwitch = switched.messages.length;
    await host.configureSession(current.id, {
      model: "next-model",
      permissionMode: "",
      reasoningEffort: "",
    });
    expect(host.snapshot().sessions[0]?.pendingConfiguration).toBeUndefined();
    await host.send({ sessionId: current.id, text: "Same model again" });
    await host.waitForIdle();
    expect(host.snapshot().sessions[0]?.messages).toHaveLength(afterSwitch + 2);
  });

  it("records an OpenCode agent-mode switch without emitting a model notice", async () => {
    const { host, session } = await fixture(async () => ({ text: "done" }));
    const current = await session("opencode");
    await host.configureSession(current.id, {
      model: "",
      permissionMode: "",
      reasoningEffort: "",
      agent: "build",
    });
    await host.send({ sessionId: current.id, text: "Start" });
    await host.waitForIdle();
    await host.configureSession(current.id, {
      model: "",
      permissionMode: "",
      reasoningEffort: "",
      agent: "plan",
    });
    const staged = host.snapshot().sessions[0]!;
    expect(staged.agent).toBe("build");
    expect(staged.pendingConfiguration).toMatchObject({ agent: "plan" });
    await host.send({ sessionId: current.id, text: "Switch the agent" });
    await host.waitForIdle();
    const switched = host.snapshot().sessions[0]!;
    expect(switched.agent).toBe("plan");
    const notice = switched.messages.findIndex((message) => message.notice?.kind === "agent-mode");
    expect(switched.messages[notice]).toMatchObject({
      role: "system",
      notice: { kind: "agent-mode", from: "build", to: "plan" },
    });
    expect(switched.messages[notice + 1]).toMatchObject({
      role: "user",
      text: "Switch the agent",
    });
  });

  it("rejects switching a running agent without modifying its configuration or history", async () => {
    const finished = deferred<BackendRunResult>();
    const { host, session } = await fixture(async () => finished.promise);
    const current = await session();
    await host.send({ sessionId: current.id, text: "Running task" });
    await until(() => host.snapshot().sessions[0]?.status === "running");
    await expect(
      host.configureSession(current.id, {
        backend: "codex",
        model: "",
        permissionMode: "",
        reasoningEffort: "",
      }),
    ).rejects.toThrow("当前任务");
    expect(host.snapshot().sessions[0]!.backend).toBe("claude");
    finished.resolve({ text: "done" });
    await host.waitForIdle();
  });

  it("restores a pending agent handoff after reopening the workspace", async () => {
    const { host, session, directory } = await fixture(async (_input, hooks) => {
      hooks.event({ type: "text", text: "Earlier result" });
      return { text: "Earlier result", nativeSessionId: "old-native" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "Earlier instruction" });
    await host.waitForIdle();
    await host.configureSession(current.id, {
      backend: "codex",
      model: "",
      reasoningEffort: "",
      permissionMode: "",
    });
    await host.dispose();
    const run = vi.fn(async () => ({ text: "Continued", nativeSessionId: "new-native" }));
    const reopened = await createWorkbenchHost({
      dataDir: path.join(directory, "state"),
      factory: () => ({ run, abort: async () => {}, dispose: async () => {} }),
    });
    hosts.push(reopened);
    reopened.setBackends(infos);
    await reopened.send({ sessionId: current.id, text: "Continue" });
    await reopened.waitForIdle();
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({
        nativeSessionId: undefined,
        prompt: expect.stringContaining("Earlier instruction"),
      }),
      expect.anything(),
    );
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: expect.stringContaining("Earlier result") }),
      expect.anything(),
    );
  });

  it("sends a queued message through native steering exactly once while preserving other messages", async () => {
    const finished = deferred<BackendRunResult>();
    const steer = vi.fn(async () => true);
    const { host, session, calls } = await fixture(
      async (input) => (input.prompt === "start" ? finished.promise : { text: "next" }),
      { steer },
    );
    const current = await session();
    await host.send({ sessionId: current.id, text: "start" });
    await until(() => calls.length === 1);
    await host.send({ sessionId: current.id, text: "priority", mode: "queue" });
    await host.send({ sessionId: current.id, text: "later", mode: "queue" });
    const id = host.snapshot().sessions[0]!.pendingMessages![0]!.id;
    await host.sendQueuedMessage(current.id, id, "now");
    await host.sendQueuedMessage(current.id, id, "now");
    expect(steer).toHaveBeenCalledTimes(1);
    expect(host.snapshot().sessions[0]!.pendingMessages!.map((item) => item.text)).toEqual([
      "later",
    ]);
    expect(
      host.snapshot().sessions[0]!.messages.filter((item) => item.text === "priority"),
    ).toHaveLength(1);
    finished.resolve({ text: "done" });
    await host.waitForIdle();
    expect(calls.map((item) => item.prompt)).toEqual(["start", "later"]);
  });

  it("removes only pending messages, returns command and attachments for editing, and never redelivers them", async () => {
    const finished = deferred<BackendRunResult>();
    const { host, session, calls, directory } = await fixture(async (input) =>
      input.prompt === "start" ? finished.promise : { text: "done" },
    );
    const current = await session();
    await host.send({ sessionId: current.id, text: "start" });
    await until(() => calls.length === 1);
    const attachment = {
      id: "image",
      name: "image.png",
      path: path.join(directory, "image.png"),
      mimeType: "image/png",
      size: 1,
    };
    await host.send({
      sessionId: current.id,
      text: "/review",
      attachments: [attachment],
      command: { backend: "claude", invocation: "/review" },
      mode: "queue",
    });
    await host.send({ sessionId: current.id, text: "keep", mode: "queue" });
    const queued = host.snapshot().sessions[0]!.pendingMessages![0]!;
    expect(await host.removeQueuedMessage(current.id, queued.id)).toEqual(queued);
    expect(await host.removeQueuedMessage(current.id, queued.id)).toBeUndefined();
    expect(host.snapshot().sessions[0]!.pendingMessages!.map((item) => item.text)).toEqual([
      "keep",
    ]);
    finished.resolve({ text: "done" });
    await host.waitForIdle();
    expect(calls.map((input) => input.prompt)).toEqual(["start", "keep"]);
    expect(
      (await new WorkbenchStore(path.join(directory, "state")).load()).sessions[0]!.pendingMessages,
    ).toEqual([]);
  });

  it("persists live-input boundaries through streaming snapshots, tool completion and the final result", async () => {
    const finished = deferred<BackendRunResult>();
    let events!: BackendHooks["event"];
    const { host, session, directory } = await fixture(
      async (_input, hooks) => {
        events = hooks.event;
        events({ type: "text", text: "before", sourceId: "reply" });
        events({ type: "tool", id: "tool", name: "read", status: "running" });
        return finished.promise;
      },
      {
        steer: async () => {
          events({ type: "text", text: "beforeafter", sourceId: "reply", replace: true });
          return true;
        },
      },
    );
    const current = await session();
    await host.send({ sessionId: current.id, text: "start" });
    await until(() => Boolean(events));
    await host.send({ sessionId: current.id, text: "inserted", mode: "queue" });
    const id = host.snapshot().sessions[0]!.pendingMessages![0]!.id;
    await host.sendQueuedMessage(current.id, id, "now");
    events({ type: "tool", id: "tool", name: "read", status: "completed", output: "ok" });
    events({ type: "text", text: "BEFOREafter", sourceId: "reply", replace: true });
    await host.send({ sessionId: current.id, text: "second insertion", mode: "queue" });
    const secondId = host.snapshot().sessions[0]!.pendingMessages![0]!.id;
    await host.sendQueuedMessage(current.id, secondId, "now");
    events({ type: "text", text: "beforeaftertail", sourceId: "reply", replace: true });
    finished.resolve({ text: "beforeaftertail" });
    await host.waitForIdle();
    const stored = (await new WorkbenchStore(path.join(directory, "state")).load()).sessions[0]!;
    const assistant = stored.messages.find((message) => message.role === "assistant")!;
    expect(assistant.parts).toEqual([
      { type: "text", text: "before", sourceId: "reply" },
      { type: "tool", toolId: "tool" },
      { type: "user-message", messageId: id },
      { type: "text", text: "after", sourceId: "reply" },
      { type: "user-message", messageId: secondId },
      { type: "text", text: "tail", sourceId: "reply" },
    ]);
    expect(assistant.tools).toEqual([
      expect.objectContaining({ id: "tool", status: "completed", output: "ok" }),
    ]);
    expect(stored.messages.filter((message) => message.id === id)).toHaveLength(1);
  });

  it("interrupts an unsupported backend and keeps every user queue entry in the requested order", async () => {
    const { host, session, calls, aborted } = await fixture(async (input, hooks) => {
      if (input.prompt !== "start") return { text: "done" };
      return new Promise((resolve) =>
        hooks.signal.addEventListener("abort", () => resolve({ text: "interrupted" }), {
          once: true,
        }),
      );
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "start" });
    await until(() => calls.length === 1);
    await host.send({ sessionId: current.id, text: "later", mode: "queue" });
    await host.send({ sessionId: current.id, text: "priority", mode: "queue" });
    const id = host.snapshot().sessions[0]!.pendingMessages![1]!.id;
    await host.sendQueuedMessage(current.id, id, "now");
    await host.waitForIdle();
    expect(aborted).toEqual([current.id]);
    expect(calls.map((item) => item.prompt)).toEqual(["start", "priority", "later"]);
  });

  it("keeps the queue reserved when a run ends while its steering request is in flight", async () => {
    const finished = deferred<BackendRunResult>();
    const steered = deferred<boolean>();
    const { host, session, calls } = await fixture(
      async (input) => (input.prompt === "start" ? finished.promise : { text: "done" }),
      { steer: () => steered.promise },
    );
    const current = await session();
    await host.send({ sessionId: current.id, text: "start" });
    await until(() => calls.length === 1);
    await host.send({ sessionId: current.id, text: "priority", mode: "queue" });
    const id = host.snapshot().sessions[0]!.pendingMessages![0]!.id;
    const sending = host.sendQueuedMessage(current.id, id, "now");
    await new Promise((resolve) => setTimeout(resolve, 5));
    finished.resolve({ text: "done" });
    await until(() => host.snapshot().sessions[0]?.status === "idle");
    expect(calls).toHaveLength(1);
    steered.resolve(false);
    await sending;
    await host.waitForIdle();
    expect(calls.map((item) => item.prompt)).toEqual(["start", "priority"]);
  });

  it("prioritizes a selected next-turn message without interrupting the active run", async () => {
    const finished = deferred<BackendRunResult>();
    const { host, session, calls, aborted } = await fixture(async (input) =>
      input.prompt === "start" ? finished.promise : { text: "done" },
    );
    const current = await session();
    await host.send({ sessionId: current.id, text: "start" });
    await until(() => calls.length === 1);
    await host.send({ sessionId: current.id, text: "later", mode: "queue" });
    await host.send({ sessionId: current.id, text: "next", mode: "queue" });
    const id = host.snapshot().sessions[0]!.pendingMessages![1]!.id;
    await host.sendQueuedMessage(current.id, id, "next");
    expect(aborted).toEqual([]);
    expect(calls).toHaveLength(1);
    finished.resolve({ text: "done" });
    await host.waitForIdle();
    expect(calls.map((item) => item.prompt)).toEqual(["start", "next", "later"]);
  });

  it("pauses queued delivery after an ambiguous native steering error", async () => {
    const finished = deferred<BackendRunResult>();
    const { host, session, calls } = await fixture(
      async (input) => (input.prompt === "start" ? finished.promise : { text: "done" }),
      {
        steer: async () => {
          throw new Error("RPC timed out");
        },
      },
    );
    const current = await session();
    await host.send({ sessionId: current.id, text: "start" });
    await until(() => calls.length === 1);
    await host.send({ sessionId: current.id, text: "possibly accepted", mode: "queue" });
    const id = host.snapshot().sessions[0]!.pendingMessages![0]!.id;
    await expect(host.sendQueuedMessage(current.id, id, "now")).rejects.toThrow("RPC timed out");
    finished.resolve({ text: "done" });
    await host.waitForIdle();
    expect(calls).toHaveLength(1);
    expect(host.snapshot().sessions[0]!.pendingMessages?.map((item) => item.id)).toEqual([id]);
    await host.sendQueuedMessage(current.id, id, "next");
    await host.waitForIdle();
    expect(calls.map((item) => item.prompt)).toEqual(["start", "possibly accepted"]);
  });

  it.each([false, true])(
    "settles a steered child task when acceptance arrives after completion: %s",
    async (late) => {
      const finished = deferred<BackendRunResult>();
      const accepted = deferred<boolean>();
      const steer = vi.fn(() => accepted.promise);
      const { host, session } = await fixture(
        async (input, hooks) => {
          if (input.prompt === "setup")
            await hooks.delegate({ task: "child task", backend: "codex" });
          if (input.prompt.includes("任务：\nchild task")) return finished.promise;
          return { text: "done" };
        },
        { steer },
      );
      const parent = await session();
      await host.send({ sessionId: parent.id, text: "setup" });
      await until(() =>
        host.snapshot().sessions.some((item) => item.parentSessionId && item.status === "running"),
      );
      const child = host.snapshot().sessions.find((item) => item.parentSessionId)!;
      await host.send({ sessionId: child.id, text: "extra child requirement", mode: "queue" });
      const id = host.snapshot().sessions.find((item) => item.id === child.id)!
        .pendingMessages![0]!.id;
      const sending = host.sendQueuedMessage(child.id, id, "now");
      await until(() => steer.mock.calls.length === 1);
      if (late) {
        finished.resolve({ text: "child result" });
        await until(
          () => host.snapshot().sessions.find((item) => item.id === child.id)?.status === "idle",
        );
      }
      accepted.resolve(true);
      await sending;
      if (!late) finished.resolve({ text: "child result" });
      await host.waitForIdle();
      const task = host.snapshot().tasks.find((item) => item.task === "extra child requirement");
      expect(task).toMatchObject({ status: "completed", result: "child result" });
      expect(
        host.snapshot().sessions.find((item) => item.id === child.id)!.pendingMessages,
      ).toEqual([]);
    },
  );

  it("does not resurrect messages cancelled by Stop during a pending interruption", async () => {
    const steered = deferred<boolean>();
    const steer = vi.fn(() => steered.promise);
    const { host, session, calls } = await fixture(
      async (_input, hooks) =>
        new Promise((resolve) =>
          hooks.signal.addEventListener("abort", () => resolve({ text: "stopped" }), {
            once: true,
          }),
        ),
      { steer },
    );
    const current = await session();
    await host.send({ sessionId: current.id, text: "start" });
    await until(() => calls.length === 1);
    await host.send({ sessionId: current.id, text: "cancel me", mode: "queue" });
    const id = host.snapshot().sessions[0]!.pendingMessages![0]!.id;
    const sending = host.sendQueuedMessage(current.id, id, "now");
    await until(() => steer.mock.calls.length === 1);
    await host.stop(current.id);
    steered.resolve(false);
    await sending;
    await host.waitForIdle();
    expect(host.snapshot().sessions[0]!.pendingMessages).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it("retains queued messages when an immediate interruption cannot confirm backend shutdown", async () => {
    const finished = deferred<BackendRunResult>();
    const { host, session, calls } = await fixture(async () => finished.promise, {
      abort: async () => {
        throw new Error("Abort failed");
      },
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "start" });
    await until(() => calls.length === 1);
    await host.send({ sessionId: current.id, text: "keep me", mode: "queue" });
    const id = host.snapshot().sessions[0]!.pendingMessages![0]!.id;
    await expect(host.sendQueuedMessage(current.id, id, "now")).rejects.toThrow("Abort failed");
    expect(host.snapshot().sessions[0]!.pendingMessages?.map((item) => item.text)).toEqual([
      "keep me",
    ]);
    finished.resolve({ text: "ended" });
    await host.waitForIdle();
    expect(calls).toHaveLength(1);
  });
  it("removes only Oint project records, including archives and teams, without touching native histories", async () => {
    const nativeDirectory = await realpath(
      await mkdtemp(path.join(os.tmpdir(), "oint-host-native-")),
    );
    temporary.push(nativeDirectory);
    const histories = new Map<string, string>();
    const { host, directory, project, session, calls } = await fixture(async (input, hooks) => {
      const file = path.join(nativeDirectory, `${input.sessionId}.jsonl`);
      const history = `${JSON.stringify({ id: input.sessionId, prompt: input.prompt })}\n`;
      await writeFile(file, history, "utf8");
      histories.set(file, history);
      hooks.event({ type: "native-session", id: `native-${input.sessionId}`, file });
      hooks.event({ type: "usage", usage: { inputTokens: 100, outputTokens: 20 } });
      if (input.prompt.startsWith("[Oint 团队 /"))
        await hooks.delegate({ task: "nested review", mode: "wait" });
      return { text: "Native history stays available" };
    });
    const projectFile = path.join(directory, "keep.txt");
    await writeFile(projectFile, "Keep project files", "utf8");
    const conversations: WorkbenchSession[] = [];
    for (const backend of BACKEND_IDS) {
      const current = await session(backend);
      conversations.push(current);
      await host.send({ sessionId: current.id, text: "Keep CLI history" });
      await host.waitForIdle();
    }
    const lead = conversations[0]!;
    const { teamId } = await host.teamAction({
      action: "spawn",
      leadSessionId: lead.id,
      name: "worker",
      prompt: "work",
    });
    await host.waitForIdle();
    await host.teamAction({ action: "respawn", teamId, name: "worker" });
    await host.waitForIdle();
    await host.teamAction({ action: "task_create", teamId, subject: "Oint task board" });
    await host.archiveSession(lead.id);
    await host.archiveSession(conversations[1]!.id);

    const otherDirectory = path.join(directory, "other");
    await mkdir(otherDirectory);
    const otherProject = await host.addProject(otherDirectory);
    const otherSession = await host.createSession({ projectId: otherProject.id, backend: "pi" });
    await host.send({ sessionId: otherSession.id, text: "Keep other Oint project" });
    await host.waitForIdle();
    const before = await new WorkbenchStore(path.join(directory, "state")).load();
    expect(before.sessions.some((item) => item.archivedAt !== undefined)).toBe(true);
    expect(before.tasks.length).toBeGreaterThan(0);
    expect(before.usage.length).toBeGreaterThan(1);
    const callCount = calls.length;

    await host.removeProject(project.id);
    expect(host.snapshot().projects).toEqual([otherProject]);
    expect(host.snapshot().sessions.map((item) => item.id)).toEqual([otherSession.id]);
    expect(host.snapshot().tasks).toEqual([]);
    expect(host.snapshot().teams).toEqual([]);
    expect(calls).toHaveLength(callCount);
    const saved = await new WorkbenchStore(path.join(directory, "state")).load();
    expect(saved.sessions).toEqual(before.sessions.filter((item) => item.projectId !== project.id));
    expect(saved.usage).toEqual(before.usage.filter((item) => item.projectId !== project.id));
    expect(saved.tasks).toEqual([]);
    expect(saved.teams).toEqual([]);
    await expect(
      readFile(path.join(directory, "state", "teams", teamId, "tasks.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(host.restoreSession(lead.id)).rejects.toThrow("不存在");
    await expect(host.removeProject(project.id)).rejects.toThrow("项目不存在");
    expect(await readFile(projectFile, "utf8")).toBe("Keep project files");
    for (const [file, history] of histories) expect(await readFile(file, "utf8")).toBe(history);

    await host.dispose();
    const reopened = await createWorkbenchHost({
      dataDir: path.join(directory, "state"),
      nativeUsage: false,
      factory: () => {
        throw new Error("Adding a project must not restore native CLI sessions");
      },
    });
    hosts.push(reopened);
    const added = await reopened.addProject(directory);
    expect(added.id).not.toBe(project.id);
    expect(reopened.snapshot().sessions.map((item) => item.id)).toEqual([otherSession.id]);
    expect(reopened.snapshot().tasks).toEqual([]);
    expect(reopened.snapshot().teams).toEqual([]);
    const reloaded = await new WorkbenchStore(path.join(directory, "state")).load();
    expect(reloaded.sessions).toEqual(saved.sessions);
    expect(reloaded.usage).toEqual(saved.usage);
    for (const [file, history] of histories) expect(await readFile(file, "utf8")).toBe(history);
  });

  it("requires running project tasks to stop before removing their Oint records", async () => {
    const { host, project, session, calls, aborted } = await fixture(async (_input, hooks) => {
      await new Promise<void>((resolve) =>
        hooks.signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      return { text: "Stopped" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "Running task" });
    await until(() => calls.length === 1);
    await expect(host.removeProject(project.id)).rejects.toThrow("请先停止");
    expect(host.snapshot().projects).toEqual([project]);
    expect(host.snapshot().sessions[0]?.id).toBe(current.id);
    expect(aborted).toEqual([]);
    await host.stop(current.id);
    await host.removeProject(project.id);
    expect(host.snapshot().projects).toEqual([]);
    expect(host.snapshot().sessions).toEqual([]);
  });

  it("freezes the project and waits for in-flight sends before removing Oint records", async () => {
    const verified = deferred<void>();
    let verifying = false;
    const { host, project, session, calls, directory } = await fixture(async () => ({
      text: "unused",
    }));
    const current = await session();
    host.setBackendVerifier(async (backend) => {
      verifying = true;
      await verified.promise;
      return infos.find((info) => info.id === backend)!;
    });
    const sending = expect(
      host.send({ sessionId: current.id, text: "Do not start" }),
    ).rejects.toThrow("删除");
    await until(() => verifying);
    let completed = false;
    const removing = host.removeProject(project.id).then(() => {
      completed = true;
    });
    try {
      await expect(session()).rejects.toThrow("移除");
      await expect(host.updateProject(project.id, { name: "Too late" })).rejects.toThrow("移除");
      await expect(host.removeProject(project.id)).rejects.toThrow("移除");
      await expect(host.archiveSession(current.id)).rejects.toThrow("删除");
      await expect(host.deleteSession(current.id)).rejects.toThrow("删除");
      expect(completed).toBe(false);
    } finally {
      verified.resolve();
      await sending;
      await removing;
    }
    expect(calls).toEqual([]);
    expect(host.snapshot().projects).toEqual([]);
    expect(host.snapshot().sessions).toEqual([]);
    const saved = await new WorkbenchStore(path.join(directory, "state")).load();
    expect(saved.projects).toEqual([]);
    expect(saved.sessions).toEqual([]);
  });

  it("persists custom project names and icons while keeping directory imports idempotent", async () => {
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
    await host.waitForIdle();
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
    await host.waitForIdle();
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
      permissionMode: "auto-edit",
    });
    await host.send({ sessionId: current.id, text: "Review this" });
    await host.waitForIdle();
    expect(calls[0]).toMatchObject({
      agent: "reviewer",
      reasoningEffort: "high",
      permissionMode: "auto-edit",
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

  it("prevents OpenCode's plan agent from escalating the unified approval policy through delegation", async () => {
    const { host, project, calls } = await fixture(async (input, hooks) => {
      expect(input.agent).toBe("plan");
      expect(input.permissionMode).toBe("ask-for-approval");
      expect(input.allowDelegation).toBe(true);
      await expect(
        hooks.delegate({ backend: "codex", task: "edit files", permissionMode: ":full-access" }),
      ).rejects.toThrow("不能高于父会话");
      return { text: "Plan remains read-only" };
    });
    const current = await host.createSession({
      projectId: project.id,
      backend: "opencode",
      agent: "plan",
      permissionMode: "ask-for-approval",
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

  it("anchors native notices and lifecycle outcomes inside the assistant stream and persists them", async () => {
    const { host, session, directory } = await fixture(async (_input, hooks) => {
      hooks.event({ type: "text", text: "Before" });
      hooks.event({
        type: "notice",
        topic: "retry",
        id: "retry-1",
        status: "running",
        text: "Connection reset",
      });
      hooks.event({ type: "text", text: "Resumed" });
      hooks.event({
        type: "notice",
        topic: "retry",
        id: "retry-1",
        status: "completed",
        text: "Connection reset",
      });
      hooks.event({ type: "tool", id: "read", name: "Read", input: "a.ts", status: "completed" });
      hooks.event({
        type: "notice",
        topic: "compaction",
        id: "compact-1",
        status: "running",
        text: "Native compaction",
      });
      hooks.event({ type: "text", text: "After" });
      hooks.event({
        type: "notice",
        topic: "compaction",
        id: "compact-1",
        status: "completed",
        text: "Native compaction",
      });
      for (let index = 0; index < 2; index++)
        hooks.event({ type: "notice", topic: "warning", text: "Recoverable warning" });
      hooks.event({
        type: "notice",
        topic: "compaction",
        id: "compact-2",
        status: "error",
        text: "Compaction failed; continuing",
      });
      return { text: "BeforeResumedAfter" };
    });
    const current = await session("codex");
    await host.send({ sessionId: current.id, text: "Go" });
    await host.waitForIdle();
    const saved = (await new WorkbenchStore(path.join(directory, "state")).load()).sessions[0]!;
    expect(saved.status).toBe("idle");
    expect(saved.error).toBeUndefined();
    expect(saved.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    const answer = saved.messages[1]!;
    expect(answer.text).toBe("BeforeResumedAfter");
    expect(answer.parts).toMatchObject([
      { type: "text", text: "Before" },
      {
        type: "notice",
        id: "retry-1",
        notice: {
          kind: "retry",
          status: "completed",
          backend: "codex",
          detail: "Connection reset",
        },
      },
      { type: "text", text: "Resumed" },
      { type: "tool", toolId: "read" },
      { type: "notice", id: "compact-1", notice: { kind: "compaction", status: "completed" } },
      { type: "text", text: "After" },
      { type: "notice", notice: { kind: "warning", detail: "Recoverable warning" } },
      { type: "notice", notice: { kind: "warning", detail: "Recoverable warning" } },
      { type: "notice", id: "compact-2", notice: { kind: "compaction", status: "error" } },
    ]);
    const notices = answer.parts!.filter((part) => part.type === "notice");
    expect(new Set(notices.map((part) => part.id)).size).toBe(5);
    expect(host.snapshot().sessions[0]!.messages[1]!.parts).toEqual(answer.parts);
  });

  it("keeps native notices fixed across late source snapshots and authoritative text corrections", async () => {
    const { host, session } = await fixture(async (_input, hooks) => {
      hooks.event({ type: "text", text: "before", sourceId: "reply" });
      hooks.event({ type: "notice", topic: "warning", text: "Warning at this point" });
      hooks.event({ type: "text", text: "beforeafter", sourceId: "reply", replace: true });
      hooks.event({
        type: "notice",
        topic: "compaction",
        id: "compact",
        status: "completed",
        text: "Compacted",
      });
      hooks.event({ type: "text", text: "BEFOREaftertail", sourceId: "reply", replace: true });
      return { text: "Beforeaftertail!" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "Go" });
    await host.waitForIdle();
    const answer = host.snapshot().sessions[0]!.messages[1]!;
    expect(answer.text).toBe("Beforeaftertail!");
    expect(answer.parts).toMatchObject([
      { type: "text", sourceId: "reply", text: "Before" },
      { type: "notice", notice: { kind: "warning" } },
      { type: "text", sourceId: "reply", text: "after" },
      { type: "notice", id: "compact", notice: { status: "completed" } },
      { type: "text", sourceId: "reply", text: "tail!" },
    ]);
  });

  it.each(["completed", "failed", "cancelled"] as const)(
    "settles unfinished native activities on %s without inventing successful compaction",
    async (outcome) => {
      const done = deferred<BackendRunResult>();
      let events: BackendHooks["event"] | undefined;
      const { host, session } = await fixture(async (_input, hooks) => {
        events = hooks.event;
        hooks.event({
          type: "notice",
          topic: "compaction",
          id: "unknown",
          status: "running",
          text: "No native completion",
        });
        hooks.event({
          type: "notice",
          topic: "compaction",
          id: "known",
          status: "completed",
          text: "Native success",
        });
        hooks.signal.addEventListener("abort", () => done.resolve({ text: "" }), { once: true });
        return done.promise;
      });
      const current = await session();
      await host.send({ sessionId: current.id, text: "Go" });
      await until(() => events !== undefined);
      if (outcome === "cancelled") await host.stop(current.id);
      else if (outcome === "failed") done.reject(new Error("Terminal request failure"));
      else done.resolve({ text: "" });
      await host.waitForIdle();
      const answer = host
        .snapshot()
        .sessions[0]!.messages.find((message) => message.role === "assistant")!;
      expect(answer.parts).toMatchObject([
        {
          type: "notice",
          id: "unknown",
          notice: { status: outcome === "failed" ? "error" : "interrupted" },
        },
        { type: "notice", id: "known", notice: { status: "completed" } },
      ]);
      events!({
        type: "notice",
        topic: "compaction",
        id: "unknown",
        status: "completed",
        text: "Late completion",
      });
      expect(
        host.snapshot().sessions[0]!.messages.find((message) => message.id === answer.id)?.parts,
      ).toEqual(answer.parts);
    },
  );

  it.each([false, true])(
    "settles persisted native activities on recovery (archived: %s)",
    async (archived) => {
      const { host, session, directory } = await fixture(async () => ({ text: "" }));
      const current = await session();
      await host.dispose();
      const store = new WorkbenchStore(path.join(directory, "state"));
      const data = await store.load();
      Object.assign(
        data.sessions[0]!,
        archived ? { archivedAt: 2, status: "idle" } : { status: "running", activeTurnId: "turn" },
      );
      data.sessions[0]!.messages.push({
        id: "answer",
        role: "assistant",
        turnId: "turn",
        text: "",
        createdAt: 1,
        parts: [
          {
            type: "notice",
            id: "retry",
            notice: { kind: "retry", status: "running", detail: "Original error" },
          },
          { type: "notice", id: "compact", notice: { kind: "compaction", status: "completed" } },
        ],
      });
      await store.save(data);
      const reopened = await createWorkbenchHost({
        dataDir: store.directory,
        nativeUsage: false,
        factory: () => {
          throw new Error("Must not start a native CLI");
        },
      });
      hosts.push(reopened);
      const recovered = reopened.snapshot().sessions.find((entry) => entry.id === current.id)!;
      expect(recovered.messages[0]!.parts).toEqual([
        {
          type: "notice",
          id: "retry",
          notice: { kind: "retry", status: "interrupted", detail: "Original error" },
        },
        { type: "notice", id: "compact", notice: { kind: "compaction", status: "completed" } },
      ]);
      expect((await store.load()).sessions[0]!.messages[0]!.parts).toEqual(
        recovered.messages[0]!.parts,
      );
    },
  );

  it("persists next-turn configuration and keeps streaming parts in native order", async () => {
    const { host, session, calls, directory } = await fixture(async (input, hooks) => {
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
      if (input.prompt === "Go")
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
    expect(host.snapshot().sessions[0]?.contextUsage).toEqual({
      contextTokens: 600,
      contextWindow: 10000,
    });
    await host.send({ sessionId: current.id, text: "Reset context usage" });
    await host.waitForIdle();
    expect(host.snapshot().sessions[0]?.contextUsage).toBeUndefined();
  });

  it("folds usage readings into a report and persists the ledger", async () => {
    const { host, session, directory } = await fixture(async (_input, hooks) => {
      hooks.event({
        type: "usage",
        usage: { inputTokens: 1000, outputTokens: 200, cachedInputTokens: 400 },
      });
      // Context-only updates must not create another ledger reading.
      hooks.event({ type: "usage", usage: { contextTokens: 1200, contextWindow: 10000 } });
      return { text: "ok" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "Go" });
    await host.waitForIdle();

    const report = await host.usageStats();
    expect(report.empty).toBe(false);
    expect(report.totals).toEqual({
      inputTokens: 1000,
      outputTokens: 200,
      cachedInputTokens: 400,
      reasoningTokens: 0,
      totalTokens: 1200,
    });
    expect(report.days).toHaveLength(1);
    expect(report.models).toHaveLength(1);
    expect(report.agents).toEqual([
      { backend: "claude", tokens: 1200, sessions: 1, models: 1, share: 1 },
    ]);
    expect((await host.usageStats({ projectId: current.projectId })).totals.totalTokens).toBe(1200);
    expect((await host.usageStats({ projectId: "other-project" })).empty).toBe(true);
    expect(report.projects[0]).toMatchObject({
      projectId: current.projectId,
      tokens: 1200,
      sessions: 1,
    });
    expect(report.sessions).toMatchObject({
      total: 1,
      tokens: 1200,
      chat: { sessions: 1, tokens: 1200 },
      subagent: { sessions: 0, tokens: 0 },
    });

    const saved = await new WorkbenchStore(path.join(directory, "state")).load();
    expect(saved.usage).toHaveLength(1);
    expect(saved.usage[0]).toMatchObject({
      sessionId: current.id,
      inputTokens: 1000,
      outputTokens: 200,
      cachedInputTokens: 400,
      updates: 1,
    });

    await host.deleteSession(current.id);
    expect((await host.usageStats()).empty).toBe(true);
    expect((await new WorkbenchStore(path.join(directory, "state")).load()).usage).toEqual([]);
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
    const disk = JSON.parse(await readFile(path.join(directory, "state/workbench.json"), "utf8"));
    expect(disk.sessions[0].nativeSessionId).toBe("native-a");
    expect(disk.sessions[0].nativeConnection).toMatchObject({
      backend: "claude",
      executable: "claude.exe",
      transport: "claude-agent-sdk",
      createdVersion: "test",
      lastVersion: "test",
    });
  });

  it("persists separate native child streams and tool ownership without changing the parent output", async () => {
    const { host, session, directory } = await fixture(async (_input, hooks) => {
      hooks.event({ type: "text", text: "Parent answer" });
      hooks.event({
        type: "native-message",
        id: "a:message",
        agentId: "a",
        parentToolId: "agent-a",
        kind: "text",
        text: "Child ",
      });
      hooks.event({
        type: "native-message",
        id: "b:message",
        agentId: "b",
        title: "Reviewer",
        kind: "reasoning",
        text: "Check details",
      });
      hooks.event({
        type: "native-message",
        id: "a:message",
        agentId: "a",
        parentToolId: "agent-a",
        kind: "text",
        text: "result",
      });
      hooks.event({
        type: "native-message",
        id: "b:message",
        agentId: "b",
        kind: "reasoning",
        text: "Checked details",
        replace: true,
      });
      hooks.event({
        type: "tool",
        id: "child-read",
        name: "Read",
        status: "running",
        nativeAgent: { id: "a", parentToolId: "agent-a" },
      });
      hooks.event({
        type: "tool",
        id: "child-read",
        name: "Read",
        status: "completed",
        output: "Contents",
      });
      return { text: "Parent answer" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "Inspect" });
    await host.waitForIdle();
    const stored = await new WorkbenchStore(path.join(directory, "state")).load();
    const assistant = stored.sessions[0]?.messages[1];
    expect(assistant?.text).toBe("Parent answer");
    expect(assistant?.reasoning).toBeUndefined();
    expect(assistant?.nativeMessages).toEqual([
      expect.objectContaining({
        id: "a:message",
        agentId: "a",
        parentToolId: "agent-a",
        kind: "text",
        text: "Child result",
      }),
      expect.objectContaining({
        id: "b:message",
        agentId: "b",
        title: "Reviewer",
        kind: "reasoning",
        text: "Checked details",
      }),
    ]);
    expect(assistant?.tools?.[0]).toMatchObject({
      nativeAgent: { id: "a", parentToolId: "agent-a" },
      status: "completed",
      output: "Contents",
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
    const disk = JSON.parse(await readFile(path.join(directory, "state/workbench.json"), "utf8"));
    expect(disk.sessions[0].nativeConnection).toMatchObject({
      createdVersion: "test",
      lastVersion: "upgraded",
    });
  });

  it("runs independent sessions in a shared directory concurrently", async () => {
    const gate = deferred<void>();
    const { host, session, calls } = await fixture(async () => {
      await gate.promise;
      return { text: "done" };
    });
    const a = await session();
    const b = await session("codex");
    await host.send({ sessionId: a.id, text: "first" });
    await host.send({ sessionId: b.id, text: "second" });
    await until(() => calls.length === 2);
    expect(host.snapshot().sessions.every((item) => item.status === "running")).toBe(true);
    gate.resolve();
    await host.waitForIdle();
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

  it.each(["accepted", "unavailable", "uncertain"] as const)(
    "handles live steering %s without duplicating or losing a follow-up",
    async (delivery) => {
      const gate = deferred<void>();
      const steer = vi.fn(async () => {
        if (delivery === "uncertain") throw new Error("Steer timed out after write");
        return delivery === "accepted";
      });
      const { host, session, calls } = await fixture(
        async (input) => {
          if (input.prompt === "first") await gate.promise;
          return { text: input.prompt, nativeSessionId: "native-session" };
        },
        { steer },
      );
      const current = await session("codex");
      await host.send({ sessionId: current.id, text: "first" });
      await until(() => calls.length === 1);
      const followup = host.send({ sessionId: current.id, text: "follow-up", mode: "auto" });
      if (delivery === "uncertain") await expect(followup).rejects.toThrow("Steer timed out");
      else await followup;
      expect(steer).toHaveBeenCalledOnce();
      expect(host.snapshot().sessions[0]?.pendingMessages).toHaveLength(
        delivery === "unavailable" ? 1 : 0,
      );
      gate.resolve();
      await host.waitForIdle();
      expect(calls).toHaveLength(delivery === "unavailable" ? 2 : 1);
      if (delivery === "unavailable") expect(calls[1]?.nativeSessionId).toBe("native-session");
      const messages = host.snapshot().sessions[0]!.messages;
      expect(
        messages.filter((message) => message.role === "user" && message.text === "follow-up"),
      ).toHaveLength(delivery === "uncertain" ? 0 : 1);
    },
  );

  it("cancels queued messages and the active turn without replay", async () => {
    const { host, session, calls } = await fixture(async (_input, hooks) => {
      await new Promise<void>((resolve) =>
        hooks.signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      return { text: "cancelled" };
    });
    const a = await session();
    await host.send({ sessionId: a.id, text: "first" });
    await until(() => calls.length === 1);
    await host.send({ sessionId: a.id, text: "queued", mode: "queue" });
    expect(host.snapshot().sessions[0]?.pendingMessages).toHaveLength(1);
    await host.stop(a.id);
    await host.waitForIdle();
    expect(calls).toHaveLength(1);
    expect(host.snapshot().sessions[0]?.pendingMessages).toHaveLength(0);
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
      notice: { kind: "cancelled" },
      text: expect.stringContaining("运行已中断"),
    });
    const persisted = (await new WorkbenchStore(path.join(directory, "state")).load()).sessions[0]!;
    expect(persisted.messages.find((message) => message.role === "assistant")?.tools).toEqual(
      nativeTools,
    );
  });

  it.each(BACKEND_IDS.flatMap((parent) => BACKEND_IDS.map((child) => [parent, child] as const)))(
    "delegates %s → %s including the same backend",
    async (parent, target) => {
      const { host, session, calls } = await fixture(async (input, hooks) => {
        if (input.prompt.startsWith("任务："))
          return { text: "Child result", nativeSessionId: `native-${target}` };
        const result = await hooks.delegate({
          backend: target,
          task: "Review file",
          context: "Context",
          mode: "wait",
          requestId: "tool-1",
        });
        return { text: `Parent received: ${result.text}` };
      });
      const current = await session(parent);
      await host.send({ sessionId: current.id, text: "Delegate" });
      await host.waitForIdle();
      expect(calls).toHaveLength(2);
      expect(calls[1]?.allowDelegation).toBe(true);
      expect(host.snapshot().tasks[0]?.status).toBe("completed");
      expect(host.snapshot().sessions[0]?.messages.at(-1)?.text).toBe(
        "Parent received: Child result",
      );
    },
  );

  it("deduplicates concurrent tool retries and rejects changed input", async () => {
    const { host, session, calls } = await fixture(async (input, hooks) => {
      if (input.prompt.startsWith("任务：")) return { text: "once" };
      const request = {
        backend: "codex" as const,
        task: "Review",
        mode: "wait" as const,
        requestId: "native-call",
      };
      const [one, two] = await Promise.all([hooks.delegate(request), hooks.delegate(request)]);
      expect(one.taskId).toBe(two.taskId);
      await expect(hooks.delegate({ ...request, task: "changed" })).rejects.toThrow(
        "不能改变任务内容",
      );
      expect((await hooks.delegate(request)).taskId).toBe(one.taskId);
      await expect(
        hooks.delegate({ action: "send", taskId: one.taskId, task: "Unscoped follow-up" }),
      ).rejects.toThrow("续接需要 childSessionId");
      return { text: "done" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "delegate" });
    await host.waitForIdle();
    expect(calls).toHaveLength(2);
    expect(host.snapshot().tasks).toHaveLength(1);
    expect(host.snapshot().sessions[0]?.error).toBeUndefined();
  });

  it("keeps multiple children running after their parent turn and batches durable results", async () => {
    const gate = deferred<void>();
    let root = "";
    const { host, session, calls, directory } = await fixture(async (input, hooks) => {
      if (input.sessionId !== root) {
        await gate.promise;
        return { text: `result:${input.sessionId}` };
      }
      if (input.prompt.startsWith("[Oint")) return { text: "synthesized" };
      const results = await Promise.all([
        hooks.delegate({ backend: "claude", task: "one" }),
        hooks.delegate({ backend: "codex", task: "two" }),
      ]);
      expect(results.every((result) => ["queued", "running"].includes(result.status))).toBe(true);
      return { text: "delegated" };
    });
    const current = await session();
    root = current.id;
    await host.send({ sessionId: root, text: "start" });
    await until(
      () => calls.length === 3 && host.snapshot().sessions[0]?.status === "waiting-child",
    );
    expect(host.snapshot().tasks.every((task) => task.status === "running")).toBe(true);
    gate.resolve();
    await host.waitForIdle();
    const state = host.snapshot();
    expect(
      state.tasks.every(
        (task) => task.status === "completed" && task.notification === "acknowledged",
      ),
    ).toBe(true);
    expect(state.sessions[0]?.messages.at(-1)?.text).toBe("synthesized");
    expect(state.sessions[0]?.messages.filter((message) => message.role === "user")).toEqual([
      expect.objectContaining({ text: "start" }),
    ]);
    const receipts = calls.filter(
      (call) => call.sessionId === root && call.prompt.startsWith("[Oint"),
    );
    expect(receipts.length).toBeGreaterThan(0);
    const results = receipts.flatMap((call) => JSON.parse(call.prompt.split("\n").at(-1)!));
    expect(results).toHaveLength(2);
    for (const task of state.tasks) {
      expect(results).toContainEqual({
        taskId: task.id,
        childSessionId: task.childSessionId,
        status: "completed",
        text: `result:${task.childSessionId}`,
      });
      expect(state.sessions[0]?.turns).toContainEqual(
        expect.objectContaining({
          id: task.notificationTurnId,
          internal: "subagent-results",
          status: "completed",
        }),
      );
    }
    expect(calls.filter((call) => call.sessionId === root).length).toBeLessThanOrEqual(3);
    const saved = await new WorkbenchStore(path.join(directory, "state")).load();
    expect(saved.tasks).toEqual(state.tasks);
    expect(saved.sessions[0]?.messages).toEqual(state.sessions[0]?.messages);
    expect(saved.sessions[0]?.turns).toEqual(state.sessions[0]?.turns);
  });

  it.each(["status", "read", "list", "wait"] as const)(
    "does not wake a parent again after it receives completed results through %s",
    async (action) => {
      let root = "";
      const gate = deferred<void>();
      const { host, session, calls, directory } = await fixture(async (input, hooks) => {
        if (input.sessionId !== root) {
          await gate.promise;
          return { text: "child result already consumed" };
        }
        if (input.prompt !== "start") return { text: "redundant wakeup" };
        const child = await hooks.delegate({ task: "child" });
        const query = { action, taskId: child.taskId };
        await hooks.delegate(action === "wait" ? { ...query, timeoutMs: 0 } : query);
        expect(host.snapshot().tasks[0]?.notification).not.toBe("acknowledged");
        gate.resolve();
        await until(() => host.snapshot().tasks[0]?.status === "completed");
        const response = await hooks.delegate(query);
        expect(response.text).toContain("child result already consumed");
        return { text: "final answer with child result" };
      });
      root = (await session()).id;
      await host.send({ sessionId: root, text: "start" });
      await host.waitForIdle();
      expect(calls.filter((call) => call.sessionId === root)).toHaveLength(1);
      expect(host.snapshot().tasks[0]?.notification).toBe("acknowledged");
      expect(host.snapshot().sessions[0]?.messages.map((message) => message.text)).toEqual([
        "start",
        "final answer with child result",
      ]);
      const saved = (await new WorkbenchStore(path.join(directory, "state")).load()).tasks[0];
      expect(saved?.notification).toBe("acknowledged");
      expect(saved?.notificationTurnId).toBeUndefined();
    },
  );

  it("does not acknowledge another parent's result when an ancestor inspects a descendant", async () => {
    let root = "";
    const inspected = deferred<void>();
    const { host, session, calls } = await fixture(async (input, hooks) => {
      if (input.prompt.startsWith("[Oint")) return { text: "received internal result" };
      if (input.sessionId === root) {
        const middle = await hooks.delegate({ task: "middle" });
        await until(() =>
          host.snapshot().tasks.some((task) => task.task === "leaf" && task.status === "completed"),
        );
        const leaf = host.snapshot().tasks.find((task) => task.task === "leaf")!;
        expect((await hooks.delegate({ action: "status", taskId: leaf.id })).text).toBe(
          "leaf result",
        );
        expect(host.snapshot().tasks.find((task) => task.id === leaf.id)?.notification).toBe(
          "pending",
        );
        inspected.resolve();
        await hooks.delegate({ action: "wait", taskId: middle.taskId });
        return { text: "root final" };
      }
      if (input.prompt.includes("middle")) {
        await hooks.delegate({ task: "leaf" });
        await inspected.promise;
        return { text: "middle dispatched" };
      }
      return { text: "leaf result" };
    });
    root = (await session()).id;
    await host.send({ sessionId: root, text: "start" });
    await host.waitForIdle();
    const leaf = host.snapshot().tasks.find((task) => task.task === "leaf")!;
    expect(
      calls.filter(
        (call) => call.sessionId === leaf.parentSessionId && call.prompt.startsWith("[Oint"),
      ),
    ).toHaveLength(1);
    expect(calls.filter((call) => call.sessionId === root)).toHaveLength(1);
    expect(leaf.notification).toBe("acknowledged");
  });

  it("continues a child from UI or tool with a new task and preserves native context", async () => {
    let root = "";
    let child = "";
    const { host, session, calls } = await fixture(async (input, hooks) => {
      if (input.sessionId !== root)
        return {
          text: input.nativeSessionId ? "continued" : "first",
          nativeSessionId: "native-child",
        };
      if (input.prompt.startsWith("[Oint")) return { text: "received" };
      const result = await hooks.delegate({
        backend: "codex",
        task: "Review",
        childSessionId: child || undefined,
        mode: "wait",
      });
      child = result.childSessionId;
      return { text: result.text };
    });
    root = (await session()).id;
    await host.send({ sessionId: root, text: "start" });
    await host.waitForIdle();
    await host.send({ sessionId: root, text: "continue" });
    await host.waitForIdle();
    await host.send({ sessionId: child, text: "direct user follow-up" });
    await host.waitForIdle();
    expect(host.snapshot().sessions).toHaveLength(2);
    expect(host.snapshot().tasks).toHaveLength(3);
    const children = calls.filter((call) => call.sessionId === child);
    expect(children.map((call) => call.nativeSessionId)).toEqual([
      undefined,
      "native-child",
      "native-child",
    ]);
    expect(new Set(host.snapshot().tasks.map((task) => task.attemptId)).size).toBe(3);
  });

  it("waits for nested children before completing the ancestor task", async () => {
    let root = "";
    const { host, session, directory } = await fixture(async (input, hooks) => {
      if (input.prompt.startsWith("[Oint")) return { text: "final aggregation" };
      if (input.prompt.includes("leaf")) return { text: "leaf result" };
      await hooks.delegate({
        backend: "codex",
        task: input.sessionId === root ? "middle" : "leaf",
      });
      return { text: "work dispatched" };
    });
    root = (await session()).id;
    await host.send({ sessionId: root, text: "start" });
    await host.waitForIdle();
    expect(host.snapshot().sessions).toHaveLength(3);
    expect(host.snapshot().tasks.every((task) => task.status === "completed")).toBe(true);
    expect(host.snapshot().tasks[0]?.result).toBe("final aggregation");
    expect((await new WorkbenchStore(path.join(directory, "state")).load()).sessions).toHaveLength(
      3,
    );
    await host.deleteSession(root);
    expect(host.snapshot().sessions).toHaveLength(0);
  });

  it("queues messages serially in one child and can request fresh context", async () => {
    const gate = deferred<void>();
    let root = "";
    let child = "";
    const { host, session, calls } = await fixture(async (input, hooks) => {
      if (input.sessionId !== root) {
        if (input.prompt.startsWith("任务：")) await gate.promise;
        return {
          text: input.prompt.startsWith("任务：") ? "first result" : input.prompt,
          nativeSessionId: "native-child",
        };
      }
      if (input.prompt.startsWith("[Oint")) return { text: "received" };
      child = (await hooks.delegate({ task: "first" })).childSessionId;
      return { text: "started" };
    });
    root = (await session()).id;
    await host.send({ sessionId: root, text: "start" });
    await until(() => calls.some((call) => call.sessionId === child));
    await host.send({ sessionId: child, text: "second", mode: "queue" });
    await host.send({ sessionId: child, text: "fresh", freshContext: true, mode: "queue" });
    expect(calls.filter((call) => call.sessionId === child)).toHaveLength(1);
    gate.resolve();
    await host.waitForIdle();
    expect(
      calls.filter((call) => call.sessionId === child).map((call) => call.nativeSessionId),
    ).toEqual([undefined, "native-child", undefined]);
    expect(host.snapshot().tasks.every((task) => task.status === "completed")).toBe(true);
    expect(host.snapshot().tasks.map((task) => task.result)).toEqual([
      "first result",
      "second",
      "fresh",
    ]);
  });

  it("a wait timeout leaves the child alive and enables later completion delivery", async () => {
    const gate = deferred<void>();
    let root = "";
    const { host, session } = await fixture(async (input, hooks) => {
      if (input.sessionId !== root) {
        await gate.promise;
        return { text: "late result" };
      }
      if (input.prompt.startsWith("[Oint")) return { text: "received late" };
      const result = await hooks.delegate({ task: "wait", mode: "wait", timeoutMs: 5 });
      expect(["queued", "running"]).toContain(result.status);
      return { text: "timeout" };
    });
    root = (await session()).id;
    await host.send({ sessionId: root, text: "start" });
    await until(() => host.snapshot().sessions[0]?.status === "waiting-child");
    gate.resolve();
    await host.waitForIdle();
    expect(host.snapshot().sessions[0]?.messages.at(-1)?.text).toBe("received late");
    expect(host.snapshot().tasks[0]?.notification).toBe("acknowledged");
  });

  it("cancels one child without cancelling siblings, then stops the entire descendant tree", async () => {
    let root = "";
    const { host, session, calls } = await fixture(async (input, hooks) => {
      if (input.sessionId === root) {
        if (!input.prompt.startsWith("[Oint"))
          await Promise.all([hooks.delegate({ task: "one" }), hooks.delegate({ task: "two" })]);
        return { text: "waiting" };
      }
      await new Promise<void>((resolve) =>
        hooks.signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      return { text: "stopped" };
    });
    root = (await session()).id;
    await host.send({ sessionId: root, text: "start" });
    await until(
      () =>
        host.snapshot().tasks.length === 2 &&
        host.snapshot().tasks.every((task) => task.status === "running"),
    );
    await host.stop(host.snapshot().tasks[0]!.childSessionId);
    expect(host.snapshot().tasks[1]?.status).toBe("running");
    await host.stop(root);
    await host.waitForIdle();
    expect(host.snapshot().tasks.every((task) => task.status === "cancelled")).toBe(true);
    const count = calls.length;
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(calls).toHaveLength(count);
    expect(host.snapshot().sessions.every((item) => !item.activeTurnId)).toBe(true);
  });

  it("rejects permission escalation but allows inherited read-only children", async () => {
    let root = "";
    const { host, project, calls } = await fixture(async (input, hooks) => {
      if (input.sessionId !== root) return { text: "read only" };
      await expect(
        hooks.delegate({ backend: "codex", task: "write", permissionMode: ":full-access" }),
      ).rejects.toThrow("不能高于父会话");
      return {
        text: (await hooks.delegate({ backend: "codex", task: "read", mode: "wait" })).text,
      };
    });
    root = (
      await host.createSession({ projectId: project.id, backend: "claude", permissionMode: "plan" })
    ).id;
    await host.send({ sessionId: root, text: "start" });
    await host.waitForIdle();
    expect(calls[1]?.permissionMode).toBe(":read-only");
    expect(host.snapshot().tasks).toHaveLength(1);
  });

  it("keeps historical task backends and reopens a delegated conversation after switching CLI", async () => {
    let root = "";
    const { host, session, directory, calls } = await fixture(async (input, hooks) => {
      if (input.sessionId === root && input.prompt === "start")
        await hooks.delegate({ task: "child", mode: "wait" });
      return { text: "done" };
    });
    root = (await session()).id;
    await host.send({ sessionId: root, text: "start" });
    await host.waitForIdle();
    const child = host.snapshot().sessions.find((item) => item.parentSessionId === root)!;
    await host.configureSession(child.id, {
      backend: "codex",
      model: "",
      permissionMode: "",
      reasoningEffort: "",
    });
    await host.send({ sessionId: child.id, text: "continue with codex" });
    await host.waitForIdle();
    expect(
      calls.find((input) => input.prompt.includes("continue with codex"))?.permissionMode,
    ).toBe("auto-edit");
    expect(host.snapshot().tasks.map((task) => task.backend)).toEqual(["claude", "codex"]);
    await host.dispose();
    const reopened = await createWorkbenchHost({
      dataDir: path.join(directory, "state"),
      nativeUsage: false,
      factory: () => {
        throw new Error("No agent turn expected");
      },
    });
    hosts.push(reopened);
    expect(reopened.snapshot().sessions.find((item) => item.id === child.id)?.backend).toBe(
      "codex",
    );
    expect(reopened.snapshot().tasks.map((task) => task.backend)).toEqual(["claude", "codex"]);

    // Older versions wrote the previous CLI on the first post-switch attempt too.
    await reopened.dispose();
    const storePath = path.join(directory, "state", "workbench.json");
    const affected = JSON.parse(await readFile(storePath, "utf8"));
    affected.tasks[1].backend = "claude";
    await writeFile(storePath, JSON.stringify(affected), "utf8");
    expect((await new WorkbenchStore(path.join(directory, "state")).load()).tasks).toHaveLength(2);
  });

  it("keeps the delegated permission ceiling across live mode changes and rejects unknown profiles", async () => {
    let root = "";
    const { host, project } = await fixture(async (input, hooks) => {
      if (input.sessionId === root) {
        if (input.prompt === "start") await hooks.delegate({ backend: "claude", task: "read" });
      } else {
        hooks.event({ type: "effective-permission", permissionMode: "bypassPermissions" });
        await expect(
          hooks.delegate({ backend: "codex", task: "escape", permissionMode: ":full-access" }),
        ).rejects.toThrow("不能高于父会话");
        await expect(
          hooks.delegate({
            backend: "codex",
            task: "escape",
            permissionMode: "custom-full-access",
          }),
        ).rejects.toThrow("不能高于父会话");
      }
      return { text: "done" };
    });
    root = (
      await host.createSession({ projectId: project.id, backend: "claude", permissionMode: "plan" })
    ).id;
    await host.send({ sessionId: root, text: "start" });
    await host.waitForIdle();
    const child = host.snapshot().sessions.find((item) => item.parentSessionId)!;
    expect(child.permissionCeiling).toBe(0);
    await host.configureSession(child.id, { model: "", permissionMode: "", reasoningEffort: "" });
    expect(host.snapshot().sessions.find((item) => item.id === child.id)?.permissionMode).toBe(
      "plan",
    );
    await expect(
      host.configureSession(child.id, {
        model: "",
        permissionMode: "bypassPermissions",
        reasoningEffort: "",
      }),
    ).rejects.toThrow("不能高于父会话");
    await expect(
      host.configureSession(child.id, {
        backend: "codex",
        model: "",
        permissionMode: ":full-access",
        reasoningEffort: "",
      }),
    ).rejects.toThrow("不能高于父会话");
    const switched = await host.configureSession(child.id, {
      backend: "codex",
      model: "",
      permissionMode: ":read-only",
      reasoningEffort: "",
    });
    expect(switched).toMatchObject({
      backend: "claude",
      permissionCeiling: 0,
      parentSessionId: root,
      pendingConfiguration: {
        backend: "codex",
        permissionMode: ":read-only",
      },
    });
    expect(host.snapshot().tasks).toHaveLength(1);
    expect(host.snapshot().sessions.every((item) => !item.error)).toBe(true);
  });

  it("returns a descendant continuation to the ancestor that requested it and persists that relationship", async () => {
    let root = "",
      leaf = "";
    const { host, session, directory, calls } = await fixture(async (input, hooks) => {
      if (input.prompt.startsWith("[Oint")) return { text: "received" };
      if (input.sessionId === root) {
        if (input.prompt === "start") await hooks.delegate({ task: "middle", mode: "wait" });
        else
          await hooks.delegate({
            action: "send",
            childSessionId: leaf,
            task: "ancestor followup",
            sendMode: "queue",
          });
      } else if (input.prompt.includes("middle")) {
        leaf = (await hooks.delegate({ task: "leaf", mode: "wait" })).childSessionId;
      }
      return { text: input.prompt === "ancestor followup" ? "for ancestor" : "done" };
    });
    root = (await session()).id;
    await host.send({ sessionId: root, text: "start" });
    await host.waitForIdle();
    await host.send({ sessionId: root, text: "continue" });
    await host.waitForIdle();
    const last = host.snapshot().tasks.at(-1)!;
    expect(last).toMatchObject({
      parentSessionId: root,
      childSessionId: leaf,
      result: "for ancestor",
      notification: "acknowledged",
    });
    expect(
      calls.some((call) => call.sessionId === root && call.prompt.includes("for ancestor")),
    ).toBe(true);
    expect(
      (await new WorkbenchStore(path.join(directory, "state")).load()).tasks.at(-1)
        ?.parentSessionId,
    ).toBe(root);
  });

  it("does not release execution until abort confirmation, and blocks a directory after unconfirmed cleanup", async () => {
    const stopGate = deferred<void>();
    let unconfirmed = true;
    const { host, session, calls } = await fixture(
      async (_input, hooks) => {
        await new Promise<void>((resolve) =>
          hooks.signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        return { text: "stopped" };
      },
      {
        abort: async () => {
          await stopGate.promise;
        },
        dispose: async () => {
          if (unconfirmed) throw new Error("process still alive");
        },
      },
    );
    const current = await session();
    await host.send({ sessionId: current.id, text: "first" });
    await until(() => calls.length === 1);
    const stopping = host.stop(current.id);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(host.snapshot().sessions[0]?.status).toBe("stopping");
    stopGate.resolve();
    await stopping;
    await host.waitForIdle();
    expect(host.snapshot().sessions[0]?.status).toBe("interrupted");
    await host.send({ sessionId: current.id, text: "next" });
    await host.waitForIdle();
    expect(calls).toHaveLength(1);
    await expect(host.dispose()).rejects.toThrow("process still alive");
    unconfirmed = false;
    await host.dispose();
  });

  it("notifies a parent about child approval, exposes its real owner and invalidates it on cancellation", async () => {
    let root = "";
    const parentGate = deferred<void>();
    const { host, session, calls, directory } = await fixture(async (input, hooks) => {
      if (input.sessionId === root) {
        if (input.prompt === "start") {
          await hooks.delegate({ task: "needs approval" });
          await parentGate.promise;
        }
        return { text: "parent informed" };
      }
      await hooks.approve({
        title: "Edit permission",
        description: "write proof",
        kind: "permission",
        choices: [
          { id: "allow", label: "Allow" },
          { id: "deny", label: "Deny" },
        ],
      });
      return { text: "approved child" };
    });
    root = (await session()).id;
    await host.send({ sessionId: root, text: "start" });
    await until(() => host.snapshot().approvals.length === 1);
    expect(host.snapshot().sessions.find((item) => item.id === root)?.pendingMessages).toEqual([]);
    parentGate.resolve();
    await until(() => calls.some((call) => call.prompt.includes("user attention required")));
    const approval = host.snapshot().approvals[0]!;
    expect(approval.sessionId).not.toBe(root);
    expect(host.snapshot().tasks[0]?.status).toBe("waiting-approval");
    await host.respondApproval(approval.id, { choice: "allow" });
    await host.waitForIdle();
    expect(host.snapshot().tasks[0]?.result).toBe("approved child");
    const parent = host.snapshot().sessions.find((item) => item.id === root)!;
    expect(parent.messages.filter((message) => message.role === "user")).toEqual([
      expect.objectContaining({ text: "start" }),
    ]);
    expect(parent.turns).toContainEqual(
      expect.objectContaining({ internal: "subagent-attention", status: "completed" }),
    );
    expect(
      (await new WorkbenchStore(path.join(directory, "state")).load()).sessions.find(
        (item) => item.id === root,
      )?.messages,
    ).toEqual(parent.messages);
    await expect(host.respondApproval(approval.id, { choice: "allow" })).rejects.toThrow("失效");
  });

  it("cancels only a queued task ID and can inspect and wait on owned child tasks", async () => {
    let root = "";
    const gate = deferred<void>();
    const { host, session } = await fixture(async (input, hooks) => {
      if (input.sessionId !== root) {
        await gate.promise;
        return { text: "child result" };
      }
      if (input.prompt.startsWith("[Oint")) return { text: "received" };
      const first = await hooks.delegate({ task: "first" });
      const second = await hooks.delegate({
        action: "send",
        childSessionId: first.childSessionId,
        task: "second",
        sendMode: "queue",
      });
      const cancelled = await hooks.delegate({ action: "cancel", taskId: second.taskId });
      expect(cancelled.status).toBe("cancelled");
      const live = await hooks.delegate({ action: "status", taskId: first.taskId });
      expect(["queued", "running"]).toContain(live.status);
      expect((await hooks.delegate({ action: "list" })).text).toContain(first.childSessionId);
      expect(
        (await hooks.delegate({ action: "read", childSessionId: first.childSessionId })).text,
      ).toContain("first");
      gate.resolve();
      expect((await hooks.delegate({ action: "wait", taskId: first.taskId })).status).toBe(
        "completed",
      );
      return { text: "done" };
    });
    root = (await session()).id;
    await host.send({ sessionId: root, text: "start" });
    await host.waitForIdle();
    expect(host.snapshot().tasks.map((task) => task.status)).toEqual(["completed", "cancelled"]);
    expect(host.snapshot().sessions[0]?.error).toBeUndefined();
  });

  it("restarts an active child after confirmed stop and preserves the previous attempt", async () => {
    let root = "";
    let child = "";
    const { host, session, calls } = await fixture(async (input, hooks) => {
      if (input.sessionId === root) {
        if (input.prompt === "start")
          child = (await hooks.delegate({ task: "first" })).childSessionId;
        return { text: "parent" };
      }
      if (input.prompt.startsWith("任务：")) {
        hooks.event({ type: "native-session", id: "saved-child" });
        await new Promise<void>((resolve) =>
          hooks.signal.addEventListener("abort", () => resolve(), { once: true }),
        );
      }
      return { text: "child" };
    });
    root = (await session()).id;
    await host.send({ sessionId: root, text: "start" });
    await until(() => calls.some((call) => call.sessionId === child));
    await host.send({ sessionId: child, text: "restart", mode: "restart" });
    await host.waitForIdle();
    expect(host.snapshot().tasks.map((task) => task.status)).toEqual(["cancelled", "completed"]);
    expect(calls.filter((call) => call.sessionId === child)[1]?.nativeSessionId).toBe(
      "saved-child",
    );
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
    const statePath = path.join(directory, "state/workbench.json");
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
      const statePath = path.join(directory, "state/workbench.json");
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
    const statePath = path.join(directory, "state/workbench.json");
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
      if (input.prompt.startsWith("任务：")) return { text: "done" };
      if (input.sessionId === firstParent)
        return {
          text: (await hooks.delegate({ backend: "codex", task: "first", mode: "wait" })).text,
        };
      await expect(
        hooks.delegate({ backend: "codex", task: "steal", childSessionId: child!.id }),
      ).rejects.toThrow("只能操作当前会话");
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

describe("agent teams", () => {
  it("keeps teammates independent while their own subagents report back to them", async () => {
    let workerId = "";
    let leadChildren: unknown;
    const { host, session, calls } = await fixture(async (input, hooks) => {
      if (input.prompt.startsWith("[Oint 团队 /")) {
        workerId = input.sessionId;
        await hooks.delegate({ task: "member-owned task", mode: "wait" });
      } else if (input.prompt === "inspect team") {
        leadChildren = (await hooks.delegate({ action: "list" })).data;
        await expect(hooks.delegate({ action: "read", childSessionId: workerId })).rejects.toThrow(
          "只能操作当前会话创建的子代理",
        );
      }
      return { text: "done" };
    });
    const lead = await session();
    const { teamId } = await host.teamAction({
      action: "spawn",
      leadSessionId: lead.id,
      name: "worker",
      prompt: "delegate a task",
    });
    await host.waitForIdle();
    const worker = host.snapshot().sessions.find((item) => item.id === workerId)!;
    expect(worker.parentSessionId).toBeUndefined();
    expect(worker.teamId).toBe(teamId);
    expect(host.snapshot().tasks).toHaveLength(1);
    expect(host.snapshot().tasks[0]?.parentSessionId).toBe(worker.id);
    expect(
      host.snapshot().sessions.find((item) => item.parentSessionId === worker.id),
    ).toBeDefined();

    await host.send({ sessionId: worker.id, text: "normal input" });
    await host.send({ sessionId: lead.id, text: "inspect team" });
    await host.waitForIdle();
    expect(leadChildren).toEqual([]);
    expect(host.snapshot().tasks).toHaveLength(1);
    expect(calls.filter((input) => input.sessionId === lead.id)).toHaveLength(1);

    await host.configureSession(worker.id, {
      backend: "codex",
      model: "new-model",
      permissionMode: "full-access",
      reasoningEffort: "",
    });
    await host.send({ sessionId: worker.id, text: "configured by user" });
    await host.waitForIdle();
    expect(calls.at(-1)).toMatchObject({
      sessionId: worker.id,
      model: "new-model",
      permissionMode: "full-access",
    });
    expect(calls.at(-1)?.permissionCeiling).toBeUndefined();
    expect(
      host.snapshot().teams[0]?.members.find((item) => item.sessionId === worker.id),
    ).toMatchObject({
      backend: "codex",
      model: "new-model",
    });
  });

  it("stopping the lead preserves independent members, while deleting it stops and removes them", async () => {
    const { host, session, aborted, directory } = await fixture(async (input, hooks) => {
      if (input.prompt.startsWith("[Oint 团队 /"))
        await new Promise<void>((resolve) =>
          hooks.signal.addEventListener("abort", () => resolve(), { once: true }),
        );
      return { text: "done" };
    });
    const lead = await session();
    const { teamId } = await host.teamAction({
      action: "spawn",
      leadSessionId: lead.id,
      name: "worker",
      prompt: "work",
    });
    const member = host.snapshot().teams.find((item) => item.id === teamId)!.members[1]!;
    await until(
      () =>
        host.snapshot().sessions.find((item) => item.id === member.sessionId)?.status === "running",
    );
    await host.stop(lead.id);
    expect(aborted).not.toContain(member.sessionId);
    await host.deleteSession(lead.id);
    expect(aborted).toContain(member.sessionId);
    expect(host.snapshot().sessions).toEqual([]);
    expect(host.snapshot().approvals).toEqual([]);
    await host.waitForIdle();
    const restored = await new WorkbenchStore(path.join(directory, "state")).load();
    expect(restored.sessions).toEqual([]);
    expect(restored.teams).toEqual([]);
    await expect(
      readFile(path.join(directory, "state", "teams", teamId, "tasks.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("deleting a lead waits for a member's nested agents and clears their pending approvals and input", async () => {
    const cleanup = deferred<void>();
    let leaf = "";
    const { host, session, aborted, calls, directory } = await fixture(
      async (input, hooks) => {
        if (input.prompt.startsWith("任务：\nleaf")) {
          leaf = input.sessionId;
          await hooks.approve({
            title: "May I edit?",
            description: "Edit a file",
            kind: "permission",
            choices: [{ id: "allow", label: "Allow" }],
          });
        } else if (input.prompt.startsWith("任务：\nmiddle")) {
          await hooks.delegate({ task: "leaf" });
        } else if (input.prompt.startsWith("[Oint 团队 /")) {
          await hooks.delegate({ task: "middle" });
          await new Promise<void>((resolve) =>
            hooks.signal.addEventListener("abort", () => resolve(), { once: true }),
          );
        }
        return { text: "done" };
      },
      {
        abort: async (input) => {
          if (input?.sessionId === leaf) await cleanup.promise;
        },
      },
    );
    const lead = await session();
    const { teamId } = await host.teamAction({
      action: "spawn",
      leadSessionId: lead.id,
      name: "worker",
      prompt: "start",
    });
    await until(() => host.snapshot().approvals.length === 1);
    const member = host.snapshot().teams[0]!.members[1]!;
    await host.send({ sessionId: member.sessionId, text: "queued member input", mode: "queue" });
    await host.send({ sessionId: leaf, text: "queued leaf input", mode: "queue" });
    let completed = false;
    const deletion = host.deleteSession(lead.id).then(() => {
      completed = true;
    });
    try {
      await until(() => aborted.includes(leaf));
      expect(completed).toBe(false);
      expect(host.snapshot().sessions.some((item) => item.id === leaf)).toBe(true);
      await expect(host.send({ sessionId: member.sessionId, text: "too late" })).rejects.toThrow(
        "删除",
      );
      await expect(
        host.teamAction({ action: "send", teamId, to: "worker", message: "too late" }),
      ).rejects.toThrow("删除");
    } finally {
      cleanup.resolve();
    }
    await deletion;
    await host.waitForIdle();
    expect(host.hasActiveRuns()).toBe(false);
    expect(host.snapshot().sessions).toEqual([]);
    expect(host.snapshot().tasks).toEqual([]);
    expect(host.snapshot().approvals).toEqual([]);
    expect(
      calls.some(
        (input) =>
          input.prompt.includes("queued member input") ||
          input.prompt.includes("queued leaf input"),
      ),
    ).toBe(false);
    expect((await new WorkbenchStore(path.join(directory, "state")).load()).sessions).toEqual([]);
  });

  it.each(["abort", "dispose"] as const)(
    "preserves a lead's entire ownership tree when member %s fails",
    async (failure) => {
      let failCleanup = true;
      const { host, session, directory } = await fixture(
        async (_input, hooks) => {
          await new Promise<void>((resolve) =>
            hooks.signal.addEventListener("abort", () => resolve(), { once: true }),
          );
          return { text: "done" };
        },
        {
          [failure]: async () => {
            if (failCleanup) throw new Error("cleanup unconfirmed");
          },
        },
      );
      const lead = await session();
      const { teamId } = await host.teamAction({
        action: "spawn",
        leadSessionId: lead.id,
        prompt: "start",
      });
      await until(() => host.snapshot().sessions.some((item) => item.status === "running"));
      try {
        await expect(host.deleteSession(lead.id)).rejects.toThrow(
          /cleanup unconfirmed|停止尚未确认/,
        );
        await host.waitForIdle();
        expect(host.snapshot().sessions).toHaveLength(2);
        expect(host.snapshot().teams[0]?.id).toBe(teamId);
        const restored = await new WorkbenchStore(path.join(directory, "state")).load();
        expect(restored.sessions).toHaveLength(2);
        expect(restored.teams[0]?.id).toBe(teamId);
        await expect(
          readFile(path.join(directory, "state", "teams", teamId, "tasks.json"), "utf8"),
        ).resolves.toBe("[]");
        if (failure === "dispose")
          await expect(host.deleteSession(lead.id)).rejects.toThrow("停止尚未确认");
      } finally {
        failCleanup = false;
      }
    },
  );

  it("inherits the lead's live permissions for spawning and rebuilding teammates", async () => {
    let root = "";
    const { host, session, calls } = await fixture(async (input, hooks) => {
      if (input.sessionId === root) {
        if (input.prompt === "read only") {
          hooks.event({ type: "effective-permission", permissionMode: ":read-only" });
          await hooks.team!({ action: "spawn", cli: "codex", name: "worker", prompt: "read" });
          await hooks.team!({
            action: "spawn",
            cli: "opencode",
            name: "planner",
            prompt: "plan",
          });
        } else if (input.prompt === "rebuild") {
          hooks.event({ type: "effective-permission", permissionMode: ":read-only" });
          await hooks.team!({ action: "respawn", name: "worker", prompt: "read again" });
        }
      }
      return { text: "done" };
    });
    root = (await session("codex")).id;
    await host.send({ sessionId: root, text: "read only" });
    await host.waitForIdle();
    await host.send({ sessionId: root, text: "rebuild" });
    await host.waitForIdle();
    const teammates = calls.filter((input) => input.sessionId !== root);
    expect(teammates).toHaveLength(3);
    expect(teammates.filter((input) => input.permissionMode === ":read-only")).toHaveLength(2);
    expect(teammates.every((input) => input.permissionCeiling === 0)).toBe(true);
    expect(teammates.find((input) => input.agent)).toMatchObject({ agent: "plan" });
    expect(host.snapshot().sessions.find((item) => item.id === root)?.permissionMode).toBe(
      "auto-edit",
    );
  });

  it.each(["codex", "opencode"] as const)(
    "retains a %s teammate's delegated limit when resuming and rebuilding after restart",
    async (backend) => {
      let root = "";
      const { host, session, directory } = await fixture(async (input, hooks) => {
        if (input.sessionId === root) {
          hooks.event({ type: "effective-permission", permissionMode: ":read-only" });
          await hooks.team!({ action: "spawn", cli: backend, name: "worker", prompt: "read" });
        } else {
          hooks.event({
            type: "effective-permission",
            permissionMode: backend === "codex" ? ":full-access" : "",
            ...(backend === "opencode" ? { agent: "build" } : {}),
          });
        }
        return { text: "done" };
      });
      root = (await session("codex")).id;
      await host.send({ sessionId: root, text: "create restricted teammate" });
      await host.waitForIdle();
      const team = host.snapshot().teams[0]!;
      const original = team.members.find((item) => item.role === "teammate")!;
      await host.dispose();

      const calls: BackendRunInput[] = [];
      const reopened = await createWorkbenchHost({
        dataDir: path.join(directory, "state"),
        nativeUsage: false,
        factory: () => ({
          async run(input, hooks) {
            calls.push(input);
            hooks.event({
              type: "effective-permission",
              permissionMode: backend === "codex" ? ":full-access" : "",
              ...(backend === "opencode" ? { agent: "build" } : {}),
            });
            await expect(
              hooks.delegate({ backend: "codex", task: "escape", permissionMode: ":full-access" }),
            ).rejects.toThrow("不能高于父会话");
            return { text: "done" };
          },
          async abort() {},
          async dispose() {},
        }),
      });
      hosts.push(reopened);
      reopened.setBackends(infos);
      expect(reopened.snapshot().teams[0]).toMatchObject({ status: "paused" });
      expect(
        reopened.snapshot().teams[0]?.members.find((item) => item.id === original.id),
      ).toMatchObject({
        status: "offline",
      });
      expect(reopened.snapshot().sessions.find((item) => item.id === root)).toMatchObject({
        permissionMode: "auto-edit",
      });
      expect(
        reopened.snapshot().sessions.find((item) => item.id === original.sessionId),
      ).toMatchObject({
        permissionCeiling: 0,
        orchestrationPaused: true,
      });
      await reopened.teamAction({ action: "resume", teamId: team.id });
      await reopened.teamAction({
        action: "send",
        teamId: team.id,
        to: "worker",
        message: "read again",
      });
      await reopened.waitForIdle();
      await reopened.teamAction({ action: "respawn", teamId: team.id, name: "worker" });
      await reopened.waitForIdle();

      expect(calls).toHaveLength(2);
      expect(calls.map((input) => input.permissionCeiling)).toEqual([0, 0]);
      expect(calls.map((input) => input.permissionMode)).toEqual(
        backend === "codex" ? [":read-only", ":read-only"] : ["", ""],
      );
      if (backend === "opencode")
        expect(calls.map((input) => input.agent)).toEqual(["plan", "plan"]);
      const rebuilt = reopened.snapshot().teams[0]?.members.find((item) => item.id === original.id);
      expect(rebuilt?.sessionId).not.toBe(original.sessionId);
      expect(
        reopened.snapshot().sessions.find((item) => item.id === rebuilt?.sessionId),
      ).toMatchObject({
        permissionCeiling: 0,
      });
    },
  );

  it.each(["pause", "shutdown", "close", "respawn"] as const)(
    "%s waits for a waiting teammate's delegated descendants to stop",
    async (action) => {
      const abortGate = deferred<void>();
      let leaf = "";
      const { host, session, aborted } = await fixture(
        async (input, hooks) => {
          if (input.prompt.startsWith("任务：\nleaf")) {
            leaf = input.sessionId;
            await new Promise<void>((resolve) =>
              hooks.signal.addEventListener("abort", () => resolve(), { once: true }),
            );
          } else if (input.prompt.startsWith("[Oint 团队 /") && input.prompt.includes("start")) {
            await hooks.delegate({ task: "leaf" });
          }
          return { text: "done" };
        },
        {
          abort: async (input) => {
            if (input?.sessionId === leaf) await abortGate.promise;
          },
        },
      );
      const lead = await session();
      const spawned = await host.teamAction({
        action: "spawn",
        leadSessionId: lead.id,
        name: "worker",
        prompt: "start",
      });
      const member = host.snapshot().teams[0]!.members.find((item) => item.name === "worker")!;
      await until(
        () =>
          Boolean(leaf) &&
          host.snapshot().sessions.find((item) => item.id === member.sessionId)?.status ===
            "waiting-child",
      );
      let completed = false;
      const operation = host
        .teamAction({
          action,
          teamId: spawned.teamId,
          name: "worker",
          prompt: "replacement",
        })
        .then(() => {
          completed = true;
        });
      try {
        await until(() => aborted.includes(leaf));
        expect(completed).toBe(false);
      } finally {
        abortGate.resolve();
      }
      await operation;
      await host.waitForIdle();
      expect(
        host.snapshot().sessions.find((item) => item.id === leaf)?.activeTurnId,
      ).toBeUndefined();
      expect(host.snapshot().tasks.find((item) => item.childSessionId === leaf)?.status).toBe(
        "cancelled",
      );
      expect(host.hasActiveRuns()).toBe(false);
    },
  );

  it("keeps teammates in the lead's worktree when spawning and rebuilding", async () => {
    let root = "";
    const { host, session, directory, calls } = await fixture(async (input, hooks) => {
      if (input.sessionId === root && input.prompt === "start") {
        await hooks.delegate({ task: "team lead", workspace: "worktree", mode: "wait" });
      } else if (input.prompt.startsWith("任务：\nteam lead")) {
        await hooks.team!({ action: "spawn", name: "worker", prompt: "inspect" });
      }
      return { text: "done" };
    });
    const git = async (...args: string[]) =>
      promisify(execFile)("git", ["-C", directory, ...args], { windowsHide: true });
    await git("init");
    await writeFile(path.join(directory, "proof.txt"), "committed");
    await git("add", "proof.txt");
    await git(
      "-c",
      "user.name=Oint Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-m",
      "fixture",
    );
    root = (await session()).id;
    await host.send({ sessionId: root, text: "start" });
    await host.waitForIdle();
    const team = host.snapshot().teams[0]!;
    const lead = host.snapshot().sessions.find((item) => item.id === team.leadSessionId)!;
    const previous = team.members.find((item) => item.name === "worker")!;
    expect(lead.cwd).not.toBe(directory);
    expect(calls.find((input) => input.sessionId === previous.sessionId)?.cwd).toBe(lead.cwd);
    await host.teamAction({ action: "respawn", teamId: team.id, name: "worker" });
    await host.waitForIdle();
    const replacement = host.snapshot().teams[0]!.members.find((item) => item.name === "worker")!;
    expect(replacement.sessionId).not.toBe(previous.sessionId);
    expect(calls.find((input) => input.sessionId === replacement.sessionId)?.cwd).toBe(lead.cwd);
  });

  it("retains concurrent task creations on the first team read after reopening", async () => {
    const { host, session, directory } = await fixture(async () => ({ text: "done" }));
    const lead = await session();
    const { teamId } = await host.teamAction({
      action: "spawn",
      leadSessionId: lead.id,
      prompt: "inspect",
    });
    await host.waitForIdle();
    await host.dispose();
    const reopened = await createWorkbenchHost({
      dataDir: path.join(directory, "state"),
      nativeUsage: false,
      factory: () => {
        throw new Error("No agent turn expected");
      },
    });
    hosts.push(reopened);
    await Promise.all([
      reopened.teamAction({ action: "task_create", teamId, subject: "first" }),
      reopened.teamAction({ action: "task_create", teamId, subject: "second" }),
    ]);
    expect((await reopened.teamDetail(teamId)).tasks.map((item) => item.subject).sort()).toEqual([
      "first",
      "second",
    ]);
    const disk = JSON.parse(
      await readFile(path.join(directory, "state", "teams", teamId, "tasks.json"), "utf8"),
    );
    expect(disk).toHaveLength(2);
  });

  it("rejects spawning into a lead that is being deleted without orphaning its store", async () => {
    const { host, session, directory } = await fixture(async () => ({ text: "done" }));
    const lead = await session();
    await host.teamAction({ action: "spawn", leadSessionId: lead.id, prompt: "inspect" });
    await host.waitForIdle();
    const deletion = host.deleteSession(lead.id);
    await expect(
      host.teamAction({ action: "spawn", leadSessionId: lead.id, prompt: "too late" }),
    ).rejects.toThrow("删除");
    await deletion;
    const loaded = await new WorkbenchStore(path.join(directory, "state")).load();
    expect(loaded.sessions).toEqual([]);
    expect(loaded.teams).toEqual([]);
  });

  it("does not recreate a deleted lead when its first team creation is still being saved", async () => {
    const { host, session, directory } = await fixture(async () => ({ text: "done" }));
    const lead = await session();
    const created = host.teamAction({
      action: "spawn",
      leadSessionId: lead.id,
      prompt: "too late",
    });
    const rejected = expect(created).rejects.toThrow(/删除|不存在/);
    await host.deleteSession(lead.id);
    await rejected;
    const loaded = await new WorkbenchStore(path.join(directory, "state")).load();
    expect(loaded.sessions).toEqual([]);
    expect(loaded.teams).toEqual([]);
  });

  it("does not confirm a team shutdown when a descendant's cleanup fails", async () => {
    let leaf = "";
    let failCleanup = true;
    const { host, session } = await fixture(
      async (input, hooks) => {
        if (input.prompt.startsWith("任务：\nleaf")) {
          leaf = input.sessionId;
          await new Promise<void>((resolve) =>
            hooks.signal.addEventListener("abort", () => resolve(), { once: true }),
          );
        } else if (input.prompt.startsWith("[Oint 团队 /")) {
          await hooks.delegate({ task: "leaf" });
        }
        return { text: "done" };
      },
      {
        abort: async (input) => {
          if (input?.sessionId === leaf && failCleanup) throw new Error("cleanup unconfirmed");
        },
      },
    );
    const lead = await session();
    const { teamId } = await host.teamAction({
      action: "spawn",
      leadSessionId: lead.id,
      name: "worker",
      prompt: "start",
    });
    const worker = host.snapshot().teams[0]!.members.find((item) => item.name === "worker")!;
    await until(
      () =>
        Boolean(leaf) &&
        host.snapshot().sessions.find((item) => item.id === worker.sessionId)?.status ===
          "waiting-child",
    );
    try {
      await expect(host.teamAction({ action: "close", teamId })).rejects.toThrow(
        "cleanup unconfirmed",
      );
      expect(host.snapshot().teams[0]?.status).toBe("active");
      expect(host.snapshot().teams[0]?.minutes).toBeUndefined();
    } finally {
      failCleanup = false;
    }
    await host.waitForIdle();
  });

  it("spawns a teammate, shares the task board, delivers mail and closes with minutes", async () => {
    const { host, session, calls } = await fixture(async () => ({ text: "teammate done" }));
    const settings = host.snapshot().settings;
    settings.tools = { delegation: true, teams: true };
    await host.saveSettings(settings);
    const lead = await session("claude");
    const spawned = await host.teamAction({
      action: "spawn",
      leadSessionId: lead.id,
      name: "pi-1",
      cli: "pi",
      prompt: "Inspect the parser",
    });
    const team = host.snapshot().teams.find((item) => item.id === spawned.teamId);
    expect(team?.members.map((member) => member.name)).toEqual(["lead", "pi-1"]);
    const member = team?.members.find((item) => item.name === "pi-1");
    expect(member?.backend).toBe("pi");
    const child = host.snapshot().sessions.find((item) => item.id === member?.sessionId);
    expect(child?.parentSessionId).toBeUndefined();
    expect(child?.teamRole).toBe("teammate");
    await until(() => calls.some((input) => input.sessionId === child?.id));
    expect(calls.find((input) => input.sessionId === child?.id)?.prompt).toContain(
      "Inspect the parser",
    );

    const created = await host.teamAction({
      action: "task_create",
      teamId: spawned.teamId,
      subject: "Read parser tests",
      description: "Report failures",
      owner: "pi-1",
    });
    const task = (await host.teamDetail(spawned.teamId)).tasks[0];
    expect(task?.subject).toBe("Read parser tests");
    expect(task?.owner).toBe(member?.id);
    expect(created.text).toContain("Read parser tests");

    await host.teamAction({
      action: "send",
      teamId: spawned.teamId,
      to: "pi-1",
      message: "Focus on the lexer first",
    });
    await until(() =>
      Boolean(
        host
          .snapshot()
          .sessions.find((item) => item.id === child?.id)
          ?.messages.some((message) => message.text.includes("Focus on the lexer first")),
      ),
    );
    expect((await host.teamDetail(spawned.teamId)).messages[0]?.deliveredAt).toBeTypeOf("number");

    const closed = await host.teamAction({ action: "close", teamId: spawned.teamId });
    expect(closed.text).toContain("纪要");
    const detail = await host.teamDetail(spawned.teamId);
    expect(detail.minutes).toContain("Read parser tests");
    expect(host.snapshot().teams.find((item) => item.id === spawned.teamId)?.status).toBe("closed");
  });

  it("pauses without losing queued mail and resumes delivery", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, session } = await fixture(async (input, hooks) => {
      if (input.prompt.includes("block"))
        await Promise.race([
          gate,
          new Promise<void>((resolve) =>
            hooks.signal.addEventListener("abort", () => resolve(), { once: true }),
          ),
        ]);
      return { text: "done" };
    });
    const settings = host.snapshot().settings;
    settings.tools = { delegation: true, teams: true };
    await host.saveSettings(settings);
    const lead = await session();
    const spawned = await host.teamAction({
      action: "spawn",
      leadSessionId: lead.id,
      name: "worker",
      cli: "codex",
      prompt: "block",
    });
    const team = host.snapshot().teams.find((item) => item.id === spawned.teamId)!;
    const member = team.members.find((item) => item.name === "worker")!;
    await until(
      () =>
        host.snapshot().sessions.find((item) => item.id === member.sessionId)?.status === "running",
    );
    await host.teamAction({
      action: "send",
      teamId: spawned.teamId,
      to: "worker",
      message: "queued while running",
    });
    await host.teamAction({ action: "pause", teamId: spawned.teamId });
    expect(host.snapshot().teams.find((item) => item.id === spawned.teamId)?.status).toBe("paused");
    release();
    await host.waitForIdle();
    const pausedDetail = await host.teamDetail(spawned.teamId);
    expect(pausedDetail.messages[0]?.deliveredAt).toBeUndefined();
    await host.teamAction({ action: "resume", teamId: spawned.teamId });
    await until(() =>
      Boolean(
        host
          .snapshot()
          .sessions.find((item) => item.id === member.sessionId)
          ?.messages.some((message) => message.text.includes("queued while running")),
      ),
    );
  });

  it("lets the lead keep talking after its team closes and rejects closed-team actions", async () => {
    const { host, session, calls } = await fixture(async () => ({ text: "done" }));
    const settings = host.snapshot().settings;
    settings.tools = { delegation: true, teams: true };
    await host.saveSettings(settings);
    const lead = await session();
    const spawned = await host.teamAction({
      action: "spawn",
      leadSessionId: lead.id,
      name: "worker",
      cli: "codex",
      prompt: "work",
    });
    await host.waitForIdle();
    await host.teamAction({ action: "close", teamId: spawned.teamId });

    await host.send({ sessionId: lead.id, text: "after close", attachments: [] });
    await host.waitForIdle();
    expect(
      calls.some((input) => input.sessionId === lead.id && input.prompt === "after close"),
    ).toBe(true);
    await expect(host.teamAction({ action: "pause", teamId: spawned.teamId })).rejects.toThrow(
      "团队已关闭",
    );
    await expect(
      host.teamAction({ action: "respawn", teamId: spawned.teamId, name: "worker" }),
    ).rejects.toThrow("团队已关闭");
  });

  it("lets the lead retry after a failed turn", async () => {
    const { host, session, calls } = await fixture(async (input) => {
      if (input.prompt === "fail") throw new Error("lead failed");
      return { text: "done" };
    });
    const settings = host.snapshot().settings;
    settings.tools = { delegation: true, teams: true };
    await host.saveSettings(settings);
    const lead = await session();
    await host.teamAction({
      action: "spawn",
      leadSessionId: lead.id,
      name: "worker",
      cli: "codex",
      prompt: "work",
    });
    await host.waitForIdle();

    await host.send({ sessionId: lead.id, text: "fail", attachments: [] });
    await host.waitForIdle();
    expect(host.snapshot().sessions.find((item) => item.id === lead.id)?.status).toBe("error");
    const team = host.snapshot().teams.find((item) => item.leadSessionId === lead.id);
    expect(team?.members.find((member) => member.role === "lead")?.status).toBe("failed");

    await host.send({ sessionId: lead.id, text: "retry", attachments: [] });
    await host.waitForIdle();
    expect(calls.some((input) => input.sessionId === lead.id && input.prompt === "retry")).toBe(
      true,
    );
  });

  it("does not let queued messages bypass a paused team", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, session } = await fixture(async (input, hooks) => {
      if (input.prompt.includes("block"))
        await Promise.race([
          gate,
          new Promise<void>((resolve) =>
            hooks.signal.addEventListener("abort", () => resolve(), { once: true }),
          ),
        ]);
      return { text: "done" };
    });
    const settings = host.snapshot().settings;
    settings.tools = { delegation: true, teams: true };
    await host.saveSettings(settings);
    const lead = await session();
    const spawned = await host.teamAction({
      action: "spawn",
      leadSessionId: lead.id,
      name: "worker",
      cli: "codex",
      prompt: "block",
    });
    const team = host.snapshot().teams.find((item) => item.id === spawned.teamId)!;
    const member = team.members.find((item) => item.name === "worker")!;
    await until(
      () =>
        host.snapshot().sessions.find((item) => item.id === member.sessionId)?.status === "running",
    );
    await host.send({
      sessionId: member.sessionId,
      text: "queued while paused",
      attachments: [],
      mode: "queue",
    });
    const queued = host
      .snapshot()
      .sessions.find((item) => item.id === member.sessionId)
      ?.pendingMessages?.find((item) => item.text === "queued while paused");
    expect(queued).toBeDefined();
    await host.teamAction({ action: "pause", teamId: spawned.teamId });
    release();
    await host.waitForIdle();

    await expect(host.sendQueuedMessage(member.sessionId, queued!.id, "next")).rejects.toThrow(
      "团队已暂停",
    );
  });

  it("deletes closed and rebuilt members, recursive subagents and child-led teams while preserving unrelated history", async () => {
    const { host, session, directory } = await fixture(async (input, hooks) => {
      hooks.event({ type: "usage", usage: { inputTokens: 100, outputTokens: 10 } });
      if (input.prompt === "root task") await hooks.delegate({ task: "team lead" });
      else if (input.prompt === "unrelated task") await hooks.delegate({ task: "leaf" });
      else if (input.prompt.startsWith("任务：\nteam lead"))
        await hooks.team!({ action: "spawn", name: "nested", prompt: "work" });
      else if (input.prompt.startsWith("[Oint 团队 /") || input.prompt === "work")
        await hooks.delegate({ task: "middle" });
      else if (input.prompt.startsWith("任务：\nmiddle")) await hooks.delegate({ task: "leaf" });
      return { text: "done" };
    });
    const settings = host.snapshot().settings;
    settings.tools = { delegation: true, teams: true };
    await host.saveSettings(settings);
    const lead = await session();
    const first = await host.teamAction({
      action: "spawn",
      leadSessionId: lead.id,
      name: "first",
      cli: "codex",
      prompt: "work",
    });
    await host.waitForIdle();
    const oldMember = host.snapshot().teams[0]!.members[1]!.sessionId;
    await host.teamAction({
      action: "respawn",
      teamId: first.teamId,
      name: "first",
      prompt: "work",
    });
    await host.waitForIdle();
    expect(host.snapshot().sessions.find((item) => item.id === oldMember)).toMatchObject({
      teamLeadSessionId: lead.id,
    });
    expect(host.snapshot().sessions.find((item) => item.id === oldMember)?.teamId).toBeUndefined();
    await host.teamAction({ action: "close", teamId: first.teamId });
    await host.teamAction({
      action: "spawn",
      leadSessionId: lead.id,
      name: "second",
      cli: "codex",
      prompt: "work",
    });
    await host.waitForIdle();
    await host.send({ sessionId: lead.id, text: "root task" });
    await host.waitForIdle();
    const unrelated = await session();
    await host.send({ sessionId: unrelated.id, text: "unrelated task" });
    await host.waitForIdle();
    const keptIds = host
      .snapshot()
      .sessions.filter((item) => item.id === unrelated.id || item.parentSessionId === unrelated.id)
      .map((item) => item.id);
    expect(keptIds).toHaveLength(2);
    const teamIds = host.snapshot().teams.map((team) => team.id);
    expect(teamIds).toHaveLength(3);
    expect(host.snapshot().sessions).toHaveLength(16);
    await writeFile(path.join(directory, "project-file.txt"), "keep project files");
    await host.deleteSession(lead.id);
    expect(host.snapshot().sessions.map((item) => item.id)).toEqual(keptIds);
    expect(host.snapshot().tasks).toHaveLength(1);
    const saved = await new WorkbenchStore(path.join(directory, "state")).load();
    expect(new Set(saved.usage.map((item) => item.sessionId))).toEqual(new Set(keptIds));
    for (const id of teamIds)
      await expect(
        readFile(path.join(directory, "state", "teams", id, "tasks.json")),
      ).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(path.join(directory, "project-file.txt"), "utf8")).toBe(
      "keep project files",
    );
    await host.dispose();

    const reopened = await createWorkbenchHost({
      dataDir: path.join(directory, "state"),
      nativeUsage: false,
      factory: () => {
        throw new Error("unexpected launch");
      },
    });
    hosts.push(reopened);
    expect(reopened.snapshot().teams).toEqual([]);
    expect(reopened.snapshot().sessions.map((item) => item.id)).toEqual(keptIds);
  });

  it("retains member ownership after expired team metadata is pruned, including across restarts", async () => {
    const { host, session, directory } = await fixture(async () => ({ text: "done" }));
    const lead = await session();
    const { teamId } = await host.teamAction({
      action: "spawn",
      leadSessionId: lead.id,
      prompt: "work",
    });
    await host.waitForIdle();
    await host.teamAction({ action: "close", teamId });
    const memberId = host.snapshot().teams[0]!.members[1]!.sessionId;
    await host.dispose();
    const store = new WorkbenchStore(path.join(directory, "state"));
    const data = await store.load();
    data.teams[0]!.updatedAt = Date.now() - 31 * 24 * 60 * 60_000;
    // Exercise migration of an independent member saved by an older version.
    delete data.sessions.find((item) => item.id === memberId)!.teamLeadSessionId;
    await store.save(data);
    const reopened = await createWorkbenchHost({
      dataDir: path.join(directory, "state"),
      nativeUsage: false,
      factory: () => {
        throw new Error("unexpected launch");
      },
    });
    hosts.push(reopened);
    expect(reopened.snapshot().teams).toEqual([]);
    const member = reopened.snapshot().sessions.find((item) => item.id === memberId)!;
    expect(member.teamLeadSessionId).toBe(lead.id);
    expect(member.teamId).toBeUndefined();
    expect(member.parentSessionId).toBeUndefined();
    expect(
      (await store.load()).sessions.find((item) => item.id === memberId)?.teamLeadSessionId,
    ).toBe(lead.id);
    await reopened.deleteSession(lead.id);
    expect((await store.load()).sessions).toEqual([]);
  });

  it("reactivates a paused team on send and refuses a single-member resume", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, session, calls } = await fixture(async (input, hooks) => {
      if (input.prompt.includes("block"))
        await Promise.race([
          gate,
          new Promise<void>((resolve) =>
            hooks.signal.addEventListener("abort", () => resolve(), { once: true }),
          ),
        ]);
      return { text: "done" };
    });
    const settings = host.snapshot().settings;
    settings.tools = { delegation: true, teams: true };
    await host.saveSettings(settings);
    const lead = await session();
    const spawned = await host.teamAction({
      action: "spawn",
      leadSessionId: lead.id,
      name: "worker",
      cli: "codex",
      prompt: "block",
    });
    const team = host.snapshot().teams.find((item) => item.id === spawned.teamId)!;
    const member = team.members.find((item) => item.name === "worker")!;
    await until(
      () =>
        host.snapshot().sessions.find((item) => item.id === member.sessionId)?.status === "running",
    );
    await host.teamAction({ action: "pause", teamId: spawned.teamId });
    release();
    await host.waitForIdle();

    await expect(
      host.teamAction({ action: "resume", teamId: spawned.teamId, name: "worker" }),
    ).rejects.toThrow("请先恢复整个团队");
    expect(host.snapshot().teams.find((item) => item.id === spawned.teamId)?.status).toBe("paused");

    const before = calls.length;
    await host.teamAction({
      action: "send",
      teamId: spawned.teamId,
      to: "worker",
      message: "wake up",
    });
    expect(host.snapshot().teams.find((item) => item.id === spawned.teamId)?.status).toBe("active");
    await until(
      () =>
        calls.length > before &&
        Boolean(
          calls.find(
            (input) => input.sessionId === member.sessionId && input.prompt.includes("wake up"),
          ),
        ),
    );
    await host.waitForIdle();
  });

  it("rejects self dependencies, cycles and premature completion", async () => {
    const { host, session } = await fixture(async () => ({ text: "done" }));
    const settings = host.snapshot().settings;
    settings.tools = { delegation: true, teams: true };
    await host.saveSettings(settings);
    const lead = await session();
    const spawned = await host.teamAction({
      action: "spawn",
      leadSessionId: lead.id,
      name: "worker",
      cli: "codex",
      prompt: "work",
    });
    await host.waitForIdle();
    const teamId = spawned.teamId;
    const create = (subject: string, blockedBy?: string[]) =>
      host.teamAction({
        action: "task_create",
        teamId,
        subject,
        ...(blockedBy ? { blockedBy } : {}),
      });
    await create("a");
    await create("b");
    const tasks = async () => (await host.teamDetail(teamId)).tasks;
    const a = (await tasks()).find((task) => task.subject === "a")!;
    const b = (await tasks()).find((task) => task.subject === "b")!;

    await expect(
      host.teamAction({ action: "task_update", teamId, taskId: a.id, addBlockedBy: [a.id] }),
    ).rejects.toThrow("不能依赖自身");
    await host.teamAction({ action: "task_update", teamId, taskId: a.id, addBlockedBy: [b.id] });
    await expect(
      host.teamAction({ action: "task_update", teamId, taskId: b.id, addBlockedBy: [a.id] }),
    ).rejects.toThrow("不能形成环");

    await expect(
      host.teamAction({ action: "task_update", teamId, taskId: a.id, status: "in_progress" }),
    ).rejects.toThrow("前置任务");
    await create("c", [b.id]);
    const c = (await tasks()).find((task) => task.subject === "c")!;
    await expect(
      host.teamAction({ action: "task_update", teamId, taskId: c.id, status: "completed" }),
    ).rejects.toThrow("前置任务");

    await host.teamAction({ action: "task_update", teamId, taskId: b.id, status: "completed" });
    await host.teamAction({ action: "task_update", teamId, taskId: a.id, status: "in_progress" });
    await host.teamAction({ action: "task_update", teamId, taskId: c.id, status: "completed" });
    expect((await tasks()).find((task) => task.id === c.id)?.status).toBe("completed");
    expect((await tasks()).find((task) => task.id === b.id)?.blockedBy).toEqual([]);
  });
});
