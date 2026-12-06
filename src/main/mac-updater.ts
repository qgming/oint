import { MacUpdater } from "electron-updater";
import type {
  DownloadExecutorResult,
  DownloadUpdateOptions,
} from "electron-updater/out/AppUpdater";
import { ElectronHttpExecutor } from "electron-updater/out/electronHttpExecutor.js";

/** Public builds are unsigned: verify and cache the ZIP, then let Finder install it. */
export class MacArchiveUpdater extends MacUpdater {
  private readonly archiveExecutor = new ElectronHttpExecutor((authInfo, callback) =>
    this.emit("login", authInfo, callback),
  );

  protected override async doDownloadUpdate(
    options: DownloadUpdateOptions,
  ): Promise<DownloadExecutorResult> {
    const provider = options.updateInfoAndProvider.provider;
    const files = MacArchiveUpdater.filterFilesForArch(
      provider.resolveFiles(options.updateInfoAndProvider.info),
      process.arch === "arm64",
    );
    const archive = files.find((file) => file.url.pathname.endsWith(".zip"));
    if (!archive)
      throw new Error("此版本缺少 macOS 更新包。 / The macOS update archive is missing.");
    return this.executeDownload({
      fileExtension: "zip",
      fileInfo: archive,
      downloadUpdateOptions: options,
      task: async (destination, downloadOptions) => {
        downloadOptions.onProgress = (progress) => this.emit("download-progress", progress);
        await this.archiveExecutor.download(archive.url, destination, downloadOptions);
      },
      done: async (event) => this.dispatchUpdateDownloaded(event),
    });
  }
}
