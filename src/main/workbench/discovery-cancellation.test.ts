import { beforeEach, describe, expect, it, vi } from "vitest";
import { runLocalCommand } from "./discovery";

const { state, execFile } = vi.hoisted(() => {
  const state = {
    callback: undefined as
      | ((error: Error | null, stdout: string, stderr: string) => void)
      | undefined,
    close: undefined as (() => void) | undefined,
    signal: undefined as AbortSignal | undefined,
  };
  const execFile = vi.fn(
    (
      _executable: string,
      _args: string[],
      options: { signal?: AbortSignal },
      callback: NonNullable<typeof state.callback>,
    ) => {
      state.callback = callback;
      state.signal = options.signal;
      return {
        once: (_event: string, listener: () => void) => {
          state.close = listener;
        },
      };
    },
  );
  return { state, execFile };
});

vi.mock("node:child_process", () => ({ execFile }));

beforeEach(() => {
  vi.clearAllMocks();
  state.callback = undefined;
  state.close = undefined;
  state.signal = undefined;
});

describe("CLI probe cancellation", () => {
  it("keeps the probe pending between AbortError and the old process closing", async () => {
    const controller = new AbortController();
    const command = runLocalCommand(process.execPath, ["--version"], { signal: controller.signal });
    let settled = false;
    const outcome = command.catch((error: Error) => {
      settled = true;
      return error.message;
    });
    await Promise.resolve();
    expect(state.signal).toBe(controller.signal);
    expect(execFile).toHaveBeenCalledTimes(1);
    controller.abort();
    state.callback?.(new Error("The operation was aborted"), "", "");
    await Promise.resolve();
    expect(settled).toBe(false);
    state.close?.();
    expect(await outcome).toContain("aborted");
    expect(settled).toBe(true);
  });

  it("settles cancellation if the process already closed before the callback", async () => {
    const controller = new AbortController();
    const command = runLocalCommand(process.execPath, ["--version"], { signal: controller.signal });
    const outcome = expect(command).rejects.toThrow("aborted");
    await Promise.resolve();
    state.close?.();
    controller.abort();
    state.callback?.(new Error("The operation was aborted"), "", "");
    await outcome;
  });
});
