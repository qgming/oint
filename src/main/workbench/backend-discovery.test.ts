import { setImmediate as settleTurn } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BACKEND_IDS,
  type BackendId,
  type BackendInfo,
  type WorkbenchSession,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import { BackendDiscovery } from "./backend-discovery";
import { backendInfo } from "./discovery";
import { defaultWorkbenchSettings } from "./store";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function available(id: BackendId, executable = `${id}.exe`): BackendInfo {
  return { ...backendInfo(id), path: executable, version: "stable", available: true };
}

function session(backend: BackendId, updatedAt: number, archivedAt?: number): WorkbenchSession {
  return {
    id: `${backend}-${updatedAt}`,
    projectId: "project",
    backend,
    title: backend,
    titleSource: "default",
    createdAt: updatedAt,
    updatedAt,
    status: "idle",
    archivedAt,
    model: "",
    permissionMode: "auto-edit",
    messages: [],
  };
}

const services: BackendDiscovery[] = [];
const settlePending: Array<() => void> = [];

function fixture(configure?: (snapshot: WorkbenchSnapshot) => void) {
  const snapshot: WorkbenchSnapshot = {
    revision: 0,
    settings: defaultWorkbenchSettings(),
    backends: BACKEND_IDS.map((id) => ({ ...backendInfo(id), detecting: true })),
    projects: [],
    sessions: [],
    tasks: [],
    teams: [],
    approvals: [],
  };
  configure?.(snapshot);
  const publications: BackendInfo[][] = [];
  const host = {
    snapshot: vi.fn(() => {
      throw new Error("CLI discovery must not copy full session history.");
    }),
    discoveryState: vi.fn(() =>
      structuredClone({
        settings: snapshot.settings,
        backends: snapshot.backends.map((info) => ({
          ...info,
          available: info.available && snapshot.settings.backends[info.id].enabled !== false,
          detecting: info.detecting && snapshot.settings.backends[info.id].enabled !== false,
        })),
        sessions: snapshot.sessions.map((session) => ({
          backend: session.backend,
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
          archivedAt: session.archivedAt,
          pendingBackend: session.pendingConfiguration?.backend,
        })),
      }),
    ),
    setBackends: vi.fn((backends: BackendInfo[]) => {
      snapshot.backends = structuredClone(backends);
      publications.push(structuredClone(backends));
    }),
  };
  const calls: Array<{
    id: BackendId;
    executable: string;
    signal: AbortSignal;
    done: ReturnType<typeof deferred<BackendInfo>>;
    finished: boolean;
  }> = [];
  let maximumRunning = 0;
  const probe = vi.fn(
    (id: BackendId, settings: WorkbenchSnapshot["settings"], signal: AbortSignal) => {
      const done = deferred<BackendInfo>();
      calls.push({
        id,
        executable: settings.backends[id].executable,
        signal,
        done,
        finished: false,
      });
      settlePending.push(() => done.resolve(backendInfo(id)));
      maximumRunning = Math.max(maximumRunning, calls.filter((call) => !call.finished).length);
      return done.promise;
    },
  );
  const service = new BackendDiscovery(host, probe);
  services.push(service);
  async function finish(
    call: (typeof calls)[number],
    result = available(call.id, call.executable || `${call.id}.exe`),
  ) {
    call.finished = true;
    call.done.resolve(result);
    // Drain promise adoption and the next queue pump before checking newly started probes.
    await settleTurn();
  }
  async function finishRemaining(except?: BackendId) {
    let call = calls.find((item) => !item.finished && item.id !== except);
    while (call) {
      await finish(call);
      call = calls.find((item) => !item.finished && item.id !== except);
    }
  }
  return {
    snapshot,
    host,
    publications,
    calls,
    probe,
    service,
    finish,
    finishRemaining,
    maximumRunning: () => maximumRunning,
  };
}

afterEach(async () => {
  for (const service of services.splice(0)) service.dispose();
  for (const settle of settlePending.splice(0)) settle();
  await settleTurn();
});

describe("shared backend discovery", () => {
  it("reads only discovery metadata throughout startup, publication and disposal", async () => {
    const test = fixture();
    const result = test.service.detect();
    await test.finishRemaining();
    expect((await result).every((info) => info.available && info.detecting === false)).toBe(true);
    test.service.dispose();
    expect(test.host.discoveryState).toHaveBeenCalled();
    expect(test.host.snapshot).not.toHaveBeenCalled();
  });

  it("publishes a fast CLI and completes its manual check while another version check remains pending", async () => {
    const test = fixture();
    let allFinished = false;
    const all = test.service.detect().then((result) => {
      allFinished = true;
      return result;
    });
    expect(test.calls.map((call) => call.id)).toEqual(["claude", "codex"]);
    const codex = test.service.detect(["codex"]);
    await test.finish(test.calls[1]!);
    expect(await codex).toEqual([{ ...available("codex"), detecting: false }]);
    expect(test.snapshot.backends.find((info) => info.id === "codex")).toMatchObject({
      available: true,
      detecting: false,
    });
    expect(test.snapshot.backends.find((info) => info.id === "claude")).toMatchObject({
      available: false,
      detecting: true,
    });
    expect(allFinished).toBe(false);
    await test.finishRemaining("claude");
    expect(allFinished).toBe(false);
    await test.finish(test.calls[0]!);
    expect((await all).map((info) => info.id)).toEqual(BACKEND_IDS);
    expect(test.maximumRunning()).toBe(2);
  });

  it("prioritizes the configured default and recent unarchived sessions with at most two running probes", async () => {
    const test = fixture((snapshot) => {
      snapshot.settings.defaultBackend = "codex";
      snapshot.sessions = [session("opencode", 100, 101), session("claude", 10), session("pi", 30)];
    });
    const result = test.service.detect();
    expect(test.calls.map((call) => call.id)).toEqual(["codex", "pi"]);
    await test.finish(test.calls[0]!);
    expect(test.calls.map((call) => call.id)).toEqual(["codex", "pi", "claude"]);
    await test.finishRemaining();
    await result;
    expect(test.calls.map((call) => call.id)).toEqual([
      "codex",
      "pi",
      "claude",
      "antigravity",
      "opencode",
    ]);
    expect(test.maximumRunning()).toBe(2);
  });

  it("prioritizes a recent session's pending CLI before its previous backend", async () => {
    const test = fixture((snapshot) => {
      snapshot.settings.defaultBackend = "codex";
      snapshot.sessions = [
        session("pi", 10),
        {
          ...session("claude", 30),
          pendingConfiguration: {
            backend: "opencode",
            model: "",
            permissionMode: "",
            reasoningEffort: "",
          },
        },
        session("antigravity", 100, 101),
      ];
    });
    const result = test.service.detect();
    expect(test.calls.map((call) => call.id)).toEqual(["codex", "opencode"]);
    await test.finishRemaining();
    await result;
    expect(test.calls.map((call) => call.id)).toEqual([
      "codex",
      "opencode",
      "pi",
      "claude",
      "antigravity",
    ]);
  });

  it("merges repeated requests for the same launch configuration despite unrelated settings changes", async () => {
    const test = fixture();
    const first = test.service.detect(["claude"]);
    const second = test.service.detect(["claude", "claude"]);
    test.snapshot.settings.language = "en-US";
    test.snapshot.settings.backends.claude.model = "different model";
    test.snapshot.settings.backends.claude.permissionMode = "full-access";
    const third = test.service.detect(["claude"]);
    expect(test.probe).toHaveBeenCalledTimes(1);
    await test.finish(test.calls[0]!);
    const results = await Promise.all([first, second, third]);
    expect(results[0]).toEqual(results[1]);
    expect(results[1]).toEqual(results[2]);
  });

  it("retains an unchanged available installation and all other CLI results during a targeted refresh", async () => {
    const test = fixture((snapshot) => {
      snapshot.backends = BACKEND_IDS.map((id) => available(id));
    });
    const result = test.service.detect(["codex"]);
    expect(test.snapshot.backends.find((info) => info.id === "codex")).toMatchObject({
      available: true,
      detecting: true,
      path: "codex.exe",
      version: "stable",
    });
    expect(test.snapshot.backends.filter((info) => info.id !== "codex")).toEqual(
      BACKEND_IDS.filter((id) => id !== "codex").map((id) => available(id)),
    );
    await test.finish(test.calls[0]!, { ...backendInfo("codex"), error: "version check failed" });
    expect(await result).toMatchObject([
      { available: false, detecting: false, error: "version check failed" },
    ]);
    expect(
      test.snapshot.backends.filter((info) => info.id !== "codex").every((info) => info.available),
    ).toBe(true);
  });

  it("cancels an obsolete configuration and never runs two processes for that CLI at once", async () => {
    const test = fixture((snapshot) => {
      snapshot.settings.backends.claude.executable = "old.cjs";
      snapshot.backends[0] = available("claude", "old.cjs");
    });
    const first = test.service.detect(["claude"]);
    test.snapshot.settings.backends.claude.executable = "new.cjs";
    const second = test.service.detect(["claude"]);
    expect(test.calls).toHaveLength(1);
    expect(test.calls[0]!.signal.aborted).toBe(true);
    expect(test.snapshot.backends[0]).toMatchObject({
      available: false,
      detecting: true,
      path: null,
    });
    await test.finish(test.calls[0]!, available("claude", "obsolete.cjs"));
    expect(test.calls).toHaveLength(2);
    expect(test.calls[1]!.executable).toBe("new.cjs");
    expect(test.publications.flat().some((info) => info.path === "obsolete.cjs")).toBe(false);
    await test.finish(test.calls[1]!);
    expect(await first).toEqual(await second);
    expect(test.snapshot.backends[0]).toMatchObject({
      available: true,
      detecting: false,
      path: "new.cjs",
    });
    expect(test.maximumRunning()).toBe(1);
  });

  it("rechecks the current settings before publishing even if they changed without another detect call", async () => {
    const test = fixture((snapshot) => {
      snapshot.settings.backends.codex.executable = "before.cjs";
    });
    const result = test.service.detect(["codex"]);
    test.snapshot.settings.backends.codex.executable = "after.cjs";
    await test.finish(test.calls[0]!, available("codex", "before.cjs"));
    expect(test.calls).toHaveLength(2);
    expect(test.calls[1]!.executable).toBe("after.cjs");
    expect(test.publications.flat().some((info) => info.path === "before.cjs")).toBe(false);
    await test.finish(test.calls[1]!);
    expect(await result).toMatchObject([{ path: "after.cjs", available: true, detecting: false }]);
  });

  it("disables a running integration immediately and ignores its late successful version result", async () => {
    const test = fixture();
    const first = test.service.detect(["codex"]);
    test.snapshot.settings.backends.codex.enabled = false;
    const disabled = await test.service.detect(["codex"]);
    expect(disabled).toMatchObject([{ available: false, detecting: false, path: null }]);
    expect(disabled[0]?.error).toBeUndefined();
    expect(test.calls[0]!.signal.aborted).toBe(true);
    expect(test.probe).toHaveBeenCalledTimes(1);
    await test.finish(test.calls[0]!);
    expect(await first).toEqual(disabled);
    expect(test.snapshot.backends.find((info) => info.id === "codex")?.available).toBe(false);
  });

  it("removes a disabled queued CLI without launching it or delaying its own check", async () => {
    const test = fixture();
    const all = test.service.detect();
    test.snapshot.settings.backends.pi.enabled = false;
    expect(await test.service.detect(["pi"])).toMatchObject([
      { id: "pi", detecting: false, available: false },
    ]);
    await test.finishRemaining();
    expect(test.calls.map((call) => call.id)).toEqual([
      "claude",
      "codex",
      "antigravity",
      "opencode",
    ]);
    expect((await all).find((info) => info.id === "pi")?.available).toBe(false);
  });

  it("settles active and queued callers on disposal without any later publication or process launch", async () => {
    const test = fixture();
    const all = test.service.detect();
    const publications = test.host.setBackends.mock.calls.length;
    test.service.dispose();
    expect(test.calls.every((call) => call.signal.aborted)).toBe(true);
    expect((await all).every((info) => info.detecting === false)).toBe(true);
    await test.finishRemaining();
    expect(test.probe).toHaveBeenCalledTimes(2);
    expect(test.host.setBackends).toHaveBeenCalledTimes(publications);
    await expect(test.service.detect()).rejects.toThrow("closed");
  });

  it("does not launch disabled CLIs and rejects unknown backend IDs before changing the catalog", async () => {
    const test = fixture((snapshot) => {
      for (const id of BACKEND_IDS) snapshot.settings.backends[id].enabled = false;
    });
    expect(
      (await test.service.detect()).every(
        (info) => !info.available && info.detecting === false && !info.error,
      ),
    ).toBe(true);
    expect(test.probe).not.toHaveBeenCalled();
    const publications = test.host.setBackends.mock.calls.length;
    await expect(test.service.detect(["unknown" as BackendId])).rejects.toThrow("不支持");
    expect(test.host.setBackends).toHaveBeenCalledTimes(publications);
  });
});
