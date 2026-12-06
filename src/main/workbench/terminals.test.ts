import { homedir } from "node:os";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));

vi.mock("node-pty", () => ({ spawn }));

import { TerminalManager } from "./terminals";

function fakeTerminal() {
  let emitData: (data: string) => void = () => {};
  let emitExit: (event: { exitCode: number; signal?: number }) => void = () => {};
  return {
    pid: 4321,
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(),
    onData: vi.fn((listener: (data: string) => void) => {
      emitData = listener;
      return { dispose: vi.fn() };
    }),
    onExit: vi.fn((listener: (event: { exitCode: number; signal?: number }) => void) => {
      emitExit = listener;
      return { dispose: vi.fn() };
    }),
    data(value: string) {
      emitData(value);
    },
    exit(exitCode: number, signal?: number) {
      emitExit({ exitCode, ...(signal === undefined ? {} : { signal }) });
    },
  };
}

describe("TerminalManager", () => {
  const events = { data: vi.fn(), exit: vi.fn() };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("spawns a shell in the working directory and buffers output until the view attaches", () => {
    const child = fakeTerminal();
    spawn.mockReturnValue(child);
    const manager = new TerminalManager(events);
    const info = manager.create({ cwd: process.cwd(), cols: 100, rows: 30 });
    expect(spawn).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Array),
      expect.objectContaining({ cwd: process.cwd(), cols: 100, rows: 30 }),
    );
    expect(info).toMatchObject({ pid: 4321, cwd: process.cwd() });
    child.data("prompt> ");
    expect(events.data).not.toHaveBeenCalled();
    manager.markReady(info.id);
    expect(events.data).toHaveBeenCalledWith(info.id, "prompt> ");
    child.data("next");
    expect(events.data).toHaveBeenLastCalledWith(info.id, "next");
  });

  it("falls back to the home directory for a missing working directory", () => {
    spawn.mockReturnValue(fakeTerminal());
    const manager = new TerminalManager(events);
    const info = manager.create({ cwd: "Z:\\definitely-missing-oint-directory" });
    expect(info.cwd).toBe(homedir());
    expect(spawn).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Array),
      expect.objectContaining({ cwd: homedir() }),
    );
  });

  it("forwards input and clamps resizes to supported dimensions", () => {
    const child = fakeTerminal();
    spawn.mockReturnValue(child);
    const manager = new TerminalManager(events);
    const { id } = manager.create({ cwd: process.cwd() });
    manager.write(id, "echo hi\r");
    expect(child.write).toHaveBeenCalledWith("echo hi\r");
    manager.resize(id, 0, 9999);
    expect(child.resize).toHaveBeenCalledWith(2, 300);
  });

  it("reports exit once and ignores input afterwards", () => {
    const child = fakeTerminal();
    spawn.mockReturnValue(child);
    const manager = new TerminalManager(events);
    const { id } = manager.create({ cwd: process.cwd() });
    child.exit(0);
    expect(events.exit).toHaveBeenCalledWith(id, 0, undefined);
    manager.write(id, "ignored");
    manager.markReady(id);
    expect(child.write).not.toHaveBeenCalled();
    expect(manager.has(id)).toBe(false);
  });

  it("kills the shell when a terminal tab closes", () => {
    const child = fakeTerminal();
    spawn.mockReturnValue(child);
    const manager = new TerminalManager(events);
    const { id } = manager.create({ cwd: process.cwd() });
    manager.close(id);
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(manager.has(id)).toBe(false);
    child.exit(0);
    expect(events.exit).not.toHaveBeenCalled();
  });

  it("disposes every live terminal", () => {
    const first = fakeTerminal();
    const second = fakeTerminal();
    spawn.mockReturnValueOnce(first).mockReturnValueOnce(second);
    const manager = new TerminalManager(events);
    manager.create({ cwd: process.cwd() });
    manager.create({ cwd: process.cwd() });
    manager.dispose();
    expect(first.kill).toHaveBeenCalledTimes(1);
    expect(second.kill).toHaveBeenCalledTimes(1);
  });
});
