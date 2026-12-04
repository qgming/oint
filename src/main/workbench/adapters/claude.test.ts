import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Options, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BackendInfo } from "@/shared/workbench";
import type { BackendEvent, BackendHooks, BackendRunInput } from "../backend";

const sdk = vi.hoisted(() => ({
  options: undefined as Options | undefined,
  prompt: undefined as AsyncIterable<SDKUserMessage> | undefined,
  submitted: undefined as SDKUserMessage | undefined,
  tool: undefined as ((args: unknown) => Promise<{ content: { text: string }[] }>) | undefined,
  close: vi.fn(),
  nativePermission: undefined as string | undefined,
  setModel: vi.fn(async () => undefined),
  setPermissionMode: vi.fn(async () => undefined),
  applyFlagSettings: vi.fn(async () => undefined),
  messages: [] as unknown[],
}));
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  resolveSettings: async () => ({
    model: "cli-model",
    effortLevel: "medium",
    permissions: { defaultMode: "plan" },
  }),
  filterEscalatingDefaultMode: (settings: unknown) => settings,
  tool: (
    _name: string,
    _description: string,
    _schema: unknown,
    handler: (args: unknown) => Promise<{ content: { text: string }[] }>,
  ) => {
    sdk.tool = handler;
    return handler;
  },
  createSdkMcpServer: () => ({ name: "oint", type: "sdk" }),
  query: ({ prompt, options }: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => {
    sdk.options = options;
    sdk.prompt = prompt;
    const child = options.spawnClaudeCodeProcess!({
      command: process.execPath,
      args: ["-e", "setInterval(()=>{},1000)"],
      cwd: options.cwd,
      env: process.env,
      signal: new AbortController().signal,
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
          ? await sdk.tool!({ backend: "codex", task: "child" })
          : { content: [{ text: "delegation-disabled" }] };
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
      initializationResult: async () => ({ models: [] }),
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
    expect(test.events).toContainEqual({
      type: "usage",
      usage: { contextTokens: 3200, contextWindow: 200000, estimated: true },
    });
    expect(sdk.options?.pathToClaudeCodeExecutable).toBe(process.execPath);
    expect(JSON.stringify(sdk.submitted)).toContain('"type":"image"');
    expect(sdk.close).toHaveBeenCalled();
  }, 25_000);

  it("asks native questions and denies delegation in plan mode", async () => {
    const test = await fixture();
    test.input.permissionMode = "plan";
    const result = await new ClaudeAdapter(test.info).run(test.input, test.hooks);
    expect(test.hooks.delegate).not.toHaveBeenCalled();
    expect(result.text).toBe("delegation-disabled");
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

  it("inherits native model and permission defaults and enforces the CLI's plan mode", async () => {
    const test = await fixture();
    test.input.model = "";
    test.input.permissionMode = "";
    sdk.nativePermission = "plan";
    const result = await new ClaudeAdapter(test.info).run(test.input, test.hooks);
    expect(sdk.options?.model).toBeUndefined();
    expect(sdk.options?.permissionMode).toBeUndefined();
    expect(sdk.options?.allowDangerouslySkipPermissions).toBeUndefined();
    expect(test.hooks.delegate).not.toHaveBeenCalled();
    expect(result.text).toBe("delegation-disabled");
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
});
