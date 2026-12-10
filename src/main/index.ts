import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, nativeTheme } from "electron";
import electronUpdater from "electron-updater";
import { selectedThemeStyle, THEME_PALETTES } from "@/shared/theme-palette";
import { UPDATE_IPC } from "@/shared/updates";
import { TERMINAL_IPC, type TerminalEvent, WORKBENCH_IPC } from "@/shared/workbench";
import { startWorkbenchBackground } from "./startup";
import { UpdateService } from "./updates";
import { createBackend } from "./workbench/adapters";
import { timeout } from "./workbench/adapters/process";
import { BackendDiscovery } from "./workbench/backend-discovery";
import {
  BackendMetadataCache,
  configureBackendMetadataCache,
} from "./workbench/backend-metadata-cache";
import {
  captureBackendCommandRecovery,
  disposeBackendCommands,
  subscribeBackendCommands,
  syncBackendCommandSources,
} from "./workbench/commands";
import { createWorkbenchHost, type WorkbenchHost } from "./workbench/host";
import { registerWorkbenchIpc } from "./workbench/ipc";
import { backendOptionsUpdates, metadataRoutingState } from "./workbench/metadata-publishing";
import {
  configureMetadataScheduler,
  sharedMetadataScheduler,
} from "./workbench/metadata-scheduler";
import { readNativeSessionTitles } from "./workbench/native-titles";
import {
  captureBackendOptionRecovery,
  disposeBackendOptions,
  subscribeBackendOptions,
  syncBackendOptionSources,
} from "./workbench/options";
import { workbenchPerformance } from "./workbench/performance";
import { registerTerminalIpc } from "./workbench/terminal-ipc";
import { TerminalManager } from "./workbench/terminals";

let mainWindow: BrowserWindow | null = null;
let host: WorkbenchHost | null = null;
let updates: UpdateService | null = null;
let terminals: TerminalManager | null = null;
let discovery: BackendDiscovery | null = null;
let metadataCache: BackendMetadataCache | undefined;
let metadataDrain: Promise<void> | undefined;
let dataDirectory: string | undefined;
let metadataRoutes = "";
let stopBackground: (() => void) | undefined;
let backgroundStarted = false;
let backgroundReady = false;
let quitting = false;
let quitPending = false;
let installationPending = false;
let shutdownRequested = false;
let unsubscribeCommands: (() => void) | undefined;
let unsubscribeOptions: (() => void) | undefined;
const startupStarted = workbenchPerformance.enabled ? performance.now() : 0;
const devUrl = process.env.VITE_DEV_SERVER_URL;
const distDir = path.join(import.meta.dirname, "../dist");
const iconPath = path.join(import.meta.dirname, devUrl ? "../public/oint.png" : "../dist/oint.png");

function showWindow(): void {
  if (!app.isReady() || !host || shutdownRequested || quitting) return;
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

function startBackground(): void {
  if (
    !backgroundReady ||
    backgroundStarted ||
    shutdownRequested ||
    quitPending ||
    quitting ||
    !host ||
    !discovery ||
    !updates
  )
    return;
  backgroundStarted = true;
  const currentHost = host;
  const currentDiscovery = discovery;
  const currentUpdates = updates;
  stopBackground = startWorkbenchBackground({
    detect: () => currentDiscovery.detect(),
    refreshTitles: () => currentHost.refreshSessionTitles(readNativeSessionTitles),
    checkUpdates: () => currentUpdates.checkOnStartup(),
    onError: (task, error) => console.warn(`Oint 后台初始化失败 (${task})：`, error),
  });
}

/** Cancel readers before draining their shared queue; no retired task may start another CLI. */
function drainMetadata(): Promise<void> {
  if (metadataDrain) return metadataDrain;
  const draining = Promise.allSettled([
    disposeBackendCommands(),
    Promise.resolve(disposeBackendOptions()),
    sharedMetadataScheduler().close(),
  ]).then(async (results) => {
    await metadataCache
      ?.flush()
      .catch((error: unknown) => console.warn("CLI 缓存保存失败：", error));
    const failed = results.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
  });
  metadataDrain = draining;
  void draining
    .finally(() => {
      if (metadataDrain === draining) metadataDrain = undefined;
    })
    .catch(() => undefined);
  return draining;
}

function restoreMetadata(
  recoverCommands?: ReturnType<typeof captureBackendCommandRecovery>,
  recoverOptions?: ReturnType<typeof captureBackendOptionRecovery>,
): void {
  configureMetadataScheduler();
  metadataRoutes = "";
  if (host) {
    const state = host.metadataState();
    syncBackendCommandSources(state);
    syncBackendOptionSources(state);
    recoverCommands?.(state);
    recoverOptions?.(state);
  }
}

function createWindow(): void {
  if (shutdownRequested || quitting || (mainWindow && !mainWindow.isDestroyed())) return;
  backgroundReady = false;
  const settings = host?.settings();
  const mode =
    settings?.theme === "system" || !settings
      ? nativeTheme.shouldUseDarkColors
        ? "dark"
        : "light"
      : settings.theme;
  const style = selectedThemeStyle(settings ?? {}, mode);
  const win = new BrowserWindow({
    title: "Oint",
    width: 1320,
    height: 860,
    minWidth: 860,
    minHeight: 600,
    frame: false,
    show: false,
    backgroundColor: THEME_PALETTES[style][mode].bg,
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
    void requestQuit();
  });
  win.on("closed", () => {
    terminals?.dispose();
    mainWindow = null;
  });
  win.once("ready-to-show", () => {
    if (shutdownRequested || quitting || win.isDestroyed()) return;
    win.show();
    if (workbenchPerformance.enabled)
      workbenchPerformance.record("startup.window.ready", performance.now() - startupStarted);
    backgroundReady = true;
    startBackground();
  });
  if (devUrl) void win.loadURL(devUrl);
  else void win.loadFile(path.join(distDir, "index.html"));
}

async function requestQuit(): Promise<void> {
  if (quitPending || quitting) return;
  quitPending = true;
  shutdownRequested = true;
  try {
    stopBackground?.();
    discovery?.dispose();
    terminals?.dispose();
    await timeout(
      Promise.allSettled([
        host?.dispose() ?? Promise.resolve(),
        drainMetadata().then(() => metadataCache?.close()),
      ]).then(async (results) => {
        if (dataDirectory) await workbenchPerformance.flush(dataDirectory).catch(console.warn);
        const failed = results.find((result) => result.status === "rejected");
        if (failed?.status === "rejected") throw failed.reason;
      }),
      15_000,
      "退出清理等待超时。",
    );
  } catch (error) {
    // Every native job also watches Electron's process handle. Quitting closes
    // those jobs even if a CLI interrupt or persistence operation is stuck.
    console.error("退出清理未完成，将由进程所有权机制关闭剩余服务：", error);
  } finally {
    quitting = true;
    quitPending = false;
    app.quit();
  }
}

async function promptUpdateInstall(): Promise<void> {
  if (shutdownRequested || quitPending || quitting) return;
  const state = updates?.snapshot();
  if (state?.status !== "downloaded") return;
  showWindow();
  if (!mainWindow) return;
  const chinese = host?.settings().language !== "en-US";
  const result = await dialog.showMessageBox(mainWindow, {
    type: "info",
    title: chinese ? "更新已下载" : "Update downloaded",
    message: chinese ? `Oint ${state.version} 已准备就绪` : `Oint ${state.version} is ready`,
    detail: chinese
      ? "安装将停止正在执行的任务，并重新启动 Oint。也可以稍后从侧栏安装。"
      : "Installation will stop running tasks and restart Oint. You can also install later from the sidebar.",
    buttons: chinese ? ["稍后", "安装并重启"] : ["Later", "Install and restart"],
    defaultId: 1,
    cancelId: 0,
  });
  if (result.response === 1) await updates?.install();
}

async function installUpdate(): Promise<void> {
  if (shutdownRequested || quitPending || quitting || installationPending) return;
  installationPending = true;
  let installing = false;
  let resume: (() => void) | undefined;
  let resumeDiscovery: (() => void) | undefined;
  let recoverCommands: ReturnType<typeof captureBackendCommandRecovery> | undefined;
  let recoverOptions: ReturnType<typeof captureBackendOptionRecovery> | undefined;
  let metadataStopped = false;
  try {
    if (host?.hasActiveRuns()) {
      const chinese = host.settings().language !== "en-US";
      showWindow();
      if (!mainWindow) return;
      const result = await dialog.showMessageBox(mainWindow, {
        type: "question",
        title: chinese ? "安装更新" : "Install update",
        message: chinese
          ? "安装需要停止正在执行的任务、会话进程及后台服务"
          : "Installation needs to stop running tasks, session processes and background services",
        buttons: chinese
          ? ["继续运行", "停止任务并安装"]
          : ["Keep running", "Stop tasks and install"],
        defaultId: 0,
        cancelId: 0,
      });
      if (result.response !== 1) return;
    }
    if (shutdownRequested || quitPending || quitting) return;
    quitPending = true;
    installing = true;
    recoverCommands = captureBackendCommandRecovery();
    recoverOptions = captureBackendOptionRecovery();
    stopBackground?.();
    stopBackground = undefined;
    backgroundStarted = false;
    resumeDiscovery = discovery?.suspend();
    metadataStopped = true;
    const preparing = host?.prepareForUpdate().then((restore) => {
      resume = restore;
    });
    const prepared = await Promise.allSettled([preparing, drainMetadata()]);
    const failed = prepared.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
    if (dataDirectory) await workbenchPerformance.flush(dataDirectory).catch(console.warn);
    terminals?.dispose();
    // The updater already drained the host; avoid entering the quit handler again.
    quitting = true;
    electronUpdater.autoUpdater.quitAndInstall(false, true);
    const error = updates?.snapshot().error;
    if (error) throw new Error(error);
  } catch (error) {
    if (!shutdownRequested) {
      quitting = false;
      // Restored catalogs must publish their idle state after the readers have drained.
      if (installing) quitPending = false;
      resume?.();
      resumeDiscovery?.();
      if (metadataStopped) restoreMetadata(recoverCommands, recoverOptions);
      showWindow();
    }
    throw error;
  } finally {
    installationPending = false;
    if (installing && !shutdownRequested) quitPending = false;
    startBackground();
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
    if (!quitting) void requestQuit();
  });
  app.on("will-quit", () => {
    stopBackground?.();
    discovery?.dispose();
    terminals?.dispose();
    unsubscribeCommands?.();
    unsubscribeOptions?.();
  });
  void app
    .whenReady()
    .then(async () => {
      if (shutdownRequested || quitting) return;
      const configured = process.env.OINT_HOME;
      if (configured && !path.isAbsolute(configured)) throw new Error("OINT_HOME 必须是绝对路径。");
      const dataDir = path.join(configured || path.join(homedir(), ".oint"), "cli-workbench");
      dataDirectory = dataDir;
      metadataCache = await workbenchPerformance.measure("startup.metadata_cache.open", () =>
        BackendMetadataCache.open(dataDir).catch((error: unknown) => {
          console.warn("CLI 缓存读取失败，将在后台重新获取：", error);
          return undefined;
        }),
      );
      if (shutdownRequested || quitting) {
        await metadataCache?.close();
        return;
      }
      configureBackendMetadataCache(metadataCache);
      host = await createWorkbenchHost({
        dataDir,
        factory: createBackend,
        metadataCache,
        onChange: (snapshot) => {
          if (!quitPending && !shutdownRequested && !quitting) {
            const state = metadataRoutingState(snapshot);
            const routes = JSON.stringify(state);
            if (metadataRoutes !== routes) {
              metadataRoutes = routes;
              syncBackendCommandSources(state);
              syncBackendOptionSources(state);
            }
          }
          if (mainWindow && !mainWindow.isDestroyed()) {
            workbenchPerformance.count("ipc.snapshot.broadcasts");
            workbenchPerformance.measureSync("ipc.snapshot.send", () =>
              mainWindow?.webContents.send(WORKBENCH_IPC.snapshot, snapshot),
            );
          }
        },
      });
      if (shutdownRequested || quitting) {
        await host.dispose();
        await metadataCache?.close();
        return;
      }
      discovery = new BackendDiscovery(host, undefined, { cache: metadataCache });
      const currentDiscovery = discovery;
      host.setBackendVerifier((id, signal) => currentDiscovery.verify(id, signal));
      updates = new UpdateService({
        updater: electronUpdater.autoUpdater,
        currentVersion: app.getVersion(),
        packaged: app.isPackaged,
        directory: dataDir,
        onChange: (state) => {
          if (mainWindow && !mainWindow.isDestroyed())
            mainWindow.webContents.send(UPDATE_IPC.state, state);
        },
        onDownloaded: () => {
          void promptUpdateInstall().catch(console.error);
        },
        install: installUpdate,
      });
      registerWorkbenchIpc(host, () => mainWindow, requestQuit, updates, discovery);
      unsubscribeCommands = subscribeBackendCommands((update) => {
        if (shutdownRequested || quitPending || quitting) return;
        host?.updateCommandCatalog(update);
        if (mainWindow && !mainWindow.isDestroyed())
          mainWindow.webContents.send(WORKBENCH_IPC.commands, update);
      });
      unsubscribeOptions = subscribeBackendOptions((update) => {
        if (!host || shutdownRequested || quitPending || quitting) return;
        const win = mainWindow;
        if (!win || win.isDestroyed()) return;
        for (const message of backendOptionsUpdates(host.metadataState(), update))
          win.webContents.send(WORKBENCH_IPC.options, message);
      });
      terminals = new TerminalManager({
        data: (id, data) => {
          const win = mainWindow;
          if (win && !win.isDestroyed())
            win.webContents.send(TERMINAL_IPC.data, {
              type: "data",
              id,
              data,
            } satisfies TerminalEvent);
        },
        exit: (id, code, signal) => {
          const win = mainWindow;
          if (win && !win.isDestroyed())
            win.webContents.send(TERMINAL_IPC.exit, {
              type: "exit",
              id,
              code,
              ...(signal === undefined ? {} : { signal }),
            } satisfies TerminalEvent);
        },
      });
      registerTerminalIpc(terminals, () => mainWindow);
      createWindow();
    })
    .catch((error: unknown) => {
      if (shutdownRequested || quitting) return;
      dialog.showErrorBox("Oint 启动失败", error instanceof Error ? error.message : String(error));
      quitting = true;
      app.exit(1);
    });
}
