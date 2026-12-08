import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { PERMISSION_MODES } from "@/shared/permissions";
import type { BackendHooks, BackendRunInput } from "../backend";
import { codexPermissionOverrides } from "../codex-permissions";
import { executableCommand, findExecutable } from "../discovery";
import { readBackendOptions } from "../options";
import { initializeAntigravity } from "./antigravity-protocol";
import { claudeQuery, claudeSpawnCommand, claudeSpawnEnvironment } from "./claude-command";
import { prepareCodexPermissionHooks } from "./codex-permission-hooks";
import { initializeCodex } from "./codex-protocol";
import { delegatedOpenCodeEnvironment } from "./opencode";
import { readOpenCodeOptions } from "./opencode-options";
import { prepareOpenCodePermissionPlugin } from "./opencode-permissions";
import { configureOpenCode, initializeOpenCode, opencodeOptions } from "./opencode-protocol";
import { piBridgeSource } from "./pi";
import { JsonTransport, OwnedProcess, object, spawnOwned, string, timeout } from "./process";

const enabled = process.env.OINT_NATIVE_SMOKE === "1";
const magpieEnabled = process.env.OINT_MAGPIE_SMOKE === "1";
const opencodeEnabled = enabled || process.env.OINT_OPENCODE_SMOKE === "1";
const processes: OwnedProcess[] = [];
const directories: string[] = [];

it.skipIf(!opencodeEnabled)(
  "installed OpenCode loads the unified policy plugin without a model request",
  async () => {
    const target = await findExecutable("opencode");
    const directory = await mkdtemp(path.join(os.tmpdir(), "oint-opencode-smoke-"));
    directories.push(directory);
    for (const mode of PERMISSION_MODES) {
      const plugin = await prepareOpenCodePermissionPlugin(directory, mode);
      const process = await OwnedProcess.start(
        target!,
        ["acp"],
        directory,
        delegatedOpenCodeEnvironment({ permissionMode: mode } as BackendRunInput, plugin.url),
      );
      processes.push(process);
      const rpc = new JsonTransport(process, "acp");
      await initializeOpenCode(rpc);
      const session = await rpc.request("session/new", { cwd: directory, mcpServers: [] });
      try {
        await plugin.verify();
      } finally {
        await rpc.request("session/delete", { sessionId: session.sessionId });
        await process.stop();
      }
    }
  },
  60_000,
);

it.skipIf(!enabled)(
  "installed Codex accepts all unified permission tuples without a model request",
  async () => {
    const target = await findExecutable("codex");
    const process = await OwnedProcess.start(
      target!,
      ["app-server", "--listen", "stdio://"],
      os.tmpdir(),
    );
    processes.push(process);
    const rpc = new JsonTransport(process, "jsonrpc");
    await initializeCodex(rpc, target!, os.tmpdir());
    rpc.send({ method: "initialized", params: {} });
    for (const mode of PERMISSION_MODES) {
      const policy = codexPermissionOverrides(mode);
      const response = await rpc.request("thread/start", {
        cwd: os.tmpdir(),
        ephemeral: true,
        ...policy,
      });
      expect(response.approvalPolicy).toEqual(policy.approvalPolicy);
      expect(object(response.activePermissionProfile).id).toBe(policy.permissions);
      await rpc.request("thread/unsubscribe", { threadId: object(response.thread).id });
    }
  },
  40_000,
);

it.skipIf(!enabled)(
  "installed Codex trusts only the unified policy hooks without a model request",
  async () => {
    const target = await findExecutable("codex");
    const directory = await mkdtemp(path.join(os.tmpdir(), "oint-codex-smoke-"));
    directories.push(directory);
    const bridge = await prepareCodexPermissionHooks(
      {
        dataDir: directory,
        sessionId: "test",
        cwd: directory,
        permissionMode: "auto-edit",
      } as BackendRunInput,
      { signal: new AbortController().signal } as BackendHooks,
    );
    const process = await OwnedProcess.start(
      target!,
      ["app-server", "--listen", "stdio://"],
      directory,
    );
    processes.push(process);
    const rpc = new JsonTransport(process, "jsonrpc");
    try {
      await initializeCodex(rpc, target!, directory);
      rpc.send({ method: "initialized", params: {} });
      const options = {
        cwd: directory,
        ephemeral: true,
        config: bridge.config,
        ...codexPermissionOverrides("auto-edit"),
      };
      const probe = await rpc.request("thread/start", options);
      await bridge.trust(rpc, string(object(probe.thread).id));
      await rpc.request("thread/unsubscribe", { threadId: object(probe.thread).id });
      const active = await rpc.request("thread/start", options);
      await bridge.verify(rpc, string(object(active.thread).id));
      expect(bridge.config.bypass_hook_trust).toBeUndefined();
      await rpc.request("thread/unsubscribe", { threadId: object(active.thread).id });
    } finally {
      await process.stop();
      await bridge.close();
    }
  },
  40_000,
);

afterEach(async () => {
  for (const process of processes.splice(0)) await process.stop();
  for (const directory of directories.splice(0)) {
    if (
      path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir()) ||
      !/^oint-(magpie|pi|opencode|codex)-smoke-/.test(path.basename(directory))
    )
      throw new Error("Unexpected native smoke cleanup target");
    await rm(directory, { recursive: true, force: true });
  }
});

it.skipIf(!opencodeEnabled)(
  "installed OpenCode opens, configures, resumes and deletes an empty ACP session without a model request",
  async () => {
    const target = await findExecutable("opencode");
    expect(target).toBeTruthy();
    const directory = await mkdtemp(path.join(os.tmpdir(), "oint-opencode-smoke-"));
    directories.push(directory);
    const process = await OwnedProcess.start(target!, ["acp"], directory);
    processes.push(process);
    const rpc = new JsonTransport(process, "acp");
    const capabilities = await initializeOpenCode(rpc);
    expect(object(capabilities.promptCapabilities).image).toBe(true);
    expect(object(capabilities.sessionCapabilities).delete).toBeDefined();
    const session = await rpc.request("session/new", { cwd: directory, mcpServers: [] });
    const sessionId = string(session.sessionId);
    expect(sessionId).toBeTruthy();
    let cleanupRpc = rpc;
    try {
      const options = opencodeOptions(session);
      expect(options.models.length).toBeGreaterThan(0);
      expect(options.permissionModes).toEqual([]);
      expect(options.agentModes?.some((mode) => mode.id === options.defaultAgent)).toBe(true);
      // Persist native config before detaching. OpenCode 2.4.5 can discard a
      // completely untouched empty session, so that is not a resume guarantee.
      await configureOpenCode(rpc, sessionId, session, {
        model: options.defaultModel,
        permissionMode: "",
        agent: options.defaultAgent,
      });
      await rpc.request("session/close", { sessionId });
      await process.stop();
      const reconnected = await OwnedProcess.start(target!, ["acp"], directory);
      processes.push(reconnected);
      cleanupRpc = new JsonTransport(reconnected, "acp");
      await initializeOpenCode(cleanupRpc);
      const resumed = await cleanupRpc.request("session/resume", {
        sessionId,
        cwd: directory,
        mcpServers: [],
      });
      expect(opencodeOptions(resumed).defaultModel).toBe(options.defaultModel);
    } finally {
      if (sessionId) await cleanupRpc.request("session/delete", { sessionId });
    }
    const catalog = await readOpenCodeOptions(target!, directory);
    expect(catalog.models.length).toBeGreaterThan(0);
    expect(catalog.models.some((model) => model.id === catalog.defaultModel)).toBe(true);
    expect(catalog.permissionModes).toEqual([]);
  },
  40_000,
);

it.skipIf(!magpieEnabled)(
  "installed Antigravity reads Magpie configuration, authenticates and opens an empty ACP session without a model request",
  async () => {
    const target = await findExecutable("agy");
    expect(target).toBeTruthy();
    const directory = await mkdtemp(path.join(os.tmpdir(), "oint-magpie-smoke-"));
    directories.push(directory);
    const launch = { launchMode: "magpie" as const };
    const options = await readBackendOptions("antigravity", target!, directory, true, launch);
    expect(options.models.length).toBeGreaterThan(0);
    expect(options.models.some((model) => model.id === options.defaultModel)).toBe(true);
  },
  40_000,
);

it.skipIf(!enabled)(
  "installed Antigravity initializes official ACP without authentication or a model request",
  async () => {
    const target = await findExecutable("agy");
    expect(target).toBeTruthy();
    const process = await OwnedProcess.start(target!, ["acp"], os.tmpdir());
    processes.push(process);
    const capabilities = await initializeAntigravity(new JsonTransport(process, "acp"));
    expect(object(capabilities.promptCapabilities).image).toBe(true);
    expect(
      capabilities.loadSession === true ||
        object(capabilities.sessionCapabilities).resume !== undefined,
    ).toBe(true);
  },
  40_000,
);

it.skipIf(!enabled)(
  "installed Codex initializes app-server and starts a dynamic-tool thread",
  async () => {
    const target = await findExecutable("codex");
    expect(target).toBeTruthy();
    const process = await OwnedProcess.start(
      target!,
      ["app-server", "--listen", "stdio://"],
      os.tmpdir(),
    );
    processes.push(process);
    const transport = new JsonTransport(process, "jsonrpc");
    const initialized = await initializeCodex(transport, target!, os.tmpdir());
    expect(string(initialized.userAgent)).toMatch(/^codex-tui\//);
    expect(string(initialized.userAgent)).not.toMatch(/oint/i);
    transport.send({ method: "initialized", params: {} });
    const response = await transport.request("thread/start", {
      cwd: os.tmpdir(),
      sandbox: "workspace-write",
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
      ephemeral: true,
      dynamicTools: [
        {
          type: "function",
          name: "oint_test",
          description: "test",
          inputSchema: { type: "object", properties: {}, additionalProperties: false },
        },
      ],
    });
    expect(string(object(response.thread).id)).toBeTruthy();
    expect(string(response.model)).toBeTruthy();
    expect(response.approvalPolicy).toBeDefined();
    expect(
      string(object(response.activePermissionProfile).id) || string(object(response.sandbox).type),
    ).toBeTruthy();
    const models = await transport.request("model/list");
    expect(JSON.stringify(models)).toContain("supportedReasoningEfforts");
  },
  40_000,
);

it.skipIf(!enabled)(
  "installed Pi loads the unified policy bridge and serves native state over RPC",
  async () => {
    const target = await findExecutable("pi");
    expect(target).toBeTruthy();
    const directory = await mkdtemp(path.join(os.tmpdir(), "oint-pi-smoke-"));
    directories.push(directory);
    const bridge = path.join(directory, "bridge.mjs");
    await writeFile(bridge, piBridgeSource("test-token", "auto-edit"));
    const process = await OwnedProcess.start(
      target!,
      ["--mode", "rpc", "--session-dir", directory, "--extension", bridge],
      directory,
    );
    processes.push(process);
    const transport = new JsonTransport(process, "pi");
    let ready = false;
    transport.onMessage = (message) => {
      if (message.method === "notify" && message.message === "OINT_POLICY_READY:test-token")
        ready = true;
    };
    const state = await transport.request("get_state");
    expect(ready).toBe(true);
    expect(string(state.sessionId)).toBeTruthy();
    expect(string(state.sessionFile)).toBeTruthy();
    expect(process.stderr).not.toContain("Failed to load extension");
  },
  40_000,
);

it.skipIf(!enabled)(
  "installed Claude initializes the SDK using the user's executable and owned process",
  async () => {
    const target = await findExecutable("claude");
    expect(target).toBeTruthy();
    const command = await executableCommand(target!, []);
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    async function* prompt(): AsyncGenerator<never> {
      await hold;
      yield* [];
    }
    const active = claudeQuery({
      prompt: prompt(),
      options: {
        cwd: os.tmpdir(),
        env: command.env,
        pathToClaudeCodeExecutable: command.args[0] || command.executable,
        settingSources: ["user", "project", "local"],
        persistSession: false,
        extraArgs: { "strict-mcp-config": null },
        spawnClaudeCodeProcess: (options) => {
          const spawn = claudeSpawnCommand(command, options);
          const owned = new OwnedProcess(
            spawnOwned(
              spawn.executable,
              spawn.args,
              options.cwd || os.tmpdir(),
              claudeSpawnEnvironment(command, options),
            ),
          );
          processes.push(owned);
          return owned.child;
        },
      },
    });
    try {
      expect(
        await timeout(active.initializationResult(), 30_000, "Claude 初始化超时"),
      ).toBeTruthy();
      await active.setModel();
      await active.setPermissionMode("plan");
      await active.applyFlagSettings({ effortLevel: "low" });
      await active.applyFlagSettings({ effortLevel: null });
    } finally {
      for (const process of processes) await process.stop();
      release();
      active.close();
    }
  },
  40_000,
);
