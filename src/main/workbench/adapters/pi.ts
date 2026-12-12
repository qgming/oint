import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { isPermissionMode } from "@/shared/permissions";
import type { BackendInfo, SessionProcessStatus } from "@/shared/workbench";
import {
  type BackendAdapter,
  type BackendHooks,
  BackendNotices,
  type BackendRunInput,
  type BackendRunResult,
  type BuiltinTools,
  DELEGATION_DESCRIPTION,
  DELEGATION_SCHEMA,
  DELEGATION_TOOL_NAME,
  TEAM_DESCRIPTION,
  TEAM_SCHEMA,
  TEAM_TOOL_NAME,
} from "../backend";
import { readPiDefaults } from "../options";
import { permissionDecision } from "../permission-policy";
import { piCommands, slashCommand } from "./commands";
import { delegationInput, dispatchOrchestration, dispatchTeam, teamInput } from "./delegation";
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
import { idleTransport, SessionHooks } from "./session-lifetime";
import { toolOutput } from "./tool-output";

function piDelegationTool(token: string): string {
  return `  pi.registerTool({
    name: ${JSON.stringify(DELEGATION_TOOL_NAME)},
    label: "Delegate to a CLI", description: ${JSON.stringify(DELEGATION_DESCRIPTION)},
    parameters: ${JSON.stringify(DELEGATION_SCHEMA)},
    executionMode: "parallel",
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      if (signal?.aborted) throw new Error("Delegation cancelled");
      const value = await ctx.ui.input(${JSON.stringify(`OINT_DELEGATE:${token}`)}, JSON.stringify({ ...params, requestId: toolCallId }));
      if (value === undefined) throw new Error("Delegation cancelled");
      const result = JSON.parse(value);
      return { content: [{ type: "text", text: value }], details: result, isError: result.status === "failed" };
    }
  });`;
}

function piTeamTool(token: string): string {
  return `  pi.registerTool({
    name: ${JSON.stringify(TEAM_TOOL_NAME)},
    label: "Team collaboration", description: ${JSON.stringify(TEAM_DESCRIPTION)},
    parameters: ${JSON.stringify(TEAM_SCHEMA)},
    executionMode: "parallel",
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      if (signal?.aborted) throw new Error("Team action cancelled");
      const value = await ctx.ui.input(${JSON.stringify(`OINT_TEAM:${token}`)}, JSON.stringify(params));
      if (value === undefined) throw new Error("Team action cancelled");
      const result = JSON.parse(value);
      return { content: [{ type: "text", text: value }], details: result, isError: false };
    }
  });`;
}

/** Loaded by the user's Pi, not by Oint. No Pi runtime is embedded in Oint. */
export function piBridgeSource(
  token: string,
  permissionMode = "",
  tools: BuiltinTools = { delegation: true, teams: true },
): string {
  const exempt = [
    tools.delegation ? JSON.stringify(DELEGATION_TOOL_NAME) : "",
    tools.teams ? JSON.stringify(TEAM_TOOL_NAME) : "",
  ]
    .filter(Boolean)
    .join(", ");
  return `export default function (pi) {
  const policy = ${JSON.stringify(permissionMode)};
  if (["oint-ask", "oint-read-only", "ask-for-approval", "auto-edit"].includes(policy))
    pi.on("session_start", (_event, ctx) => ctx.ui.notify(${JSON.stringify(`OINT_POLICY_READY:${token}`)}, "info"));
  if (["oint-ask", "oint-read-only", "ask-for-approval", "auto-edit"].includes(policy)) pi.on("tool_call", async (event, ctx) => {
    if ([${exempt}].includes(event.toolName)) return;
    if (policy === "oint-read-only") {
      if (!["read", "grep", "find", "ls"].includes(event.toolName)) return { block: true, reason: "Parent delegated a read-only task." };
      return;
    }
    const allowed = await ctx.ui.input(${JSON.stringify(`OINT_PERMISSION:${token}`)}, JSON.stringify({ name: event.toolName, input: event.input }));
    if (allowed !== "allow") return { block: true, reason: "User denied this tool." };
  });
${tools.delegation ? `\n${piDelegationTool(token)}\n` : ""}${tools.teams ? `\n${piTeamTool(token)}\n` : ""}
}
`;
}

export function contentText(content: unknown): string {
  return array(content)
    .map((block) => string(object(block).text))
    .filter(Boolean)
    .join("\n");
}

/** Read only a tracked session's bounded metadata; never launch Pi or scan its sessions. */
export async function readPiSessionTitle(
  nativeSessionFile: string,
  nativeSessionId: string,
): Promise<string | undefined> {
  if (!path.isAbsolute(nativeSessionFile) || !nativeSessionId) return undefined;
  try {
    const file = await open(nativeSessionFile, "r");
    try {
      const stat = await file.stat();
      if (!stat.isFile() || !stat.size) return undefined;
      const headerBuffer = Buffer.alloc(Math.min(stat.size, 64 * 1024));
      const headerRead = await file.read(headerBuffer, 0, headerBuffer.length, 0);
      const headerLine = headerBuffer
        .subarray(0, headerRead.bytesRead)
        .toString("utf8")
        .split("\n")
        .find((line) => line.trim());
      const header = object(JSON.parse(headerLine || "null"));
      if (header.type !== "session" || header.id !== nativeSessionId) return undefined;

      const tailStart = Math.max(0, stat.size - 4 * 1024 * 1024);
      // One preceding byte distinguishes a complete first line from a partial one.
      const readStart = Math.max(0, tailStart - 1);
      const tailBuffer = Buffer.alloc(stat.size - readStart);
      const tailRead = await file.read(tailBuffer, 0, tailBuffer.length, readStart);
      const tail = tailBuffer.subarray(0, tailRead.bytesRead);
      const firstLine = tailStart ? tail.indexOf(10) + 1 : 0;
      if (tailStart && !firstLine) return undefined;
      const lines = tail.subarray(firstLine).toString("utf8").split("\n");
      for (let index = lines.length - 1; index >= 0; index--) {
        try {
          const entry = object(JSON.parse(lines[index] || "null"));
          // Pi uses the last session_info entry, including an explicitly cleared name.
          if (entry.type === "session_info") return string(entry.name).trim() || undefined;
        } catch {
          // A concurrent append may leave the last JSON line incomplete.
        }
      }
    } finally {
      await file.close();
    }
  } catch {
    // Old, moved, or unavailable native metadata must not prevent opening Oint.
  }
  return undefined;
}

export class PiAdapter implements BackendAdapter {
  private process?: OwnedProcess;
  private transport?: JsonTransport;
  private stopped = false;
  private readonly sessionHooks = new SessionHooks();
  private readonly token = randomUUID();
  private policyReady = false;
  private keepAlive = false;

  constructor(private readonly info: BackendInfo) {}

  async run(input: BackendRunInput, hooks: BackendHooks): Promise<BackendRunResult> {
    if (!this.info.path) throw new Error("未找到 Pi CLI。");
    if (this.sessionHooks.busy) throw new Error("Pi 会话已在执行。");
    this.stopped = false;
    hooks.signal.throwIfAborted();
    const token = this.token;
    const reusing = Boolean(this.process);
    const args = ["--mode", "rpc"];
    const defaults =
      !reusing && input.nativeSessionFile && (!input.model || !input.reasoningEffort)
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
    if (
      !reusing &&
      (input.allowDelegation ||
        input.allowTeams ||
        input.permissionMode.startsWith("oint-") ||
        isPermissionMode(input.permissionMode))
    ) {
      const bridge = path.join(sessionDir, "oint-delegate.mjs");
      await writeFile(
        bridge,
        piBridgeSource(token, input.permissionMode, {
          delegation: input.allowDelegation,
          teams: Boolean(input.allowTeams),
        }),
        "utf8",
      );
      args.push("--extension", bridge);
    }
    hooks.signal.throwIfAborted();
    const process =
      this.process ??
      (await OwnedProcess.start(this.info.path, args, input.cwd, undefined, input.keepAlive));
    this.process = process;
    const transport = this.transport ?? new JsonTransport(process, "pi");
    this.transport = transport;
    if (input.keepAlive) this.sessionHooks.bind(hooks);
    this.keepAlive = Boolean(input.keepAlive);
    const done = deferred<void>();
    let policyReady = this.policyReady;
    let text = "";
    let error = "";
    let terminalRetryError = "";
    let nativeSessionId = input.nativeSessionId;
    let nativeSessionFile = input.nativeSessionFile;
    let sessionTitle = "";
    const receiveSessionTitle = (value: unknown) => {
      if (hooks.signal.aborted) return;
      const title = string(value).trim();
      if (title && title !== sessionTitle) {
        sessionTitle = title;
        hooks.event({ type: "session-title", title });
      }
    };
    let streamedText = false;
    let streamedThinking = false;
    let messageSequence = 0;
    let textSourceId: string | undefined;
    // Pi messages currently have no native ID. This turn-local key preserves
    // assistant message boundaries without claiming a native session identity.
    const messageSource = (message: JsonObject) =>
      string(message.id) || `pi:${input.turnId}:message:${++messageSequence}`;
    let completed = false;
    const processStatuses = new Map<string, SessionProcessStatus>();
    const notices = new BackendNotices(input.turnId, hooks);
    let compactionEpisode = 0;
    let compactionKey = "";
    let manualCompactionKey = "";
    let retryEpisode = 0;
    let retryKey = "";
    let summaryRetryKey = "";
    let resubmitKey = "";
    const processStatus = (source: string, status: SessionProcessStatus | null) => {
      processStatuses.delete(source);
      if (status) processStatuses.set(source, status);
      hooks.event({
        type: "process-status",
        status: [...processStatuses.values()].at(-1) ?? null,
      });
    };
    const abort = () => {
      void this.abort().catch((reason: unknown) => done.reject(reason));
    };
    hooks.signal.addEventListener("abort", abort, { once: true });
    if (hooks.signal.aborted) abort();

    transport.onMessage = (message) => {
      if (message.type === "agent_settled") {
        this.sessionHooks.settleTurn();
        if (hooks.signal.aborted) {
          done.reject(cancelled());
          return;
        }
      }
      if (hooks.signal.aborted) return;
      if (
        message.type === "extension_ui_request" &&
        message.method === "notify" &&
        message.message === `OINT_POLICY_READY:${token}`
      ) {
        policyReady = true;
        this.policyReady = true;
        return;
      }
      switch (message.type) {
        case "session_info_changed":
          receiveSessionTitle(message.name);
          break;
        case "message_start": {
          const body = object(message.message);
          if (
            (!body.role || body.role === "assistant") &&
            processStatuses.has("compaction-resubmit")
          ) {
            processStatus("compaction-resubmit", null);
            if (resubmitKey && !terminalRetryError) {
              notices.set(resubmitKey, "retry", "completed");
              resubmitKey = "";
            }
          }
          streamedText = false;
          streamedThinking = false;
          textSourceId = !body.role || body.role === "assistant" ? messageSource(body) : undefined;
          break;
        }
        case "message_update": {
          const event = object(message.assistantMessageEvent);
          if (event.type === "text_delta") {
            const delta = string(event.delta);
            text += delta;
            streamedText = true;
            textSourceId ??= messageSource(object(message.message));
            hooks.event({ type: "text", text: delta, sourceId: textSourceId });
          } else if (event.type === "thinking_delta") {
            streamedThinking = true;
            hooks.event({ type: "reasoning", text: string(event.delta) });
          }
          break;
        }
        case "message_end": {
          const messageBody = object(message.message);
          if (messageBody.role === "assistant") {
            textSourceId ??= messageSource(messageBody);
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
                hooks.event({ type: "text", text: answer, sourceId: textSourceId });
              }
            }
            if (messageBody.stopReason === "error")
              error = string(messageBody.errorMessage) || "Pi 模型请求失败。";
            else if (messageBody.stopReason && messageBody.stopReason !== "aborted") error = "";
            textSourceId = undefined;
            streamedText = false;
            streamedThinking = false;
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
        case "tool_execution_update": {
          const result = object(message.partialResult);
          hooks.event({
            type: "tool",
            id: string(message.toolCallId),
            name: string(message.toolName),
            output: toolOutput(result.content, contentText(result.content), result.details),
            status: "running",
          });
          break;
        }
        case "tool_execution_end": {
          const result = object(message.result);
          hooks.event({
            type: "tool",
            id: string(message.toolCallId),
            name: string(message.toolName),
            output: toolOutput(result.content, contentText(result.content), result.details),
            status: message.isError ? "error" : "completed",
          });
          break;
        }
        case "auto_compaction_start":
        case "compaction_start":
          compactionKey ||= manualCompactionKey || `compaction:${++compactionEpisode}`;
          notices.set(compactionKey, "compaction", "running");
          processStatus("compaction", { phase: "compacting" });
          break;
        case "auto_compaction_end":
        case "compaction_end": {
          const key = compactionKey || manualCompactionKey || `compaction:${++compactionEpisode}`;
          const diagnostic = string(message.errorMessage);
          const status = message.aborted ? "interrupted" : diagnostic ? "error" : "completed";
          // The explicit compact RPC must itself succeed before claiming success.
          if (!manualCompactionKey || status !== "completed")
            notices.set(key, "compaction", status, diagnostic || undefined);
          if (summaryRetryKey) {
            notices.set(summaryRetryKey, "retry", status, diagnostic || undefined);
            summaryRetryKey = "";
          }
          if (!manualCompactionKey) compactionKey = "";
          processStatus("compaction", null);
          if (message.willRetry === true && !message.aborted) {
            resubmitKey ||= `retry:compaction-resubmit:${++retryEpisode}`;
            notices.set(resubmitKey, "retry", "running", diagnostic || undefined);
            processStatus("compaction-resubmit", { phase: "retrying" });
          }
          break;
        }
        case "auto_retry_start":
          retryKey ||= `retry:${++retryEpisode}`;
          notices.set(retryKey, "retry", "running", string(message.errorMessage) || undefined);
          processStatus("retry", {
            phase: "retrying",
            ...(string(message.errorMessage) ? { label: string(message.errorMessage) } : {}),
          });
          break;
        case "auto_retry_end":
          processStatus("retry", null);
          if (message.success === false && !message.aborted)
            terminalRetryError = error = string(message.finalError) || "Pi 重试失败。";
          if (retryKey && (message.aborted || typeof message.success === "boolean")) {
            notices.set(
              retryKey,
              "retry",
              message.aborted ? "interrupted" : message.success ? "completed" : "error",
              string(message.finalError) || undefined,
            );
            retryKey = "";
          }
          if (message.success === true && !message.aborted && !terminalRetryError) error = "";
          break;
        case "summarization_retry_scheduled":
          summaryRetryKey ||= `retry:summary:${++retryEpisode}`;
          notices.set(
            summaryRetryKey,
            "retry",
            "running",
            string(message.errorMessage) || undefined,
          );
          processStatus("summary-retry", {
            phase: "retrying",
            ...(string(message.errorMessage) ? { label: string(message.errorMessage) } : {}),
          });
          break;
        case "summarization_retry_attempt_start":
          summaryRetryKey ||= `retry:summary:${++retryEpisode}`;
          notices.set(summaryRetryKey, "retry", "running");
          processStatus("summary-retry", {
            phase: message.source === "compaction" ? "compacting" : "retrying",
          });
          break;
        case "summarization_retry_finished":
          processStatus("summary-retry", null);
          if (summaryRetryKey && (message.aborted || typeof message.success === "boolean")) {
            notices.set(
              summaryRetryKey,
              "retry",
              message.aborted ? "interrupted" : message.success ? "completed" : "error",
              string(message.errorMessage) || undefined,
            );
            summaryRetryKey = "";
          }
          break;
        case "extension_error":
          if (string(message.error))
            hooks.event({ type: "notice", topic: "extension", text: string(message.error) });
          break;
        case "agent_settled":
          if (processStatuses.size) {
            processStatuses.clear();
            hooks.event({ type: "process-status", status: null });
          }
          if (message.aborted) done.reject(cancelled());
          else done.resolve();
          break;
        case "extension_ui_request":
          void this.handleUi(message, input, hooks, token, transport).catch((reason: unknown) => {
            hooks.event({ type: "notice", topic: "extension", text: messageOf(reason) });
            try {
              transport.send({ type: "extension_ui_response", id: message.id, cancelled: true });
            } catch {
              /* process already stopped */
            }
          });
          break;
      }
    };

    try {
      const state = await transport.request("get_state");
      // Pi binds extensions and emits session_start before accepting RPC commands.
      if (
        ["oint-ask", "oint-read-only", "ask-for-approval", "auto-edit"].includes(
          input.permissionMode,
        ) &&
        !policyReady
      )
        throw new Error(
          "Pi 未加载统一权限扩展，请升级 CLI 后重试。 / Pi did not load the permission policy extension.",
        );
      const contextWindow = object(state.model).contextWindow;
      if (typeof contextWindow === "number")
        hooks.event({ type: "usage", usage: { contextWindow } });
      nativeSessionId = string(state.sessionId) || nativeSessionId;
      nativeSessionFile = string(state.sessionFile) || nativeSessionFile;
      if (nativeSessionId)
        hooks.event({ type: "native-session", id: nativeSessionId, file: nativeSessionFile });
      receiveSessionTitle(state.sessionName);
      const command = slashCommand(input.prompt);
      const commands = command ? await transport.request("get_commands", {}, 10_000) : undefined;
      if (commands) hooks.event({ type: "commands", ...piCommands(commands.commands) });
      if (
        command &&
        command.name !== "compact" &&
        !array(commands?.commands).some((value) => object(value).name === command.name)
      )
        throw new Error(
          `/${command.name} 未在 Pi RPC 的可用命令列表中。终端界面命令请在 Pi 终端中使用。 / This command is not available through Pi RPC.`,
        );
      const images = await Promise.all(
        input.attachments.map(async (attachment) => ({
          type: "image",
          data: (await readFile(attachment.path)).toString("base64"),
          mimeType: attachment.mimeType,
        })),
      );
      hooks.signal.throwIfAborted();
      if (
        command?.name === "compact" &&
        !array(commands?.commands).some((value) => object(value).name === "compact")
      ) {
        if (images.length) throw new Error("/compact 不接受图片附件。");
        compactionKey = manualCompactionKey = "compaction:manual";
        notices.set(manualCompactionKey, "compaction", "running");
        hooks.event({ type: "process-status", status: { phase: "compacting" } });
        this.sessionHooks.startTurn();
        const result = await transport
          .request(
            "compact",
            command.arguments ? { customInstructions: command.arguments } : {},
            300_000,
          )
          .finally(() => this.sessionHooks.settleTurn());
        hooks.signal.throwIfAborted();
        notices.set(manualCompactionKey, "compaction", "completed");
        hooks.event({ type: "process-status", status: null });
        if (string(result.summary)) {
          text = string(result.summary);
          hooks.event({ type: "text", text });
        }
      } else {
        this.sessionHooks.startTurn();
        const response = await transport.request(
          "prompt",
          { message: input.prompt, ...(images.length ? { images } : {}) },
          60_000,
        );
        if (response.disposition === "handled") this.sessionHooks.settleTurn();
        else await Promise.race([done.promise, transport.failed.promise]);
      }
      hooks.signal.throwIfAborted();
      if (terminalRetryError || error) throw new Error(terminalRetryError || error);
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
      receiveSessionTitle(finalState.sessionName);
      completed = true;
      return { text, nativeSessionId, nativeSessionFile };
    } catch (error) {
      if (manualCompactionKey)
        notices.set(
          manualCompactionKey,
          "compaction",
          hooks.signal.aborted || this.stopped ? "interrupted" : "error",
          hooks.signal.aborted || this.stopped ? undefined : messageOf(error),
        );
      throw error;
    } finally {
      hooks.signal.removeEventListener("abort", abort);
      if (input.keepAlive && process.alive) {
        idleTransport(transport);
        this.sessionHooks.release();
      } else {
        if (completed) await process.finish();
        else await process.stop();
        this.clearSession();
      }
    }
  }

  private async handleUi(
    message: JsonObject,
    input: BackendRunInput,
    hooks: BackendHooks,
    token: string,
    transport: JsonTransport,
  ): Promise<void> {
    if (message.method === "input" && message.title === `OINT_PERMISSION:${token}`) {
      const operation = object(JSON.parse(string(message.placeholder)));
      const decision = permissionDecision(
        input.permissionMode,
        { name: string(operation.name), input: operation.input },
        input.cwd,
      );
      const answer =
        decision === "allow"
          ? { choice: "allow" }
          : await hooks.approve({
              kind: "permission",
              title: `Pi 请求使用 ${string(operation.name)}`,
              description: JSON.stringify(operation.input, null, 2),
              choices: [
                { id: "allow", label: "允许这次" },
                { id: "deny", label: "拒绝" },
              ],
            });
      hooks.signal.throwIfAborted();
      transport.send({
        type: "extension_ui_response",
        id: message.id,
        value: answer.choice === "allow" ? "allow" : "deny",
      });
      return;
    }
    if (message.method === "input" && message.title === `OINT_DELEGATE:${token}`) {
      if (!input.allowDelegation) throw new Error("子代理不允许再次派遣。");
      const payload: unknown = JSON.parse(string(message.placeholder));
      const request = delegationInput(payload, string(object(payload).requestId));
      try {
        const result = await dispatchOrchestration(hooks, request);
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
    if (message.method === "input" && message.title === `OINT_TEAM:${token}`) {
      if (!input.allowTeams) throw new Error("团队工具未启用。");
      const payload: unknown = JSON.parse(string(message.placeholder));
      try {
        const result = await dispatchTeam(hooks, teamInput(payload));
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
      hooks.event({ type: "notice", topic: "info", text: string(message.message) });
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

  async steer(text: string): Promise<boolean> {
    if (!this.transport || this.stopped) return false;
    const response = await this.transport.request("steer", { message: text }, 15_000);
    if (response.success === false)
      throw new Error(string(response.error) || "Pi 拒绝了引导消息。");
    return true;
  }

  async abort(): Promise<void> {
    if (this.stopped) {
      if (this.keepAlive) return this.sessionHooks.waitForTurn(this.process);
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
      } catch (error) {
        if (this.keepAlive && this.process?.running) throw error;
        /* A frozen or unresponsive process is terminated below. */
      }
    }
    if (this.keepAlive) return this.sessionHooks.waitForTurn(this.process);
    await this.process?.stop();
  }

  async dispose(): Promise<void> {
    await this.process?.stop();
    this.clearSession();
  }

  hasSession(): boolean {
    return this.process?.alive === true;
  }

  backgroundJob() {
    return this.process?.job;
  }
  canReuse() {
    return this.process?.running === true && this.sessionHooks.settled;
  }

  private clearSession(): void {
    this.process = undefined;
    this.transport = undefined;
    this.policyReady = false;
    this.sessionHooks.settleTurn();
    this.sessionHooks.release();
  }
}
