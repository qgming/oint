import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseMagpieAntigravityEnvironment, readMagpieAntigravityConfiguration } from "./magpie";
import { defaultWorkbenchSettings, validateSettings } from "./store";

const directories: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const directory of directories.splice(0)) {
    const resolved = path.resolve(directory);
    if (
      path.dirname(resolved) !== path.resolve(os.tmpdir()) ||
      !path.basename(resolved).startsWith("oint-magpie-")
    )
      throw new Error("Unexpected Magpie test cleanup target");
    await rm(resolved, { recursive: true, force: true });
  }
});

describe("Magpie Antigravity launch configuration", () => {
  it("parses literal values, additional equals signs and paths without shell evaluation", () => {
    const settings = "C:\\Magpie Data\\settings $(echo literal).json";
    const result = parseMagpieAntigravityEnvironment(
      `# comment\r\nGEMINI_API_KEY=fixture-key==\r\nGOOGLE_GEMINI_BASE_URL=http://127.0.0.1:9876/\r\nsettings=${settings}\r\nmodel=magpie/group/fixture\r\nNODE_OPTIONS=must-not-inherit\r\nPATH=must-not-inherit\r\n`,
    );
    expect(result).toEqual({
      args: ["--settings", settings, "--model", "magpie/group/fixture"],
      env: { GEMINI_API_KEY: "fixture-key==", GOOGLE_GEMINI_BASE_URL: "http://127.0.0.1:9876/" },
    });
  });

  it.each([
    "model=fixture",
    "GEMINI_API_KEY=private-fixture\nGOOGLE_GEMINI_BASE_URL=not-a-url",
    "GEMINI_API_KEY=private-fixture\nGOOGLE_GEMINI_BASE_URL=file:///private-fixture",
    "GEMINI_API_KEY=private-fixture\nGEMINI_API_KEY=duplicate\nGOOGLE_GEMINI_BASE_URL=http://localhost",
    "GEMINI_API_KEY=private-fixture\0\nGOOGLE_GEMINI_BASE_URL=http://localhost",
  ])("rejects missing/invalid configuration without exposing returned values (%#)", (output) => {
    expect(() => parseMagpieAntigravityEnvironment(output)).toThrow();
    try {
      parseMagpieAntigravityEnvironment(output);
    } catch (error) {
      expect(String(error)).not.toContain("private-fixture");
    }
  });

  it("reads fresh environment for each launch and never includes command output in failures", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "oint-magpie-"));
    directories.push(directory);
    const executable = path.join(directory, "magpie with spaces.cjs");
    const output = path.join(directory, "configuration.txt");
    await writeFile(
      output,
      "GEMINI_API_KEY=first-key\nGOOGLE_GEMINI_BASE_URL=http://localhost:1234/\n",
    );
    await writeFile(
      executable,
      `const fs=require('node:fs');const path=require('node:path');fs.appendFileSync(path.join(__dirname,'args.jsonl'),JSON.stringify(process.argv.slice(2))+'\\n');const result=fs.readFileSync(path.join(__dirname,'configuration.txt'),'utf8');process.stdout.write(result);if(result.startsWith('FAIL')){process.stderr.write('private-fixture-secret');process.exit(1);}`,
    );
    const launch = { launchMode: "magpie" as const, magpieExecutable: executable };
    expect((await readMagpieAntigravityConfiguration(launch, directory)).env.GEMINI_API_KEY).toBe(
      "first-key",
    );
    await writeFile(
      output,
      "GEMINI_API_KEY=second-key\nGOOGLE_GEMINI_BASE_URL=http://localhost:1234/\n",
    );
    expect((await readMagpieAntigravityConfiguration(launch, directory)).env.GEMINI_API_KEY).toBe(
      "second-key",
    );
    expect(
      (await readFile(path.join(directory, "args.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    ).toEqual([
      ["agy", "env"],
      ["agy", "env"],
    ]);
    await writeFile(output, "FAIL private-fixture-secret");
    await expect(readMagpieAntigravityConfiguration(launch, directory)).rejects.toThrow(
      "无法读取 Magpie",
    );
    await readMagpieAntigravityConfiguration(launch, directory).catch((error) => {
      expect(String(error)).not.toContain("private-fixture-secret");
    });
  });

  it("accepts old preferences and validates optional Magpie settings at the store boundary", () => {
    const settings = defaultWorkbenchSettings();
    expect(() => validateSettings(settings)).not.toThrow();
    settings.backends.antigravity.launchMode = "magpie";
    settings.backends.antigravity.magpieExecutable = "C:\\Magpie\\magpie.exe";
    expect(() => validateSettings(settings)).not.toThrow();
    expect(() =>
      validateSettings({
        ...settings,
        backends: {
          ...settings.backends,
          antigravity: { ...settings.backends.antigravity, launchMode: "shell" },
        },
      }),
    ).toThrow("格式无效");
    expect(() =>
      validateSettings({
        ...settings,
        backends: {
          ...settings.backends,
          antigravity: { ...settings.backends.antigravity, magpieExecutable: 123 },
        },
      }),
    ).toThrow("格式无效");
    settings.backends.codex.launchMode = "magpie";
    expect(() => validateSettings(settings)).toThrow("格式无效");
  });
});
