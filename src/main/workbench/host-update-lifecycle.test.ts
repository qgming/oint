import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackendFactory } from "./backend";
import { createWorkbenchHost, type WorkbenchHost } from "./host";
import { WorkbenchStore } from "./store";
import { TeamManager } from "./teams";

const directories: string[] = [];
const hosts: WorkbenchHost[] = [];
const prefix = "oint-host-update-lifecycle-";
const minute = 60_000;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

async function fixture() {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), prefix)));
  directories.push(directory);
  const factory = vi.fn<BackendFactory>(() => ({
    async run() {
      throw new Error("Idle checks must never start an agent.");
    },
    async abort() {},
    async dispose() {},
  }));
  const host = await createWorkbenchHost({
    dataDir: path.join(directory, "state"),
    nativeUsage: false,
    factory,
  });
  hosts.push(host);
  const checkIdle = vi.spyOn(TeamManager.prototype, "checkIdle").mockReturnValue(false);
  return { directory, host, factory, checkIdle };
}

beforeEach(() => {
  // Leave persistence I/O and its native timers running normally.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
});

afterEach(async () => {
  vi.restoreAllMocks();
  const results = await Promise.allSettled(hosts.splice(0).map((host) => host.dispose()));
  vi.clearAllTimers();
  vi.useRealTimers();
  const temporaryRoot = await realpath(os.tmpdir());
  for (const directory of directories.splice(0)) {
    const target = path.resolve(directory);
    if (
      path.relative(temporaryRoot, path.dirname(target)) !== "" ||
      !path.basename(target).startsWith(prefix)
    )
      throw new Error("Unexpected host lifecycle fixture cleanup target.");
    await rm(target, { recursive: true, force: true });
  }
  const failed = results.find((result) => result.status === "rejected");
  if (failed?.status === "rejected") throw failed.reason;
});

describe("host idle checks across update preparation", () => {
  it("resumes one minute interval, makes repeated resume harmless and never revives a disposed host", async () => {
    const { host, checkIdle, factory } = await fixture();
    await vi.advanceTimersByTimeAsync(minute - 1);
    expect(checkIdle).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(checkIdle).toHaveBeenCalledOnce();

    const resume = await host.prepareForUpdate();
    await vi.advanceTimersByTimeAsync(2 * minute);
    expect(checkIdle).toHaveBeenCalledOnce();
    resume();
    await vi.advanceTimersByTimeAsync(minute - 1);
    expect(checkIdle).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(checkIdle).toHaveBeenCalledTimes(2);
    resume();
    resume();
    await vi.advanceTimersByTimeAsync(2 * minute);
    expect(checkIdle).toHaveBeenCalledTimes(4);

    await host.dispose();
    resume();
    resume();
    await vi.advanceTimersByTimeAsync(2 * minute);
    expect(checkIdle).toHaveBeenCalledTimes(4);
    expect(factory).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("suppresses idle checks while update preparation is waiting on a real store save", async () => {
    const { host, checkIdle, factory } = await fixture();
    await vi.advanceTimersByTimeAsync(minute);
    expect(checkIdle).toHaveBeenCalledOnce();
    const saved = deferred();
    const originalSave = WorkbenchStore.prototype.save;
    const save = vi.spyOn(WorkbenchStore.prototype, "save").mockImplementationOnce(async function (
      this: WorkbenchStore,
      data,
    ) {
      await originalSave.call(this, data);
      await saved.promise;
    });
    const preparing = host.prepareForUpdate();
    let resume: () => void;
    try {
      await vi.advanceTimersByTimeAsync(2 * minute);
      expect(save).toHaveBeenCalledOnce();
      expect(checkIdle).toHaveBeenCalledOnce();
    } finally {
      saved.resolve();
      resume = await preparing;
    }
    await vi.advanceTimersByTimeAsync(minute);
    expect(checkIdle).toHaveBeenCalledOnce();
    resume();
    await vi.advanceTimersByTimeAsync(minute);
    expect(checkIdle).toHaveBeenCalledTimes(2);
    expect(factory).not.toHaveBeenCalled();
  });

  it("restores idle checks and writable state after the final update flush fails", async () => {
    const { directory, host, checkIdle, factory } = await fixture();
    await vi.advanceTimersByTimeAsync(minute);
    expect(checkIdle).toHaveBeenCalledOnce();
    const failure = new Error("Update flush unavailable");
    const flush = vi.spyOn(WorkbenchStore.prototype, "flush").mockRejectedValueOnce(failure);
    await expect(host.prepareForUpdate()).rejects.toBe(failure);
    expect(flush).toHaveBeenCalledOnce();

    const project = await host.addProject(directory);
    expect(project.path).toBe(directory);
    await vi.advanceTimersByTimeAsync(minute - 1);
    expect(checkIdle).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(checkIdle).toHaveBeenCalledTimes(2);
    const resume = await host.prepareForUpdate();
    resume();
    resume();
    await vi.advanceTimersByTimeAsync(minute);
    expect(checkIdle).toHaveBeenCalledTimes(3);
    expect(factory).not.toHaveBeenCalled();
  });
});
