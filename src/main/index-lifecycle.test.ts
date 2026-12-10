import path from "node:path";
import type { BrowserWindowConstructorOptions } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { THEME_PALETTES } from "@/shared/theme-palette";
import type { UpdateState } from "@/shared/updates";
import {
  type AgentCommandCatalogUpdate,
  type BackendInfo,
  backendCommandCatalogIdentity,
  WORKBENCH_IPC,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import type { UpdateService } from "./updates";
import type { BackendMetadataState, BackendVerifier, WorkbenchHostOptions } from "./workbench/host";
import type { OptionsCatalogUpdate } from "./workbench/options";
import { defaultWorkbenchSettings } from "./workbench/store";

type UpdateOptions = ConstructorParameters<typeof UpdateService>[0];
type RegisterWorkbenchIpc = typeof import("./workbench/ipc").registerWorkbenchIpc;
type SubscribeCommands = typeof import("./workbench/commands").subscribeBackendCommands;
type SubscribeOptions = typeof import("./workbench/options").subscribeBackendOptions;

const mocks = await vi.hoisted(async () => {
  const { EventEmitter } = await import("node:events");

  function deferred<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    void promise.catch(() => undefined);
    return { promise, resolve, reject };
  }

  const ready = { gate: deferred<void>(), isReady: false };
  const app = Object.assign(new EventEmitter(), {
    requestSingleInstanceLock: vi.fn(() => true),
    whenReady: vi.fn(() => ready.gate.promise),
    isReady: vi.fn(() => ready.isReady),
    isPackaged: true,
    getVersion: vi.fn(() => "0.3.5"),
    quit: vi.fn(),
    exit: vi.fn(),
  });
  const windows: FakeWindow[] = [];
  class FakeWindow extends EventEmitter {
    readonly webContents = Object.assign(new EventEmitter(), {
      send: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      session: {
        webRequest: { onHeadersReceived: vi.fn() },
        setPermissionCheckHandler: vi.fn(),
        setPermissionRequestHandler: vi.fn(),
      },
    });
    readonly show = vi.fn();
    readonly focus = vi.fn();
    readonly restore = vi.fn();
    readonly isMinimized = vi.fn(() => false);
    readonly isDestroyed = vi.fn(() => false);
    readonly loadURL = vi.fn(async () => {});
    readonly loadFile = vi.fn(async () => {});

    constructor(readonly options: BrowserWindowConstructorOptions) {
      super();
      windows.push(this);
    }
  }
  const dialog = {
    showMessageBox: vi.fn<(...args: unknown[]) => Promise<{ response: number }>>(),
    showErrorBox: vi.fn(),
  };
  const cache = {
    flush: vi.fn<() => Promise<void>>(),
    close: vi.fn<() => Promise<void>>(),
  };
  const openCache = vi.fn<() => Promise<typeof cache>>();
  const configureCache = vi.fn();
  const resumeHost = vi.fn();
  const host = {
    settings: vi.fn<() => WorkbenchSnapshot["settings"]>(),
    metadataState: vi.fn<() => BackendMetadataState>(),
    setBackendVerifier: vi.fn<(verify: BackendVerifier) => void>(),
    refreshSessionTitles: vi.fn<(...args: unknown[]) => Promise<void>>(),
    updateCommandCatalog: vi.fn(),
    hasActiveRuns: vi.fn(() => false),
    prepareForUpdate: vi.fn<() => Promise<() => void>>(),
    dispose: vi.fn<() => Promise<void>>(),
  };
  const createHost = vi.fn<(options: WorkbenchHostOptions) => Promise<typeof host>>();
  const resumeDiscovery = vi.fn();
  const discovery = {
    detect: vi.fn<() => Promise<BackendInfo[]>>(),
    verify: vi.fn<BackendVerifier>(),
    suspend: vi.fn<() => () => void>(),
    dispose: vi.fn(),
  };
  const constructDiscovery = vi.fn();
  class FakeDiscovery {
    readonly detect = discovery.detect;
    readonly verify = discovery.verify;
    readonly suspend = discovery.suspend;
    readonly dispose = discovery.dispose;

    constructor(...args: unknown[]) {
      constructDiscovery(...args);
    }
  }
  const constructUpdates = vi.fn<(options: UpdateOptions) => void>();
  const updates = {
    snapshot: vi.fn<() => UpdateState>(),
    checkOnStartup: vi.fn<() => Promise<void>>(),
  };
  class FakeUpdates {
    readonly snapshot = updates.snapshot;
    readonly checkOnStartup = updates.checkOnStartup;

    constructor(private readonly options: UpdateOptions) {
      constructUpdates(options);
    }

    install() {
      return this.options.install();
    }
  }
  const quitAndInstall = vi.fn();
  const terminalDispose = vi.fn();
  class FakeTerminals {
    readonly dispose = terminalDispose;
  }
  const commands = {
    capture: vi.fn<() => (state: BackendMetadataState) => void>(),
    recover: vi.fn<(state: BackendMetadataState) => void>(),
    dispose: vi.fn<() => Promise<void>>(),
    sync: vi.fn<(state: BackendMetadataState) => void>(),
    subscribe: vi.fn<SubscribeCommands>(),
    unsubscribe: vi.fn(),
  };
  const options = {
    capture: vi.fn<() => (state: BackendMetadataState) => void>(),
    recover: vi.fn<(state: BackendMetadataState) => void>(),
    dispose: vi.fn<() => Promise<void>>(),
    sync: vi.fn<(state: BackendMetadataState) => void>(),
    subscribe: vi.fn<SubscribeOptions>(),
    unsubscribe: vi.fn(),
  };
  const scheduler = { close: vi.fn<() => Promise<void>>() };
  const configureScheduler = vi.fn();
  const sharedScheduler = vi.fn(() => scheduler);
  const diagnostics = {
    enabled: false,
    measure: vi.fn<(name: string, operation: () => Promise<unknown>) => Promise<unknown>>(),
    measureSync: vi.fn<(name: string, operation: () => unknown) => unknown>(),
    record: vi.fn(),
    count: vi.fn(),
    flush: vi.fn<(directory: string) => Promise<void>>(),
  };
  const registerIpc = vi.fn<RegisterWorkbenchIpc>();

  function reset() {
    vi.resetAllMocks();
    app.removeAllListeners();
    for (const win of windows) win.removeAllListeners();
    windows.length = 0;
    ready.gate = deferred<void>();
    ready.isReady = false;
    app.requestSingleInstanceLock.mockReturnValue(true);
    app.whenReady.mockImplementation(() => ready.gate.promise);
    app.isReady.mockImplementation(() => ready.isReady);
    app.getVersion.mockReturnValue("0.3.5");
    dialog.showMessageBox.mockResolvedValue({ response: 0 });
    cache.flush.mockResolvedValue();
    cache.close.mockResolvedValue();
    openCache.mockResolvedValue(cache);
    createHost.mockResolvedValue(host);
    host.hasActiveRuns.mockReturnValue(false);
    host.refreshSessionTitles.mockResolvedValue();
    host.prepareForUpdate.mockResolvedValue(resumeHost);
    host.dispose.mockResolvedValue();
    discovery.detect.mockResolvedValue([]);
    discovery.suspend.mockReturnValue(resumeDiscovery);
    updates.snapshot.mockReturnValue({
      status: "downloaded",
      currentVersion: "0.3.5",
      version: "0.3.6",
    });
    updates.checkOnStartup.mockResolvedValue();
    commands.dispose.mockResolvedValue();
    commands.capture.mockReturnValue(commands.recover);
    commands.subscribe.mockReturnValue(commands.unsubscribe);
    options.dispose.mockResolvedValue();
    options.capture.mockReturnValue(options.recover);
    options.subscribe.mockReturnValue(options.unsubscribe);
    scheduler.close.mockResolvedValue();
    sharedScheduler.mockReturnValue(scheduler);
    diagnostics.measure.mockImplementation((_name, operation) => operation());
    diagnostics.measureSync.mockImplementation((_name, operation) => operation());
    diagnostics.flush.mockResolvedValue();
  }

  return {
    app,
    ready,
    windows,
    FakeWindow,
    dialog,
    cache,
    openCache,
    configureCache,
    host,
    createHost,
    resumeHost,
    discovery,
    constructDiscovery,
    FakeDiscovery,
    resumeDiscovery,
    updates,
    constructUpdates,
    FakeUpdates,
    quitAndInstall,
    FakeTerminals,
    terminalDispose,
    commands,
    options,
    scheduler,
    configureScheduler,
    sharedScheduler,
    diagnostics,
    registerIpc,
    deferred,
    reset,
  };
});

vi.mock("electron", () => ({
  app: mocks.app,
  BrowserWindow: mocks.FakeWindow,
  dialog: mocks.dialog,
  nativeTheme: { shouldUseDarkColors: true },
}));
vi.mock("electron-updater", () => ({
  default: { autoUpdater: { quitAndInstall: mocks.quitAndInstall } },
}));
vi.mock("./updates", () => ({ UpdateService: mocks.FakeUpdates }));
vi.mock("./workbench/adapters", () => ({ createBackend: vi.fn() }));
vi.mock("./workbench/adapters/process", () => ({
  timeout: (operation: Promise<unknown>) => operation,
}));
vi.mock("./workbench/backend-discovery", () => ({ BackendDiscovery: mocks.FakeDiscovery }));
vi.mock("./workbench/backend-metadata-cache", () => ({
  BackendMetadataCache: { open: mocks.openCache },
  configureBackendMetadataCache: mocks.configureCache,
}));
vi.mock("./workbench/host", () => ({ createWorkbenchHost: mocks.createHost }));
vi.mock("./workbench/ipc", () => ({ registerWorkbenchIpc: mocks.registerIpc }));
vi.mock("./workbench/commands", () => ({
  captureBackendCommandRecovery: mocks.commands.capture,
  disposeBackendCommands: mocks.commands.dispose,
  subscribeBackendCommands: mocks.commands.subscribe,
  syncBackendCommandSources: mocks.commands.sync,
}));
vi.mock("./workbench/options", () => ({
  captureBackendOptionRecovery: mocks.options.capture,
  disposeBackendOptions: mocks.options.dispose,
  subscribeBackendOptions: mocks.options.subscribe,
  syncBackendOptionSources: mocks.options.sync,
}));
vi.mock("./workbench/metadata-scheduler", () => ({
  configureMetadataScheduler: mocks.configureScheduler,
  sharedMetadataScheduler: mocks.sharedScheduler,
}));
vi.mock("./workbench/native-titles", () => ({ readNativeSessionTitles: vi.fn() }));
vi.mock("./workbench/performance", () => ({ workbenchPerformance: mocks.diagnostics }));
vi.mock("./workbench/terminal-ipc", () => ({ registerTerminalIpc: vi.fn() }));
vi.mock("./workbench/terminals", () => ({ TerminalManager: mocks.FakeTerminals }));

const home = path.resolve("oint-lifecycle-fixture");
const installation: BackendInfo = {
  id: "codex",
  label: "Codex",
  path: path.join(home, "codex.exe"),
  version: "0.300.0",
  available: true,
  catalogIdentity: "cached-installation",
  capabilities: { images: true, resume: true, delegation: true },
};

function routingState(): BackendMetadataState {
  const settings = defaultWorkbenchSettings();
  settings.theme = "dark";
  return {
    settings,
    backends: [installation],
    projects: [{ id: "project", path: home }],
    sessions: [{ id: "session", projectId: "project", backend: "codex", cwd: home }],
  };
}

function snapshot(
  messages: () => WorkbenchSnapshot["sessions"][number]["messages"] = () => [],
): WorkbenchSnapshot {
  const state = routingState();
  return {
    revision: 1,
    settings: state.settings,
    backends: state.backends,
    projects: [{ id: "project", path: home, name: "Project", createdAt: 1 }],
    sessions: [
      {
        id: "session",
        projectId: "project",
        backend: "codex",
        cwd: home,
        title: "Conversation title",
        titleSource: "manual",
        model: "private-model",
        permissionMode: "auto-edit",
        status: "idle",
        createdAt: 1,
        updatedAt: 1,
        get messages() {
          return messages();
        },
      },
    ],
    tasks: [],
    teams: [],
    approvals: [],
  };
}

async function settle() {
  await vi.advanceTimersByTimeAsync(0);
}

async function launch() {
  await import("./index");
  mocks.ready.isReady = true;
  mocks.ready.gate.resolve();
  await settle();
}

function window() {
  expect(mocks.windows).toHaveLength(1);
  return mocks.windows[0]!;
}

function install() {
  const options = mocks.constructUpdates.mock.calls[0]?.[0];
  expect(options).toBeDefined();
  return options!.install();
}

function quit() {
  const callback = mocks.registerIpc.mock.calls[0]?.[2];
  expect(callback).toBeDefined();
  return callback!();
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubEnv("OINT_HOME", home);
  vi.stubEnv("VITE_DEV_SERVER_URL", "");
  mocks.reset();
  const state = routingState();
  mocks.host.settings.mockReturnValue(state.settings);
  mocks.host.metadataState.mockReturnValue(state);
  mocks.discovery.verify.mockResolvedValue(installation);
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("main entry startup and resource lifecycle", () => {
  it("closes a cache that finishes opening after quit without loading the host or creating a window", async () => {
    const opening = mocks.deferred<typeof mocks.cache>();
    mocks.openCache.mockReturnValueOnce(opening.promise);
    await launch();
    expect(mocks.openCache).toHaveBeenCalledOnce();
    expect(mocks.createHost).not.toHaveBeenCalled();

    const event = { preventDefault: vi.fn() };
    mocks.app.emit("before-quit", event);
    await settle();
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(mocks.app.quit).toHaveBeenCalledOnce();

    opening.resolve(mocks.cache);
    await settle();
    expect(mocks.cache.close).toHaveBeenCalledOnce();
    expect(mocks.configureCache).not.toHaveBeenCalled();
    expect(mocks.createHost).not.toHaveBeenCalled();
    expect(mocks.windows).toHaveLength(0);
    expect(mocks.dialog.showErrorBox).not.toHaveBeenCalled();
  });

  it("passes the restored cache to host and discovery and wires execution verification independently of startup discovery", async () => {
    await launch();
    const options = mocks.createHost.mock.calls[0]![0];
    expect(options.dataDir).toBe(path.join(home, "cli-workbench"));
    expect(options.metadataCache).toBe(mocks.cache);
    expect(mocks.configureCache).toHaveBeenCalledExactlyOnceWith(mocks.cache);
    expect(mocks.constructDiscovery).toHaveBeenCalledExactlyOnceWith(mocks.host, undefined, {
      cache: mocks.cache,
    });
    expect(mocks.discovery.detect).not.toHaveBeenCalled();

    const verify = mocks.host.setBackendVerifier.mock.calls[0]![0];
    const controller = new AbortController();
    await expect(verify("codex", controller.signal)).resolves.toBe(installation);
    expect(mocks.discovery.verify).toHaveBeenCalledExactlyOnceWith("codex", controller.signal);
  });

  it("waits for the window's first frame before launching optional work and starts only one timer group", async () => {
    await launch();
    const win = window();
    expect(win.options.backgroundColor).toBe(THEME_PALETTES.classic.dark.bg);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mocks.discovery.detect).not.toHaveBeenCalled();
    expect(mocks.host.refreshSessionTitles).not.toHaveBeenCalled();
    expect(mocks.updates.checkOnStartup).not.toHaveBeenCalled();

    win.emit("ready-to-show");
    expect(win.show).toHaveBeenCalledOnce();
    expect(mocks.discovery.detect).not.toHaveBeenCalled();
    await settle();
    expect(mocks.discovery.detect).toHaveBeenCalledOnce();
    mocks.app.emit("activate");
    win.emit("ready-to-show");
    await vi.advanceTimersByTimeAsync(3_000);
    expect(mocks.discovery.detect).toHaveBeenCalledOnce();
    expect(mocks.host.refreshSessionTitles).toHaveBeenCalledOnce();
    expect(mocks.updates.checkOnStartup).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("routes recovery and later metadata changes without reading message bodies or resyncing content-only changes", async () => {
    const messages = vi.fn(() => {
      throw new Error("Metadata source routing must not read conversation bodies.");
    });
    const current = snapshot(messages);
    mocks.createHost.mockImplementationOnce(async (options) => {
      options.onChange?.(current);
      return mocks.host;
    });
    await launch();
    expect(mocks.commands.sync).toHaveBeenCalledExactlyOnceWith(routingState());
    expect(mocks.options.sync).toHaveBeenCalledExactlyOnceWith(routingState());
    expect(messages).not.toHaveBeenCalled();

    current.revision++;
    current.sessions[0]!.title = "Another private conversation title";
    const publish = mocks.createHost.mock.calls[0]![0].onChange!;
    publish(current);
    expect(mocks.commands.sync).toHaveBeenCalledOnce();
    expect(mocks.options.sync).toHaveBeenCalledOnce();
    expect(window().webContents.send).toHaveBeenCalledWith(WORKBENCH_IPC.snapshot, current);

    current.sessions[0]!.cwd = path.join(home, "worktree");
    publish(current);
    expect(mocks.commands.sync).toHaveBeenCalledTimes(2);
    expect(mocks.options.sync).toHaveBeenCalledTimes(2);
    expect(mocks.commands.sync.mock.lastCall?.[0].sessions).toEqual([
      { id: "session", projectId: "project", backend: "codex", cwd: path.join(home, "worktree") },
    ]);
    expect(messages).not.toHaveBeenCalled();
  });

  it("keeps existing metadata readers and background work running when update confirmation is cancelled", async () => {
    const detection = mocks.deferred<BackendInfo[]>();
    mocks.discovery.detect.mockReturnValueOnce(detection.promise);
    await launch();
    window().emit("ready-to-show");
    await settle();
    mocks.host.hasActiveRuns.mockReturnValue(true);
    const confirmation = mocks.deferred<{ response: number }>();
    mocks.dialog.showMessageBox.mockReturnValueOnce(confirmation.promise);
    const installing = install();
    await settle();
    expect(mocks.dialog.showMessageBox).toHaveBeenCalledOnce();
    expect(mocks.discovery.suspend).not.toHaveBeenCalled();
    expect(mocks.commands.dispose).not.toHaveBeenCalled();
    expect(mocks.options.dispose).not.toHaveBeenCalled();
    expect(mocks.commands.capture).not.toHaveBeenCalled();
    expect(mocks.options.capture).not.toHaveBeenCalled();
    expect(mocks.scheduler.close).not.toHaveBeenCalled();
    expect(mocks.host.prepareForUpdate).not.toHaveBeenCalled();

    confirmation.resolve({ response: 0 });
    await installing;
    detection.resolve([]);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(mocks.discovery.detect).toHaveBeenCalledOnce();
    expect(mocks.host.refreshSessionTitles).toHaveBeenCalledOnce();
    expect(mocks.updates.checkOnStartup).toHaveBeenCalledOnce();
    expect(mocks.quitAndInstall).not.toHaveBeenCalled();
    expect(mocks.configureScheduler).not.toHaveBeenCalled();
  });

  it("publishes commands and models while update confirmation is pending and preserves those updates after cancellation", async () => {
    await launch();
    window().emit("ready-to-show");
    await settle();
    mocks.host.hasActiveRuns.mockReturnValue(true);
    const confirmation = mocks.deferred<{ response: number }>();
    mocks.dialog.showMessageBox.mockReturnValueOnce(confirmation.promise);
    const installing = install();
    await settle();
    // A second install click must share the pending confirmation, without pausing publications.
    await install();
    expect(mocks.dialog.showMessageBox).toHaveBeenCalledOnce();

    const commands: AgentCommandCatalogUpdate = {
      backend: "codex",
      identity: backendCommandCatalogIdentity(installation, home),
      catalog: {
        commands: [
          { name: "review", invocation: "/review", description: "Review code", kind: "command" },
        ],
      },
    };
    const options: OptionsCatalogUpdate = {
      backend: "codex",
      info: installation,
      cwd: home,
      options: {
        models: [{ id: "native-model", label: "Native model" }],
        defaultModel: "native-model",
        permissionModes: [],
        defaultPermission: "auto-edit",
      },
    };
    mocks.commands.subscribe.mock.calls[0]![0](commands);
    mocks.options.subscribe.mock.calls[0]![0](options);
    expect(mocks.host.updateCommandCatalog).toHaveBeenCalledExactlyOnceWith(commands);
    expect(window().webContents.send).toHaveBeenCalledWith(WORKBENCH_IPC.commands, commands);
    const models = window()
      .webContents.send.mock.calls.filter(([channel]) => channel === WORKBENCH_IPC.options)
      .map(([, update]) => update);
    expect(models.map((update) => update.projectOrSessionId)).toEqual(["project", "session"]);
    for (const update of models)
      expect(update).toMatchObject({
        backend: "codex",
        options: { models: options.options.models, defaultModel: "native-model" },
      });
    expect(mocks.commands.dispose).not.toHaveBeenCalled();
    expect(mocks.options.dispose).not.toHaveBeenCalled();

    confirmation.resolve({ response: 0 });
    await installing;
    expect(mocks.quitAndInstall).not.toHaveBeenCalled();
    expect(mocks.host.updateCommandCatalog).toHaveBeenCalledOnce();
    expect(mocks.configureScheduler).not.toHaveBeenCalled();
  });

  it.each([0, 1])(
    "honors a quit requested during update confirmation when its eventual response is %s",
    async (response) => {
      const detection = mocks.deferred<BackendInfo[]>();
      mocks.discovery.detect.mockReturnValueOnce(detection.promise);
      await launch();
      window().emit("ready-to-show");
      await settle();
      mocks.host.hasActiveRuns.mockReturnValue(true);
      const confirmation = mocks.deferred<{ response: number }>();
      mocks.dialog.showMessageBox.mockReturnValueOnce(confirmation.promise);
      const installing = install();
      await settle();
      expect(mocks.dialog.showMessageBox).toHaveBeenCalledOnce();

      const saving = mocks.deferred<void>();
      mocks.host.dispose.mockReturnValueOnce(saving.promise);
      const exiting = quit();
      await settle();
      expect(mocks.host.dispose).toHaveBeenCalledOnce();
      expect(mocks.discovery.dispose).toHaveBeenCalledOnce();
      confirmation.resolve({ response });
      await installing;
      expect(mocks.host.prepareForUpdate).not.toHaveBeenCalled();
      expect(mocks.discovery.suspend).not.toHaveBeenCalled();
      expect(mocks.quitAndInstall).not.toHaveBeenCalled();
      expect(mocks.resumeHost).not.toHaveBeenCalled();
      expect(mocks.resumeDiscovery).not.toHaveBeenCalled();
      expect(mocks.configureScheduler).not.toHaveBeenCalled();
      expect(mocks.commands.sync).not.toHaveBeenCalled();
      expect(mocks.options.sync).not.toHaveBeenCalled();
      expect(mocks.commands.recover).not.toHaveBeenCalled();
      expect(mocks.options.recover).not.toHaveBeenCalled();

      // Completing the install prompt must not release the quit operation's own guard.
      await quit();
      expect(mocks.host.dispose).toHaveBeenCalledOnce();
      expect(mocks.commands.dispose).toHaveBeenCalledOnce();
      expect(mocks.options.dispose).toHaveBeenCalledOnce();
      expect(mocks.app.quit).not.toHaveBeenCalled();
      saving.resolve();
      await exiting;
      detection.resolve([]);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(mocks.app.quit).toHaveBeenCalledOnce();
      expect(mocks.discovery.detect).toHaveBeenCalledOnce();
      expect(mocks.host.refreshSessionTitles).not.toHaveBeenCalled();
      expect(mocks.updates.checkOnStartup).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("aborts readers before draining and waits for every reader, host preparation and cache write before installation", async () => {
    const detection = mocks.deferred<BackendInfo[]>();
    mocks.discovery.detect.mockReturnValueOnce(detection.promise);
    await launch();
    window().emit("ready-to-show");
    await settle();
    mocks.host.hasActiveRuns.mockReturnValue(true);
    mocks.dialog.showMessageBox.mockResolvedValueOnce({ response: 1 });
    const preparing = mocks.deferred<() => void>();
    const commands = mocks.deferred<void>();
    const options = mocks.deferred<void>();
    const queue = mocks.deferred<void>();
    const writing = mocks.deferred<void>();
    mocks.host.prepareForUpdate.mockReturnValueOnce(preparing.promise);
    mocks.commands.dispose.mockReturnValueOnce(commands.promise);
    mocks.options.dispose.mockReturnValueOnce(options.promise);
    mocks.scheduler.close.mockReturnValueOnce(queue.promise);
    mocks.cache.flush.mockReturnValueOnce(writing.promise);
    const installing = install();
    await settle();
    expect(mocks.discovery.suspend).toHaveBeenCalledOnce();
    expect(mocks.commands.capture).toHaveBeenCalledOnce();
    expect(mocks.options.capture).toHaveBeenCalledOnce();
    expect(mocks.commands.capture.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.commands.dispose.mock.invocationCallOrder[0]!,
    );
    expect(mocks.options.capture.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.options.dispose.mock.invocationCallOrder[0]!,
    );
    expect(mocks.commands.dispose.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.scheduler.close.mock.invocationCallOrder[0]!,
    );
    expect(mocks.options.dispose.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.scheduler.close.mock.invocationCallOrder[0]!,
    );
    expect(mocks.quitAndInstall).not.toHaveBeenCalled();

    preparing.resolve(mocks.resumeHost);
    queue.resolve();
    commands.resolve();
    await settle();
    expect(mocks.cache.flush).not.toHaveBeenCalled();
    options.resolve();
    await settle();
    expect(mocks.cache.flush).toHaveBeenCalledOnce();
    expect(mocks.quitAndInstall).not.toHaveBeenCalled();
    writing.resolve();
    await installing;
    expect(mocks.quitAndInstall).toHaveBeenCalledExactlyOnceWith(false, true);
    expect(mocks.app.quit).not.toHaveBeenCalled();
    expect(mocks.resumeHost).not.toHaveBeenCalled();
    expect(mocks.resumeDiscovery).not.toHaveBeenCalled();
    expect(mocks.configureScheduler).not.toHaveBeenCalled();
    expect(mocks.commands.recover).not.toHaveBeenCalled();
    expect(mocks.options.recover).not.toHaveBeenCalled();
    detection.resolve([]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mocks.host.refreshSessionTitles).not.toHaveBeenCalled();
    expect(mocks.updates.checkOnStartup).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["throw", "reported error"] as const)(
    "restores host, discovery and a fresh scheduler with one background timer group after an installer %s",
    async (failure) => {
      const detection = mocks.deferred<BackendInfo[]>();
      mocks.discovery.detect.mockReturnValueOnce(detection.promise);
      await launch();
      window().emit("ready-to-show");
      await settle();
      if (failure === "throw") {
        mocks.quitAndInstall.mockImplementationOnce(() => {
          throw new Error("Installer failed");
        });
      } else {
        mocks.updates.snapshot.mockReturnValue({
          status: "downloaded",
          currentVersion: "0.3.5",
          version: "0.3.6",
          error: "Installer failed",
        });
      }
      await expect(install()).rejects.toThrow("Installer failed");
      expect(mocks.resumeHost).toHaveBeenCalledOnce();
      expect(mocks.resumeDiscovery).toHaveBeenCalledOnce();
      expect(mocks.configureScheduler).toHaveBeenCalledOnce();
      expect(mocks.commands.sync).toHaveBeenCalledExactlyOnceWith(routingState());
      expect(mocks.options.sync).toHaveBeenCalledExactlyOnceWith(routingState());
      expect(mocks.commands.recover).toHaveBeenCalledExactlyOnceWith(routingState());
      expect(mocks.options.recover).toHaveBeenCalledExactlyOnceWith(routingState());
      expect(mocks.configureScheduler.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.commands.recover.mock.invocationCallOrder[0]!,
      );
      expect(mocks.configureScheduler.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.options.recover.mock.invocationCallOrder[0]!,
      );
      expect(mocks.cache.close).not.toHaveBeenCalled();
      expect(mocks.app.quit).not.toHaveBeenCalled();

      detection.resolve([]);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(mocks.discovery.detect).toHaveBeenCalledTimes(2);
      expect(mocks.host.refreshSessionTitles).toHaveBeenCalledOnce();
      expect(mocks.updates.checkOnStartup).toHaveBeenCalledOnce();
      mocks.app.emit("activate");
      window().emit("ready-to-show");
      await vi.advanceTimersByTimeAsync(3_000);
      expect(mocks.discovery.detect).toHaveBeenCalledTimes(2);
      expect(mocks.host.refreshSessionTitles).toHaveBeenCalledOnce();
      expect(mocks.updates.checkOnStartup).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("restores previously loaded catalogs against the latest lightweight state after update preparation fails", async () => {
    await launch();
    window().emit("ready-to-show");
    await settle();
    const preparing = mocks.deferred<() => void>();
    const draining = mocks.deferred<void>();
    mocks.host.prepareForUpdate.mockReturnValueOnce(preparing.promise);
    mocks.commands.dispose.mockReturnValueOnce(draining.promise);
    const installing = install();
    const failed = expect(installing).rejects.toThrow("Preparation failed");
    await settle();
    expect(mocks.commands.capture).toHaveBeenCalledOnce();
    expect(mocks.options.capture).toHaveBeenCalledOnce();
    preparing.reject(new Error("Preparation failed"));
    await settle();
    expect(mocks.commands.recover).not.toHaveBeenCalled();
    expect(mocks.options.recover).not.toHaveBeenCalled();

    const state = routingState();
    state.settings.backends.codex.enabled = false;
    state.projects = [];
    state.sessions = [];
    mocks.host.metadataState.mockReturnValue(state);
    draining.resolve();
    await failed;
    expect(mocks.commands.recover).toHaveBeenCalledExactlyOnceWith(state);
    expect(mocks.options.recover).toHaveBeenCalledExactlyOnceWith(state);
    expect(mocks.cache.flush.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.commands.recover.mock.invocationCallOrder[0]!,
    );
    expect(mocks.commands.sync).toHaveBeenCalledExactlyOnceWith(state);
    expect(mocks.options.sync).toHaveBeenCalledExactlyOnceWith(state);
    expect(mocks.quitAndInstall).not.toHaveBeenCalled();
    expect(mocks.resumeDiscovery).toHaveBeenCalledOnce();
    // Restoration uses metadataState, so it cannot trigger a full history snapshot.
    expect(mocks.host.metadataState).toHaveBeenCalledOnce();
  });

  it("blocks draining readers but publishes restored idle catalogs after installation fails", async () => {
    await launch();
    const draining = mocks.deferred<void>();
    mocks.commands.dispose.mockReturnValueOnce(draining.promise);
    mocks.quitAndInstall.mockImplementationOnce(() => {
      throw new Error("Installer failed");
    });
    const commands: AgentCommandCatalogUpdate = {
      backend: "codex",
      identity: backendCommandCatalogIdentity(installation, home),
      catalog: {
        commands: [
          { name: "review", invocation: "/review", description: "Review code", kind: "command" },
        ],
        metadata: { identity: "commands", updatedAt: 1, stale: false, refreshing: false },
      },
    };
    const options: OptionsCatalogUpdate = {
      backend: "codex",
      info: installation,
      cwd: home,
      options: {
        models: [{ id: "native-model", label: "Native model" }],
        defaultModel: "native-model",
        permissionModes: [],
        defaultPermission: "auto-edit",
        metadata: { identity: "options", updatedAt: 1, stale: false, refreshing: false },
      },
    };
    const publishCommands = mocks.commands.subscribe.mock.calls[0]![0];
    const publishOptions = mocks.options.subscribe.mock.calls[0]![0];
    mocks.commands.recover.mockImplementationOnce(() => publishCommands(commands));
    mocks.options.recover.mockImplementationOnce(() => publishOptions(options));
    const installing = install();
    const failure = expect(installing).rejects.toThrow("Installer failed");
    await settle();
    publishCommands(commands);
    publishOptions(options);
    expect(mocks.host.updateCommandCatalog).not.toHaveBeenCalled();
    expect(window().webContents.send).not.toHaveBeenCalled();

    draining.resolve();
    await failure;
    expect(mocks.host.updateCommandCatalog).toHaveBeenCalledExactlyOnceWith(commands);
    expect(window().webContents.send).toHaveBeenCalledWith(WORKBENCH_IPC.commands, commands);
    const restored = window()
      .webContents.send.mock.calls.filter(([channel]) => channel === WORKBENCH_IPC.options)
      .map(([, update]) => update);
    expect(restored.map((update) => update.projectOrSessionId)).toEqual(["project", "session"]);
    for (const update of restored)
      expect(update.options.metadata).toMatchObject({ refreshing: false });
  });

  it("deduplicates quit and waits for host saving, reader draining, cache close and performance flush", async () => {
    await launch();
    window().emit("ready-to-show");
    await settle();
    const saving = mocks.deferred<void>();
    const readers = mocks.deferred<void>();
    const queue = mocks.deferred<void>();
    const writing = mocks.deferred<void>();
    const closing = mocks.deferred<void>();
    const report = mocks.deferred<void>();
    mocks.host.dispose.mockReturnValueOnce(saving.promise);
    mocks.commands.dispose.mockReturnValueOnce(readers.promise);
    mocks.scheduler.close.mockReturnValueOnce(queue.promise);
    mocks.cache.flush.mockReturnValueOnce(writing.promise);
    mocks.cache.close.mockReturnValueOnce(closing.promise);
    mocks.diagnostics.flush.mockReturnValueOnce(report.promise);
    const cleanup = quit();
    await quit();
    expect(mocks.discovery.dispose).toHaveBeenCalledOnce();
    expect(mocks.terminalDispose).toHaveBeenCalledOnce();
    expect(mocks.host.dispose).toHaveBeenCalledOnce();
    expect(mocks.commands.dispose).toHaveBeenCalledOnce();
    expect(mocks.options.dispose).toHaveBeenCalledOnce();
    expect(mocks.scheduler.close).toHaveBeenCalledOnce();
    expect(mocks.commands.capture).not.toHaveBeenCalled();
    expect(mocks.options.capture).not.toHaveBeenCalled();
    expect(mocks.app.quit).not.toHaveBeenCalled();

    queue.resolve();
    await settle();
    expect(mocks.cache.flush).not.toHaveBeenCalled();
    readers.resolve();
    await settle();
    expect(mocks.cache.flush).toHaveBeenCalledOnce();
    expect(mocks.cache.close).not.toHaveBeenCalled();
    writing.resolve();
    await settle();
    expect(mocks.cache.close).toHaveBeenCalledOnce();
    expect(mocks.app.quit).not.toHaveBeenCalled();
    closing.resolve();
    await settle();
    expect(mocks.diagnostics.flush).not.toHaveBeenCalled();
    saving.resolve();
    await settle();
    expect(mocks.diagnostics.flush).toHaveBeenCalledExactlyOnceWith(
      path.join(home, "cli-workbench"),
    );
    expect(mocks.app.quit).not.toHaveBeenCalled();
    report.resolve();
    await cleanup;
    expect(mocks.app.quit).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mocks.host.refreshSessionTitles).not.toHaveBeenCalled();
    expect(mocks.updates.checkOnStartup).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
