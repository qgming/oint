import { describe, expect, it } from "vitest";
import { claudeSpawnCommand } from "./claude-command";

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
});
