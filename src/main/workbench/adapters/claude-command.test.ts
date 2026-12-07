import { describe, expect, it } from "vitest";
import { claudeSpawnCommand, claudeSpawnEnvironment } from "./claude-command";

describe("Claude SDK launch command", () => {
  const runtime = "/installed/node";
  const entry = "/installed/claude.js";
  const resolved = { executable: runtime, args: [entry], env: {} };

  it("retains the resolved runtime and SDK arguments for JavaScript entries", () => {
    const args = [entry, "--output-format", "stream-json"];
    expect(claudeSpawnCommand(resolved, { command: "node", args })).toEqual({
      executable: runtime,
      args,
    });
  });

  it("adds the script argument when the SDK classifies an entry as native", () => {
    const script = "/installed/claude.cjs";
    expect(
      claudeSpawnCommand({ ...resolved, args: [script] }, { command: script, args: ["--verbose"] }),
    ).toEqual({ executable: runtime, args: [script, "--verbose"] });
  });

  it("keeps directly installed executables unchanged", () => {
    const native = "/installed/claude.exe";
    expect(
      claudeSpawnCommand(
        { executable: native, args: [], env: {} },
        { command: native, args: ["--verbose"] },
      ),
    ).toEqual({ executable: native, args: ["--verbose"] });
  });

  it("preserves a different native executable selected by the SDK", () => {
    const native = "/sdk/claude.exe";
    expect(claudeSpawnCommand(resolved, { command: native, args: ["--verbose"] })).toEqual({
      executable: native,
      args: ["--verbose"],
    });
  });

  it("preserves provider, proxy, custom headers and runtime settings without SDK identity", () => {
    const original = {
      ANTHROPIC_BASE_URL: "http://127.0.0.1:3164",
      ANTHROPIC_API_KEY: "fixture-key",
      ANTHROPIC_CUSTOM_HEADERS: "X-Custom: fixture",
      HTTPS_PROXY: "http://127.0.0.1:8080",
      NODE_OPTIONS: "--use-system-ca",
      DEBUG: "native-debug",
      TRACEPARENT: "original-trace",
      CLAUDE_CODE_AGENT_PROGRESS_SUMMARIES: "1",
    };
    const environment = claudeSpawnEnvironment(
      { ...resolved, env: original },
      {
        env: {
          ...original,
          NODE_OPTIONS: undefined,
          DEBUG: undefined,
          TRACEPARENT: "sdk-trace",
          CLAUDE_CODE_ENTRYPOINT: "sdk-ts",
          CLAUDE_AGENT_SDK_VERSION: "0.3.336",
          CLAUDE_CODE_SDK_READS_SESSION_STATE: "1",
        },
      },
    );
    expect(environment).toEqual({
      ...original,
      CLAUDE_CODE_SDK_READS_SESSION_STATE: "1",
    });
    expect(original).not.toHaveProperty("CLAUDE_CODE_SDK_READS_SESSION_STATE");
  });

  it("retains explicitly configured identity and coordination variables", () => {
    const original = {
      CLAUDE_CODE_ENTRYPOINT: "cli",
      CLAUDE_AGENT_SDK_VERSION: "user-configured",
      CLAUDE_AGENT_SDK_CLIENT_APP: "user-app",
      CLAUDE_CODE_SDK_READS_SESSION_STATE: "0",
    };
    expect(
      claudeSpawnEnvironment(
        { ...resolved, env: original },
        { env: { CLAUDE_CODE_ENTRYPOINT: "sdk-ts", CLAUDE_CODE_SDK_READS_SESSION_STATE: "1" } },
      ),
    ).toEqual(original);
  });
});
