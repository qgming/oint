import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  createSdkMcpServer,
  type EffortLevel,
  filterEscalatingDefaultMode,
  getSessionInfo,
  type HookCallback,
  type PermissionMode,
  type Query,
  resolveSettings,
  type SDKMessage,
  type SDKUserMessage,
  tool,
} from "@anthropic-ai/claude-agent-sdk";
import { elicitationContent, elicitationForm } from "@/shared/elicitation";
import { isPermissionMode } from "@/shared/permissions";
import type { BackendInfo } from "@/shared/workbench";
import {
  type BackendAdapter,
  type BackendHooks,
  BackendNotices,
  type BackendRunInput,
  type BackendRunResult,
  DELEGATION_DESCRIPTION,
  DELEGATION_TOOL_NAME,
  ORCHESTRATION_INPUT,
  TEAM_DESCRIPTION,
  TEAM_INPUT,
  TEAM_TOOL_NAME,
} from "../backend";
import { executableCommand } from "../discovery";
import { isPermissionElicitation, permissionDecision } from "../permission-policy";
import { claudeQuery, claudeSpawnCommand, claudeSpawnEnvironment } from "./claude-command";
import { claudeCommands, slashCommand } from "./commands";
import { delegationInput, dispatchOrchestration, dispatchTeam, teamInput } from "./delegation";
import {
  array,
  deferred,
  type JsonObject,
  messageOf,
  OwnedProcess,
  object,
  spawnOwned,
  string,
  timeout,
} from "./process";
import { SessionHooks, SessionQueue } from "./session-lifetime";
import { toolOutput } from "./tool-output";

const mcpToolName = `mcp__oint__${DELEGATION_TOOL_NAME}`;
const mcpTeamToolName = `mcp__oint__${TEAM_TOOL_NAME}`;

/** Read the CLI's actual custom/AI title, never its prompt-based summary fallback. */
export async function readClaudeSessionTitle(
  nativeSessionId: string,
  cwd: string,
): Promise<string | undefined> {
  try {
    const metadata = await timeout(
      getSessionInfo(nativeSessionId, { dir: cwd }),
      1000,
      "Claude Code session title unavailable",
    );
    if (metadata?.sessionId !== nativeSessionId) return undefined;
    return metadata.customTitle?.trim() || undefined;
  } catch {
    // Missing metadata (including older CLIs) must not fail a model turn.
    return undefined;
  }
}

interface NativeTask {
  toolId: string;
  metadata: JsonObject;
  terminal: boolean;
  status: "running" | "completed" | "error";
}

export class ClaudeAdapter implements BackendAdapter {
  private process?: OwnedProcess;
  private query?: Query;
  private controller?: AbortController;
  private readonly sessionHooks = new SessionHooks();
  private inputQueue?: SessionQueue<SDKUserMessage>;
  private outputQueue?: SessionQueue<SDKMessage>;
  private keepAlive = false;

  constructor(private readonly info: BackendInfo) {}

  async run(input: BackendRunInput, hooks: BackendHooks): Promise<BackendRunResult> {
    if (!this.info.path) throw new Error("未找到 Claude Code CLI。");
    if (this.sessionHooks.busy) throw new Error("Claude Code 会话已在执行。");
    hooks.signal.throwIfAborted();
    const command = await executableCommand(this.info.path, []);
    const executable = command.args[0] || command.executable;
    const turnSignal = hooks.signal;
    if (input.keepAlive) hooks = this.sessionHooks.bind(hooks);
    this.keepAlive = Boolean(input.keepAlive);
    const controller = this.controller ?? new AbortController();
    this.controller = controller;
    const inputClosed = deferred<void>();
    const configurationReady = deferred<void>();
    let nativeSessionId = input.nativeSessionId;
    let sessionTitle = "";
    const refreshSessionTitle = async () => {
      if (!nativeSessionId || hooks.signal.aborted) return;
      const title = await readClaudeSessionTitle(nativeSessionId, input.cwd);
      if (title && title !== sessionTitle && !hooks.signal.aborted) {
        sessionTitle = title;
        hooks.event({ type: "session-title", title });
      }
    };
    let text = "";
    let resultSeen = false;
    let completed = false;
    const toolNames = new Map<string, string>();
    const toolInputs = new Map<string, string>();
    const toolResults = new Map<string, string>();
    const nativeTasks = new Map<string, NativeTask>();
    let processPhase: "compacting" | "retrying" | "requesting" | null = null;
    const notices = new BackendNotices(input.turnId, hooks);
    let compactionEpisode = 0;
    let compactionKey = "";
    let compactionBoundaryPending = "";
    let retryEpisode = 0;
    let retryKey = "";
    const blocks = new Map<string, string>();
    const thinkingBlocks = new Set<string>();
    const streamingTools = new Map<string, { id: string; name: string; input: string }>();
    let streamingMessageId = "";
    const abort = () => {
      void this.abort().catch(() => undefined);
    };
    hooks.signal.addEventListener("abort", abort, { once: true });

    const processStatus = (phase: typeof processPhase) => {
      processPhase = phase;
      hooks.event({ type: "process-status", status: phase ? { phase } : null });
    };
    const retryResumed = () => {
      if (!retryKey) return;
      notices.set(retryKey, "retry", "completed");
      retryKey = "";
      if (processPhase === "retrying") processStatus(null);
    };
    const taskForTool = (id: string) =>
      [...nativeTasks.values()].find((task) => task.toolId === id);
    const taskOutput = (task: NativeTask) => {
      const output = toolResults.get(task.toolId);
      let envelope: JsonObject = {};
      if (output !== undefined) {
        try {
          const parsed = object(JSON.parse(output));
          if (Array.isArray(parsed.content)) envelope = parsed;
          else envelope.content = [{ type: "text", text: output }];
        } catch {
          envelope.content = [{ type: "text", text: output }];
        }
      } else {
        const summary = string(task.metadata.summary);
        envelope.content = summary ? [{ type: "text", text: summary }] : [];
      }
      return JSON.stringify({ ...envelope, native_task: task.metadata });
    };
    const nativeTask = (message: JsonObject) => {
      const id = string(message.task_id);
      if (!id) return;
      let task = nativeTasks.get(id);
      const runId = string(message.run_id);
      const previousRunId = string(task?.metadata.run_id);
      // The SDK explicitly defines lexical ordering for successive task runs.
      if (runId && previousRunId && runId < previousRunId) return;
      const newRun = !!(runId && previousRunId && runId > previousRunId);
      if (task?.terminal && !newRun && message.subtype !== "task_notification") return;
      if (!task) {
        task = {
          toolId: string(message.tool_use_id) || `task:${id}`,
          metadata: {},
          terminal: false,
          status: "running",
        };
        nativeTasks.set(id, task);
      } else if (newRun) {
        task.metadata = { prompt: task.metadata.prompt };
        task.terminal = false;
        toolResults.delete(task.toolId);
      }
      for (const key of [
        "task_id",
        "run_id",
        "tool_use_id",
        "description",
        "subagent_type",
        "is_backgrounded",
        "spawn_depth",
        "parent_task_id",
        "task_type",
        "workflow_name",
        "prompt",
        "usage",
        "last_tool_name",
        "summary",
        "status",
        "reason",
        "output_file",
        "duration_ms",
        "resource_links",
        "skip_transcript",
        "ambient",
      ]) {
        if (message[key] !== undefined) task.metadata[key] = message[key];
      }
      task.terminal = message.subtype === "task_notification";
      task.status = task.terminal
        ? message.status === "completed"
          ? "completed"
          : "error"
        : "running";
      if (task.metadata.skip_transcript === true || task.metadata.ambient === true) return;
      const name =
        toolNames.get(task.toolId) ||
        (task.metadata.task_type === "local_agent" || task.metadata.subagent_type
          ? "Agent"
          : task.metadata.task_type === "local_bash"
            ? "Bash"
            : string(task.metadata.task_type) || "Task");
      hooks.event({
        type: "tool",
        id: task.toolId,
        name,
        input:
          toolInputs.get(task.toolId) ??
          JSON.stringify({
            description: task.metadata.description,
            prompt: task.metadata.prompt,
            subagent_type: task.metadata.subagent_type,
            task_type: task.metadata.task_type,
          }),
        output: taskOutput(task),
        status: task.status,
      });
    };

    const preTool: HookCallback = async (event) => {
      if (event.hook_event_name === "PreToolUse" && typeof event.permission_mode === "string")
        hooks.event({
          type: "effective-permission",
          permissionMode: isPermissionMode(input.permissionMode)
            ? input.permissionMode
            : event.permission_mode,
        });
      if (
        event.hook_event_name === "PreToolUse" &&
        isPermissionMode(input.permissionMode) &&
        event.tool_name !== "AskUserQuestion"
      ) {
        const decision = permissionDecision(
          input.permissionMode,
          { name: event.tool_name, input: event.tool_input },
          input.cwd,
        );
        // Run before native allow rules/acceptEdits, which otherwise skip canUseTool.
        return {
          hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision },
        };
      }
      return {};
    };
    const allowedTools: string[] = [];
    if (input.allowDelegation) allowedTools.push(mcpToolName);
    if (input.allowTeams) allowedTools.push(mcpTeamToolName);
    const server = allowedTools.length
      ? createSdkMcpServer({
          name: "oint",
          version: "2.0.0",
          alwaysLoad: true,
          timeout: 60_000,
          tools: [
            ...(input.allowDelegation
              ? [
                  tool(
                    DELEGATION_TOOL_NAME,
                    DELEGATION_DESCRIPTION,
                    ORCHESTRATION_INPUT.shape,
                    async (args, extra) => {
                      try {
                        // MCP supplies per-request identity; never use one shared PreToolUse slot.
                        const requestId = String(object(extra).requestId ?? randomUUID());
                        const text = await dispatchOrchestration(
                          hooks,
                          delegationInput(args, requestId),
                        );
                        return { content: [{ type: "text" as const, text }] };
                      } catch (error) {
                        return {
                          content: [{ type: "text" as const, text: messageOf(error) }],
                          isError: true,
                        };
                      }
                    },
                  ),
                ]
              : []),
            ...(input.allowTeams
              ? [
                  tool(TEAM_TOOL_NAME, TEAM_DESCRIPTION, TEAM_INPUT.shape, async (args) => {
                    try {
                      const text = await dispatchTeam(hooks, teamInput(args));
                      return { content: [{ type: "text" as const, text }] };
                    } catch (error) {
                      return {
                        content: [{ type: "text" as const, text: messageOf(error) }],
                        isError: true,
                      };
                    }
                  }),
                ]
              : []),
          ],
        })
      : undefined;

    try {
      const content: Exclude<SDKUserMessage["message"]["content"], string> = [
        { type: "text", text: input.prompt },
      ];
      for (const attachment of input.attachments) {
        if (!["image/png", "image/jpeg", "image/gif", "image/webp"].includes(attachment.mimeType))
          throw new Error(`Claude Code 不支持图片格式 ${attachment.mimeType}。`);
        content.push({
          type: "image",
          source: {
            type: "base64",
            media_type: attachment.mimeType as
              | "image/png"
              | "image/jpeg"
              | "image/gif"
              | "image/webp",
            data: (await readFile(attachment.path)).toString("base64"),
          },
        });
      }
      hooks.signal.throwIfAborted();
      await refreshSessionTitle();
      async function* prompt(): AsyncGenerator<SDKUserMessage> {
        await configurationReady.promise;
        if (controller.signal.aborted) return;
        yield {
          type: "user",
          message: { role: "user", content },
          parent_tool_use_id: null,
          session_id: input.nativeSessionId,
        };
        // Keep stdin open until we own process shutdown. A finite input stream
        // lets the native process exit before descendant cleanup can run.
        await inputClosed.promise;
      }
      this.outputQueue?.clear();
      if (input.keepAlive) this.inputQueue ??= new SessionQueue<SDKUserMessage>();
      const reusing = Boolean(this.query);
      const active =
        this.query ??
        claudeQuery({
          prompt: this.inputQueue ?? prompt(),
          options: {
            cwd: input.cwd,
            env: command.env,
            pathToClaudeCodeExecutable: executable,
            ...(input.model ? { model: input.model } : {}),
            ...(input.reasoningEffort ? { effort: input.reasoningEffort as EffortLevel } : {}),
            ...(input.nativeSessionId ? { resume: input.nativeSessionId } : {}),
            ...(input.permissionMode
              ? {
                  permissionMode: (input.permissionMode === "full-access"
                    ? "bypassPermissions"
                    : input.permissionMode === "auto-edit"
                      ? "acceptEdits"
                      : input.permissionMode === "ask-for-approval"
                        ? "default"
                        : input.permissionMode) as PermissionMode,
                }
              : {}),
            ...(["bypassPermissions", "full-access"].includes(input.permissionMode)
              ? { allowDangerouslySkipPermissions: true }
              : {}),
            settingSources: ["user", "project", "local"],
            includePartialMessages: true,
            abortController: controller,
            ...(server ? { mcpServers: { oint: server }, allowedTools } : {}),
            hooks: { PreToolUse: [{ hooks: [preTool], onFailure: "block" }] },
            spawnClaudeCodeProcess: (options) => {
              const spawn = claudeSpawnCommand(command, options);
              const child = spawnOwned(
                spawn.executable,
                spawn.args,
                options.cwd || input.cwd,
                claudeSpawnEnvironment(command, options),
                input.keepAlive,
              );
              this.process = new OwnedProcess(child);
              // The session owns this tree until explicit stop, including background tools.
              return child;
            },
            canUseTool: async (name, toolInput, options) => {
              hooks.signal.throwIfAborted();
              if (name === "AskUserQuestion") {
                const questions = array(toolInput.questions).map((value, index) => {
                  const question = object(value);
                  return {
                    id: String(index),
                    label: string(question.question) || string(question.header),
                    multiple: question.multiSelect === true,
                    options: array(question.options).map((option) => ({
                      id: string(object(option).label),
                      label: string(object(option).label),
                      description: string(object(option).description),
                    })),
                  };
                });
                const answer = await hooks.approve({
                  kind: "question",
                  title: "Claude Code 需要补充信息",
                  description: "",
                  choices: [
                    { id: "submit", label: "提交" },
                    { id: "cancel", label: "取消" },
                  ],
                  questions,
                });
                if (answer.choice === "cancel")
                  return { behavior: "deny", message: "用户取消了问题。" };
                const answers = Object.fromEntries(
                  questions.map((question) => [
                    question.label,
                    answer.answers?.[question.id]?.join(", ") || answer.text || "",
                  ]),
                );
                return { behavior: "allow", updatedInput: { ...toolInput, answers } };
              }
              if (
                permissionDecision(input.permissionMode, { name, input: toolInput }, input.cwd) ===
                "allow"
              )
                return { behavior: "allow", updatedInput: toolInput };
              const allowSession =
                Boolean(options.suggestions?.length) && !options.suppressAlwaysAllowRule;
              const answer = await hooks.approve({
                kind: "permission",
                title: options.title || `Claude Code 请求使用 ${name}`,
                description: [
                  options.description,
                  options.decisionReason,
                  JSON.stringify(toolInput, null, 2),
                ]
                  .filter(Boolean)
                  .join("\n"),
                choices: [
                  { id: "allow", label: "允许这次" },
                  ...(allowSession ? [{ id: "session", label: "允许本会话" }] : []),
                  { id: "deny", label: "拒绝" },
                ],
              });
              if (answer.choice !== "allow" && answer.choice !== "session")
                return {
                  behavior: "deny",
                  message: "用户拒绝了此操作。",
                  decisionClassification: "user_reject",
                };
              return {
                behavior: "allow",
                updatedInput: toolInput,
                ...(answer.choice === "session"
                  ? {
                      updatedPermissions: options.suggestions?.map((suggestion) => ({
                        ...suggestion,
                        destination: "session" as const,
                      })),
                    }
                  : {}),
                decisionClassification:
                  answer.choice === "session" ? "user_permanent" : "user_temporary",
              };
            },
            onElicitation: async (request) => {
              const permission = isPermissionElicitation(object(request));
              if (permission && input.permissionMode === "full-access")
                return { action: "accept", content: {} };
              const mode = string(object(request).mode);
              if (mode && !["form", "url"].includes(mode))
                throw new Error(
                  `暂不支持 Claude Code MCP 输入模式 ${mode}。 / Unsupported Claude Code MCP elicitation mode: ${mode}.`,
                );
              const urlMode = mode === "url";
              const schema = object(request).requestedSchema;
              const fields = urlMode ? {} : elicitationForm(schema);
              const answer = await hooks.approve({
                kind: permission ? "permission" : "question",
                title: "Claude Code MCP 请求输入",
                description: [string(object(request).message), string(object(request).url)]
                  .filter(Boolean)
                  .join("\n"),
                ...(urlMode && string(object(request).url)
                  ? { url: string(object(request).url) }
                  : {}),
                choices: [
                  { id: "accept", label: "提交" },
                  { id: "decline", label: "拒绝" },
                ],
                ...fields,
              });
              if (answer.choice !== "accept") return { action: "decline" };
              return {
                action: "accept",
                ...(urlMode ? {} : { content: elicitationContent(schema, answer.answers) }),
              };
            },
          },
        });
      this.query = active;
      if (input.keepAlive && !reusing) {
        const output = new SessionQueue<SDKMessage>();
        this.outputQueue = output;
        void this.process?.nativeExited.promise.then(() => {
          output.close(new Error("Claude Code CLI 已退出。"));
        });
        // Drain the SDK while idle as well: native background output must never
        // block on a full pipe or accumulate indefinitely between user turns.
        void (async () => {
          try {
            while (true) {
              const next = await active.next();
              if (next.done) break;
              if (next.value.type === "result") this.sessionHooks.settleTurn();
              if (this.sessionHooks.busy) output.push(next.value);
            }
            output.close();
          } catch (error) {
            output.close(error);
          }
        })();
      }
      if (hooks.signal.aborted) abort();
      const initialization = await active.initializationResult();
      if (Array.isArray(initialization.commands))
        hooks.event({ type: "commands", ...claudeCommands(initialization.commands) });
      const selectedCommand = slashCommand(input.prompt);
      if (
        selectedCommand &&
        Array.isArray(initialization.commands) &&
        !initialization.commands.some(
          (item) =>
            item.name === selectedCommand.name || item.aliases?.includes(selectedCommand.name),
        )
      )
        throw new Error(
          `/${selectedCommand.name} 不在 Claude Code 当前会话的原生命令列表中。请刷新命令列表。 / Refresh the native command list for this session.`,
        );
      if (!reusing && input.nativeSessionId) {
        const [initialized, resolved] = await Promise.all([
          Promise.resolve(initialization),
          resolveSettings({ cwd: input.cwd, settingSources: ["user", "project", "local"] }),
        ]);
        const settings = filterEscalatingDefaultMode(resolved);
        const model =
          input.model ||
          settings.env?.ANTHROPIC_MODEL ||
          process.env.ANTHROPIC_MODEL ||
          settings.model;
        const physicalModel =
          initialized.models.find((item) => item.value === (model || "default"))?.resolvedModel ||
          model ||
          "";
        const perModel = Object.entries(settings.modelSettings ?? {}).find(
          ([id]) =>
            physicalModel === id ||
            physicalModel.startsWith(`${id}[`) ||
            physicalModel.startsWith(`${id}-20`),
        )?.[1];
        // Apply before releasing the prompt; these are session-only control calls.
        await active.setModel(model);
        await active.setPermissionMode(
          ((input.permissionMode === "full-access"
            ? "bypassPermissions"
            : input.permissionMode === "auto-edit"
              ? "acceptEdits"
              : input.permissionMode === "ask-for-approval"
                ? "default"
                : input.permissionMode) ||
            settings.permissions?.defaultMode ||
            "default") as PermissionMode,
        );
        await active.applyFlagSettings({
          effortLevel: (input.reasoningEffort ||
            perModel?.effortLevel ||
            settings.effortLevel ||
            null) as EffortLevel | null,
        });
      }
      configurationReady.resolve();
      this.sessionHooks.startTurn();
      this.inputQueue?.push({
        type: "user",
        message: { role: "user", content },
        parent_tool_use_id: null,
        session_id: nativeSessionId,
      });
      const nativeMessageIds = new Map<string, string>();
      const nativeStreamedKinds = new Set<string>();
      let nativeEnvelope = 0;
      // Read explicitly: breaking for-await would call Query.return() and close
      // the root before the owned process-tree finalizer can stop descendants.
      while (true) {
        const next = await Promise.race([
          this.outputQueue ? this.outputQueue.next() : active.next(),
          ...(this.process ? [this.process.pauseLost.promise] : []),
        ]);
        if (next.done) break;
        const sdkMessage = next.value;
        hooks.signal.throwIfAborted();
        const message = object(sdkMessage);
        if (
          !message.parent_tool_use_id &&
          !message.agent_id &&
          string(message.session_id) &&
          message.session_id !== nativeSessionId
        ) {
          nativeSessionId = string(message.session_id);
          hooks.event({ type: "native-session", id: nativeSessionId });
        }
        if (message.type === "stream_event") {
          if (message.parent_tool_use_id) {
            const owner = string(message.parent_tool_use_id);
            const event = object(message.event);
            if (event.type === "message_start")
              nativeMessageIds.set(owner, string(object(event.message).id));
            const messageId = nativeMessageIds.get(owner) || "message";
            const blockKey = `${owner}:${messageId}:${String(event.index)}`;
            const nativeAgent = { id: owner, parentToolId: owner };
            if (event.type === "content_block_start") {
              const block = object(event.content_block);
              if (block.type === "tool_use") {
                const tool = { id: string(block.id), name: string(block.name), input: "" };
                streamingTools.set(blockKey, tool);
                toolNames.set(tool.id, tool.name);
                toolInputs.set(tool.id, tool.input);
                hooks.event({ type: "tool", ...tool, nativeAgent, status: "running" });
              }
            }
            if (event.type === "content_block_delta") {
              const delta = object(event.delta);
              if (["text_delta", "thinking_delta"].includes(string(delta.type))) {
                const kind = delta.type === "text_delta" ? "text" : "reasoning";
                nativeStreamedKinds.add(`${owner}:${messageId}:${kind}`);
                hooks.event({
                  type: "native-message",
                  id: `${blockKey}:${kind}`,
                  agentId: owner,
                  parentToolId: owner,
                  kind,
                  text: string(kind === "text" ? delta.text : delta.thinking),
                });
              } else if (delta.type === "input_json_delta") {
                const tool = streamingTools.get(blockKey);
                if (tool) {
                  tool.input += string(delta.partial_json);
                  toolInputs.set(tool.id, tool.input);
                  hooks.event({ type: "tool", ...tool, nativeAgent, status: "running" });
                }
              }
            }
            continue;
          }
          const event = object(message.event);
          if (
            ["message_start", "content_block_start", "content_block_delta"].includes(
              string(event.type),
            )
          )
            retryResumed();
          if (event.type === "message_start") streamingMessageId = string(object(event.message).id);
          const blockKey = `${streamingMessageId}:${String(event.index)}`;
          if (event.type === "content_block_start") {
            const block = object(event.content_block);
            if (block.type === "tool_use") {
              const tool = { id: string(block.id), name: string(block.name), input: "" };
              streamingTools.set(blockKey, tool);
              toolNames.set(tool.id, tool.name);
              toolInputs.set(tool.id, tool.input);
              hooks.event({ type: "tool", ...tool, status: "running" });
            }
          }
          if (event.type === "content_block_delta") {
            const delta = object(event.delta);
            if (delta.type === "text_delta") {
              const part = string(delta.text);
              text += part;
              const key = `${streamingMessageId}:${String(event.index)}`;
              blocks.set(key, (blocks.get(key) ?? "") + part);
              hooks.event({
                type: "text",
                text: part,
                ...(streamingMessageId ? { sourceId: streamingMessageId } : {}),
              });
            } else if (delta.type === "thinking_delta") {
              thinkingBlocks.add(blockKey);
              hooks.event({ type: "reasoning", text: string(delta.thinking) });
            } else if (delta.type === "input_json_delta") {
              const tool = streamingTools.get(blockKey);
              if (tool) {
                tool.input += string(delta.partial_json);
                toolInputs.set(tool.id, tool.input);
                hooks.event({ type: "tool", ...tool, status: "running" });
              }
            }
          }
        } else if (message.type === "assistant") {
          const body = object(message.message);
          if (
            !message.parent_tool_use_id &&
            !message.error &&
            !message.isApiErrorMessage &&
            array(body.content).length
          )
            retryResumed();
          const envelopeId = message.parent_tool_use_id
            ? string(message.uuid) || `envelope-${++nativeEnvelope}`
            : "";
          if (!message.parent_tool_use_id && body.usage) {
            const usage = object(body.usage);
            const inputTokens =
              Number(usage.input_tokens ?? 0) +
              Number(usage.cache_read_input_tokens ?? 0) +
              Number(usage.cache_creation_input_tokens ?? 0);
            hooks.event({
              type: "usage",
              usage: {
                inputTokens,
                outputTokens: Number(usage.output_tokens ?? 0),
                cachedInputTokens: Number(usage.cache_read_input_tokens ?? 0),
                contextTokens: inputTokens + Number(usage.output_tokens ?? 0),
                estimated: false,
              },
            });
          }
          for (const [index, value] of array(body.content).entries()) {
            const block = object(value);
            if (message.parent_tool_use_id && ["text", "thinking"].includes(string(block.type))) {
              const owner = string(message.parent_tool_use_id);
              const kind = block.type === "text" ? "text" : "reasoning";
              const messageId = string(body.id) || nativeMessageIds.get(owner) || "message";
              // The SDK may send one block per assistant envelope with the same
              // message id. Keep streamed blocks authoritative and retain every
              // fallback envelope instead of overwriting index zero repeatedly.
              if (!nativeStreamedKinds.has(`${owner}:${messageId}:${kind}`))
                hooks.event({
                  type: "native-message",
                  id: `${owner}:${messageId}:${envelopeId}:${index}:${kind}`,
                  agentId: owner,
                  parentToolId: owner,
                  kind,
                  text: string(kind === "text" ? block.text : block.thinking),
                  replace: true,
                });
            }
            if (
              block.type === "thinking" &&
              !message.parent_tool_use_id &&
              !thinkingBlocks.has(`${string(body.id)}:${index}`)
            ) {
              hooks.event({ type: "reasoning", text: string(block.thinking) });
            }
            if (block.type === "tool_use") {
              const id = string(block.id);
              const name = string(block.name);
              toolNames.set(id, name);
              toolInputs.set(id, JSON.stringify(block.input ?? {}));
              hooks.event({
                type: "tool",
                id,
                name,
                input: JSON.stringify(block.input ?? {}),
                status: "running",
                ...(message.parent_tool_use_id
                  ? {
                      nativeAgent: {
                        id: string(message.parent_tool_use_id),
                        parentToolId: string(message.parent_tool_use_id),
                      },
                    }
                  : {}),
              });
            } else if (
              block.type === "text" &&
              !message.parent_tool_use_id &&
              !blocks.has(`${string(body.id)}:${index}`)
            ) {
              // With partial messages some CLIs emit one block per assistant
              // envelope; any streamed text for that message is authoritative.
              const hasStreaming = [...blocks.keys()].some((key) =>
                key.startsWith(`${string(body.id)}:`),
              );
              if (!hasStreaming) {
                const part = string(block.text);
                text += part;
                hooks.event({
                  type: "text",
                  text: part,
                  ...(string(body.id) ? { sourceId: string(body.id) } : {}),
                });
              }
            }
          }
        } else if (message.type === "user") {
          const results = array(object(message.message).content).filter(
            (value) => object(value).type === "tool_result",
          );
          for (const value of results) {
            const block = object(value);
            const id = string(block.tool_use_id);
            const name = toolNames.get(id) || "tool";
            const output = toolOutput(
              block.content,
              typeof block.content === "string"
                ? block.content
                : array(block.content)
                    .map((part) => string(object(part).text))
                    .join("\n"),
            );
            // The SDK attaches structured native results to the envelope, not
            // to each tool_result block. Only associate an unambiguous result.
            const structured =
              results.length === 1 &&
              ["WebSearch", "TodoWrite"].includes(name) &&
              message.tool_use_result !== undefined
                ? message.tool_use_result
                : undefined;
            const nativeOutput =
              structured === undefined
                ? output
                : JSON.stringify({
                    content:
                      typeof block.content === "string"
                        ? [{ type: "text", text: block.content }]
                        : block.content,
                    tool_use_result: structured,
                  });
            toolResults.set(id, nativeOutput);
            const task = taskForTool(id);
            hooks.event({
              type: "tool",
              id,
              name,
              output: task ? taskOutput(task) : nativeOutput,
              status: block.is_error ? "error" : (task?.status ?? "completed"),
            });
          }
        } else if (message.type === "result") {
          resultSeen = true;
          if (processPhase) processStatus(null);
          if (message.is_error || message.subtype !== "success")
            throw new Error(
              string(message.result) ||
                array(message.errors).map(String).join("\n") ||
                "Claude Code 执行失败。",
            );
          if (!text && string(message.result)) {
            text = string(message.result);
            hooks.event({ type: "text", text, replace: true });
          }
          // Read the native /context summary; older CLIs can omit this capability.
          const context = await timeout(
            active.getContextUsage({ detail: "summary" }),
            3000,
            "Context unavailable",
          ).catch(() => undefined);
          if (context)
            hooks.event({
              type: "usage",
              usage: {
                contextTokens: context.totalTokens,
                contextWindow: context.maxTokens,
                estimated: true,
              },
            });
          break;
        } else if (message.type === "system") {
          if (message.subtype === "local_command_output" && typeof message.content === "string") {
            const output = string(message.content);
            text += output;
            hooks.event({ type: "text", text: output });
          }
          if (message.subtype === "commands_changed")
            hooks.event({ type: "commands", ...claudeCommands(message.commands) });
          if (
            ["task_started", "task_progress", "task_notification"].includes(string(message.subtype))
          )
            nativeTask(message);
          else if (message.subtype === "status") {
            // Native results outrank status transitions. Clearing the current
            // phase alone cannot prove success, and a failed result may omit detail.
            if (message.compact_result === "failed" || string(message.compact_error)) {
              compactionKey ||= compactionBoundaryPending || `compaction:${++compactionEpisode}`;
              notices.set(
                compactionKey,
                "compaction",
                "error",
                string(message.compact_error) || undefined,
              );
              compactionBoundaryPending = compactionKey;
              compactionKey = "";
            } else if (message.compact_result === "success") {
              const key =
                compactionKey || compactionBoundaryPending || `compaction:${++compactionEpisode}`;
              notices.set(key, "compaction", "completed");
              compactionBoundaryPending = key;
              compactionKey = "";
            } else if (message.status === "compacting") {
              compactionBoundaryPending = "";
              compactionKey ||= `compaction:${++compactionEpisode}`;
              notices.set(compactionKey, "compaction", "running");
            } else if (
              compactionKey &&
              (message.status === null || message.status === "requesting")
            ) {
              // Older CLIs confirm completion separately via compact_boundary.
              compactionBoundaryPending = compactionKey;
              compactionKey = "";
            }
            if (
              message.status === "compacting" ||
              message.status === "requesting" ||
              message.status === null
            )
              processStatus(message.status);
          } else if (message.subtype === "compact_boundary") {
            const key =
              compactionKey || compactionBoundaryPending || `compaction:${++compactionEpisode}`;
            notices.set(key, "compaction", "completed");
            compactionKey = "";
            compactionBoundaryPending = "";
            if (processPhase === "compacting") processStatus(null);
          } else if (message.subtype === "notification")
            hooks.event({ type: "notice", topic: "info", text: string(message.message) });
          else if (message.subtype === "api_retry") {
            retryKey ||= `retry:${++retryEpisode}`;
            notices.set(retryKey, "retry", "running", JSON.stringify(message));
            processStatus("retrying");
          } else if (message.subtype === "session_writes_lost")
            throw new Error("Claude Code 无法持久化当前原生会话。请检查磁盘与目录权限后重试。");
        }
      }
      if (!resultSeen) throw new Error("Claude Code 未返回完整的执行结果。");
      completed = true;
      return { text, nativeSessionId };
    } finally {
      turnSignal.removeEventListener("abort", abort);
      if (input.keepAlive && this.process?.alive) {
        await refreshSessionTitle();
        this.sessionHooks.release();
      } else {
        if (completed && !hooks.signal.aborted) await this.process?.finish();
        else await this.process?.stop();
        await refreshSessionTitle();
        inputClosed.resolve();
        configurationReady.resolve();
        this.clearSession();
      }
    }
  }

  async abort(): Promise<void> {
    if (this.query && !this.process?.paused)
      await timeout(this.query.interrupt(), 2000, "Claude Code 中断超时。").catch((error) => {
        if (this.keepAlive && this.process?.running) throw error;
      });
    if (this.keepAlive) return this.sessionHooks.waitForTurn(this.process);
    await this.process?.stop();
    this.controller?.abort();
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
    return this.process?.running === true && Boolean(this.query) && this.sessionHooks.settled;
  }

  private clearSession(): void {
    this.inputQueue?.close();
    this.outputQueue?.close();
    this.query?.close();
    this.controller?.abort();
    this.query = undefined;
    this.process = undefined;
    this.controller = undefined;
    this.inputQueue = undefined;
    this.outputQueue = undefined;
    this.sessionHooks.settleTurn();
    this.sessionHooks.release();
  }
}
