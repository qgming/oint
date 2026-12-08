import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BackendHooks, BackendRunInput } from "../backend";
import { codexHookPolicy, prepareCodexPermissionHooks } from "./codex-permission-hooks";
import { array, object, string } from "./process";
import { SessionHooks } from "./session-lifetime";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) {
    if (
      path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir()) ||
      !path.basename(directory).startsWith("oint-codex-hook-")
    )
      throw new Error("Unexpected cleanup target");
    await rm(directory, { recursive: true, force: true });
  }
});

function fixture(mode = "auto-edit") {
  const input = { permissionMode: mode, cwd: os.tmpdir() } as BackendRunInput;
  const controller = new AbortController();
  const hooks = {
    signal: controller.signal,
    approve: vi.fn(async () => ({ choice: "allow" })),
  } as unknown as BackendHooks;
  const decide = codexHookPolicy(input, hooks);
  const payload = {
    hook_event_name: "PreToolUse",
    session_id: "s",
    turn_id: "t",
    tool_use_id: "c",
    cwd: os.tmpdir(),
    tool_name: "Bash",
    tool_input: { command: "git reset --hard" },
  };
  return { input, hooks, controller, decide, payload };
}

describe("Codex execution hooks", () => {
  it("routes retained hooks to the current turn and drops earlier approvals", async () => {
    const first = fixture("ask-for-approval");
    const session = new SessionHooks();
    session.bind(first.hooks);
    const decide = codexHookPolicy(first.input, session.hooks);
    await decide(first.payload);
    expect(first.hooks.approve).toHaveBeenCalledTimes(1);
    session.release();
    await expect(decide(first.payload)).rejects.toThrow();
    const second = fixture("ask-for-approval");
    vi.mocked(second.hooks.approve).mockResolvedValue({ choice: "deny" });
    session.bind(second.hooks);
    expect(await decide(first.payload)).toMatchObject({
      hookSpecificOutput: { permissionDecision: "deny" },
    });
    expect(second.hooks.approve).toHaveBeenCalledTimes(1);
    expect(first.hooks.approve).toHaveBeenCalledTimes(1);
  });
  it("reviews a dangerous command before execution even without a native approval request", async () => {
    const { decide, payload, hooks } = fixture();
    vi.mocked(hooks.approve).mockResolvedValue({ choice: "deny" });
    expect(await decide(payload)).toMatchObject({
      hookSpecificOutput: { permissionDecision: "deny" },
    });
    expect(hooks.approve).toHaveBeenCalledOnce();
  });

  it("avoids duplicate approval only for an identical operation in the same native turn", async () => {
    const { decide, payload, hooks } = fixture();
    expect(await decide(payload)).toEqual({});
    expect(await decide(payload)).toEqual({});
    expect(
      await decide({
        ...payload,
        hook_event_name: "PermissionRequest",
        tool_input: { ...payload.tool_input, description: "reset the workspace" },
      }),
    ).toMatchObject({ hookSpecificOutput: { decision: { behavior: "allow" } } });
    expect(hooks.approve).toHaveBeenCalledTimes(1);
    await decide({ ...payload, turn_id: "next-turn", tool_use_id: "c" });
    expect(hooks.approve).toHaveBeenCalledTimes(2);
    await expect(decide({ ...payload, tool_input: { command: "git clean -fd" } })).rejects.toThrow(
      "changed",
    );
  });

  it("asks separately for network access and altered inputs", async () => {
    const { decide, payload, hooks } = fixture();
    await decide(payload);
    await decide({
      ...payload,
      hook_event_name: "PermissionRequest",
      tool_input: { ...payload.tool_input, description: "network-access example.com" },
    });
    await decide({
      ...payload,
      hook_event_name: "PermissionRequest",
      tool_input: { command: "git clean -fd" },
    });
    expect(hooks.approve).toHaveBeenCalledTimes(3);
  });

  it.each(["ask-for-approval", "auto-edit", "full-access"])(
    "classifies native patch payloads under %s",
    async (mode) => {
      const { decide, payload, hooks } = fixture(mode);
      const patch = {
        ...payload,
        tool_name: "apply_patch",
        tool_input: { command: "*** Begin Patch\n*** Add File: ordinary.ts\n+new\n*** End Patch" },
      };
      expect(await decide(patch)).toEqual({});
      expect(hooks.approve).toHaveBeenCalledTimes(mode === "ask-for-approval" ? 1 : 0);
      await decide({
        ...patch,
        tool_use_id: "delete",
        tool_input: { command: "*** Begin Patch\n*** Delete File: ordinary.ts\n*** End Patch" },
      });
      expect(hooks.approve).toHaveBeenCalledTimes(
        mode === "ask-for-approval" ? 2 : mode === "auto-edit" ? 1 : 0,
      );
    },
  );

  it("passes questions through, but does not trust lookalike MCP tools", async () => {
    const { decide, payload, hooks, controller } = fixture("ask-for-approval");
    await decide({ ...payload, tool_name: "request_user_input" });
    expect(hooks.approve).not.toHaveBeenCalled();
    await decide({ ...payload, tool_name: "mcp__other__request_user_input" });
    expect(hooks.approve).toHaveBeenCalledOnce();
    controller.abort();
    await expect(decide(payload)).rejects.toThrow();
  });

  it("runs the generated helper through the authenticated bridge and fails closed after shutdown", async () => {
    const { input, hooks, payload } = fixture();
    const directory = await mkdtemp(path.join(os.tmpdir(), "oint-codex-hook-"));
    directories.push(directory);
    input.dataDir = directory;
    input.sessionId = "test";
    const bridge = await prepareCodexPermissionHooks(input, hooks);
    const declaration = object(array(object(array(bridge.config["hooks.PreToolUse"])[0]).hooks)[0]);
    const command = string(declaration.command);
    const encoded = /Buffer\.from\('([^']+)'/.exec(command)![1]!;
    const entry = Buffer.from(encoded, "base64").toString();
    const source = await readFile(entry, "utf8");
    const copiedEntry = path.join(directory, "copied.cjs");
    await writeFile(copiedEntry, source);
    await writeFile(path.join(directory, "node.cmd"), "@echo wrong-runtime\r\n@exit /b 0\r\n");
    const runner = path.join(directory, "runner.cjs");
    await writeFile(
      runner,
      `const {spawnSync}=require('node:child_process');const r=spawnSync(process.execPath,[process.argv[2]],{input:process.argv[3],encoding:'utf8',windowsHide:true});process.stdout.write(r.stdout);process.stderr.write(r.stderr);process.exitCode=r.status;`,
    );
    const shellRunner = path.join(directory, "shell-runner.cjs");
    await writeFile(
      shellRunner,
      `const {spawnSync}=require('node:child_process');const r=spawnSync(process.argv[2],{shell:true,cwd:__dirname,env:{...process.env,...JSON.parse(process.argv[4])},input:process.argv[3],encoding:'utf8',windowsHide:true});process.stdout.write(r.stdout);process.stderr.write(r.stderr);process.exitCode=r.status;`,
    );
    try {
      const url = /fetch\(("[^"]+")/.exec(source)![1]!;
      expect(
        (await fetch(JSON.parse(url), { method: "POST", body: JSON.stringify(payload) })).status,
      ).toBe(403);
      vi.mocked(hooks.approve).mockResolvedValue({ choice: "deny" });
      const result = await promisify(execFile)(
        process.execPath,
        [shellRunner, command, JSON.stringify(payload), JSON.stringify(declaration.env)],
        { windowsHide: true, timeout: 10_000 },
      );
      expect(JSON.parse(result.stdout)).toMatchObject({
        hookSpecificOutput: { permissionDecision: "deny" },
      });
    } finally {
      await bridge.close();
    }
    await expect(
      promisify(execFile)(process.execPath, [runner, copiedEntry, JSON.stringify(payload)], {
        windowsHide: true,
        timeout: 10_000,
      }),
    ).rejects.toMatchObject({ code: 2 });
  }, 20_000);
});
