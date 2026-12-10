import { describe, expect, it, vi } from "vitest";
import {
  configureMetadataScheduler,
  MetadataScheduler,
  sharedMetadataScheduler,
} from "./metadata-scheduler";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe("shared CLI metadata scheduler", () => {
  it("merges ordinary reads for the same context and releases the slot after completion", async () => {
    const scheduler = new MetadataScheduler();
    const result = deferred<string>();
    const task = vi.fn(() => result.promise);
    const first = scheduler.run("context", task);
    const second = scheduler.run("context", task);
    expect(second).toBe(first);
    expect(task).toHaveBeenCalledOnce();
    result.resolve("catalog");
    expect(await first).toBe("catalog");
    expect(await scheduler.run("context", async () => "next")).toBe("next");
  });

  it("runs at most two different native directory jobs concurrently", async () => {
    const scheduler = new MetadataScheduler();
    const gates = [deferred<number>(), deferred<number>(), deferred<number>()];
    let active = 0;
    let maximum = 0;
    const calls = gates.map((gate, index) =>
      scheduler.run(String(index), async () => {
        active++;
        maximum = Math.max(maximum, active);
        const value = await gate.promise;
        active--;
        return value;
      }),
    );
    expect(active).toBe(2);
    gates[0]!.resolve(0);
    await calls[0];
    expect(active).toBe(2);
    gates[1]!.resolve(1);
    gates[2]!.resolve(2);
    expect(await Promise.all(calls)).toEqual([0, 1, 2]);
    expect(maximum).toBe(2);
    expect(active).toBe(0);
  });

  it("adds exactly one sequential forced read behind an ordinary active read", async () => {
    const scheduler = new MetadataScheduler();
    const normal = deferred<string>();
    const forced = deferred<string>();
    const order: string[] = [];
    const first = scheduler.run("context", async () => {
      order.push("normal");
      return normal.promise;
    });
    const refresh = scheduler.run(
      "context",
      async () => {
        order.push("force");
        return forced.promise;
      },
      { force: true },
    );
    const repeated = scheduler.run(
      "context",
      async () => {
        order.push("force");
        return forced.promise;
      },
      { force: true },
    );
    const ordinaryDuringRefresh = scheduler.run("context", async () => "duplicate-normal");
    expect(repeated).toBe(refresh);
    expect(ordinaryDuringRefresh).toBe(refresh);
    expect(order).toEqual(["normal"]);
    normal.resolve("old");
    expect(await first).toBe("old");
    expect(order).toEqual(["normal", "force"]);
    forced.resolve("fresh");
    expect(await refresh).toBe("fresh");
  });

  it("merges repeated forced reads while a forced read is already active", async () => {
    const scheduler = new MetadataScheduler();
    const gate = deferred<string>();
    const task = vi.fn(() => gate.promise);
    const first = scheduler.run("context", task, { force: true });
    expect(scheduler.run("context", task, { force: true })).toBe(first);
    expect(scheduler.run("context", task)).toBe(first);
    gate.resolve("fresh");
    expect(await first).toBe("fresh");
    expect(task).toHaveBeenCalledOnce();
  });

  it("promotes a queued ordinary read to a forced read without starting an extra process", async () => {
    const scheduler = new MetadataScheduler(1);
    const gate = deferred<void>();
    const active = scheduler.run("active", () => gate.promise);
    const normalTask = vi.fn(async () => "old");
    const forceTask = vi.fn(async () => "fresh");
    const queued = scheduler.run("context", normalTask);
    const forced = scheduler.run("context", forceTask, { force: true });
    expect(forced).toBe(queued);
    gate.resolve();
    await active;
    expect(await forced).toBe("fresh");
    expect(normalTask).not.toHaveBeenCalled();
    expect(forceTask).toHaveBeenCalledOnce();
  });

  it("orders queued work by priority while preserving FIFO within a priority", async () => {
    const scheduler = new MetadataScheduler(1);
    const gate = deferred<void>();
    const order: string[] = [];
    const active = scheduler.run("active", () => gate.promise);
    const background = scheduler.run(
      "background",
      async () => {
        order.push("background");
      },
      { priority: 3 },
    );
    const first = scheduler.run(
      "first",
      async () => {
        order.push("first");
      },
      { priority: 0 },
    );
    const second = scheduler.run(
      "second",
      async () => {
        order.push("second");
      },
      { priority: 0 },
    );
    gate.resolve();
    await Promise.all([active, background, first, second]);
    expect(order).toEqual(["first", "second", "background"]);
  });

  it("promotes a merged queued background check when execution needs its result", async () => {
    const scheduler = new MetadataScheduler(1);
    const gate = deferred<void>();
    const order: string[] = [];
    const active = scheduler.run("active", () => gate.promise);
    const background = scheduler.run(
      "installation",
      async () => {
        order.push("installation");
        return "verified";
      },
      { priority: 2 },
    );
    const options = scheduler.run(
      "options",
      async () => {
        order.push("options");
      },
      { priority: 0 },
    );
    const duplicate = vi.fn(async () => "duplicate");
    const verification = scheduler.run("installation", duplicate, { priority: -100 });
    expect(verification).toBe(background);
    // Later background users must never lower an execution request's priority.
    expect(scheduler.run("installation", duplicate, { priority: 3 })).toBe(background);
    gate.resolve();
    await Promise.all([active, background, options]);
    expect(await verification).toBe("verified");
    expect(order).toEqual(["installation", "options"]);
    expect(duplicate).not.toHaveBeenCalled();
  });

  it("releases a failed job and still runs its requested final refresh", async () => {
    const scheduler = new MetadataScheduler();
    const gate = deferred<void>();
    const first = scheduler.run("context", () => gate.promise);
    const refreshed = scheduler.run("context", async () => "recovered", { force: true });
    const failure = expect(first).rejects.toThrow("native failure");
    gate.reject(new Error("native failure"));
    await failure;
    expect(await refreshed).toBe("recovered");
    expect(await scheduler.run("context", async () => "next")).toBe("next");
  });

  it("rejects queued jobs and following refreshes on close without launching them", async () => {
    const scheduler = new MetadataScheduler(1);
    const gate = deferred<string>();
    const active = scheduler.run("active", () => gate.promise);
    const queuedTask = vi.fn(async () => "queued");
    const followingTask = vi.fn(async () => "following");
    const queued = scheduler.run("queued", queuedTask);
    const following = scheduler.run("active", followingTask, { force: true });
    const closing = scheduler.close();
    await expect(queued).rejects.toThrow("closed");
    await expect(following).rejects.toThrow("closed");
    await expect(scheduler.run("late", queuedTask)).rejects.toThrow("closed");
    gate.resolve("active result");
    expect(await active).toBe("active result");
    await closing;
    expect(queuedTask).not.toHaveBeenCalled();
    expect(followingTask).not.toHaveBeenCalled();
    expect(scheduler.close()).toBe(closing);
  });

  it("can explicitly replace a drained shared scheduler", async () => {
    const first = configureMetadataScheduler(new MetadataScheduler());
    expect(sharedMetadataScheduler()).toBe(first);
    await first.close();
    const second = configureMetadataScheduler();
    expect(second).not.toBe(first);
    expect(sharedMetadataScheduler()).toBe(second);
    expect(await second.run("context", async () => "live")).toBe("live");
  });
});
