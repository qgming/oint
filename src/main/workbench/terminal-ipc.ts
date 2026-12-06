import { type BrowserWindow, ipcMain } from "electron";
import { TERMINAL_IPC } from "@/shared/workbench";
import type { TerminalManager } from "./terminals";

function trusted(
  event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent,
  win: BrowserWindow | null,
) {
  return (
    !!win &&
    !win.isDestroyed() &&
    event.sender === win.webContents &&
    event.senderFrame === win.webContents.mainFrame
  );
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length <= 200 ? value : null;
}

export function registerTerminalIpc(
  terminals: TerminalManager,
  window: () => BrowserWindow | null,
): void {
  ipcMain.handle(TERMINAL_IPC.create, (event, input: unknown) => {
    const win = window();
    if (!trusted(event, win)) throw new Error("无效的应用窗口。");
    if (
      input !== undefined &&
      (typeof input !== "object" || input === null || Array.isArray(input))
    )
      throw new Error("无效的终端参数。");
    const options = (input ?? {}) as Record<string, unknown>;
    const cwd =
      typeof options.cwd === "string" && options.cwd.length <= 4096 ? options.cwd : undefined;
    return terminals.create({
      ...(cwd ? { cwd } : {}),
      ...(typeof options.cols === "number" ? { cols: options.cols } : {}),
      ...(typeof options.rows === "number" ? { rows: options.rows } : {}),
    });
  });

  ipcMain.handle(TERMINAL_IPC.close, (event, id: unknown) => {
    const win = window();
    if (!trusted(event, win)) throw new Error("无效的应用窗口。");
    const target = text(id);
    if (target) terminals.close(target);
  });

  ipcMain.on(TERMINAL_IPC.write, (event, id: unknown, data: unknown) => {
    if (!trusted(event, window())) return;
    const target = text(id);
    if (!target || typeof data !== "string" || data.length > 1024 * 1024) return;
    terminals.write(target, data);
  });

  ipcMain.on(TERMINAL_IPC.resize, (event, id: unknown, cols: unknown, rows: unknown) => {
    if (!trusted(event, window())) return;
    const target = text(id);
    if (!target || typeof cols !== "number" || typeof rows !== "number") return;
    terminals.resize(target, cols, rows);
  });

  ipcMain.on(TERMINAL_IPC.ready, (event, id: unknown) => {
    if (!trusted(event, window())) return;
    const target = text(id);
    if (target) terminals.markReady(target);
  });
}
