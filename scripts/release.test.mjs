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
  const run = (tag = `v${version}`) =>
    spawnSync(
      process.execPath,
      [path.join(root, "scripts/prepare-release.mjs"), tag, input, output],
      { encoding: "utf8" },
    );
  return { input, output, win, asset, run };
}

describe("release publication validation", () => {
  it("builds only the Windows x64 target", () => {
    const config = yaml.load(readFileSync(path.join(root, "electron-builder.yml"), "utf8"));
    const options = normalizeOptions({
      [Platform.WINDOWS.buildConfigurationKey]: [],
      [Arch[Arch.x64]]: true,
    });
    const target = config.win;
    const resolved = computeArchToTargetNamesMap(
      options.targets.get(Platform.WINDOWS),
      { platformSpecificBuildOptions: target, defaultTarget: target.target },
      Platform.WINDOWS,
    );
    expect([...resolved]).toEqual([[Arch.x64, target.target]]);
  });

  it("uses the actual electron-builder artifact name for Windows x64", () => {
    const config = yaml.load(readFileSync(path.join(root, "electron-builder.yml"), "utf8"));
    const packager = Object.assign(Object.create(PlatformPackager.prototype), {
      info: { config },
      appInfo: { sanitizedProductName: "Oint", version },
      platform: Platform.WINDOWS,
      platformSpecificBuildOptions: config.win,
    });
    expect(packager.expandArtifactNamePattern(config.nsis, "exe", Arch.x64)).toBe(
      `Oint-${version}-win-x64-setup.exe`,
    );
  });

  it("merges update channels, includes release notes and produces valid checksums", () => {
    const test = fixture();
    const result = test.run();
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    const manifest = yaml.load(readFileSync(path.join(test.output, "latest.yml"), "utf8"));
    expect(manifest.files.map((file) => file.url)).toEqual(
      expect.arrayContaining([test.asset("win-x64-setup.exe")]),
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

  it("rejects a channel that omits the required Windows installer", () => {
    const test = fixture();
    const wrong = test.asset("win-arm64-setup.exe");
    const contents = Buffer.from("wrong architecture");
    writeFileSync(path.join(test.win, wrong), contents);
    writeFileSync(
      path.join(test.win, "latest.yml"),
      yaml.dump({
        version,
        files: [
          {
            url: wrong,
            size: contents.length,
            sha512: createHash("sha512").update(contents).digest("base64"),
          },
        ],
        path: wrong,
        sha512: createHash("sha512").update(contents).digest("base64"),
      }),
    );
    const result = test.run();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("latest.yml is missing update asset");
  });
});
