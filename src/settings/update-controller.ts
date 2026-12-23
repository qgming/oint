import { openUrl, signal } from "nsh";
import { currentLanguage, t } from "../i18n";
import { checkForUpdate, downloadUpdate, installAndRestart, installOnQuit, type AppUpdate, type UpdateProgress } from "nsh/updater";

export type UpdateStatus = "idle" | "checking" | "current" | "available" | "downloading" | "installing" | "readyOnQuit" | "error";

export interface UpdateDependencies {
  check: typeof checkForUpdate;
  download: typeof downloadUpdate;
  stage: typeof installOnQuit;
  restart: typeof installAndRestart;
  open: typeof openUrl;
}

export interface UpdateControllerOptions {
  hasActiveWork?: () => boolean;
  beforeRestart?: () => Promise<void>;
  development?: boolean;
  autoCheck?: boolean;
  dependencies?: Partial<UpdateDependencies>;
}

export function createUpdateController(options: UpdateControllerOptions = {}) {
  const dependencies: UpdateDependencies = { check: checkForUpdate, download: downloadUpdate, stage: installOnQuit, restart: installAndRestart, open: openUrl, ...options.dependencies };
  const status = signal<UpdateStatus>("idle");
  const update = signal<AppUpdate | null>(null);
  const error = signal("");
  const progress = signal<UpdateProgress | null>(null);
  let disposed = false;
  let started = false;
  let startupCheck: number | undefined;
  let downloadController: AbortController | undefined;
  let operation = 0;
  const busy = () => status() === "checking" || status() === "downloading" || status() === "installing";
  const canRestart = () => !disposed && status() === "readyOnQuit" && !options.hasActiveWork?.();

  const check = async () => {
    if (disposed || busy() || status() === "readyOnQuit") return;
    const request = ++operation;
    status.set("checking");
    error.set("");
    update.set(null);
    progress.set(null);
    try {
      const available = options.development ? null : await dependencies.check({ locale: currentLanguage() === "zh" ? "zh-CN" : "en" });
      if (disposed || request !== operation) return;
      update.set(available);
      status.set(available ? "available" : "current");
    } catch (reason) {
      if (disposed || request !== operation) return;
      error.set(updateCheckErrorMessage(reason));
      status.set("error");
    }
  };

  const start = () => {
    if (disposed || started) return;
    started = true;
    startupCheck = setTimeout(() => { startupCheck = undefined; void check(); }, 0);
  };

  const download = async () => {
    const available = update();
    if (disposed || !available || busy() || status() === "readyOnQuit") return;
    const request = ++operation;
    error.set("");
    if (!available.canInstall) {
      try {
        const result = await dependencies.open(available.url);
        if (!result.opened) throw new Error(t("settings.update.browserFailed"));
      } catch (reason) {
        if (!disposed && request === operation) error.set(errorMessage(reason));
      }
      return;
    }
    status.set("downloading");
    progress.set(null);
    const controller = new AbortController();
    downloadController = controller;
    try {
      await dependencies.download((value) => { if (!disposed && request === operation) progress.set(value); }, { signal: controller.signal });
      if (disposed || request !== operation) return;
      status.set("installing");
      await dependencies.stage();
      if (!disposed && request === operation) status.set("readyOnQuit");
    } catch (reason) {
      if (disposed || request !== operation) return;
      if (controller.signal.aborted) {
        progress.set(null);
        status.set("available");
      } else if (isUpdateNotDownloadedError(reason)) {
        progress.set(null);
        error.set(t("settings.update.notDownloaded"));
        status.set(update() ? "available" : "idle");
      } else {
        error.set(errorMessage(reason));
        status.set("error");
      }
    } finally {
      if (downloadController === controller) downloadController = undefined;
    }
  };

  const cancel = () => {
    if (disposed || status() !== "downloading") return;
    operation += 1;
    downloadController?.abort();
    downloadController = undefined;
    progress.set(null);
    error.set("");
    status.set("available");
  };

  const restart = async () => {
    if (disposed || status() !== "readyOnQuit") return;
    if (options.hasActiveWork?.()) {
      error.set(t("settings.update.restartBusy"));
      return;
    }
    status.set("installing");
    error.set("");
    try {
      await options.beforeRestart?.();
      if (disposed) return;
      if (options.hasActiveWork?.()) throw new Error(t("settings.update.restartBusy"));
      await dependencies.restart();
    } catch (reason) {
      if (disposed) return;
      if (isUpdateNotDownloadedError(reason)) {
        progress.set(null);
        error.set(t("settings.update.notDownloaded"));
        status.set(update() ? "available" : "idle");
      } else {
        error.set(errorMessage(reason));
        status.set("readyOnQuit");
      }
    }
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    operation += 1;
    clearTimeout(startupCheck);
    downloadController?.abort();
  };

  if (options.autoCheck) start();
  return { status, update, error, progress, busy, canRestart, start, check, download, cancel, restart, dispose };
}

export type UpdateController = ReturnType<typeof createUpdateController>;

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

function isUpdateNotDownloadedError(reason: unknown): boolean {
  const seen = new Set<unknown>();
  const inspect = (value: unknown, depth: number): boolean => {
    if (value == null || depth > 4 || seen.has(value)) return false;
    if (typeof value === "string") return value.includes("ERR_NSH_UPDATE_NOT_DOWNLOADED");
    if (typeof value !== "object") return false;
    seen.add(value);
    const candidate = value as Record<string, unknown>;
    if (candidate.code === "ERR_NSH_UPDATE_NOT_DOWNLOADED") return true;
    if (typeof candidate.message === "string" && candidate.message.includes("ERR_NSH_UPDATE_NOT_DOWNLOADED")) return true;
    return inspect(candidate.cause, depth + 1);
  };
  return inspect(reason, 0);
}

function updateCheckErrorMessage(reason: unknown): string {
  const message = errorMessage(reason);
  if (!isNetworkError(reason)) return message;
  return t("settings.update.network", { message });
}

function isNetworkError(reason: unknown): boolean {
  const values: string[] = [];
  const seen = new Set<unknown>();
  const collect = (value: unknown, depth: number) => {
    if (value == null || depth > 4 || seen.has(value)) return;
    if (typeof value === "string") {
      values.push(value);
      return;
    }
    if (typeof value !== "object") {
      values.push(String(value));
      return;
    }
    seen.add(value);
    const candidate = value as Record<string, unknown>;
    for (const key of ["name", "code", "message"]) {
      if (candidate[key] != null) values.push(String(candidate[key]));
    }
    collect(candidate.cause, depth + 1);
  };
  collect(reason, 0);
  return /(?:tim(?:e|ed)[ -]?out|timeout|deadline|超时|stalled|host not found|econnreset|econnrefused|enotfound|eai_again|network(?: unreachable| error| failure| stack)?|connection (?:reset|refused|failed|timed out)|forcibly closed|connect proxy failed|invalid proxy|无法连接|不可达|dns|name resolution|failed to fetch|HTTP 5\d\d)/i.test(values.join(" "));
}
