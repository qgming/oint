import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { BACKEND_LABELS, type BackendId, type BackendInfo } from "@/shared/workbench";
import { disposeBackendCommands, readBackendCommands } from "./commands";
import { findExecutable } from "./discovery";

it
  .skipIf(process.env.OINT_NATIVE_COMMANDS !== "1")
  .each(["claude", "codex", "pi", "antigravity", "opencode"] as BackendId[])(
  "installed %s reports native commands without a model request",
  async (id) => {
    const executable = await findExecutable(id === "antigravity" ? "agy" : id);
    expect(executable).toBeTruthy();
    const directory = await mkdtemp(path.join(os.tmpdir(), "oint-command-smoke-"));
    try {
      const info: BackendInfo = {
        id,
        label: BACKEND_LABELS[id],
        path: executable,
        version: "native-smoke",
        available: true,
        capabilities: { images: true, resume: true, delegation: true },
        ...(id === "antigravity" ? { launchMode: "magpie" } : {}),
      };
      const catalog = await readBackendCommands(id, info, directory, true);
      expect(catalog.commands).toBeInstanceOf(Array);
      for (const command of catalog.commands) expect(command.invocation).toMatch(/^[/$][^\s]+$/u);
      if (id === "codex")
        expect(catalog.commands.some((command) => command.invocation === "/review")).toBe(true);
      if (id === "claude") expect(catalog.commands.length).toBeGreaterThan(0);
      if (id === "pi")
        expect(catalog.commands.some((command) => command.invocation === "/compact")).toBe(true);
      console.info(
        `${BACKEND_LABELS[id]}: ${catalog.commands.length} native commands (${[...new Set(catalog.commands.map((command) => command.kind))].join(", ")})`,
      );
    } finally {
      await disposeBackendCommands();
      const resolved = path.resolve(directory);
      if (
        path.dirname(resolved) === path.resolve(os.tmpdir()) &&
        path.basename(resolved).startsWith("oint-command-smoke-")
      )
        await rm(resolved, { recursive: true, force: true });
    }
  },
  60_000,
);
