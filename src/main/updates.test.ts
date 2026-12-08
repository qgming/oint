import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AppUpdater, UpdateInfo } from "electron-updater";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type UpdateEngine, UpdateService } from "./updates";

const release: UpdateInfo = {
  version: "0.2.0",
  files: [],
  path: "update.exe",
  sha512: "hash",
  releaseDate: "2026-12-07T00:00:00Z",
  releaseNotes: "A new version",
};

class FakeUpdater extends EventEmitter implements UpdateEngine {
  autoDownload = true;
  autoInstallOnAppQuit = true;
  allowPrerelease = true;
  allowDowngrade = true;
  checkForUpdates = vi.fn<AppUpdater["checkForUpdates"]>(async () => {
    this.emit("update-available", release);
    return { updateInfo: release, versionInfo: release, isUpdateAvailable: true };
  });
  downloadUpdate = vi.fn(async () => {
    this.emit("download-progress", {
      percent: 45,
      transferred: 45,
      total: 100,
      bytesPerSecond: 10,
    });
    this.emit("update-downloaded", { ...release, downloadedFile: "verified-update.exe" });
    return ["verified-update.exe"];
  });
  quitAndInstall = vi.fn();
}

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function fixture(
  directory?: string,
  overrides: { packaged?: boolean; currentVersion?: string } = {},
) {
  const target = directory ?? (await mkdtemp(path.join(os.tmpdir(), "oint-updates-")));
  if (!directory) directories.push(target);
  const updater = new FakeUpdater();
  let time = new Date(2026, 11, 6, 9).getTime();
  const options = {
    updater,
    directory: target,
    packaged: true,
    currentVersion: "0.1.0",
    now: () => time,
    onChange: vi.fn(),
    onDownloaded: vi.fn(),
    install: vi.fn(async () => {}),
    ...overrides,
  };
  return {
    service: new UpdateService(options),
    updater,
    options,
    directory: target,
    setTime: (next: number) => {
      time = next;
    },
  };
}

describe("application updates", () => {
  it("checks once per local day across restarts and keeps the update notification", async () => {
    const first = await fixture();
    await Promise.all([first.service.checkOnStartup(), first.service.checkOnStartup()]);
    expect(first.updater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(first.updater.downloadUpdate).not.toHaveBeenCalled();
    const second = await fixture(first.directory);
    await second.service.checkOnStartup();
    expect(second.updater.checkForUpdates).not.toHaveBeenCalled();
    expect(second.service.snapshot()).toMatchObject({ status: "available", version: "0.2.0" });
    const tomorrow = await fixture(first.directory);
    tomorrow.setTime(new Date(2026, 11, 7, 0, 1).getTime());
    await tomorrow.service.checkOnStartup();
    expect(tomorrow.updater.checkForUpdates).toHaveBeenCalledTimes(1);
  });

  it("deduplicates concurrent checks, allows manual checks and checks after installing a new version", async () => {
    const test = await fixture();
    await Promise.all([test.service.check(), test.service.check(), test.service.check()]);
    expect(test.updater.checkForUpdates).toHaveBeenCalledTimes(1);
    await test.service.check();
    expect(test.updater.checkForUpdates).toHaveBeenCalledTimes(2);
    const upgraded = await fixture(test.directory, { currentVersion: "0.2.0" });
    upgraded.updater.checkForUpdates.mockImplementationOnce(async () => {
      upgraded.updater.emit("update-not-available", release);
      return { updateInfo: release, versionInfo: release, isUpdateAvailable: false };
    });
    await upgraded.service.checkOnStartup();
    expect(upgraded.service.snapshot()).toMatchObject({ status: "up-to-date", version: undefined });
  });

  it("records failed automatic attempts, keeps manual retry available and recovers from a broken cache", async () => {
    const test = await fixture();
    test.updater.checkForUpdates.mockRejectedValueOnce(new Error("offline"));
    await test.service.checkOnStartup();
    expect(test.service.snapshot()).toMatchObject({ status: "error", error: "offline" });
    const restarted = await fixture(test.directory);
    await restarted.service.checkOnStartup();
    expect(restarted.updater.checkForUpdates).not.toHaveBeenCalled();
    expect(restarted.service.snapshot()).toMatchObject({ status: "error", error: "offline" });
    await restarted.service.check();
    expect(restarted.service.snapshot().status).toBe("available");
    await writeFile(path.join(test.directory, "update-check.json"), "invalid json");
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const repaired = await fixture(test.directory);
      await repaired.service.checkOnStartup();
      expect(repaired.updater.checkForUpdates).toHaveBeenCalledTimes(1);
      expect(
        JSON.parse(await readFile(path.join(test.directory, "update-check.json"), "utf8")),
      ).toMatchObject({ version: "0.2.0" });
    } finally {
      warning.mockRestore();
    }
  });

  it("retains the latest release notes when up to date and restores them across restarts", async () => {
    const test = await fixture(undefined, { currentVersion: release.version });
    test.updater.checkForUpdates.mockImplementationOnce(async () => {
      test.updater.emit("update-not-available", release);
      return { updateInfo: release, versionInfo: release, isUpdateAvailable: false };
    });
    await test.service.check();
    expect(test.service.snapshot()).toMatchObject({
      status: "up-to-date",
      version: undefined,
      releaseNotes: release.releaseNotes,
      releaseDate: release.releaseDate,
    });
    const restarted = await fixture(test.directory, { currentVersion: release.version });
    await restarted.service.checkOnStartup();
    expect(restarted.updater.checkForUpdates).not.toHaveBeenCalled();
    expect(restarted.service.snapshot()).toEqual(test.service.snapshot());
    await restarted.service.download();
    expect(restarted.updater.downloadUpdate).not.toHaveBeenCalled();
  });

  it("downloads only after a click, revalidates a restored manifest and prompts before installation", async () => {
    const first = await fixture();
    await first.service.checkOnStartup();
    const test = await fixture(first.directory);
    await test.service.checkOnStartup();
    expect(test.updater.downloadUpdate).not.toHaveBeenCalled();
    await Promise.all([test.service.download(), test.service.download()]);
    expect(test.updater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(test.updater.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(test.options.onChange).toHaveBeenCalledWith(
      expect.objectContaining({ status: "downloading", progress: 45 }),
    );
    expect(test.service.snapshot().status).toBe("downloaded");
    expect(test.options.onDownloaded).toHaveBeenCalledTimes(1);
    expect(test.options.install).not.toHaveBeenCalled();
    expect(test.updater.autoDownload).toBe(false);
    expect(test.updater.autoInstallOnAppQuit).toBe(false);
    expect(test.updater.allowPrerelease).toBe(false);
    expect(test.updater.allowDowngrade).toBe(false);
    await Promise.all([test.service.install(), test.service.install()]);
    expect(test.options.install).toHaveBeenCalledOnce();
  });

  it("does not download a retracted update restored from the notification cache", async () => {
    const first = await fixture();
    await first.service.check();
    const test = await fixture(first.directory);
    await test.service.checkOnStartup();
    test.updater.checkForUpdates.mockImplementationOnce(async () => {
      test.updater.emit("update-not-available", release);
      return { updateInfo: release, versionInfo: release, isUpdateAvailable: false };
    });
    await test.service.download();
    expect(test.updater.downloadUpdate).not.toHaveBeenCalled();
    expect(test.service.snapshot().version).toBeUndefined();
  });

  it("keeps failed downloads and failed or cancelled installs retriable", async () => {
    const test = await fixture();
    await test.service.check();
    test.updater.downloadUpdate.mockRejectedValueOnce(new Error("network failed"));
    await test.service.download();
    expect(test.service.snapshot()).toMatchObject({ status: "error", version: "0.2.0" });
    await test.service.download();
    test.options.install.mockRejectedValueOnce(new Error("installer failed"));
    await test.service.install();
    expect(test.service.snapshot()).toMatchObject({
      status: "downloaded",
      error: "installer failed",
    });
    await test.service.install();
    expect(test.options.install).toHaveBeenCalledTimes(2);
    expect(test.service.snapshot()).toMatchObject({ status: "downloaded", error: undefined });
    test.updater.emit("error", new Error("delayed installer failure"));
    expect(test.service.snapshot()).toMatchObject({
      status: "downloaded",
      error: "delayed installer failure",
    });
    await test.service.install();
    expect(test.options.install).toHaveBeenCalledTimes(3);
  });

  it("disables network checks in development", async () => {
    const test = await fixture(undefined, { packaged: false });
    await test.service.checkOnStartup();
    await test.service.check();
    await test.service.download();
    await test.service.install();
    expect(test.service.snapshot().status).toBe("disabled");
    expect(test.updater.checkForUpdates).not.toHaveBeenCalled();
    expect(test.updater.downloadUpdate).not.toHaveBeenCalled();
    expect(test.options.install).not.toHaveBeenCalled();
  });
});
