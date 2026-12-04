import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { BackendInfo } from "@/shared/workbench";
import {
  type BackendAdapter,
  type BackendHooks,
  type BackendRunInput,
  type BackendRunResult,
  DELEGATION_DESCRIPTION,
  DELEGATION_SCHEMA,
  DELEGATION_TOOL_NAME,
} from "../backend";
import { readPiDefaults } from "../options";
import { delegatePaused, delegationInput } from "./delegation";
import {
  array,
  cancelled,
  deferred,
  type JsonObject,
  JsonTransport,
  messageOf,
  OwnedProcess,
  object,
  string,
  timeout,
} from "./process";

/** Loaded by the user's Pi, not by Oint. No Pi runtime is embedded in Oint. */
export function piBridgeSource(token: string): string {
  return `export default function (pi) {
  pi.registerTool({
    name: ${JSON.stringify(DELEGATION_TOOL_NAME)},
    label: "Delegate to a CLI", description: ${JSON.stringify(DELEGATION_DESCRIPTION)},
    parameters: ${JSON.stringify(DELEGATION_SCHEMA)},
    executionMode: "sequential",
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      if (signal?.aborted) throw new Error("Delegation cancelled");
      const value = await ctx.ui.input(${JSON.stringify(`OINT_DELEGATE:${token}`)}, JSON.stringify({ ...params, requestId: toolCallId }));
      if (value === undefined) throw new Error("Delegation cancelled");
      const result = JSON.parse(value);
      return { content: [{ type: "text", text: value }], details: result, isError: result.status === "failed" };
    }
  });
}
`;
}

export function contentText(content: unknown): string {
  return array(content)
    .map((block) => string(object(block).text))
    .filter(Boolean)
    .join("\n");
}

export class PiAdapter implements BackendAdapter {
  private process?: OwnedProcess;
  private transport?: JsonTransport;
  private stopped = false;

  constructor(private readonly info: BackendInfo) {}

  async run(input: BackendRunInput, hooks: BackendHooks): Promise<BackendRunResult> {
    if (!this.info.path) throw new Error("未找到 Pi CLI。");
    if (this.process) throw new Error("Pi 会话已在执行。");
    this.stopped = false;
    hooks.signal.throwIfAborted();
    const token = randomUUID();
    const args = ["--mode", "rpc"];
    const defaults =
      input.nativeSessionFile && (!input.model || !input.reasoningEffort)
        ? await readPiDefaults(this.info.path, input.cwd, input.model)
        : undefined;
    const sessionDir = path.join(input.dataDir, "native", "pi", input.sessionId);
    await mkdir(sessionDir, { recursive: true });
    if (input.nativeSessionFile) args.push("--session", input.nativeSessionFile);
    else args.push("--session-dir", sessionDir);
    const model = input.model || defaults?.model;
    const effort = input.reasoningEffort || defaults?.reasoningEffort;
    if (defaults && (!model || !effort))
      throw new Error("无法读取 Pi 默认模型与思考强度。 / Could not resolve Pi defaults.");
    if (model) args.push("--model", model);
    if (effort) args.push("--thinking", effort);
    if (input.allowDelegation) {
      const bridge = path.join(sessionDir, "oint-delegate.mjs");
      await writeFile(bridge, piBridgeSource(token), "utf8");
      args.push("--extension", bridge);
    }
    hooks.signal.throwIfAborted();
    const process = await OwnedProcess.start(this.info.path, args, input.cwd);
    this.process = process;
    const transport = new JsonTransport(process, "pi");
    this.transport = transport;
    const done = deferred<void>();
    let text = "";
    let error = "";
    let nativeSessionId = input.nativeSessionId;
    let nativeSessionFile = input.nativeSessionFile;
    let streamedText = false;
    let streamedThinking = false;
    let completed = false;
    const abort = () => {
      void this.abort().catch((reason: unknown) => done.reject(reason));
    };
    hooks.signal.addEventListener("abort", abort, { once: true });
    if (hooks.signal.aborted) abort();

    transport.onMessage = (message) => {
      if (hooks.signal.aborted) return;
      switch (message.type) {
        case "message_start":
          streamedText = false;
          streamedThinking = false;
          break;
        case "message_update": {
          const event = object(message.assistantMessageEvent);
          if (event.type === "text_delta") {
            const delta = string(event.delta);
            text += delta;
            streamedText = true;
            hooks.event({ type: "text", text: delta });
          } else if (event.type === "thinking_delta") {
            streamedThinking = true;
            hooks.event({ type: "reasoning", text: string(event.delta) });
          }
          break;
        }
        case "message_end": {
          const messageBody = object(message.message);
          if (messageBody.role === "assistant") {
            if (!streamedThinking)
              for (const part of array(messageBody.content).map(object)) {
                if (part.type === "thinking")
                  hooks.event({ type: "reasoning", text: string(part.thinking) });
              }
            const usage = object(messageBody.usage);
            if (messageBody.usage)
              hooks.event({
                type: "usage",
                usage: {
                  inputTokens:
                    Number(usage.input ?? 0) +
                    Number(usage.cacheRead ?? 0) +
                    Number(usage.cacheWrite ?? 0),
                  outputTokens: Number(usage.output ?? 0),
                  cachedInputTokens: Number(usage.cacheRead ?? 0),
                  contextTokens: Number(usage.totalTokens ?? 0),
                  estimated: false,
                },
              });
            if (!streamedText) {
              const answer = contentText(messageBody.content);
              if (answer) {
                text += answer;
                hooks.event({ type: "text", text: answer });
              }
            }
            if (messageBody.stopReason === "error")
              error = string(messageBody.errorMessage) || "Pi 模型请求失败。";
            else if (messageBody.stopReason !== "aborted") error = "";
          }
          break;
        }
        case "tool_execution_start":
          hooks.event({
            type: "tool",
            id: string(message.toolCallId),
            name: string(message.toolName),
            input: JSON.stringify(message.args ?? {}),
            status: "running",
          });
          break;
        case "tool_execution_update":
          hooks.event({
            type: "tool",
            id: string(message.toolCallId),
            name: string(message.toolName),
            output: contentText(object(message.partialResult).content),
            status: "running",
          });
          break;
        case "tool_execution_end":
          hooks.event({
            type: "tool",
            id: string(message.toolCallId),
            name: string(message.toolName),
            output: contentText(object(message.result).content),
            status: message.isError ? "error" : "completed",
          });
          break;
        case "auto_retry_start":
          error = "";
          break;
        case "auto_retry_end":
          if (message.success === false) error = string(message.finalError) || "Pi 重试失败。";
          break;
        case "agent_settled":
          if (message.aborted) done.reject(cancelled());
          else done.resolve();
          break;
        case "extension_ui_request":
          void this.handleUi(message, input, hooks, token, process, transport).catch(
            (reason: unknown) => {
              hooks.event({ type: "notice", text: messageOf(reason) });
              try {
                transport.send({ type: "extension_ui_response", id: message.id, cancelled: true });
              } catch {
                /* process already stopped */
              }
            },
          );
          break;
      }
    };

    try {
      const state = await transport.request("get_state");
      const contextWindow = object(state.model).contextWindow;
      if (typeof contextWindow === "number")
        hooks.event({ type: "usage", usage: { contextWindow } });
      nativeSessionId = string(state.sessionId) || nativeSessionId;
      nativeSessionFile = string(state.sessionFile) || nativeSessionFile;
      if (nativeSessionId)
        hooks.event({ type: "native-session", id: nativeSessionId, file: nativeSessionFile });
      const images = await Promise.all(
        input.attachments.map(async (attachment) => ({
          type: "image",
          data: (await readFile(attachment.path)).toString("base64"),
          mimeType: attachment.mimeType,
        })),
      );
      hooks.signal.throwIfAborted();
      const response = await transport.request(
        "prompt",
        { message: input.prompt, ...(images.length ? { images } : {}) },
        60_000,
      );
      if (response.disposition !== "handled")
        await Promise.race([done.promise, transport.failed.promise]);
      hooks.signal.throwIfAborted();
      if (error) throw new Error(error);
      const finalState = await transport.request("get_state");
      const stats = await transport.request("get_session_stats", {}, 3000).catch(() => undefined);
      const context = object(stats?.contextUsage);
      if (typeof context.tokens === "number")
        hooks.event({
          type: "usage",
          usage: {
            contextTokens: context.tokens,
            contextWindow: Number(context.contextWindow),
            estimated: true,
          },
        });
      nativeSessionId = string(finalState.sessionId) || nativeSessionId;
      nativeSessionFile = string(finalState.sessionFile) || nativeSessionFile;
      if (nativeSessionId)
        hooks.event({ type: "native-session", id: nativeSessionId, file: nativeSessionFile });
      completed = true;
      return { text, nativeSessionId, nativeSessionFile };
    } finally {
      hooks.signal.removeEventListener("abort", abort);
      if (completed) await process.finish();
      else await process.stop();
      this.process = undefined;
      this.transport = undefined;
    }
  }

  private async handleUi(
    message: JsonObject,
    input: BackendRunInput,
    hooks: BackendHooks,
    token: string,
    process: OwnedProcess,
    transport: JsonTransport,
  ): Promise<void> {
    if (message.method === "input" && message.title === `OINT_DELEGATE:${token}`) {
      if (!input.allowDelegation) throw new Error("子代理不允许再次派遣。");
      const payload: unknown = JSON.parse(string(message.placeholder));
      const request = delegationInput(payload, string(object(payload).requestId));
      try {
        const result = await delegatePaused(process, hooks, request);
        transport.send({ type: "extension_ui_response", id: message.id, value: result });
      } catch (error) {
        if (hooks.signal.aborted) return;
        transport.send({
          type: "extension_ui_response",
          id: message.id,
          value: JSON.stringify({ status: "failed", text: messageOf(error) }),
        });
      }
      return;
    }
    if (message.method === "notify") {
      hooks.event({ type: "notice", text: string(message.message) });
      return;
    }
    if (!["select", "confirm", "input", "editor"].includes(string(message.method))) return;
    const options = array(message.options).map((label) => ({
      id: string(label),
      label: string(label),
    }));
    const answer = await hooks.approve({
      kind: "question",
      title: string(message.title) || "Pi 请求输入",
      description:
        string(message.message) || string(message.placeholder) || string(message.prefill),
      choices:
        message.method === "confirm"
          ? [
              { id: "yes", label: "是" },
              { id: "no", label: "否" },
            ]
          : options.length
            ? options
            : [
                { id: "submit", label: "提交" },
                { id: "cancel", label: "取消" },
              ],
      ...(["input", "editor"].includes(string(message.method))
        ? { questions: [{ id: "value", label: string(message.title) || "请输入" }] }
        : {}),
    });
    transport.send({
      type: "extension_ui_response",
      id: message.id,
      ...(answer.choice === "cancel"
        ? { cancelled: true }
        : message.method === "confirm"
          ? { confirmed: answer.choice === "yes" }
          : { value: answer.answers?.value?.join("\n") || answer.text || answer.choice }),
    });
  }

  async abort(): Promise<void> {
    if (this.stopped) {
      await this.process?.stop();
      return;
    }
    this.stopped = true;
    // Clear queued input before abort: Pi otherwise may start a queued turn.
    const transport = this.transport;
    if (transport && !this.process?.paused) {
      try {
        await timeout(
          (async () => {
            await transport.request("clear_queue", {}, 1500);
            await transport.request("abort", {}, 1500);
          })(),
          2500,
          "Pi 停止等待超时。",
        );
      } catch {
        /* A frozen or unresponsive process is terminated below. */
      }
    }
    await this.process?.stop();
  }

  async dispose(): Promise<void> {
    await this.process?.stop();
  }
}
