import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  installationFingerprint,
  metadataContext,
  metadataScopeKey,
  metadataSources,
} from "./metadata-context";

const directories: string[] = [];
async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-metadata-context-"));
  directories.push(directory);
  const executable = path.join(directory, "cli.exe");
  await writeFile(executable, "native-cli");
  vi.stubEnv("PI_CODING_AGENT_DIR", path.join(directory, "pi-home"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(directory, "claude-home"));
  vi.stubEnv("CODEX_HOME", path.join(directory, "codex-home"));
  vi.stubEnv("XDG_CONFIG_HOME", path.join(directory, "config-home"));
  vi.stubEnv("XDG_DATA_HOME", path.join(directory, "data-home"));
  return { directory, executable };
}

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const target of directories.splice(0)) {
    const resolved = path.resolve(target);
    if (
      path.dirname(resolved) !== path.resolve(os.tmpdir()) ||
      !path.basename(resolved).startsWith("oint-metadata-context-")
    )
      throw new Error("Unexpected metadata context cleanup target");
    await rm(resolved, { recursive: true, force: true });
  }
});

describe("CLI metadata identities", () => {
  it("normalizes paths and keeps scope stable across CLI version changes", async () => {
    const test = await fixture();
    const first = await metadataContext("pi", test.executable, test.directory, {
      version: "1.8.0",
    });
    const second = await metadataContext("pi", test.executable, path.join(test.directory, "."), {
      version: "1.9.0",
    });
    expect(first.key).toBe(second.key);
    expect(first.identity).not.toBe(second.identity);
    expect(first.installationFingerprint).toBe(second.installationFingerprint);
    expect(first.sourceFingerprint).toBe(second.sourceFingerprint);
    expect(first.key).toBe(metadataScopeKey("pi", test.executable, test.directory));
  });

  it("scopes worktrees and launch modes separately without raw environment values in keys", async () => {
    const test = await fixture();
    const launcher = path.join(test.directory, "magpie.exe");
    await writeFile(launcher, "launcher");
    const direct = metadataScopeKey("antigravity", test.executable, test.directory);
    const magpie = metadataScopeKey("antigravity", test.executable, test.directory, {
      launchMode: "magpie",
      magpieExecutable: launcher,
    });
    expect(magpie).not.toBe(direct);
    expect(metadataScopeKey("pi", test.executable, path.join(test.directory, "worktree"))).not.toBe(
      metadataScopeKey("pi", test.executable, test.directory),
    );
    expect(direct).toMatch(/^[a-f0-9]{64}$/);
    expect(magpie).not.toContain(test.directory);
  });

  it("detects same-path installation changes and deletion without executing the CLI", async () => {
    const test = await fixture();
    const first = await installationFingerprint("pi", test.executable);
    await writeFile(test.executable, "native-cli-upgraded");
    const upgraded = await installationFingerprint("pi", test.executable);
    expect(upgraded).not.toBe(first);
    await rm(test.executable);
    const missing = await installationFingerprint("pi", test.executable);
    expect(missing).not.toBe(upgraded);
    expect(await installationFingerprint("pi", test.executable)).toBe(missing);
  });

  it("does not include confirmed version in the installation fingerprint", async () => {
    const test = await fixture();
    expect(await installationFingerprint("pi", test.executable, { version: "1.8.0" })).toBe(
      await installationFingerprint("pi", test.executable, { version: "100.0.0" }),
    );
  });

  it("includes a Magpie launcher's file changes and missing state", async () => {
    const test = await fixture();
    const launcher = path.join(test.directory, "magpie.exe");
    const launch = { launchMode: "magpie" as const, magpieExecutable: launcher };
    const missing = await installationFingerprint("antigravity", test.executable, launch);
    await writeFile(launcher, "magpie");
    const installed = await installationFingerprint("antigravity", test.executable, launch);
    expect(installed).not.toBe(missing);
    await writeFile(launcher, "magpie-upgraded");
    expect(await installationFingerprint("antigravity", test.executable, launch)).not.toBe(
      installed,
    );
  });

  it("includes user models, authentication file markers and inherited project configurations", async () => {
    const test = await fixture();
    const project = path.join(test.directory, "parent", "worktree");
    const piHome = process.env.PI_CODING_AGENT_DIR!;
    await mkdir(project, { recursive: true });
    await mkdir(piHome, { recursive: true });
    const first = await metadataContext("pi", test.executable, project);
    await writeFile(path.join(piHome, "models.json"), '{"public":"model"}');
    const model = await metadataContext("pi", test.executable, project);
    expect(model.key).toBe(first.key);
    expect(model.sourceFingerprint).not.toBe(first.sourceFingerprint);
    await writeFile(path.join(piHome, "auth.json"), "secret-native-authentication");
    const auth = await metadataContext("pi", test.executable, project);
    expect(auth.sourceFingerprint).not.toBe(model.sourceFingerprint);
    expect(auth.configurationFingerprint).toBe(model.configurationFingerprint);
    expect(auth.identity).not.toBe(model.identity);
    expect(JSON.stringify(auth)).not.toContain("secret-native-authentication");
    const inherited = path.join(test.directory, "parent", ".pi");
    await mkdir(inherited);
    await writeFile(path.join(inherited, "settings.json"), '{"model":"inherited"}');
    expect((await metadataContext("pi", test.executable, project)).sourceFingerprint).not.toBe(
      auth.sourceFingerprint,
    );
  });

  it("detects nested command edits and reported external skill source changes", async () => {
    const test = await fixture();
    const skills = path.join(test.directory, ".agents", "skills", "native");
    await mkdir(skills, { recursive: true });
    const skill = path.join(skills, "SKILL.md");
    await writeFile(skill, "before");
    const first = await metadataContext("pi", test.executable, test.directory);
    await writeFile(skill, "after-with-new-length");
    expect(
      (await metadataContext("pi", test.executable, test.directory)).sourceFingerprint,
    ).not.toBe(first.sourceFingerprint);
    const external = path.join(test.directory, "outside.md");
    await writeFile(external, "external skill");
    const catalog = {
      commands: [
        {
          name: "external",
          invocation: "/external",
          description: "External",
          kind: "skill" as const,
          path: external,
        },
      ],
    };
    const reported = await metadataContext("pi", test.executable, test.directory, {}, catalog);
    await writeFile(external, "external skill edited");
    expect(
      (await metadataContext("pi", test.executable, test.directory, {}, catalog)).sourceFingerprint,
    ).not.toBe(reported.sourceFingerprint);
  });

  it("hashes model and configuration environment changes while keeping a stable fallback scope", async () => {
    const test = await fixture();
    const first = await metadataContext("claude", test.executable, test.directory);
    vi.stubEnv("ANTHROPIC_MODEL", "different-native-model");
    const changed = await metadataContext("claude", test.executable, test.directory);
    expect(changed.key).toBe(first.key);
    expect(changed.sourceFingerprint).not.toBe(first.sourceFingerprint);
    expect(JSON.stringify(changed)).not.toContain("different-native-model");
    vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(test.directory, "another-home"));
    const moved = await metadataContext("claude", test.executable, test.directory);
    expect(moved.key).toBe(changed.key);
    expect(moved.sourceFingerprint).not.toBe(changed.sourceFingerprint);
  });

  it("hashes OpenCode's inline configuration without exposing its contents", async () => {
    const test = await fixture();
    const first = await metadataContext("opencode", test.executable, test.directory);
    vi.stubEnv("OPENCODE_CONFIG_CONTENT", '{"provider":{"apiKey":"secret-inline-key"}}');
    const changed = await metadataContext("opencode", test.executable, test.directory);
    expect(changed.key).toBe(first.key);
    expect(changed.sourceFingerprint).not.toBe(first.sourceFingerprint);
    expect(JSON.stringify(changed)).not.toContain("secret-inline-key");
  });

  it("exports native sources for watchers without altering the original command source catalog", async () => {
    const test = await fixture();
    expect(metadataSources("pi", test.directory).map((source) => source.path)).toContain(
      path.join(process.env.PI_CODING_AGENT_DIR!, "models.json"),
    );
    expect(metadataSources("codex", test.directory).map((source) => source.path)).toContain(
      path.join(process.env.CODEX_HOME!, "auth.json"),
    );
    expect(metadataSources("claude", test.directory).map((source) => source.path)).toContain(
      path.join(process.env.CLAUDE_CONFIG_DIR!, ".credentials.json"),
    );
    expect(
      metadataSources("pi", test.directory).find((source) => source.path.endsWith("auth.json"))
        ?.volatile,
    ).toBe(true);
    expect(
      metadataSources("pi", test.directory).find((source) => source.path.endsWith("models.json"))
        ?.volatile,
    ).toBeUndefined();
  });

  it.skipIf(process.platform === "win32")(
    "does not recurse through nested symbolic link cycles",
    async () => {
      const test = await fixture();
      const skills = path.join(test.directory, ".agents", "skills");
      await mkdir(skills, { recursive: true });
      await symlink(skills, path.join(skills, "cycle"), "dir");
      const context = await metadataContext("pi", test.executable, test.directory);
      expect(context.identity).toMatch(/^[a-f0-9]{64}$/);
    },
  );
});
