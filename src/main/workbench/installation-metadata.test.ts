import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BackendInfo } from "@/shared/workbench";
import { BackendMetadataCache } from "./backend-metadata-cache";
import { backendInfo } from "./discovery";
import {
  cachedInstallations,
  confirmedInstallation,
  inspectInstallation,
  installationCacheKey,
} from "./installation-metadata";
import { defaultWorkbenchSettings } from "./store";

vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:child_process")>();
  return {
    ...original,
    execFile: vi.fn(() => {
      throw new Error("Installation metadata inspection must not launch a CLI process");
    }),
  };
});

const directories: string[] = [];
const caches: BackendMetadataCache[] = [];

async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-installation-metadata-"));
  directories.push(directory);
  const executable = path.join(directory, "codex.exe");
  await writeFile(executable, "synthetic executable");
  const settings = defaultWorkbenchSettings();
  settings.backends.codex.executable = executable;
  const cache = await BackendMetadataCache.open(directory);
  caches.push(cache);
  return { directory, executable, settings, cache };
}

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  for (const cache of caches.splice(0)) await cache.close();
  for (const directory of directories.splice(0)) {
    const resolved = path.resolve(directory);
    if (
      path.dirname(resolved) !== path.resolve(os.tmpdir()) ||
      !path.basename(resolved).startsWith("oint-installation-metadata-")
    )
      throw new Error("Unexpected installation metadata cleanup target");
    await rm(resolved, { recursive: true, force: true });
  }
});

describe("installation metadata restoration and inspection", () => {
  it("restores confirmed installations on another startup without a version process", async () => {
    const test = await fixture();
    const inspected = await inspectInstallation("codex", test.settings);
    const confirmed = confirmedInstallation(
      { ...inspected.info, available: true, version: "99.0.0" },
      inspected.fingerprint,
    );
    await test.cache.put(
      "installation",
      installationCacheKey("codex", test.settings),
      inspected.fingerprint,
      confirmed,
    );
    await test.cache.close();
    const reopened = await BackendMetadataCache.open(test.directory);
    caches.push(reopened);
    const restored = cachedInstallations(reopened, test.settings).find(
      (info) => info.id === "codex",
    );
    expect(restored).toMatchObject({
      available: true,
      detecting: false,
      path: test.executable,
      version: "99.0.0",
      catalogIdentity: confirmed.catalogIdentity,
    });
    expect(execFile).not.toHaveBeenCalled();
  });

  it("retains launch metadata across unrelated preferences and ignores it for a changed path or disabled CLI", async () => {
    const test = await fixture();
    const inspected = await inspectInstallation("codex", test.settings);
    const info: BackendInfo = { ...inspected.info, available: true, version: "99.0.0" };
    await test.cache.put(
      "installation",
      installationCacheKey("codex", test.settings),
      inspected.fingerprint,
      info,
    );
    test.settings.language = "en-US";
    test.settings.theme = "dark";
    test.settings.backends.codex.model = "another-native-model";
    test.settings.backends.codex.permissionMode = "full-access";
    expect(
      cachedInstallations(test.cache, test.settings).find((item) => item.id === "codex"),
    ).toMatchObject({ available: true, version: "99.0.0" });
    test.settings.backends.codex.executable = path.join(test.directory, "new-cli.exe");
    expect(
      cachedInstallations(test.cache, test.settings).find((item) => item.id === "codex"),
    ).toMatchObject({ available: false, detecting: true, path: null });
    test.settings.backends.codex.enabled = false;
    expect(
      cachedInstallations(test.cache, test.settings).find((item) => item.id === "codex"),
    ).toMatchObject({ available: false, detecting: false, path: null });
    expect(execFile).not.toHaveBeenCalled();
  });

  it("rechecks the application's current minimum CLI version before restoring old metadata", async () => {
    const test = await fixture();
    await test.cache.put(
      "installation",
      installationCacheKey("codex", test.settings),
      "previous-installation-fingerprint",
      { ...backendInfo("codex"), path: test.executable, available: true, version: "0.1.0" },
    );
    expect(
      cachedInstallations(test.cache, test.settings).find((info) => info.id === "codex"),
    ).toMatchObject({ available: false, detecting: true, version: null });
    expect(execFile).not.toHaveBeenCalled();
  });

  it("detects an executable replacement and refuses a deleted configured path without spawning", async () => {
    const test = await fixture();
    const first = await inspectInstallation("codex", test.settings);
    expect((await inspectInstallation("codex", test.settings)).fingerprint).toBe(first.fingerprint);
    await writeFile(test.executable, "replacement executable with a different size");
    expect((await inspectInstallation("codex", test.settings)).fingerprint).not.toBe(
      first.fingerprint,
    );
    await rm(test.executable);
    await expect(inspectInstallation("codex", test.settings)).rejects.toThrow("找不到指定的 CLI");
    expect(execFile).not.toHaveBeenCalled();
  });

  it("inspects a JavaScript entry's actual Node dependency and rejects its removal", async () => {
    const test = await fixture();
    const entry = path.join(test.directory, "cli.mjs");
    const node = path.join(test.directory, process.platform === "win32" ? "node.exe" : "node");
    await writeFile(entry, "export {};");
    await writeFile(node, "synthetic node");
    vi.stubEnv("PATH", test.directory);
    test.settings.backends.codex.executable = entry;
    const first = await inspectInstallation("codex", test.settings);
    await writeFile(node, "upgraded synthetic node executable");
    expect((await inspectInstallation("codex", test.settings)).fingerprint).not.toBe(
      first.fingerprint,
    );
    await rm(node);
    await expect(inspectInstallation("codex", test.settings)).rejects.toThrow("Node.js");
    expect(execFile).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform !== "win32")(
    "validates an npm shim's real entry and package metadata before trusting a cached CLI",
    async () => {
      const test = await fixture();
      const packageRoot = path.join(test.directory, "node_modules", "@fixture", "cli");
      const entry = path.join(packageRoot, "bin", "cli.js");
      await mkdir(path.dirname(entry), { recursive: true });
      await writeFile(entry, "export {};");
      await writeFile(path.join(packageRoot, "package.json"), '{"version":"1.0.0"}');
      await writeFile(path.join(test.directory, "node.exe"), "synthetic node");
      const shim = path.join(test.directory, "codex.cmd");
      await writeFile(
        shim,
        '@ECHO off\nSET "dp0=%~dp0"\n"%dp0%\\node.exe" "%dp0%\\node_modules\\@fixture\\cli\\bin\\cli.js" %*\n',
      );
      vi.stubEnv("PATH", test.directory);
      test.settings.backends.codex.executable = shim;
      const first = await inspectInstallation("codex", test.settings);
      expect(first.info.path).toBe(shim);
      await writeFile(path.join(packageRoot, "package.json"), '{"version":"100.0.0"}');
      expect((await inspectInstallation("codex", test.settings)).fingerprint).not.toBe(
        first.fingerprint,
      );
      await rm(entry);
      await expect(inspectInstallation("codex", test.settings)).rejects.toThrow("CLI 入口不存在");
      expect(execFile).not.toHaveBeenCalled();
    },
  );

  it("includes the chosen Magpie launcher and refuses a missing launcher", async () => {
    const test = await fixture();
    test.settings.backends.antigravity.executable = test.executable;
    const direct = await inspectInstallation("antigravity", test.settings);
    const launcher = path.join(test.directory, "magpie.exe");
    await writeFile(launcher, "synthetic magpie");
    test.settings.backends.antigravity.launchMode = "magpie";
    test.settings.backends.antigravity.magpieExecutable = launcher;
    const magpie = await inspectInstallation("antigravity", test.settings);
    expect(magpie.info).toMatchObject({ launchMode: "magpie", magpieExecutable: launcher });
    expect(magpie.fingerprint).not.toBe(direct.fingerprint);
    await writeFile(launcher, "upgraded synthetic magpie executable");
    expect((await inspectInstallation("antigravity", test.settings)).fingerprint).not.toBe(
      magpie.fingerprint,
    );
    await rm(launcher);
    await expect(inspectInstallation("antigravity", test.settings)).rejects.toThrow("Magpie");
    expect(execFile).not.toHaveBeenCalled();
  });

  it("honors a cancelled inspection before resolving any launch dependencies", async () => {
    const test = await fixture();
    const controller = new AbortController();
    controller.abort();
    await expect(inspectInstallation("codex", test.settings, controller.signal)).rejects.toThrow();
    expect(execFile).not.toHaveBeenCalled();
  });
});
