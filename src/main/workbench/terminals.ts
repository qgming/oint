import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { type IPty, spawn } from "node-pty";
import type { TerminalCreateInput, TerminalInfo } from "@/shared/workbench";

const maxBufferedOutput = 1024 * 1024;

export interface TerminalEvents {
  data(id: string, data: string): void;
  exit(id: string, exitCode: number, signal?: number): void;
}

interface TerminalSession {
  pty: IPty;
  cwd: string;
  /** Output held until the renderer attaches, so the shell prompt is not lost. */
  pending: string[];
  pendingLength: number;
  ready: boolean;
  disposed: boolean;
}

function clampInteger(value: unknown, minimum: number, maximum: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.round(Math.min(maximum, Math.max(minimum, value)));
}

function resolveWorkingDirectory(value: unknown): string {
  if (typeof value !== "string" || !value) return homedir();
  try {
    const resolved = path.resolve(value);
    return statSync(resolved).isDirectory() ? resolved : homedir();
  } catch {
    return homedir();
  }
}

function shellCommand(): { file: string; args: string[] } {
  if (process.platform === "win32") {
    const root = process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows";
    const powershell = path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    if (existsSync(powershell)) return { file: powershell, args: ["-NoLogo"] };
    return { file: process.env.ComSpec ?? "cmd.exe", args: [] };
  }
  return { file: process.env.SHELL || "/bin/bash", args: [] };
}

function terminalEnvironment(): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env))
    if (value !== undefined) environment[key] = value;
  environment.TERM = "xterm-256color";
  environment.COLORTERM = "truecolor";
  return environment;
}

/** Owns the native pseudo-terminals backing the sidebar terminal tabs. */
export class TerminalManager {
  private readonly sessions = new Map<string, TerminalSession>();

  constructor(private readonly events: TerminalEvents) {}

  create(input: TerminalCreateInput = {}): TerminalInfo {
    const { file, args } = shellCommand();
    const cwd = resolveWorkingDirectory(input.cwd);
    const id = randomUUID();
    const child = spawn(file, args, {
      name: "xterm-256color",
      cols: clampInteger(input.cols, 2, 500, 80),
      rows: clampInteger(input.rows, 1, 300, 24),
      cwd,
      env: terminalEnvironment(),
    });
    const session: TerminalSession = {
      pty: child,
      cwd,
      pending: [],
      pendingLength: 0,
      ready: false,
      disposed: false,
    };
    this.sessions.set(id, session);
    child.onData((data) => {
      if (session.disposed) return;
      if (session.ready) this.events.data(id, data);
      else if (session.pendingLength < maxBufferedOutput) {
        session.pending.push(data);
        session.pendingLength += data.length;
      }
    });
    child.onExit(({ exitCode, signal }) => {
      if (session.disposed) return;
      session.disposed = true;
      if (this.sessions.get(id) === session) this.sessions.delete(id);
      this.events.exit(id, exitCode, signal);
    });
    return { id, pid: child.pid, cwd };
  }

  /** Flushes output accumulated before the renderer mounted its terminal view. */
  markReady(id: string): void {
    const session = this.sessions.get(id);
    if (!session || session.ready) return;
    session.ready = true;
    for (const data of session.pending) this.events.data(id, data);
    session.pending = [];
    session.pendingLength = 0;
  }

  write(id: string, data: string): void {
    const session = this.sessions.get(id);
    if (!session || session.disposed) return;
    session.pty.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    const session = this.sessions.get(id);
    if (!session || session.disposed) return;
    try {
      session.pty.resize(clampInteger(cols, 2, 500, 80), clampInteger(rows, 1, 300, 24));
    } catch {
      // The shell may already be exiting; a failed resize is harmless.
    }
  }

  close(id: string): void {
    const session = this.sessions.get(id);
    if (!session) return;
    this.sessions.delete(id);
    session.disposed = true;
    try {
      session.pty.kill();
    } catch {
      // Already exited.
    }
  }

  has(id: string): boolean {
    return this.sessions.has(id);
  }

  dispose(): void {
    for (const id of [...this.sessions.keys()]) this.close(id);
  }
}
