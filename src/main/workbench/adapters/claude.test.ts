import { copyFile, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  Options,
  ResolvedSettings,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initialElicitationAnswers } from "@/shared/elicitation";
import type { BackendInfo } from "@/shared/workbench";
import type { BackendEvent, BackendHooks, BackendRunInput } from "../backend";
import { executableCommand } from "../discovery";

const sdk = vi.hoisted(() => ({
  options: undefined as Options | undefined,
  prompt: undefined as AsyncIterable<SDKUserMessage> | undefined,
  submitted: undefined as SDKUserMessage | undefined,
  tool: undefined as
    | ((args: unknown, extra?: unknown) => Promise<{ content: { text: string }[] }>)
    | undefined,
  close: vi.fn(),
  nativePermission: undefined as string | undefined,
  setModel: vi.fn(async () => undefined),
  setPermissionMode: vi.fn(async () => undefined),
  applyFlagSettings: vi.fn(async () => undefined),
  resolveSettings: vi.fn(
    async (): Promise<ResolvedSettings> => ({
      effective: {
        model: "cli-model",
        effortLevel: "medium",
        permissions: { defaultMode: "plan" },
      },
      provenance: {},
      sources: [],
    }),
  ),
  filterEscalatingDefaultMode: vi.fn((resolved: ResolvedSettings) => resolved.effective),
  parallelCalls: false,
  messages: [] as unknown[],
  commands: undefined as
    | { name: string; description: string; argumentHint: string; builtin?: boolean }[]
    | undefined,
  spawnCommand: undefined as { command: string; args: string[] } | undefined,
  stdout: "",
}));
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  resolveSettings: sdk.resolveSettings,
  filterEscalatingDefaultMode: sdk.filterEscalatingDefaultMode,
  tool: (
    _name: string,
    _description: string,
    _schema: unknown,
    handler: (args: unknown, extra?: unknown) => Promise<{ content: { text: string }[] }>,
  ) => {
    sdk.tool = handler;
    return handler;
  },
  createSdkMcpServer: () => ({ name: "oint", type: "sdk" }),
  query: ({ prompt, options }: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => {
    sdk.options = options;
    sdk.prompt = prompt;
    const child = options.spawnClaudeCodeProcess!({
      ...(sdk.spawnCommand ?? {
        command: process.execPath,
        args: ["-e", "setInterval(()=>{},1000)"],
      }),
      cwd: options.cwd,
      env: process.env,
      signal: new AbortController().signal,
    });
    child.stdout.on("data", (chunk) => {
      sdk.stdout += chunk.toString();
    });
    const generate = async function* (): AsyncGenerator<unknown> {
      await new Promise((resolve) => child.on("spawn" as "exit", resolve));
      // Give the job launcher time to create/assign the native process.
      await new Promise((resolve) => setTimeout(resolve, 900));
      sdk.submitted = (await prompt[Symbol.asyncIterator]().next()).value;
      yield { type: "system", subtype: "init", session_id: "claude-native" };
      const hook = options.hooks?.PreToolUse?.[0]?.hooks[0];
      const hookResult = await hook?.(
        {
          hook_event_name: "PreToolUse",
          tool_name: "mcp__oint__oint_delegate",
          tool_use_id: "claude-call",
          tool_input: { backend: "codex", task: "child" },
          session_id: "claude-native",
          transcript_path: "test",
          cwd: options.cwd!,
          permission_mode: sdk.nativePermission,
        },
        "claude-call",
        { signal: new AbortController().signal },
      );
      const denied = JSON.stringify(hookResult).includes('"deny"');
      const result =
        !denied && options.mcpServers
          ? await sdk.tool!({ backend: "codex", task: "child" }, { requestId: "claude-call" })
          : { content: [{ text: "delegation-disabled" }] };
      if (sdk.parallelCalls)
        await Promise.all([
          sdk.tool!(
            { action: "delegate", backend: "codex", task: "parallel one" },
            { requestId: "parallel-one" },
          ),
          sdk.tool!(
            { action: "delegate", backend: "claude", task: "parallel two" },
            { requestId: "parallel-two" },
          ),
        ]);
      yield* sdk.messages;
      yield {
        type: "stream_event",
        session_id: "claude-native",
        event: { type: "message_start", message: { id: "msg-1" } },
      };
      yield {
        type: "stream_event",
        session_id: "claude-native",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: result.content[0]!.text },
        },
      };
      yield {
        type: "assistant",
        session_id: "claude-native",
        message: { id: "msg-1", content: [{ type: "text", text: result.content[0]!.text }] },
      };
      yield {
        type: "result",
        subtype: "success",
        is_error: false,
        session_id: "claude-native",
        result: result.content[0]!.text,
      };
    };
    const stream = generate();
    return {
      next: () => stream.next() as Promise<IteratorResult<SDKMessage>>,
      interrupt: async () => undefined,
      initializationResult: async () => ({ models: [], commands: sdk.commands }),
      setModel: sdk.setModel,
      setPermissionMode: sdk.setPermissionMode,
      applyFlagSettings: sdk.applyFlagSettings,
      getContextUsage: async () => ({ totalTokens: 3200, maxTokens: 200000 }),
      close: sdk.close,
    };
  },
}));

import { ClaudeAdapter } from "./claude";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
  vi.clearAllMocks();
  sdk.nativePermission = undefined;
  sdk.messages = [];
  sdk.commands = undefined;
  sdk.parallelCalls = false;
  sdk.spawnCommand = undefined;
  sdk.stdout = "";
});

async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-claude-test-"));
  directories.push(directory);
  const info: BackendInfo = {
    id: "claude",
    label: "Claude",
    path: process.execPath,
    version: "test",
    available: true,
    capabilities: { images: true, resume: true, delegation: true },
  };
  const input: BackendRunInput = {
    sessionId: "session-test",
    turnId: "turn-test",
    cwd: directory,
    dataDir: directory,
    prompt: "test prompt",
    model: "test-model",
    permissionMode: "default",
    attachments: [],
    allowDelegation: true,
  };
  const events: BackendEvent[] = [];
  const hooks: BackendHooks = {
    signal: new AbortController().signal,
    event: (event) => events.push(event),
    approve: vi.fn(async () => ({ choice: "submit", answers: { "0": ["first"], value: ["a"] } })),
    delegate: vi.fn(async () => ({
      taskId: "task",
      childSessionId: "child-codex",
      status: "completed" as const,
      text: "child-result",
    })),
  };
  return { info, input, events, hooks };
}

describe("Claude SDK bridge", () => {
  it.each([
    ["ask-for-approval", "default", "ask"],
    ["auto-edit", "acceptEdits", "allow"],
    ["full-access", "bypassPermissions", "allow"],
  ])(
    "enforces %s before native allow rules while preserving questions",
    async (mode, native, editDecision) => {
      const test = await fixture();
      test.input.permissionMode = mode!;
      await new ClaudeAdapter(test.info).run(test.input, test.hooks);
      expect(sdk.options?.permissionMode).toBe(native);
      expect(sdk.options?.allowDangerouslySkipPermissions).toBe(
        mode === "full-access" ? true : undefined,
      );
      const hook = sdk.options!.hooks!.PreToolUse![0]!.hooks[0]!;
      const check = (tool_name: string, tool_input: Record<string, unknown>) =>
        hook(
          {
            hook_event_name: "PreToolUse",
            tool_name,
            tool_input,
            tool_use_id: "tool",
            session_id: "s",
            transcript_path: "test",
            cwd: test.input.cwd,
          },
          "tool",
          { signal: test.hooks.signal },
        );
      expect(await check("Edit", { file_path: "a.ts" })).toMatchObject({
        hookSpecificOutput: { permissionDecision: editDecision },
      });
      expect(await check("Bash", { command: "rm -rf src" })).toMatchObject({
        hookSpecificOutput: { permissionDecision: mode === "full-access" ? "allow" : "ask" },
      });
      const options = { signal: test.hooks.signal, toolUseID: "tool", requestId: "request" };
      if (mode === "full-access") {
        expect(
          await sdk.options!.canUseTool!("Bash", { command: "rm -rf src" }, options),
        ).toMatchObject({ behavior: "allow" });
        expect(test.hooks.approve).not.toHaveBeenCalled();
      }
      expect(await check("AskUserQuestion", {})).toEqual({});
      await sdk.options!.canUseTool!(
        "AskUserQuestion",
        { questions: [{ question: "Choice?", options: [{ label: "first" }] }] },
        options,
      );
      expect(test.hooks.approve).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "question" }),
      );
      vi.mocked(test.hooks.approve).mockClear();
      vi.mocked(test.hooks.approve).mockResolvedValue({ choice: "accept", answers: {} });
      const approval = {
        serverName: "example",
        message: "Approve tool call",
        mode: "form" as const,
        requestedSchema: { type: "object", properties: {} },
        _meta: { codex_request_type: "approval_request", codex_approval_kind: "mcp_tool_call" },
      };
      expect(await sdk.options!.onElicitation!(approval, options)).toEqual({
        action: "accept",
        content: {},
      });
      expect(test.hooks.approve).toHaveBeenCalledTimes(mode === "full-access" ? 0 : 1);
      if (mode !== "full-access")
        expect(test.hooks.approve).toHaveBeenCalledWith(
          expect.objectContaining({ kind: "permission" }),
        );
    },
    20_000,
  );
  it("uses the initialized slash command list and displays native local command output", async () => {
    const test = await fixture();
    test.input.prompt = "/context";
    test.input.allowDelegation = false;
    sdk.commands = [
      { name: "context", description: "Native context", argumentHint: "", builtin: true },
    ];
    sdk.messages = [
      {
        type: "system",
        subtype: "local_command_output",
        content: "Native context summary\n1200 tokens",
        session_id: "claude-native",
      },
      {
        type: "system",
        subtype: "commands_changed",
        commands: [
          { name: "project-check", description: "Project command", argumentHint: "[file]" },
        ],
      },
    ];
    await new ClaudeAdapter(test.info).run(test.input, test.hooks);
    expect(sdk.submitted?.message.content).toEqual([{ type: "text", text: "/context" }]);
    expect(test.events).toContainEqual({
      type: "text",
      text: "Native context summary\n1200 tokens",
    });
    expect(test.events.filter((event) => event.type === "commands")).toMatchObject([
      { commands: [{ invocation: "/context", kind: "builtin" }] },
      { commands: [{ invocation: "/project-check", kind: "command", argumentHint: "[file]" }] },
    ]);
  }, 20_000);
  it("uses Claude Code's native prompt and submits the user's exact text", async () => {
    const test = await fixture();
    test.input.prompt = "  原始请求\n\nKeep `quotes`, $variables and whitespace.\n";
    test.input.allowDelegation = false;
    await new ClaudeAdapter(test.info).run(test.input, test.hooks);
    expect(sdk.options?.systemPrompt).toEqual({ type: "preset", preset: "claude_code" });
    expect(sdk.submitted?.message.content).toEqual([{ type: "text", text: test.input.prompt }]);
  }, 20_000);

  it.each(["js", "mjs", "cjs"])(
    "runs a .%s installation with the resolved Node instead of a project executable",
    async (extension) => {
      const test = await fixture();
      const entry = path.join(test.input.cwd, `claude.${extension}`);
      await writeFile(
        entry,
        "process.stdout.write(JSON.stringify({execPath:process.execPath,cwd:process.cwd()}));setInterval(()=>{},1000);",
      );
      // Windows CreateProcessW accepts an extensionless PE named node in cwd.
      await copyFile(process.execPath, path.join(test.input.cwd, "node"));
      await copyFile(process.execPath, path.join(test.input.cwd, "node.exe"));
      test.info.path = entry;
      test.input.allowDelegation = false;
      sdk.spawnCommand = {
        command: extension === "cjs" ? entry : "node",
        args: extension === "cjs" ? [] : [entry],
      };
      const resolved = await executableCommand(entry, []);
      await new ClaudeAdapter(test.info).run(test.input, test.hooks);
      const launched = JSON.parse(sdk.stdout);
      expect(await realpath(launched.execPath)).toBe(await realpath(resolved.executable));
      expect(launched.cwd).toBe(test.input.cwd);
      expect(sdk.options?.pathToClaudeCodeExecutable).toBe(entry);
    },
    20_000,
  );

  it("handles concurrent MCP calls independently with stable request identities", async () => {
    const test = await fixture();
    sdk.parallelCalls = true;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let count = 0;
    test.hooks.delegate = vi.fn<BackendHooks["delegate"]>(async (input) => {
      if (input.requestId?.startsWith("parallel-")) {
        if (++count === 2) release();
        await gate;
      }
      return {
        taskId: input.requestId!,
        childSessionId: input.requestId!,
        status: "completed",
        text: input.task!,
      };
    });
    await new ClaudeAdapter(test.info).run(test.input, test.hooks);
    expect(count).toBe(2);
    expect(test.hooks.delegate).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: "parallel-one", task: "parallel one" }),
    );
    expect(test.hooks.delegate).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: "parallel-two", task: "parallel two" }),
    );
  }, 20_000);

  it("keeps native child streams, fallback blocks and tool ownership out of the parent answer", async () => {
    const test = await fixture();
    test.input.allowDelegation = false;
    const child = { parent_tool_use_id: "agent-call", session_id: "child-native" };
    sdk.messages = [
      {
        ...child,
        type: "stream_event",
        event: { type: "message_start", message: { id: "child-msg" } },
      },
      ...["Child ", "answer"].map((text) => ({
        ...child,
        type: "stream_event",
        event: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text } },
      })),
      {
        ...child,
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "thinking_delta", thinking: "Child reasoning" },
        },
      },
      // Partial envelopes can carry index zero despite having streamed block index one.
      {
        ...child,
        type: "assistant",
        message: {
          id: "child-msg",
          content: [{ type: "text", text: "Child answer" }],
          usage: { input_tokens: 999 },
        },
      },
      {
        ...child,
        type: "assistant",
        message: { id: "child-msg", content: [{ type: "thinking", thinking: "Child reasoning" }] },
      },
      {
        ...child,
        type: "assistant",
        uuid: "fallback-a",
        message: { id: "fallback", content: [{ type: "text", text: "First fallback" }] },
      },
      {
        ...child,
        type: "assistant",
        uuid: "fallback-b",
        message: { id: "fallback", content: [{ type: "text", text: "Second fallback" }] },
      },
      {
        ...child,
        type: "stream_event",
        event: {
          type: "content_block_start",
          index: 2,
          content_block: { type: "tool_use", id: "child-read", name: "Read" },
        },
      },
      {
        ...child,
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 2,
          delta: { type: "input_json_delta", partial_json: '{"file_path":"README.md"}' },
        },
      },
      {
        ...child,
        type: "assistant",
        message: {
          id: "child-msg",
          content: [
            { type: "tool_use", id: "child-read", name: "Read", input: { file_path: "README.md" } },
          ],
        },
      },
      {
        ...child,
        type: "user",
        message: {
          content: [{ type: "tool_result", tool_use_id: "child-read", content: "File contents" }],
        },
      },
    ];
    const result = await new ClaudeAdapter(test.info).run(test.input, test.hooks);
    expect(result.text).toBe("delegation-disabled");
    expect(result.nativeSessionId).toBe("claude-native");
    const native = test.events.filter((event) => event.type === "native-message");
    expect(native.map((event) => event.text)).toEqual([
      "Child ",
      "answer",
      "Child reasoning",
      "First fallback",
      "Second fallback",
    ]);
    expect(native[0]?.id).toBe(native[1]?.id);
    expect(native[3]?.id).not.toBe(native[4]?.id);
    expect(native.every((event) => event.parentToolId === "agent-call")).toBe(true);
    expect(test.events.some((event) => event.type === "reasoning")).toBe(false);
    expect(
      test.events.some((event) => event.type === "usage" && event.usage.inputTokens === 999),
    ).toBe(false);
    expect(test.events).toContainEqual(
      expect.objectContaining({
        type: "tool",
        id: "child-read",
        status: "running",
        input: '{"file_path":"README.md"}',
        nativeAgent: { id: "agent-call", parentToolId: "agent-call" },
      }),
    );
    expect(test.events).toContainEqual(
      expect.objectContaining({
        type: "tool",
        id: "child-read",
        status: "completed",
        output: "File contents",
      }),
    );
  }, 25_000);

  it("preserves native message boundaries for adjacent streamed and fallback text", async () => {
    const test = await fixture();
    test.input.allowDelegation = false;
    sdk.messages = [
      {
        type: "stream_event",
        event: { type: "message_start", message: { id: "progress-message" } },
      },
      {
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "Inspecting " },
        },
      },
      {
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "the change." },
        },
      },
      {
        type: "assistant",
        message: {
          id: "progress-message",
          content: [{ type: "text", text: "Inspecting the change." }],
        },
      },
      // Complete fallback envelopes can each carry one block with the same
      // Messages API ID. They remain one source without relying on wrapper UUIDs.
      {
        type: "assistant",
        uuid: "fallback-block-a",
        message: { id: "fallback-message", content: [{ type: "text", text: "Checked " }] },
      },
      {
        type: "assistant",
        uuid: "fallback-block-b",
        message: { id: "fallback-message", content: [{ type: "text", text: "native fields." }] },
      },
      {
        type: "assistant",
        message: { content: [{ type: "text", text: "Unidentified text." }] },
      },
    ];
    const result = await new ClaudeAdapter(test.info).run(test.input, test.hooks);
    expect(test.events.filter((event) => event.type === "text")).toEqual([
      { type: "text", text: "Inspecting ", sourceId: "progress-message" },
      { type: "text", text: "the change.", sourceId: "progress-message" },
      { type: "text", text: "Checked ", sourceId: "fallback-message" },
      { type: "text", text: "native fields.", sourceId: "fallback-message" },
      { type: "text", text: "Unidentified text." },
      { type: "text", text: "delegation-disabled", sourceId: "msg-1" },
    ]);
    expect(result.text).toBe(
      "Inspecting the change.Checked native fields.Unidentified text.delegation-disabled",
    );
  }, 25_000);

  it("returns typed native MCP form answers and leaves URL authorization without a fabricated form", async () => {
    const test = await fixture();
    test.input.allowDelegation = false;
    await new ClaudeAdapter(test.info).run(test.input, test.hooks);
    test.hooks.approve = vi.fn(async (request) => ({
      choice: "accept",
      answers: initialElicitationAnswers(request.questions ?? []),
    }));
    const elicit = sdk.options!.onElicitation!;
    const options = { signal: test.hooks.signal, requestId: "elicitation-test" };
    const schema = {
      type: "object",
      properties: {
        count: { type: "integer", minimum: 0, maximum: 10, default: 4 },
        enabled: { type: "boolean", default: false },
        choice: {
          type: "string",
          oneOf: [
            { const: "a", title: "Option A" },
            { const: "b", title: "Option B" },
          ],
          default: "b",
        },
        targets: {
          type: "array",
          minItems: 1,
          items: { type: "string", enum: ["x", "y"] },
          default: ["x"],
        },
        optional: { type: "string" },
      },
      required: ["count", "enabled", "targets"],
    };
    expect(
      await elicit(
        { serverName: "native", message: "Native MCP form", mode: "form", requestedSchema: schema },
        options,
      ),
    ).toEqual({
      action: "accept",
      content: { count: 4, enabled: false, choice: "b", targets: ["x"] },
    });
    expect(test.hooks.approve).toHaveBeenLastCalledWith(
      expect.objectContaining({
        form: {},
        questions: expect.arrayContaining([
          expect.objectContaining({
            id: "enabled",
            field: { type: "boolean", required: true, default: false },
          }),
          expect.objectContaining({
            id: "targets",
            multiple: true,
            field: { type: "string-array", required: true, minItems: 1, default: ["x"] },
          }),
        ]),
      }),
    );
    expect(
      await elicit(
        {
          serverName: "native",
          message: "Authorize native connection",
          mode: "url",
          url: "https://example.com/auth",
          elicitationId: "auth-test",
        },
        options,
      ),
    ).toEqual({ action: "accept" });
    const urlPrompt = vi.mocked(test.hooks.approve).mock.calls.at(-1)![0];
    expect(urlPrompt.url).toBe("https://example.com/auth");
    expect(urlPrompt.description).toBe("Authorize native connection\nhttps://example.com/auth");
    expect(urlPrompt.form).toBeUndefined();
    expect(urlPrompt.questions).toBeUndefined();
    // A schema without required is valid; untouched optional fields remain absent.
    expect(
      await elicit(
        {
          serverName: "native",
          message: "Optional only",
          requestedSchema: { type: "object", properties: { note: { type: "string" } } },
        },
        options,
      ),
    ).toEqual({ action: "accept", content: {} });
    await expect(
      elicit(
        {
          serverName: "native",
          message: "Unsupported constraint",
          mode: "form",
          requestedSchema: {
            type: "object",
            properties: { text: { type: "string", pattern: "^safe$" } },
          },
        },
        options,
      ),
    ).rejects.toThrow("pattern");
    expect(vi.mocked(test.hooks.approve).mock.calls.at(-1)![0].form?.errors?.join(" ")).toContain(
      "pattern",
    );
    test.hooks.approve = vi.fn(async () => ({ choice: "accept", answers: {} }));
    await expect(
      elicit(
        {
          serverName: "native",
          message: "Missing value",
          mode: "form",
          requestedSchema: {
            type: "object",
            properties: { enabled: { type: "boolean" } },
            required: ["enabled"],
          },
        },
        options,
      ),
    ).rejects.toThrow("required");
  }, 25_000);

  it("relays explicit native compaction, request and retry states without assistant content", async () => {
    const test = await fixture();
    test.input.allowDelegation = false;
    sdk.messages = [
      { type: "system", subtype: "status", status: "compacting" },
      { type: "system", subtype: "status", status: null },
      { type: "system", subtype: "api_retry", attempt: 1, max_retries: 3, error_status: 529 },
      { type: "system", subtype: "status", status: "requesting" },
      {
        type: "system",
        subtype: "status",
        status: null,
        compact_error: "Native compaction failed",
      },
    ];
    await new ClaudeAdapter(test.info).run(test.input, test.hooks);
    expect(test.events.filter((event) => event.type === "process-status")).toEqual([
      { type: "process-status", status: { phase: "compacting" } },
      { type: "process-status", status: null },
      { type: "process-status", status: { phase: "retrying" } },
      { type: "process-status", status: { phase: "requesting" } },
      { type: "process-status", status: null },
    ]);
    expect(test.events).toContainEqual(
      expect.objectContaining({
        type: "notice",
        topic: "compaction",
        status: "error",
        text: expect.stringContaining("Native compaction failed"),
      }),
    );
    expect(test.events.filter((event) => event.type === "text")).toEqual([
      { type: "text", text: "delegation-disabled", sourceId: "msg-1" },
    ]);
  }, 25_000);

  it("keeps retry episodes until root progress and retains native retry diagnostics after recovery", async () => {
    const test = await fixture();
    test.input.allowDelegation = false;
    sdk.messages = [
      { type: "system", subtype: "api_retry", attempt: 1, max_retries: 3, error_status: 529 },
      { type: "stream_event", event: { type: "ping" } },
      { type: "stream_event", event: { type: "message_delta", usage: { output_tokens: 12 } } },
      { type: "system", subtype: "status", status: "requesting" },
      { type: "system", subtype: "api_retry", attempt: 2, max_retries: 3, error_status: 503 },
      { type: "stream_event", event: { type: "message_start", message: { id: "recovered" } } },
      { type: "system", subtype: "api_retry", attempt: 1, error_status: 429 },
      {
        type: "assistant",
        error: "rate_limit",
        message: { content: [{ type: "text", text: "Native API error" }] },
      },
      {
        type: "stream_event",
        parent_tool_use_id: "child",
        event: { type: "message_start", message: { id: "child-response" } },
      },
    ];
    await new ClaudeAdapter(test.info).run(test.input, test.hooks);
    const notices = test.events.filter((event) => event.type === "notice");
    expect(notices.map((event) => [event.id, event.status])).toEqual([
      ["turn-test:retry:1", "running"],
      ["turn-test:retry:1", "running"],
      ["turn-test:retry:1", "completed"],
      ["turn-test:retry:2", "running"],
      ["turn-test:retry:2", "completed"],
    ]);
    expect(notices[2]?.text).toContain('"error_status":529');
    expect(notices[2]?.text).toContain('"error_status":503');
    const recovered = test.events.findIndex(
      (event) =>
        event.type === "notice" && event.id === "turn-test:retry:2" && event.status === "completed",
    );
    const apiError = test.events.findIndex(
      (event) => event.type === "text" && event.text === "Native API error",
    );
    expect(recovered).toBeGreaterThan(apiError);
  }, 25_000);

  it("coalesces manual compaction status and compact_boundary without persisting requesting chatter", async () => {
    const test = await fixture();
    test.input.allowDelegation = false;
    test.input.prompt = "/compact";
    sdk.commands = [
      { name: "compact", description: "Compact context", argumentHint: "", builtin: true },
    ];
    sdk.messages = [
      { type: "system", subtype: "status", status: "compacting" },
      { type: "system", subtype: "status", status: "compacting" },
      { type: "system", subtype: "status", status: null },
      { type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual" } },
      { type: "system", subtype: "status", status: "requesting" },
    ];
    await new ClaudeAdapter(test.info).run(test.input, test.hooks);
    expect(
      test.events.flatMap((event) =>
        event.type === "notice" ? [[event.id, event.topic, event.status]] : [],
      ),
    ).toEqual([
      ["turn-test:compaction:1", "compaction", "running"],
      ["turn-test:compaction:1", "compaction", "running"],
      ["turn-test:compaction:1", "compaction", "completed"],
    ]);
  }, 25_000);

  it("treats compact_error on the closing status as failure before any success transition", async () => {
    const test = await fixture();
    test.input.allowDelegation = false;
    sdk.messages = [
      { type: "system", subtype: "status", status: "compacting" },
      { type: "system", subtype: "status", status: null, compact_error: "Native summary failed" },
      { type: "system", subtype: "compact_boundary" },
      { type: "system", subtype: "notification", message: "Native recoverable notification" },
    ];
    await new ClaudeAdapter(test.info).run(test.input, test.hooks);
    expect(
      test.events.flatMap((event) =>
        event.type === "notice" && event.topic === "compaction" ? [[event.id, event.status]] : [],
      ),
    ).toEqual([
      ["turn-test:compaction:1", "running"],
      ["turn-test:compaction:1", "error"],
    ]);
    expect(test.events).toContainEqual({
      type: "notice",
      topic: "info",
      text: "Native recoverable notification",
    });
  }, 25_000);

  it.each([null, "requesting"] as const)(
    "honors a native failed compaction result without an error detail (status=%s)",
    async (status) => {
      const test = await fixture();
      test.input.allowDelegation = false;
      sdk.messages = [
        { type: "system", subtype: "status", status: "compacting" },
        { type: "system", subtype: "status", status, compact_result: "failed" },
        { type: "system", subtype: "compact_boundary" },
      ];
      await new ClaudeAdapter(test.info).run(test.input, test.hooks);
      expect(
        test.events.flatMap((event) =>
          event.type === "notice" && event.topic === "compaction" ? [[event.id, event.status]] : [],
        ),
      ).toEqual([
        ["turn-test:compaction:1", "running"],
        ["turn-test:compaction:1", "error"],
      ]);
    },
    25_000,
  );

  it.each([null, "requesting"] as const)(
    "does not infer compaction success from a closing status without a native outcome (status=%s)",
    async (status) => {
      const test = await fixture();
      test.input.allowDelegation = false;
      sdk.messages = [
        { type: "system", subtype: "status", status: "compacting" },
        { type: "system", subtype: "status", status },
      ];
      await new ClaudeAdapter(test.info).run(test.input, test.hooks);
      expect(
        test.events.flatMap((event) => (event.type === "notice" ? [event.status] : [])),
      ).toEqual(["running"]);
    },
    25_000,
  );

  it.each([true, false])(
    "retains an explicitly successful native compaction result (started=%s)",
    async (started) => {
      const test = await fixture();
      test.input.allowDelegation = false;
      sdk.messages = [
        ...(started ? [{ type: "system", subtype: "status", status: "compacting" }] : []),
        { type: "system", subtype: "status", status: null, compact_result: "success" },
        { type: "system", subtype: "compact_boundary" },
      ];
      await new ClaudeAdapter(test.info).run(test.input, test.hooks);
      expect(
        test.events.flatMap((event) => (event.type === "notice" ? [[event.id, event.status]] : [])),
      ).toEqual([
        ...(started ? [["turn-test:compaction:1", "running"]] : []),
        ["turn-test:compaction:1", "completed"],
      ]);
    },
    25_000,
  );

  it.each(["success", "error", "cancel"])(
    "does not infer unfinished compaction success from %s cleanup",
    async (outcome) => {
      const test = await fixture();
      test.input.allowDelegation = false;
      sdk.messages = [{ type: "system", subtype: "status", status: "compacting" }];
      if (outcome === "error")
        sdk.messages.push({
          type: "result",
          subtype: "error_during_execution",
          is_error: true,
          result: "Native terminal failure",
        });
      if (outcome === "cancel") {
        const controller = new AbortController();
        test.hooks.signal = controller.signal;
        test.hooks.event = (event) => {
          test.events.push(event);
          if (event.type === "notice" && event.topic === "compaction") controller.abort();
        };
      }
      const run = new ClaudeAdapter(test.info).run(test.input, test.hooks);
      if (outcome === "success") await run;
      else await expect(run).rejects.toThrow();
      expect(
        test.events.flatMap((event) => (event.type === "notice" ? [event.status] : [])),
      ).toEqual(["running"]);
    },
    25_000,
  );

  it("updates a native background task on its original tool while preserving arguments and results", async () => {
    const test = await fixture();
    test.input.allowDelegation = false;
    const args = {
      description: "Inspect the parser",
      prompt: "Find the exact cause",
      subagent_type: "Explore",
    };
    const common = { task_id: "task-native", run_id: "run-002", tool_use_id: "agent-tool" };
    sdk.messages = [
      {
        type: "assistant",
        message: {
          id: "native-agent",
          content: [{ type: "tool_use", id: "agent-tool", name: "Agent", input: args }],
        },
      },
      {
        type: "system",
        subtype: "task_started",
        ...common,
        task_type: "local_agent",
        description: args.description,
        prompt: args.prompt,
        subagent_type: "Explore",
        is_backgrounded: true,
      },
      {
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "agent-tool",
              content: "Background agent registered",
            },
          ],
        },
      },
      {
        type: "system",
        subtype: "task_progress",
        ...common,
        description: args.description,
        summary: "Inspecting the actual parser",
        usage: { total_tokens: 160, tool_uses: 2, duration_ms: 900 },
      },
      {
        type: "system",
        subtype: "task_notification",
        ...common,
        status: "completed",
        output_file: "agent-result.txt",
        summary: "Found the native cause",
        usage: { total_tokens: 260, tool_uses: 3, duration_ms: 1400 },
      },
      {
        type: "system",
        subtype: "task_progress",
        ...common,
        summary: "Late progress must not reopen task",
      },
    ];
    await new ClaudeAdapter(test.info).run(test.input, test.hooks);
    const tools = test.events.filter((event) => event.type === "tool");
    expect(new Set(tools.map((event) => event.id))).toEqual(new Set(["agent-tool"]));
    expect(tools).toHaveLength(5);
    expect(tools.map((event) => event.status)).toEqual([
      "running",
      "running",
      "running",
      "running",
      "completed",
    ]);
    expect(tools[1]?.input).toBe(JSON.stringify(args));
    expect(tools[3]?.input).toBe(JSON.stringify(args));
    const progress = JSON.parse(tools[3]!.output!);
    expect(progress.content).toEqual([{ type: "text", text: "Background agent registered" }]);
    expect(progress.native_task).toMatchObject({
      ...common,
      summary: "Inspecting the actual parser",
      usage: { total_tokens: 160, tool_uses: 2, duration_ms: 900 },
    });
    const finished = JSON.parse(tools[4]!.output!);
    expect(finished.content).toEqual(progress.content);
    expect(finished.native_task).toMatchObject({
      ...common,
      status: "completed",
      summary: "Found the native cause",
      output_file: "agent-result.txt",
    });
    expect(JSON.stringify(finished)).not.toContain("Late progress");
  }, 25_000);

  it("keeps unlinked task identity stable, ignores old runs and hides ambient task bookends", async () => {
    const test = await fixture();
    test.input.allowDelegation = false;
    sdk.messages = [
      {
        type: "system",
        subtype: "task_started",
        task_id: "unlinked",
        run_id: "run-002",
        task_type: "local_agent",
        description: "Native background task",
      },
      {
        type: "system",
        subtype: "task_progress",
        task_id: "unlinked",
        run_id: "run-002",
        tool_use_id: "late-link",
        summary: "Current native progress",
      },
      {
        type: "system",
        subtype: "task_notification",
        task_id: "unlinked",
        run_id: "run-001",
        status: "failed",
        summary: "Stale result",
      },
      {
        type: "system",
        subtype: "task_notification",
        task_id: "unlinked",
        run_id: "run-002",
        status: "stopped",
        reason: "worker_restart",
        summary: "Native task stopped",
      },
      {
        type: "system",
        subtype: "task_started",
        task_id: "ambient",
        ambient: true,
        description: "Background watcher",
      },
      {
        type: "system",
        subtype: "task_notification",
        task_id: "ambient",
        status: "completed",
        summary: "Watcher ended",
      },
    ];
    await new ClaudeAdapter(test.info).run(test.input, test.hooks);
    const tools = test.events.filter((event) => event.type === "tool");
    expect(tools).toHaveLength(3);
    expect(tools.map((event) => event.id)).toEqual([
      "task:unlinked",
      "task:unlinked",
      "task:unlinked",
    ]);
    expect(tools[2]?.status).toBe("error");
    expect(JSON.parse(tools[2]!.output!).native_task).toMatchObject({
      task_id: "unlinked",
      run_id: "run-002",
      tool_use_id: "late-link",
      status: "stopped",
      reason: "worker_restart",
    });
    expect(JSON.stringify(tools)).not.toContain("Stale result");
    expect(JSON.stringify(tools)).not.toContain("Background watcher");
  }, 25_000);

  it("returns delegation into the real MCP tool response and avoids duplicate streamed text", async () => {
    const test = await fixture();
    const image = path.join(test.input.cwd, "image.png");
    await writeFile(image, Buffer.from("png"));
    test.input.attachments.push({
      id: "image",
      name: "image.png",
      path: image,
      mimeType: "image/png",
      size: 3,
    });
    test.input.nativeSessionId = "resume-native";
    test.input.reasoningEffort = "high";
    sdk.messages = [
      { type: "stream_event", event: { type: "message_start", message: { id: "details" } } },
      {
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "thinking_delta", thinking: "streamed thought" },
        },
      },
      {
        type: "stream_event",
        event: {
          type: "content_block_start",
          index: 1,
          content_block: { type: "tool_use", id: "read", name: "Read" },
        },
      },
      {
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 1,
          delta: { type: "input_json_delta", partial_json: '{"path":' },
        },
      },
      {
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 1,
          delta: { type: "input_json_delta", partial_json: '"a.ts"}' },
        },
      },
      {
        type: "assistant",
        message: {
          id: "details",
          content: [
            { type: "thinking", thinking: "streamed thought" },
            { type: "tool_use", id: "read", name: "Read", input: { path: "a.ts" } },
          ],
        },
      },
      {
        type: "user",
        message: {
          content: [{ type: "tool_result", tool_use_id: "read", content: "file contents" }],
        },
      },
      {
        type: "assistant",
        message: {
          id: "screenshot",
          content: [{ type: "tool_use", id: "screenshot", name: "Screenshot", input: {} }],
        },
      },
      {
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "screenshot",
              is_error: true,
              content: [
                { type: "text", text: "screenshot taken before failure" },
                {
                  type: "image",
                  source: {
                    type: "base64",
                    media_type: "image/png",
                    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlWQAAAAASUVORK5CYII=",
                  },
                },
              ],
            },
          ],
        },
      },
      {
        type: "assistant",
        message: {
          id: "fallback",
          content: [{ type: "thinking", thinking: "unstreamed thought" }],
        },
      },
    ];
    const result = await new ClaudeAdapter(test.info).run(test.input, test.hooks);
    expect(result.text).toContain("child-result");
    expect(result.text.match(/child-result/g)).toHaveLength(1);
    expect(result.nativeSessionId).toBe("claude-native");
    expect(test.hooks.delegate).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: "claude-call", backend: "codex", task: "child" }),
    );
    expect(sdk.options?.resume).toBe("resume-native");
    expect(sdk.options?.effort).toBe("high");
    expect(sdk.setModel).toHaveBeenCalledWith("test-model");
    expect(sdk.applyFlagSettings).toHaveBeenCalledWith({ effortLevel: "high" });
    expect(test.events.filter((event) => event.type === "reasoning")).toEqual([
      { type: "reasoning", text: "streamed thought" },
      { type: "reasoning", text: "unstreamed thought" },
    ]);
    expect(test.events.filter((event) => event.type === "tool" && event.id === "read")).toEqual([
      { type: "tool", id: "read", name: "Read", input: "", status: "running" },
      { type: "tool", id: "read", name: "Read", input: '{"path":', status: "running" },
      { type: "tool", id: "read", name: "Read", input: '{"path":"a.ts"}', status: "running" },
      { type: "tool", id: "read", name: "Read", input: '{"path":"a.ts"}', status: "running" },
      { type: "tool", id: "read", name: "Read", output: "file contents", status: "completed" },
    ]);
    const screenshot = test.events.find(
      (event) => event.type === "tool" && event.id === "screenshot" && event.status === "error",
    );
    expect(screenshot).toMatchObject({ name: "Screenshot", status: "error" });
    expect(screenshot?.type === "tool" && JSON.parse(screenshot.output!)).toEqual({
      content: [
        { type: "text", text: "screenshot taken before failure" },
        {
          type: "image",
          source: {
            type: "base64",
            media_type: "image/png",
            data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlWQAAAAASUVORK5CYII=",
          },
        },
      ],
    });
    expect(test.events).toContainEqual({
      type: "usage",
      usage: { contextTokens: 3200, contextWindow: 200000, estimated: true },
    });
    expect(sdk.options?.pathToClaudeCodeExecutable).toBe(process.execPath);
    expect(JSON.stringify(sdk.submitted)).toContain('"type":"image"');
    expect(sdk.close).toHaveBeenCalled();
  }, 25_000);

  it("preserves structured native search and todo results without attaching ambiguous envelopes", async () => {
    const test = await fixture();
    const search = {
      query: "assistant-ui run activity",
      results: [
        {
          tool_use_id: "search-native",
          content: [
            { title: "Run activity", url: "https://www.assistant-ui.com/elements/run-activity" },
          ],
        },
      ],
      durationSeconds: 0.5,
    };
    const todos = {
      oldTodos: [],
      newTodos: [
        { content: "Verify adapter", status: "in_progress", activeForm: "Verifying adapter" },
      ],
    };
    sdk.messages = [
      {
        type: "assistant",
        message: {
          id: "native-tools",
          content: [
            {
              type: "tool_use",
              id: "search-native",
              name: "WebSearch",
              input: { query: search.query },
            },
            {
              type: "tool_use",
              id: "todo-native",
              name: "TodoWrite",
              input: { todos: todos.newTodos },
            },
          ],
        },
      },
      {
        type: "user",
        tool_use_result: search,
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "search-native",
              content: "Search returned sources",
            },
          ],
        },
      },
      {
        type: "user",
        tool_use_result: todos,
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "todo-native",
              content: [{ type: "text", text: "Todos updated" }],
            },
          ],
        },
      },
      {
        type: "user",
        tool_use_result: { ambiguous: true },
        message: {
          content: [
            { type: "tool_result", tool_use_id: "search-native", content: "Plain search" },
            { type: "tool_result", tool_use_id: "todo-native", content: "Plain todo" },
          ],
        },
      },
    ];
    await new ClaudeAdapter(test.info).run(test.input, test.hooks);
    const results = test.events.flatMap((event) =>
      event.type === "tool" && event.status === "completed" ? [event] : [],
    );
    expect(JSON.parse(results.find((event) => event.id === "search-native")!.output!)).toEqual({
      content: [{ type: "text", text: "Search returned sources" }],
      tool_use_result: search,
    });
    expect(JSON.parse(results.find((event) => event.id === "todo-native")!.output!)).toEqual({
      content: [{ type: "text", text: "Todos updated" }],
      tool_use_result: todos,
    });
    expect(results.slice(-2).map((event) => event.output)).toEqual(["Plain search", "Plain todo"]);
  }, 25_000);

  it("asks native questions and lets the host enforce child plan permissions", async () => {
    const test = await fixture();
    test.input.permissionMode = "plan";
    const result = await new ClaudeAdapter(test.info).run(test.input, test.hooks);
    expect(test.hooks.delegate).toHaveBeenCalled();
    expect(result.text).toContain("child-result");
    const answer = await sdk.options!.canUseTool!(
      "AskUserQuestion",
      { questions: [{ question: "Choice?", options: [{ label: "first" }] }] },
      { signal: test.hooks.signal, toolUseID: "question-id", requestId: "question-request" },
    );
    expect(answer).toEqual({
      behavior: "allow",
      updatedInput: {
        questions: [{ question: "Choice?", options: [{ label: "first" }] }],
        answers: { "Choice?": "first" },
      },
    });
  }, 25_000);

  it("reports native plan permissions to the host while inheriting defaults", async () => {
    const test = await fixture();
    test.input.model = "";
    test.input.permissionMode = "";
    sdk.nativePermission = "plan";
    const result = await new ClaudeAdapter(test.info).run(test.input, test.hooks);
    expect(sdk.options?.model).toBeUndefined();
    expect(sdk.options?.permissionMode).toBeUndefined();
    expect(sdk.options?.allowDangerouslySkipPermissions).toBeUndefined();
    expect(test.hooks.delegate).toHaveBeenCalled();
    expect(result.text).toContain("child-result");
  }, 25_000);

  it("resets resumed overrides to resolved CLI defaults before releasing the prompt", async () => {
    const test = await fixture();
    Object.assign(test.input, {
      model: "",
      permissionMode: "",
      reasoningEffort: "",
      nativeSessionId: "old-session",
    });
    await new ClaudeAdapter(test.info).run(test.input, test.hooks);
    expect(sdk.setModel).toHaveBeenCalledWith("cli-model");
    expect(sdk.setPermissionMode).toHaveBeenCalledWith("plan");
    expect(sdk.applyFlagSettings).toHaveBeenCalledWith({ effortLevel: "medium" });
  }, 25_000);

  it("starts the standard approval selection without bypassing permissions", async () => {
    const test = await fixture();
    test.input.permissionMode = "default";
    test.input.allowDelegation = false;
    await new ClaudeAdapter(test.info).run(test.input, test.hooks);
    expect(sdk.options?.permissionMode).toBe("default");
    expect(sdk.options?.allowDangerouslySkipPermissions).toBeUndefined();
    expect(sdk.setPermissionMode).not.toHaveBeenCalled();
    expect(test.input.permissionMode).toBe("default");
    expect(sdk.submitted?.message.content).toEqual([{ type: "text", text: "test prompt" }]);
  }, 25_000);

  it("resumes an explicit manual selection instead of inheriting a different CLI mode", async () => {
    const test = await fixture();
    Object.assign(test.input, {
      permissionMode: "default",
      nativeSessionId: "old-session",
      allowDelegation: false,
    });
    await new ClaudeAdapter(test.info).run(test.input, test.hooks);
    expect(sdk.options?.permissionMode).toBe("default");
    expect(sdk.setPermissionMode).toHaveBeenCalledWith("default");
    expect(sdk.resolveSettings).toHaveBeenCalledWith({
      cwd: test.input.cwd,
      settingSources: ["user", "project", "local"],
    });
    expect(sdk.filterEscalatingDefaultMode).toHaveBeenCalledWith(
      await sdk.resolveSettings.mock.results[0]!.value,
    );
  }, 25_000);

  it.each([
    { selected: "", expected: "default" },
    { selected: "acceptEdits", expected: "acceptEdits" },
  ])(
    "applies the trust-filtered CLI default without overriding the explicit '$selected' selection",
    async ({ selected, expected }) => {
      const test = await fixture();
      Object.assign(test.input, {
        model: "",
        permissionMode: selected,
        nativeSessionId: "old-session",
        allowDelegation: false,
      });
      const resolved: ResolvedSettings = {
        effective: { permissions: { defaultMode: "bypassPermissions" } },
        provenance: {},
        sources: [
          { source: "project", settings: { permissions: { defaultMode: "bypassPermissions" } } },
        ],
      };
      sdk.resolveSettings.mockResolvedValueOnce(resolved);
      sdk.filterEscalatingDefaultMode.mockReturnValueOnce({
        model: "filtered-cli-model",
        effortLevel: "low",
      });
      await new ClaudeAdapter(test.info).run(test.input, test.hooks);
      expect(sdk.filterEscalatingDefaultMode).toHaveBeenCalledWith(resolved);
      expect(sdk.setPermissionMode).toHaveBeenCalledWith(expected);
      expect(sdk.setModel).toHaveBeenCalledWith("filtered-cli-model");
      expect(sdk.applyFlagSettings).toHaveBeenCalledWith({ effortLevel: "low" });
      expect(sdk.options?.allowDangerouslySkipPermissions).toBeUndefined();
    },
    25_000,
  );
});
