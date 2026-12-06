import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { afterEach, describe, expect, it } from "vitest";
import { releaseNotes } from "./release-notes.mjs";

const require = createRequire(import.meta.url);
const { Arch, Platform } = require("electron-builder");
const { PlatformPackager } = require("app-builder-lib/out/platformPackager");
const { computeArchToTargetNamesMap } = require("app-builder-lib/out/targets/targetFactory");
const { normalizeOptions } = require("electron-builder/out/builder");
const root = fileURLToPath(new URL("../", import.meta.url));
const version = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version;
const temporary = [];
afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function fixture() {
  const directory = mkdtempSync(path.join(os.tmpdir(), "oint-release-"));
  temporary.push(directory);
  const input = path.join(directory, "artifacts");
  const output = path.join(directory, "release");
  const asset = (suffix) => `Oint-${version}-${suffix}`;
  const channel = (platform, manifest, suffixes) => {
    const target = path.join(input, platform);
    mkdirSync(target, { recursive: true });
    const files = suffixes.map((suffix) => {
      const name = asset(suffix);
      const contents = Buffer.from(`fixture installer ${name}`);
      writeFileSync(path.join(target, name), contents);
      return {
        url: name,
        size: contents.length,
        sha512: createHash("sha512").update(contents).digest("base64"),
      };
    });
    writeFileSync(
      path.join(target, manifest),
      yaml.dump({ version, files, path: files[0].url, sha512: files[0].sha512 }),
    );
    return target;
  };
  const win = channel("windows-x64", "latest.yml", ["win-x64-setup.exe"]);
  for (const arch of ["x64", "arm64"]) {
    channel(`mac-${arch}`, "latest-mac.yml", [`mac-${arch}.zip`, `mac-${arch}.dmg`]);
    channel(`linux-${arch}`, arch === "x64" ? "latest-linux.yml" : "latest-linux-arm64.yml", [
      `linux-${arch === "x64" ? "x86_64" : arch}.AppImage`,
      `linux-${arch === "x64" ? "amd64" : arch}.deb`,
    ]);
  }
  const run = (tag = `v${version}`) =>
    spawnSync(
      process.execPath,
      [path.join(root, "scripts/prepare-release.mjs"), tag, input, output],
      { encoding: "utf8" },
    );
  return { input, output, win, asset, run };
}

describe("release publication validation", () => {
  it("builds only the architecture requested by each native release job", () => {
    const config = yaml.load(readFileSync(path.join(root, "electron-builder.yml"), "utf8"));
    for (const [platform, arch] of [
      [Platform.WINDOWS, Arch.x64],
      [Platform.MAC, Arch.x64],
      [Platform.MAC, Arch.arm64],
      [Platform.LINUX, Arch.x64],
      [Platform.LINUX, Arch.arm64],
    ]) {
      const options = normalizeOptions({
        [platform.buildConfigurationKey]: [],
        [Arch[arch]]: true,
      });
      const target = config[platform.buildConfigurationKey];
      const resolved = computeArchToTargetNamesMap(
        options.targets.get(platform),
        { platformSpecificBuildOptions: target, defaultTarget: target.target },
        platform,
      );
      expect([...resolved]).toEqual([[arch, target.target]]);
    }
  });

  it("uses the actual electron-builder artifact names for every platform and architecture", () => {
    const config = yaml.load(readFileSync(path.join(root, "electron-builder.yml"), "utf8"));
    const cases = [
      [Platform.WINDOWS, Arch.x64, "exe", config.nsis, "win-x64-setup.exe"],
      ...[Arch.x64, Arch.arm64].flatMap((arch) => [
        [Platform.MAC, arch, "dmg", {}, `mac-${Arch[arch]}.dmg`],
        [Platform.MAC, arch, "zip", {}, `mac-${Arch[arch]}.zip`],
        [
          Platform.LINUX,
          arch,
          "AppImage",
          {},
          `linux-${arch === Arch.x64 ? "x86_64" : "arm64"}.AppImage`,
        ],
        [Platform.LINUX, arch, "deb", {}, `linux-${arch === Arch.x64 ? "amd64" : "arm64"}.deb`],
      ]),
    ];
    for (const [platform, arch, extension, target, suffix] of cases) {
      const packager = Object.assign(Object.create(PlatformPackager.prototype), {
        info: { config },
        appInfo: { sanitizedProductName: "Oint", version },
        platform,
        platformSpecificBuildOptions: config[platform.buildConfigurationKey],
      });
      expect(packager.expandArtifactNamePattern(target, extension, arch)).toBe(
        `Oint-${version}-${suffix}`,
      );
    }
  });

  it("merges both macOS architectures, includes release notes and produces valid checksums", () => {
    const test = fixture();
    const result = test.run();
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    const manifest = yaml.load(readFileSync(path.join(test.output, "latest-mac.yml"), "utf8"));
    expect(manifest.files.map((file) => file.url)).toEqual(
      expect.arrayContaining([test.asset("mac-x64.zip"), test.asset("mac-arm64.zip")]),
    );
    expect(manifest.releaseNotes).toBe(releaseNotes(`v${version}`));
    expect(readFileSync(path.join(test.output, `Oint-${version}-release-notes.md`), "utf8")).toBe(
      manifest.releaseNotes,
    );
    for (const line of readFileSync(path.join(test.output, "SHA256SUMS.txt"), "utf8")
      .trim()
      .split("\n")) {
      const [hash, name] = line.split("  ");
      expect(
        createHash("sha256")
          .update(readFileSync(path.join(test.output, name)))
          .digest("hex"),
      ).toBe(hash);
    }
  });

  it("rejects a tag that differs from the application version", () => {
    expect(() => releaseNotes("v999.0.0")).toThrow("不一致");
    expect(() => releaseNotes(version)).toThrow("不一致");
    const test = fixture();
    expect(test.run("v999.0.0").status).not.toBe(0);
  });

  it("rejects missing installers and corrupted installer contents", () => {
    const missing = fixture();
    rmSync(path.join(missing.win, missing.asset("win-x64-setup.exe")));
    expect(missing.run().stderr).toContain("Missing installer");
    const corrupted = fixture();
    writeFileSync(path.join(corrupted.win, corrupted.asset("win-x64-setup.exe")), "corrupted");
    const result = corrupted.run();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("SHA512 mismatch");
  });

  it("rejects a channel that points to an installer for the wrong platform", () => {
    const test = fixture();
    const linux = yaml.load(
      readFileSync(path.join(test.input, "linux-arm64/latest-linux-arm64.yml"), "utf8"),
    );
    writeFileSync(path.join(test.win, "latest.yml"), yaml.dump(linux));
    const result = test.run();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("latest.yml is missing update asset");
  });
});
