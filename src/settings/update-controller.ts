import { openUrl, signal } from "nsh";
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
      const available = options.development ? null : await dependencies.check({ locale: "zh-CN" });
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
        if (!result.opened) throw new Error("无法打开浏览器，请手动访问 GitHub。");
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
      error.set("仍有运行中的任务或待处理交互，请完成后再重启。");
      return;
    }
    status.set("installing");
    error.set("");
    try {
      await options.beforeRestart?.();
      if (disposed) return;
      if (options.hasActiveWork?.()) throw new Error("仍有运行中的任务或待处理交互，请完成后再重启。");
      await dependencies.restart();
    } catch (reason) {
      if (disposed) return;
      error.set(errorMessage(reason));
      status.set("readyOnQuit");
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

function updateCheckErrorMessage(reason: unknown): string {
  const message = errorMessage(reason);
  if (!isNetworkError(reason)) return message;
  return `${message}。无法连接 GitHub Release 更新服务：更新清单 latest.json 和签名文件由 GitHub Release 提供，下载可能会重定向到 Release CDN；GitHub 页面可访问并不代表这条下载链路可达。请确认 VPN 的 TUN/全局模式覆盖 Oint 流量，或在启动 Oint 前设置 HTTPS_PROXY/ALL_PROXY（也可设置 HTTP_PROXY）后重试。`;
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
