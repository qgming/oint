import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BACKEND_IDS } from "@/shared/workbench";
import {
  detectBackends,
  executableCommand,
  findExecutable,
  findMagpieExecutable,
  runLocalCommand,
  validateCliVersion,
} from "./discovery";
import { defaultWorkbenchSettings } from "./store";

const directories: string[] = [];

async function fixture(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-discovery-test-"));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const directory of directories.splice(0)) {
    const resolved = path.resolve(directory);
    if (
      path.dirname(resolved) !== path.resolve(os.tmpdir()) ||
      !path.basename(resolved).startsWith("oint-discovery-test-")
    ) {
      throw new Error("Unexpected test cleanup target");
    }
    await rm(resolved, { recursive: true, force: true });
  }
});

describe("CLI discovery and executable resolution", () => {
  it("does not launch installed agents when disabled, and discovers them after re-enabling", async () => {
    const directory = await fixture();
    const executable = path.join(directory, "disabled.cjs");
    const marker = path.join(directory, "invoked.txt");
    await writeFile(
      executable,
      `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'invoked'); process.stdout.write('1.5.24');`,
    );
    const settings = defaultWorkbenchSettings();
    for (const id of BACKEND_IDS)
      settings.backends[id] = { ...settings.backends[id], executable, enabled: false };
    expect((await detectBackends(settings)).every((info) => !info.available && !info.error)).toBe(
      true,
    );
    await expect(access(marker)).rejects.toThrow();
    settings.backends.antigravity.enabled = true;
    expect(
      (await detectBackends(settings)).find((info) => info.id === "antigravity"),
    ).toMatchObject({ available: true, path: executable });
    expect(await readFile(marker, "utf8")).toBe("invoked");
  });
  it("discovers Magpie independently and does not fall back from an invalid explicit path", async () => {
    const directory = await fixture();
    const magpie = path.join(directory, process.platform === "win32" ? "magpie.exe" : "magpie");
    await writeFile(magpie, "fixture");
    vi.stubEnv("PATH", directory);
    expect(await findMagpieExecutable()).toBe(magpie);
    expect(await findMagpieExecutable(path.join(directory, "missing.exe"))).toBeNull();
  });

  it("records Magpie launch mode and resolves its executable without reading credentials", async () => {
    const directory = await fixture();
    const agy = path.join(directory, "agy.cjs");
    const magpie = path.join(directory, "magpie.cjs");
    await writeFile(agy, "process.stdout.write('1.5.24');");
    await writeFile(magpie, "throw new Error('Discovery must not query Magpie environment');");
    const settings = defaultWorkbenchSettings();
    for (const id of BACKEND_IDS)
      if (id !== "antigravity")
        settings.backends[id].executable = path.join(directory, `missing-${id}`);
    settings.backends.antigravity = {
      executable: agy,
      model: "",
      permissionMode: "",
      launchMode: "magpie",
      magpieExecutable: magpie,
    };
    expect(
      (await detectBackends(settings)).find((info) => info.id === "antigravity"),
    ).toMatchObject({ path: agy, available: true, launchMode: "magpie", magpieExecutable: magpie });
    settings.backends.antigravity.magpieExecutable = path.join(directory, "missing-magpie");
    expect(
      (await detectBackends(settings)).find((info) => info.id === "antigravity"),
    ).toMatchObject({ available: false, error: expect.stringContaining("找不到 Magpie") });
  });

  it.skipIf(process.platform !== "win32").each(["cmd", "ps1"])(
    "resolves an npm .%s shim to its package entry and passes literal arguments without a shell",
    async (extension) => {
      const directory = await fixture();
      const install = path.join(directory, "installation with spaces");
      const entry = path.join(install, "node_modules", "fake cli", "entry.cjs");
      const shim = path.join(install, `fake.${extension}`);
      await mkdir(path.dirname(entry), { recursive: true });
      await writeFile(
        entry,
        "process.stdout.write(JSON.stringify({args:process.argv.slice(2),cwd:process.cwd(),electron:process.env.ELECTRON_RUN_AS_NODE ?? null}));",
        "utf8",
      );
      // The first executable-looking path is node.exe, as in npm-generated shims.
      // A resolver that mistakenly selects it will fail instead of executing the entry.
      await writeFile(path.join(install, "node.exe"), "not an executable", "utf8");
      await writeFile(
        shim,
        extension === "cmd"
          ? '@echo off\r\necho never > "%dp0%\\shim-executed.txt"\r\nIF EXIST "%dp0%\\node.exe" (\r\n  "%dp0%\\node.exe" "%dp0%\\node_modules\\fake cli\\entry.cjs" %*\r\n)\r\n'
          : '$basedir=Split-Path $MyInvocation.MyCommand.Definition -Parent\nSet-Content "$basedir/shim-executed.txt" never\nif (Test-Path "$basedir/node.exe") { & "$basedir/node.exe" "$basedir/node_modules/fake cli/entry.cjs" $args }\n',
        "utf8",
      );
      vi.stubEnv("ELECTRON_RUN_AS_NODE", "1");
      const args = [
        "--version",
        "argument with spaces",
        'literal "quotes"',
        "& echo shell-evaluated",
        "$(Write-Output shell-evaluated)",
        "%PATH%",
      ];
      const command = await executableCommand(shim, args);
      expect(command.args).toEqual([entry, ...args]);
      expect(command.executable).not.toBe(path.join(install, "node.exe"));
      expect(command.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
      const output = JSON.parse(await runLocalCommand(shim, args, { cwd: directory }));
      expect(output).toEqual({ args, cwd: directory, electron: null });
      await expect(access(path.join(install, "shim-executed.txt"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    },
  );

  it.skipIf(process.platform !== "win32")(
    "rejects an unrecognized shim instead of evaluating it",
    async () => {
      const directory = await fixture();
      const shim = path.join(directory, "unrecognized.cmd");
      await writeFile(shim, '@echo off\r\necho unexpected > "%dp0%\\executed.txt"\r\n', "utf8");
      await expect(runLocalCommand(shim, ["--version"])).rejects.toThrow("无法解析 CLI 启动脚本");
      await expect(access(path.join(directory, "executed.txt"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    },
  );

  it("uses explicitly configured entries with spaces and records only the first version line", async () => {
    const directory = await fixture();
    const entry = path.join(directory, "installed cli.cjs");
    const received = path.join(directory, "received.json");
    await writeFile(
      entry,
      "require('node:fs').writeFileSync(require('node:path').join(__dirname,'received.json'),JSON.stringify(process.argv.slice(2)));process.stdout.write('2.1.336 (Claude Code)\\nextra diagnostics\\n');",
      "utf8",
    );
    const settings = defaultWorkbenchSettings();
    settings.backends.claude.executable = entry;
    settings.backends.codex.executable = path.join(directory, "missing-codex.exe");
    settings.backends.pi.executable = path.join(directory, "missing-pi.exe");
    settings.backends.antigravity.executable = path.join(directory, "missing-agy.exe");
    settings.backends.opencode.executable = path.join(directory, "missing-opencode.exe");
    const infos = await detectBackends(settings);
    expect(infos.find((info) => info.id === "claude")).toMatchObject({
      available: true,
      path: entry,
      version: "2.1.336 (Claude Code)",
    });
    expect(
      infos
        .filter((info) => info.id !== "claude")
        .every((info) => !info.available && info.error?.includes("找不到指定")),
    ).toBe(true);
    expect(JSON.parse(await readFile(received, "utf8"))).toEqual(["--version"]);
  });

  it("marks old, unknown and prerelease installations unavailable during detection", async () => {
    const directory = await fixture();
    const settings = defaultWorkbenchSettings();
    const versions = {
      claude: "2.1.335 (Claude Code)",
      codex: "codex-cli version unknown",
      pi: "1.9.0-rc.1",
      antigravity: "1.5.23",
      opencode: "2.4.4",
    } as const;
    for (const backend of BACKEND_IDS) {
      const entry = path.join(directory, `${backend}.cjs`);
      await writeFile(entry, `process.stdout.write(${JSON.stringify(versions[backend])});`, "utf8");
      settings.backends[backend].executable = entry;
    }
    const infos = await detectBackends(settings);
    expect(infos.every((info) => !info.available && info.path === null)).toBe(true);
    expect(infos.find((info) => info.id === "claude")?.error).toContain("过旧");
    expect(infos.find((info) => info.id === "codex")?.error).toContain("稳定版版本");
    expect(infos.find((info) => info.id === "pi")?.error).toContain("稳定版版本");
  });

  it("finds a CLI in a quoted PATH directory and does not fall back from a missing absolute path", async () => {
    const directory = await fixture();
    const target = path.join(
      directory,
      process.platform === "win32" ? "fixture-cli.exe" : "fixture-cli",
    );
    await writeFile(target, "fixture", "utf8");
    vi.stubEnv("PATH", `"${directory}"`);
    expect(await findExecutable("fixture-cli")).toBe(target);
    expect(await findExecutable(path.join(directory, "missing-cli"))).toBeNull();
  });

  it("can preserve leading whitespace from a command's output", async () => {
    const output = await runLocalCommand(
      process.execPath,
      ["-e", "process.stdout.write(' M leading.txt\\0')"],
      { trim: false },
    );
    expect(output).toBe(" M leading.txt\0");
  });

  it("does not launch a command whose discovery signal is already cancelled", async () => {
    const directory = await fixture();
    const marker = path.join(directory, "cancelled-invocation.txt");
    const controller = new AbortController();
    controller.abort();
    await expect(
      runLocalCommand(
        process.execPath,
        ["-e", `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'invoked')`],
        { signal: controller.signal },
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    await expect(access(marker)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("native CLI version requirements", () => {
  it.each([
    ["claude", "2.1.336 (Claude Code)"],
    ["codex", "codex-cli 0.174.0"],
    ["pi", "Pi 1.8.0"],
    ["antigravity", "1.5.24"],
    ["opencode", "opencode v2.4.5"],
  ] as const)(
    "accepts the minimum supported %s version from native version output",
    (backend, output) => {
      expect(() => validateCliVersion(backend, output)).not.toThrow();
    },
  );

  it.each([
    ["claude", "2.1.335", "2.1.336"],
    ["codex", "0.173.99", "0.174.0"],
    ["pi", "1.7.99", "1.8.0"],
    ["antigravity", "1.5.23", "1.5.24"],
    ["opencode", "opencode v2.4.4", "2.4.5"],
  ] as const)(
    "rejects an older %s version with its required version",
    (backend, output, minimum) => {
      expect(() => validateCliVersion(backend, output)).toThrow("过旧");
      expect(() => validateCliVersion(backend, output)).toThrow(minimum);
    },
  );

  it.each(BACKEND_IDS)("rejects unknown %s version output", (backend) => {
    expect(() => validateCliVersion(backend, "development snapshot (version unknown)")).toThrow(
      "稳定版版本",
    );
    expect(() => validateCliVersion(backend, "")).toThrow("稳定版版本");
  });

  it.each([
    ["claude", "2.2.0-beta.1"],
    ["codex", "codex-cli 0.175.0-alpha.3"],
    ["pi", "Pi 1.9.0-rc.1"],
    ["opencode", "opencode v2.5.0-beta.1"],
  ] as const)("rejects an unverified %s prerelease even above the minimum", (backend, output) => {
    expect(() => validateCliVersion(backend, output)).toThrow("稳定版版本");
  });

  it.each([
    ["claude", "2.2.0 (Claude Code)"],
    ["codex", "codex-cli 0.175.0"],
    ["pi", "Pi 1.9.0"],
    ["opencode", "opencode v2.5.0"],
  ] as const)("accepts a future stable %s minor version", (backend, output) => {
    expect(() => validateCliVersion(backend, output)).not.toThrow();
  });
});
