import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AppUpdater, UpdateInfo } from "electron-updater";
import type { AppUpdaterEvents } from "electron-updater/out/AppUpdater";
import { dayKeyOf } from "@/shared/local-day";
import type { UpdateState } from "@/shared/updates";

export type UpdateEngine = Pick<
  AppUpdater,
  | "autoDownload"
  | "autoInstallOnAppQuit"
  | "allowPrerelease"
  | "allowDowngrade"
  | "checkForUpdates"
  | "downloadUpdate"
  | "quitAndInstall"
> & {
  on<K extends keyof AppUpdaterEvents>(event: K, listener: AppUpdaterEvents[K]): unknown;
};

interface UpdateOptions {
  updater: UpdateEngine;
  currentVersion: string;
  packaged: boolean;
  directory: string;
  onChange: (state: UpdateState) => void;
  onDownloaded: () => void;
  install: () => Promise<void>;
  now?: () => number;
}

function notes(info: UpdateInfo): string {
  return typeof info.releaseNotes === "string"
    ? info.releaseNotes
    : (info.releaseNotes ?? []).map((item) => item.note ?? "").join("\n\n");
}

/** One updater for the application; renderer windows only observe it. */
export class UpdateService {
  private state: UpdateState;
  private operation?: Promise<UpdateState>;
  private startup?: Promise<void>;
  private downloadedFile?: string;
  private readonly now: () => number;
  private readonly historyPath: string;
  private installPending = false;
  private providerReady = false;

  constructor(private readonly options: UpdateOptions) {
    this.now = options.now ?? Date.now;
    this.historyPath = path.join(options.directory, "update-check.json");
    this.state = {
      status: options.packaged ? "idle" : "disabled",
      currentVersion: options.currentVersion,
    };
    const updater = options.updater;
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.allowPrerelease = false;
    updater.allowDowngrade = false;
    updater.on("update-available", (info) => {
      this.providerReady = true;
      this.set({
        status: "available",
        version: info.version,
        releaseNotes: notes(info),
        releaseDate: info.releaseDate,
      });
    });
    updater.on("update-not-available", (info) => {
      this.providerReady = false;
      this.set({
        status: "up-to-date",
        version: undefined,
        releaseNotes: notes(info),
        releaseDate: info.releaseDate,
      });
    });
    updater.on("download-progress", (progress) =>
      this.set({
        status: "downloading",
        progress: Math.min(100, Math.max(0, progress.percent)),
        transferred: progress.transferred,
        total: progress.total,
        bytesPerSecond: progress.bytesPerSecond,
      }),
    );
    updater.on("update-downloaded", (info) => {
      this.downloadedFile = info.downloadedFile;
      this.set({ status: "downloaded", version: info.version, progress: 100 });
      options.onDownloaded();
    });
    updater.on("error", (error) => {
      if (this.downloadedFile) this.installFailed(error);
      else this.fail(error);
    });
  }

  snapshot(): UpdateState {
    return { ...this.state };
  }

  private set(patch: Partial<UpdateState>): void {
    this.state = { ...this.state, error: undefined, ...patch };
    this.options.onChange(this.snapshot());
  }

  private fail(error: unknown): UpdateState {
    this.set({ status: "error", error: error instanceof Error ? error.message : String(error) });
    return this.snapshot();
  }

  private installFailed(error: unknown): void {
    this.set({
      status: "downloaded",
      error: error instanceof Error ? error.message : String(error),
    });
  }

  private async saveHistory(): Promise<void> {
    const { checkedAt, currentVersion, version, releaseNotes, releaseDate, status, error } =
      this.state;
    await mkdir(this.options.directory, { recursive: true });
    const temporary = `${this.historyPath}.tmp`;
    await writeFile(
      temporary,
      JSON.stringify({
        checkedAt,
        currentVersion,
        version,
        releaseNotes,
        releaseDate,
        status,
        error,
      }),
      { encoding: "utf8", mode: 0o600 },
    );
    await rename(temporary, this.historyPath);
  }

  /** Persist the local day before contacting GitHub, including failed attempts. */
  checkOnStartup(): Promise<void> {
    this.startup ??= this.dailyCheck();
    return this.startup;
  }

  private async dailyCheck(): Promise<void> {
    if (!this.options.packaged) return;
    try {
      const history: unknown = JSON.parse(await readFile(this.historyPath, "utf8"));
      if (typeof history === "object" && history !== null) {
        const { checkedAt, currentVersion, version, releaseNotes, releaseDate, status, error } =
          history as Record<string, unknown>;
        if (typeof checkedAt === "number" && Number.isFinite(checkedAt)) {
          this.set({ checkedAt });
          if (
            currentVersion === this.state.currentVersion &&
            dayKeyOf(checkedAt) === dayKeyOf(this.now())
          ) {
            const releaseDetails = {
              releaseNotes: typeof releaseNotes === "string" ? releaseNotes : undefined,
              releaseDate: typeof releaseDate === "string" ? releaseDate : undefined,
            };
            if (typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version)) {
              this.set({
                status: "available",
                version,
                ...releaseDetails,
              });
            } else if (status === "up-to-date")
              this.set({ status: "up-to-date", ...releaseDetails });
            else if (status === "error" && typeof error === "string")
              this.set({ status: "error", error, ...releaseDetails });
            return;
          }
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn(error);
    }
    await this.check();
  }

  check(): Promise<UpdateState> {
    if (!this.options.packaged) return Promise.resolve(this.snapshot());
    if (this.operation) return this.operation;
    if (["downloaded", "installing"].includes(this.state.status))
      return Promise.resolve(this.snapshot());
    this.operation = this.runCheck().finally(() => {
      this.operation = undefined;
    });
    return this.operation;
  }

  private async runCheck(): Promise<UpdateState> {
    const checkedAt = this.now();
    this.providerReady = false;
    this.set({ status: "checking", checkedAt, progress: undefined });
    try {
      await this.saveHistory();
      const result = await this.options.updater.checkForUpdates();
      if (!result) throw new Error("无法读取更新信息。 / Update information is unavailable.");
      await this.saveHistory();
      return this.snapshot();
    } catch (error) {
      const failed = this.fail(error);
      await this.saveHistory().catch(console.warn);
      return failed;
    }
  }

  download(): Promise<UpdateState> {
    if (this.operation) return this.operation;
    if (!this.options.packaged || this.state.status === "downloaded")
      return Promise.resolve(this.snapshot());
    if (!this.state.version || !["available", "error"].includes(this.state.status))
      return Promise.resolve(this.snapshot());
    this.operation = (async () => {
      try {
        // Restored notifications do not contain provider URLs. Resolve a fresh,
        // trusted manifest before downloading (the updater also verifies hashes).
        if (!this.providerReady) {
          await this.runCheck();
          if (this.state.status !== "available") return this.snapshot();
        }
        this.set({ status: "downloading", progress: 0 });
        await this.options.updater.downloadUpdate();
        return this.snapshot();
      } catch (error) {
        return this.fail(error);
      } finally {
        this.operation = undefined;
      }
    })();
    return this.operation;
  }

  async install(): Promise<void> {
    if (this.installPending || !this.downloadedFile) return;
    if (!["downloaded", "error"].includes(this.state.status)) return;
    this.installPending = true;
    this.set({ status: "installing" });
    try {
      await this.options.install();
      if (this.state.status === "installing") this.set({ status: "downloaded" });
    } catch (error) {
      this.installFailed(error);
    } finally {
      this.installPending = false;
    }
  }
}
