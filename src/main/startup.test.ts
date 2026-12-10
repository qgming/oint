import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startWorkbenchBackground } from "./startup";

function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = () => yes();
    reject = no;
  });
  return { promise, resolve, reject };
}

function backgroundTasks() {
  return {
    detect: vi.fn(() => Promise.resolve()),
    refreshTitles: vi.fn(() => Promise.resolve()),
    checkUpdates: vi.fn(() => Promise.resolve()),
    onError: vi.fn(),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("workbench background startup", () => {
  it("defers discovery to the next tick, titles by one second and updates by two seconds", async () => {
    const tasks = backgroundTasks();
    startWorkbenchBackground(tasks);
    expect(tasks.detect).not.toHaveBeenCalled();
    expect(tasks.refreshTitles).not.toHaveBeenCalled();
    expect(tasks.checkUpdates).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(0);
    expect(tasks.detect).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(999);
    expect(tasks.refreshTitles).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(tasks.refreshTitles).toHaveBeenCalledOnce();
    expect(tasks.checkUpdates).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(999);
    expect(tasks.checkUpdates).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(tasks.checkUpdates).toHaveBeenCalledOnce();
    expect(tasks.onError).not.toHaveBeenCalled();
  });

  it("checks for updates while discovery is pending and measures the titles delay from discovery settlement", async () => {
    const detection = deferred();
    const tasks = backgroundTasks();
    tasks.detect.mockReturnValueOnce(detection.promise);
    startWorkbenchBackground(tasks);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(tasks.detect).toHaveBeenCalledOnce();
    expect(tasks.checkUpdates).toHaveBeenCalledOnce();
    expect(tasks.refreshTitles).not.toHaveBeenCalled();

    detection.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(999);
    expect(tasks.refreshTitles).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(tasks.refreshTitles).toHaveBeenCalledOnce();
  });

  it("refreshes titles on schedule while an update check remains pending", async () => {
    const detection = deferred();
    const update = deferred();
    const tasks = backgroundTasks();
    tasks.detect.mockReturnValueOnce(detection.promise);
    tasks.checkUpdates.mockReturnValueOnce(update.promise);
    startWorkbenchBackground(tasks);
    await vi.advanceTimersByTimeAsync(1_500);
    detection.resolve();
    await vi.advanceTimersByTimeAsync(500);
    expect(tasks.checkUpdates).toHaveBeenCalledOnce();
    expect(tasks.refreshTitles).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(tasks.refreshTitles).toHaveBeenCalledOnce();
    update.resolve();
    await vi.advanceTimersByTimeAsync(0);
  });

  it.each([
    ["cli", "detect"],
    ["titles", "refreshTitles"],
    ["updates", "checkUpdates"],
  ] as const)(
    "reports a %s failure without stopping the other optional tasks",
    async (name, key) => {
      const failure = new Error(`${name} unavailable`);
      const tasks = backgroundTasks();
      tasks[key].mockRejectedValueOnce(failure);
      startWorkbenchBackground(tasks);
      await vi.advanceTimersByTimeAsync(3_000);

      expect(tasks.detect).toHaveBeenCalledOnce();
      expect(tasks.refreshTitles).toHaveBeenCalledOnce();
      expect(tasks.checkUpdates).toHaveBeenCalledOnce();
      expect(tasks.onError).toHaveBeenCalledExactlyOnceWith(name, failure);
    },
  );

  it("isolates synchronous discovery errors and still schedules titles and updates", async () => {
    const failure = new Error("synchronous failure");
    const tasks = backgroundTasks();
    tasks.detect.mockImplementationOnce(() => {
      throw failure;
    });
    startWorkbenchBackground(tasks);
    await vi.advanceTimersByTimeAsync(3_000);

    expect(tasks.refreshTitles).toHaveBeenCalledOnce();
    expect(tasks.checkUpdates).toHaveBeenCalledOnce();
    expect(tasks.onError).toHaveBeenCalledExactlyOnceWith("cli", failure);
  });

  it("can stop before discovery starts without launching any optional task", async () => {
    const tasks = backgroundTasks();
    const stop = startWorkbenchBackground(tasks);
    stop();
    stop();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(tasks.detect).not.toHaveBeenCalled();
    expect(tasks.refreshTitles).not.toHaveBeenCalled();
    expect(tasks.checkUpdates).not.toHaveBeenCalled();
    expect(tasks.onError).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["resolve", "reject"] as const)(
    "does not schedule more work or report stale errors when stopped discovery later %ss",
    async (outcome) => {
      const detection = deferred();
      const tasks = backgroundTasks();
      tasks.detect.mockReturnValueOnce(detection.promise);
      const stop = startWorkbenchBackground(tasks);
      await vi.advanceTimersByTimeAsync(0);
      expect(tasks.detect).toHaveBeenCalledOnce();
      stop();
      if (outcome === "resolve") detection.resolve();
      else detection.reject(new Error("late discovery failure"));
      await vi.advanceTimersByTimeAsync(10_000);

      expect(tasks.refreshTitles).not.toHaveBeenCalled();
      expect(tasks.checkUpdates).not.toHaveBeenCalled();
      expect(tasks.onError).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("cancels queued titles and update timers after discovery has settled", async () => {
    const tasks = backgroundTasks();
    const stop = startWorkbenchBackground(tasks);
    await vi.advanceTimersByTimeAsync(0);
    expect(tasks.detect).toHaveBeenCalledOnce();
    stop();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(tasks.refreshTitles).not.toHaveBeenCalled();
    expect(tasks.checkUpdates).not.toHaveBeenCalled();
    expect(tasks.onError).not.toHaveBeenCalled();
  });

  it("suppresses late errors from titles and updates already in flight when stopped", async () => {
    const titles = deferred();
    const update = deferred();
    const tasks = backgroundTasks();
    tasks.refreshTitles.mockReturnValueOnce(titles.promise);
    tasks.checkUpdates.mockReturnValueOnce(update.promise);
    const stop = startWorkbenchBackground(tasks);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(tasks.refreshTitles).toHaveBeenCalledOnce();
    expect(tasks.checkUpdates).toHaveBeenCalledOnce();

    stop();
    titles.reject(new Error("late titles failure"));
    update.reject(new Error("late update failure"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(tasks.refreshTitles).toHaveBeenCalledOnce();
    expect(tasks.checkUpdates).toHaveBeenCalledOnce();
    expect(tasks.onError).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
