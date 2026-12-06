import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, Menu, nativeImage, Tray } from "electron";
import { WORKBENCH_IPC } from "@/shared/workbench";
import { createBackend } from "./workbench/adapters";
import { detectBackends } from "./workbench/discovery";
import { createWorkbenchHost, type WorkbenchHost } from "./workbench/host";
import { registerWorkbenchIpc } from "./workbench/ipc";
import { readNativeSessionTitles } from "./workbench/native-titles";

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let host: WorkbenchHost | null = null;
let quitting = false;
let quitPending = false;
const devUrl = process.env.VITE_DEV_SERVER_URL;
const distDir = path.join(import.meta.dirname, "../dist");
const iconPath = path.join(import.meta.dirname, devUrl ? "../public/oint.png" : "../dist/oint.png");

function showWindow(): void {
  if (!app.isReady()) return;
  if (!mainWindow) createWindow();
  if (mainWindow?.isMinimized()) mainWindow.restore();
  mainWindow?.show();
  mainWindow?.focus();
}

function selfUrl(target: string): boolean {
  try {
    const url = new URL(target);
    if (devUrl) return url.origin === new URL(devUrl).origin;
    if (url.protocol !== "file:") return false;
    const relative = path.relative(distDir, fileURLToPath(url));
    return !relative.startsWith("..") && !path.isAbsolute(relative);
  } catch {
    return false;
  }
}

function createWindow(): void {
  const win = new BrowserWindow({
    title: "Oint",
    width: 1320,
    height: 860,
    minWidth: 860,
    minHeight: 600,
    frame: false,
    show: false,
    backgroundColor: "#fbfbfd",
    icon: iconPath,
    webPreferences: {
      preload: path.join(import.meta.dirname, "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow = win;
  const connect = devUrl
    ? ` ${new URL(devUrl).origin} ${new URL(devUrl).origin.replace(/^http/, "ws")}`
    : "";
  const csp = `default-src 'self'; script-src 'self'${devUrl ? " 'unsafe-inline'" : ""}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'${connect}; object-src 'none'; frame-src 'none'; base-uri 'self'; form-action 'none'`;
  win.webContents.session.webRequest.onHeadersReceived((details, callback) =>
    callback({ responseHeaders: { ...details.responseHeaders, "Content-Security-Policy": [csp] } }),
  );
  // The renderer only needs clipboard writes; deny every other permission.
  const allowClipboardWrite = (permission: string) => permission === "clipboard-sanitized-write";
  win.webContents.session.setPermissionCheckHandler((_contents, permission) =>
    allowClipboardWrite(permission),
  );
  win.webContents.session.setPermissionRequestHandler((_contents, permission, callback) =>
    callback(allowClipboardWrite(permission)),
  );
  const blockNavigation = (event: Electron.Event, url: string) => {
    if (!selfUrl(url)) event.preventDefault();
  };
  win.webContents.on("will-navigate", blockNavigation);
  win.webContents.on("will-redirect", blockNavigation);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url))
      void import("electron").then(({ shell }) => shell.openExternal(url)).catch(console.error);
    return { action: "deny" };
  });
  win.on("close", (event) => {
    if (quitting) return;
    event.preventDefault();
    if (tray) win.hide();
    else void requestQuit();
  });
  win.on("closed", () => {
    mainWindow = null;
  });
  win.once("ready-to-show", () => win.show());
  if (devUrl) void win.loadURL(devUrl);
  else void win.loadFile(path.join(distDir, "index.html"));
}

async function requestQuit(): Promise<void> {
  if (quitPending || quitting) return;
  quitPending = true;
  try {
    if (host?.hasActiveRuns()) {
      const result = await dialog.showMessageBox({
        type: "question",
        title: "退出 Oint",
        message: "还有任务正在执行",
        detail: "退出将停止当前任务及子任务。已修改的文件会保留。",
        buttons: ["继续运行", "停止任务并退出"],
        defaultId: 0,
        cancelId: 0,
      });
      if (result.response !== 1) return;
    }
    await host?.dispose();
    quitting = true;
    tray?.destroy();
    tray = null;
    app.quit();
  } catch (error) {
    showWindow();
    dialog.showErrorBox(
      "未能确认所有任务已停止",
      `${error instanceof Error ? error.message : String(error)}\n\n工作台已进入退出阶段，不再接收新任务。可以查看记录并再次选择退出以重试清理。`,
    );
  } finally {
    quitPending = false;
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showWindow);
  app.on("activate", showWindow);
  app.on("before-quit", (event) => {
    if (!quitting) {
      event.preventDefault();
      void requestQuit();
    }
  });
  app.on("window-all-closed", () => {
    if (!tray && !quitting) void requestQuit();
  });
  void app
    .whenReady()
    .then(async () => {
      const configured = process.env.OINT_HOME;
      if (configured && !path.isAbsolute(configured)) throw new Error("OINT_HOME 必须是绝对路径。");
      const dataDir = path.join(configured || path.join(homedir(), ".oint"), "cli-workbench");
      host = await createWorkbenchHost({
        dataDir,
        factory: createBackend,
        onChange: (snapshot) => {
          if (mainWindow && !mainWindow.isDestroyed())
            mainWindow.webContents.send(WORKBENCH_IPC.snapshot, snapshot);
        },
      });
      registerWorkbenchIpc(host, () => mainWindow, requestQuit);
      createWindow();
      try {
        tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: 20, height: 20 }));
        tray.setToolTip("Oint · CLI 工作台");
        tray.setContextMenu(
          Menu.buildFromTemplate([
            { label: "打开 Oint", click: showWindow },
            { type: "separator" },
            {
              label: "退出 Oint",
              click: () => {
                void requestQuit();
              },
            },
          ]),
        );
        tray.on("click", showWindow);
        tray.on("double-click", showWindow);
      } catch (error) {
        console.error("托盘不可用，关闭窗口时将退出：", error);
      }
      host.setBackends(await detectBackends(host.snapshot().settings));
      await host.refreshSessionTitles(readNativeSessionTitles);
    })
    .catch((error: unknown) => {
      dialog.showErrorBox("Oint 启动失败", error instanceof Error ? error.message : String(error));
      quitting = true;
      app.exit(1);
    });
}
