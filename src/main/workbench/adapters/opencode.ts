import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { elicitationContent, elicitationForm } from "@/shared/elicitation";
import { isPermissionMode } from "@/shared/permissions";
import type { BackendInfo, SessionProcessStatus } from "@/shared/workbench";
import {
  type BackendAdapter,
  type BackendHooks,
  BackendNotices,
  type BackendRunInput,
  type BackendRunResult,
} from "../backend";
import { readBackendOptions } from "../options";
import { acpAutomaticChoice, isPermissionElicitation } from "../permission-policy";
import { acpDelegationBridge } from "./antigravity-delegation";
import { acpCommands, slashCommand } from "./commands";
import { prepareOpenCodePermissionPlugin } from "./opencode-permissions";
import {
  configureOpenCode,
  initializeOpenCode,
  opencodeError,
  opencodeOptions,
} from "./opencode-protocol";
import {
  array,
  cancelled,
  deferred,
  type JsonObject,
  JsonTransport,
  OwnedProcess,
  object,
  string,
  timeout,
} from "./process";
import { idleTransport, SessionHooks } from "./session-lifetime";
import { toolOutput } from "./tool-output";

function serialized(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value ?? {});
}

function childSession(value: JsonObject): string {
  return string(object(object(value._meta)["opencode/child-session"]).id);
}

function toolName(tool: JsonObject): string {
  if (tool.kind === "execute") return "bash";
  if (["edit", "delete", "move"].includes(string(tool.kind))) return "edit_file";
  return string(tool.title) || string(tool.kind) || "OpenCode tool";
}

function inputOf(tool: JsonObject): string | undefined {
  const diffs = array(tool.content)
    .map(object)
    .filter((item) => item.type === "diff");
  if (diffs.length) return JSON.stringify({ changes: diffs });
  if (tool.rawInput !== undefined) return serialized(tool.rawInput);
  const locations = array(tool.locations);
  return locations.length ? JSON.stringify({ locations }) : undefined;
}

function outputOf(tool: JsonObject): string | undefined {
  const content = array(tool.content)
    .map(object)
    .filter((item) => item.type === "content")
    .map((item) => object(item.content));
  const fallback =
    tool.rawOutput !== undefined
      ? serialized(tool.rawOutput)
      : content
          .map((item) => string(item.text))
          .filter(Boolean)
          .join("\n");
  return content.length
    ? toolOutput(content, fallback)
    : tool.rawOutput !== undefined
      ? fallback
      : undefined;
}

async function promptBlocks(input: BackendRunInput, capabilities: JsonObject) {
  const prompt: JsonObject[] = [{ type: "text", text: input.prompt }];
  for (const attachment of input.attachments.filter((item) => item.mimeType.startsWith("image/"))) {
    if (object(capabilities.promptCapabilities).image !== true)
      throw new Error("当前 OpenCode ACP 不支持图片输入，请升级 CLI。");
    prompt.push({
      type: "image",
      mimeType: attachment.mimeType,
      data: (await readFile(attachment.path)).toString("base64"),
      uri: pathToFileURL(attachment.path).href,
    });
  }
  return prompt;
}

/** Session-local config; never writes the user's OpenCode configuration. */
export function delegatedOpenCodeEnvironment(
  input: BackendRunInput,
  plugin?: string,
): NodeJS.ProcessEnv | undefined {
  const unified = isPermissionMode(input.permissionMode ?? "");
  if (!unified && (input.permissionCeiling === undefined || input.permissionCeiling === 2))
    return undefined;
  const existing = process.env.OPENCODE_CONFIG_CONTENT;
  const config = existing ? (JSON.parse(existing) as JsonObject) : {};
  if (!config || typeof config !== "object" || Array.isArray(config))
    throw new Error("OpenCode inline configuration is invalid.");
  const rule = (action: string, effect: string) => ({ action, resource: "*", effect });
  const rules = unified
    ? [rule("*", input.permissionMode === "full-access" ? "allow" : "ask")]
    : input.permissionCeiling === 0
      ? [
          rule("*", "deny"),
          ...["read", "glob", "grep", "list", "oint_*"].map((action) => rule(action, "allow")),
        ]
      : [rule("*", "ask")];
  const agent = input.agent || "build";
  const agents = object(config.agents);
  // Agent rules follow global rules in OpenCode. Override both for the selected agent.
  return {
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      ...config,
      permissions: rules,
      ...(plugin ? { plugins: [...array(config.plugins), plugin] } : {}),
      agents: { ...agents, [agent]: { ...object(agents[agent]), permissions: rules } },
    }),
  };
}

type PendingInteraction = "permission" | "question";

export class OpenCodeAdapter implements BackendAdapter {
  private process?: OwnedProcess;
  private transport?: JsonTransport;
  private nativeSessionId = "";
  private stopped = false;
  private readonly sessionHooks = new SessionHooks();
  private bridge?: Awaited<ReturnType<typeof acpDelegationBridge>>;
  private capabilities?: JsonObject;
  private session?: JsonObject;
  private readonly commands = new Map<string, unknown>();
  private keepAlive = false;
  private readonly interactions = new Map<unknown, PendingInteraction>();

  constructor(private readonly info: BackendInfo) {}

  async run(input: BackendRunInput, hooks: BackendHooks): Promise<BackendRunResult> {
    if (!this.info.path) throw new Error("未找到 OpenCode CLI (opencode)。");
    if (this.sessionHooks.busy) throw new Error("OpenCode 会话已在执行。");
    hooks.signal.throwIfAborted();
    const reusing = Boolean(this.process);
    if (input.keepAlive) this.sessionHooks.bind(hooks);
    this.keepAlive = Boolean(input.keepAlive);
    this.stopped = false;
    this.nativeSessionId = this.nativeSessionId || input.nativeSessionId || "";
    let bridge = this.bridge;
    let completed = false;
    let live = false;
    let delegationAllowed = false;
    let teamsAllowed = false;
    let hasProcessStatus = false;
    const commandUpdates = this.commands;
    const commandReady = deferred<unknown>();
    const abort = () => {
      void this.abort().catch(() => undefined);
    };
    hooks.signal.addEventListener("abort", abort, { once: true });
    try {
      if (!bridge && (input.allowDelegation || input.allowTeams))
        this.bridge = bridge = await acpDelegationBridge(
          "opencode",
          path.join(input.dataDir, "native", "opencode", input.sessionId),
          input.keepAlive ? this.sessionHooks.hooks : hooks,
          () => this.process,
          () => delegationAllowed,
          () => teamsAllowed,
          { delegation: input.allowDelegation, teams: Boolean(input.allowTeams) },
        );
      hooks.signal.throwIfAborted();
      const permissionPlugin =
        !this.process && isPermissionMode(input.permissionMode)
          ? await prepareOpenCodePermissionPlugin(
              path.join(input.dataDir, "native", "opencode", input.sessionId),
              input.permissionMode,
            )
          : undefined;
      this.process ??= await OwnedProcess.start(
        this.info.path,
        ["acp"],
        input.cwd,
        delegatedOpenCodeEnvironment(input, permissionPlugin?.url),
        input.keepAlive,
      );
      hooks.signal.throwIfAborted();
      if (this.stopped) throw cancelled();
      const rpc = this.transport ?? new JsonTransport(this.process, "acp");
      this.transport = rpc;
      const failed = deferred<never>();
      const tools = new Map<string, JsonObject>();
      const toolInputs = new Map<string, string>();
      const knownChildren = new Set<string>();
      const processStatuses = new Map<string, SessionProcessStatus>();
      const notices = new BackendNotices(input.turnId, hooks);
      let retryEpisode = 0;
      let retryKey = "";
      let text = "";
      let segment = 0;
      let lastWasText = false;
      const processStatus = (source: string, status: SessionProcessStatus | null) => {
        processStatuses.delete(source);
        if (status) processStatuses.set(source, status);
        hasProcessStatus = processStatuses.size > 0;
        hooks.event({
          type: "process-status",
          status: [...processStatuses.values()].at(-1) ?? null,
        });
      };
      const nativeProgress = () => {
        if (!retryKey) return;
        notices.set(retryKey, "retry", "completed");
        retryKey = "";
        // Real output has resumed, even if native retry-marker cleanup arrives later.
        if (live && processStatuses.has("retry")) processStatus("retry", null);
      };
      const rememberChild = (value: JsonObject) => {
        const id = childSession(value);
        if (id) knownChildren.add(id);
        return id;
      };
      const childSegments = new Map<string, { index: number; kind: "text" | "reasoning" }>();
      const publishTool = (update: JsonObject) => {
        const child = rememberChild(update);
        const rawId = string(update.toolCallId);
        if (!rawId) return;
        if (!child) nativeProgress();
        const id = child && !rawId.startsWith(`${child}:`) ? `${child}:${rawId}` : rawId;
        const previous = tools.get(id) ?? {};
        const tool = { ...previous, ...update };
        tools.set(id, tool);
        const toolInput = inputOf(update);
        if (toolInput !== undefined) toolInputs.set(id, toolInput);
        lastWasText = false;
        hooks.event({
          type: "tool",
          id,
          name: toolName(tool),
          input: toolInputs.get(id),
          output: outputOf(tool),
          ...(child
            ? {
                nativeAgent: {
                  id: child,
                  title:
                    string(object(object(tool._meta)["opencode/child-session"]).title) || undefined,
                },
              }
            : {}),
          status:
            tool.status === "completed"
              ? "completed"
              : tool.status === "failed"
                ? "error"
                : "running",
        });
      };
      const cancelInteraction = (id: unknown, kind: PendingInteraction) =>
        rpc.reply(
          id,
          kind === "permission" ? { outcome: { outcome: "cancelled" } } : { action: "cancel" },
        );

      rpc.onMessage = (message) => {
        const params = object(message.params);
        if (message.id !== undefined && message.method) {
          const method = string(message.method);
          const permission = method === "session/request_permission";
          const question = method === "elicitation/create";
          const toolCall = object(params.toolCall);
          const child = object(
            object(toolCall._meta)["opencode/child-session"] ??
              object(params._meta)["opencode/child-session"],
          );
          const childId = string(child.id);
          const belongs =
            params.sessionId === this.nativeSessionId ||
            (childId === params.sessionId &&
              (child.parentID === this.nativeSessionId ||
                knownChildren.has(string(child.parentID)))) ||
            knownChildren.has(string(params.sessionId));
          if (!live || !belongs || this.stopped || hooks.signal.aborted) {
            if (permission || question)
              cancelInteraction(message.id, permission ? "permission" : "question");
            else rpc.reject(message.id, "此会话当前不接受交互请求。");
            return;
          }
          if (childId) knownChildren.add(childId);
          if (!permission && !question) {
            rpc.reject(message.id, `暂不支持 OpenCode 请求 ${method}。`);
            failed.reject(new Error(`OpenCode CLI 请求了不支持的交互接口：${method}。`));
            return;
          }
          if (permission) publishTool(toolCall);
          const kind: PendingInteraction = permission ? "permission" : "question";
          this.interactions.set(message.id, kind);
          void (async () => {
            try {
              let reply: JsonObject;
              if (permission) {
                const options = array(params.options).map(object);
                const automatic = acpAutomaticChoice(
                  input.permissionMode,
                  toolCall,
                  options,
                  input.cwd,
                );
                const answer =
                  automatic !== undefined
                    ? { choice: automatic }
                    : await hooks.approve({
                        kind: "permission",
                        title: string(toolCall.title) || "OpenCode CLI 请求权限",
                        description: serialized(toolCall),
                        choices: options
                          .map((option) => ({
                            id: string(option.optionId),
                            label: string(option.name) || string(option.optionId),
                          }))
                          .filter((option) => option.id),
                      });
                const selected = options.find((option) => option.optionId === answer.choice);
                reply = {
                  outcome: selected
                    ? { outcome: "selected", optionId: selected.optionId }
                    : { outcome: "cancelled" },
                };
              } else {
                if (params.mode && params.mode !== "form")
                  throw new Error(`暂不支持 OpenCode 输入模式 ${string(params.mode)}。`);
                const schema = params.requestedSchema;
                const approvalForm = isPermissionElicitation(params);
                const answer =
                  approvalForm && input.permissionMode === "full-access"
                    ? { choice: "accept", answers: {} }
                    : await hooks.approve({
                        kind: approvalForm ? "permission" : "question",
                        title: "OpenCode CLI 请求输入",
                        description: string(params.message),
                        choices: [
                          { id: "accept", label: "提交" },
                          { id: "decline", label: "拒绝" },
                        ],
                        ...elicitationForm(schema),
                      });
                reply =
                  answer.choice === "accept"
                    ? { action: "accept", content: elicitationContent(schema, answer.answers) }
                    : { action: answer.choice === "cancel" ? "cancel" : "decline" };
              }
              if (!this.interactions.delete(message.id)) return;
              if (this.stopped || hooks.signal.aborted || !live)
                cancelInteraction(message.id, kind);
              else rpc.reply(message.id, reply);
            } catch (error) {
              if (this.interactions.delete(message.id)) cancelInteraction(message.id, kind);
              if (!this.stopped && !hooks.signal.aborted && live) failed.reject(error);
            }
          })().catch((error: unknown) => failed.reject(error));
          return;
        }
        if (message.method !== "session/update") return;
        const update = object(params.update);
        if (update.sessionUpdate === "available_commands_update") {
          commandUpdates.set(string(params.sessionId), update.availableCommands);
          if (params.sessionId === this.nativeSessionId) {
            commandReady.resolve(update.availableCommands);
            hooks.event({ type: "commands", ...acpCommands(update.availableCommands) });
          }
          return;
        }
        if (
          !live ||
          params.sessionId !== this.nativeSessionId ||
          this.stopped ||
          hooks.signal.aborted
        )
          return;
        const child = rememberChild(update);
        // Native child tools remain visible, but child messages, titles, model/mode
        // changes, lifecycle and token counts never replace the parent's answer.
        if (
          child &&
          update.sessionUpdate !== "tool_call" &&
          update.sessionUpdate !== "tool_call_update"
        ) {
          if (
            ["agent_message_chunk", "agent_thought_chunk"].includes(string(update.sessionUpdate))
          ) {
            const kind = update.sessionUpdate === "agent_message_chunk" ? "text" : "reasoning";
            const previous = childSegments.get(child);
            const index = previous ? previous.index + Number(previous.kind !== kind) : 0;
            childSegments.set(child, { index, kind });
            const chunk = string(object(update.content).text);
            if (chunk)
              hooks.event({
                type: "native-message",
                id: `${input.turnId}:${child}:${string(update.messageId) || index}:${kind}`,
                agentId: child,
                title:
                  string(object(object(update._meta)["opencode/child-session"]).title) || undefined,
                kind,
                text: chunk,
              });
          }
          return;
        }
        switch (update.sessionUpdate) {
          case "agent_message_chunk": {
            const chunk = string(object(update.content).text);
            if (!chunk) break;
            nativeProgress();
            if (!lastWasText) segment++;
            lastWasText = true;
            text += chunk;
            hooks.event({
              type: "text",
              text: chunk,
              sourceId: string(update.messageId) || `opencode:${input.turnId}:message:${segment}`,
            });
            break;
          }
          case "agent_thought_chunk":
            lastWasText = false;
            if (string(object(update.content).text)) {
              nativeProgress();
              hooks.event({ type: "reasoning", text: string(object(update.content).text) });
            }
            break;
          case "tool_call":
          case "tool_call_update":
            publishTool(update);
            break;
          case "session_info_update": {
            if (string(update.title).trim())
              hooks.event({ type: "session-title", title: string(update.title) });
            const meta = object(update._meta);
            if (Object.hasOwn(meta, "opencode/retry")) {
              const retry = object(meta["opencode/retry"]);
              if (meta["opencode/retry"]) {
                retryKey ||= `retry:${++retryEpisode}`;
                notices.set(
                  retryKey,
                  "retry",
                  "running",
                  string(object(retry.error).message) || JSON.stringify(retry),
                );
              }
              processStatus(
                "retry",
                meta["opencode/retry"]
                  ? { phase: "retrying", label: string(object(retry.error).message) || undefined }
                  : null,
              );
            }
            if (Object.hasOwn(meta, "opencode/compaction")) {
              const compaction = object(meta["opencode/compaction"]);
              processStatus(
                `compaction:${string(compaction.messageId)}`,
                compaction.status === "started" ? { phase: "compacting" } : null,
              );
              const status =
                compaction.status === "started"
                  ? "running"
                  : compaction.status === "completed"
                    ? "completed"
                    : compaction.status === "failed"
                      ? "error"
                      : ["cancelled", "aborted", "interrupted"].includes(string(compaction.status))
                        ? "interrupted"
                        : undefined;
              if (status)
                notices.set(
                  `compaction:${string(compaction.messageId)}`,
                  "compaction",
                  status,
                  string(object(compaction.error).message) || undefined,
                );
            }
            break;
          }
          case "config_option_update": {
            const mode = opencodeOptions(update).defaultAgent;
            if (mode) {
              delegationAllowed = input.allowDelegation;
              teamsAllowed = Boolean(input.allowTeams);
              hooks.event({ type: "effective-permission", permissionMode: "", agent: mode });
            }
            break;
          }
          case "current_mode_update":
            delegationAllowed = input.allowDelegation;
            teamsAllowed = Boolean(input.allowTeams);
            hooks.event({
              type: "effective-permission",
              permissionMode: "",
              agent: string(update.currentModeId),
            });
            break;
          case "plan":
            nativeProgress();
            lastWasText = false;
            hooks.event({
              type: "tool",
              id: `opencode:${input.turnId}:plan`,
              name: "update_plan",
              input: JSON.stringify({
                plan: array(update.entries).map((value) => {
                  const entry = object(value);
                  return { step: entry.content, status: entry.status };
                }),
              }),
              status: "completed",
            });
            break;
          case "usage_update": {
            const usage: { contextTokens?: number; contextWindow?: number } = {};
            if (typeof update.used === "number" && update.used >= 0)
              usage.contextTokens = update.used;
            if (typeof update.size === "number" && update.size > 0)
              usage.contextWindow = update.size;
            if (Object.keys(usage).length) hooks.event({ type: "usage", usage });
            break;
          }
        }
      };

      const capabilities = this.capabilities ?? (await initializeOpenCode(rpc));
      this.capabilities = capabilities;
      hooks.signal.throwIfAborted();
      if (this.stopped) throw cancelled();
      const sessionCapabilities = object(capabilities.sessionCapabilities);
      const method = !input.nativeSessionId
        ? "session/new"
        : sessionCapabilities.resume !== undefined
          ? "session/resume"
          : capabilities.loadSession === true
            ? "session/load"
            : "";
      if (!method) throw new Error("当前 OpenCode CLI 不支持恢复会话，请升级 CLI。");
      const session =
        this.session ??
        (await rpc.request(method, {
          cwd: input.cwd,
          mcpServers: bridge ? [bridge.config] : [],
          ...(input.nativeSessionId ? { sessionId: input.nativeSessionId } : {}),
        }));
      this.session = session;
      this.nativeSessionId = input.nativeSessionId || string(session.sessionId);
      if (!this.nativeSessionId) throw new Error("OpenCode CLI 未返回原生会话 ID。");
      const availableCommands =
        commandUpdates.get(this.nativeSessionId) ?? session.availableCommands;
      if (Array.isArray(availableCommands))
        hooks.event({ type: "commands", ...acpCommands(availableCommands) });
      // session/load history and configuration notifications are deliberately
      // excluded until the new prompt starts. Oint already has its own transcript.
      const nativeOptions = opencodeOptions(session);
      const defaults =
        !reusing &&
        input.nativeSessionId &&
        ((!input.model && nativeOptions.models.length > 0) ||
          (!input.agent && nativeOptions.agentModes?.length))
          ? await readBackendOptions("opencode", this.info.path, input.cwd, false, this.info)
          : undefined;
      await permissionPlugin?.verify();
      const configured = await configureOpenCode(
        rpc,
        this.nativeSessionId,
        session,
        {
          model: input.model,
          permissionMode: input.permissionMode,
          reasoningEffort: input.reasoningEffort,
          agent: input.agent,
        },
        defaults,
      );
      delegationAllowed = input.allowDelegation;
      teamsAllowed = Boolean(input.allowTeams);
      hooks.event({
        type: "effective-permission",
        permissionMode: "",
        agent: opencodeOptions(configured).defaultAgent,
      });
      hooks.signal.throwIfAborted();
      if (this.stopped) throw cancelled();
      const selectedCommand = slashCommand(input.prompt);
      if (selectedCommand) {
        const available =
          commandUpdates.get(this.nativeSessionId) ??
          session.availableCommands ??
          (await timeout(
            Promise.race([commandReady.promise, rpc.failed.promise]),
            5000,
            "CLI 未提供命令列表，请刷新后重试。 / Refresh the native command list.",
          ));
        if (
          !acpCommands(available).commands.some((command) => command.name === selectedCommand.name)
        )
          throw new Error(
            `/${selectedCommand.name} 不在 OpenCode 当前会话的可用命令中。 / This command is unavailable for the current OpenCode session.`,
          );
      }
      const prompt = await promptBlocks(input, capabilities);
      hooks.signal.throwIfAborted();
      // Empty OpenCode sessions may not survive detachment. Persist a newly
      // created native ID only once configuration and prompt preparation succeed.
      hooks.event({ type: "native-session", id: this.nativeSessionId });
      live = true;
      this.sessionHooks.startTurn();
      const result = await Promise.race([
        rpc
          .request(
            "session/prompt",
            { sessionId: this.nativeSessionId, prompt },
            24 * 60 * 60 * 1000,
          )
          .finally(() => this.sessionHooks.settleTurn()),
        rpc.failed.promise,
        failed.promise,
      ]);
      live = false;
      hasProcessStatus = false;
      hooks.event({ type: "process-status", status: null });
      if (hooks.signal.aborted || this.stopped || result.stopReason === "cancelled")
        throw cancelled();
      if (result.stopReason !== "end_turn")
        throw new Error(
          `OpenCode CLI 未完成本轮：${string(result.stopReason) || "缺少 stopReason"}。`,
        );
      // A native successful prompt result is evidence of recovery; mere retry
      // marker removal (also sent during failure cleanup) is not.
      nativeProgress();
      const nativeUsage = object(result.usage);
      const usage: {
        inputTokens?: number;
        outputTokens?: number;
        cachedInputTokens?: number;
        reasoningTokens?: number;
      } = {};
      for (const [native, field] of [
        ["inputTokens", "inputTokens"],
        ["outputTokens", "outputTokens"],
        ["cachedReadTokens", "cachedInputTokens"],
        ["thoughtTokens", "reasoningTokens"],
      ] as const) {
        if (typeof nativeUsage[native] === "number" && nativeUsage[native] >= 0)
          usage[field] = nativeUsage[native];
      }
      if (Object.keys(usage).length) hooks.event({ type: "usage", usage });
      if (!input.keepAlive && sessionCapabilities.close !== undefined)
        await rpc.request("session/close", { sessionId: this.nativeSessionId }, 5000);
      completed = true;
      return { text, nativeSessionId: this.nativeSessionId };
    } catch (error) {
      if (hooks.signal.aborted || this.stopped) throw cancelled();
      throw opencodeError(error);
    } finally {
      live = false;
      if (hasProcessStatus) hooks.event({ type: "process-status", status: null });
      hooks.signal.removeEventListener("abort", abort);
      if (input.keepAlive && this.process?.alive) {
        if (this.transport)
          idleTransport(this.transport, (message) => {
            const params = object(message.params);
            const update = object(params.update);
            if (update.sessionUpdate === "available_commands_update")
              this.commands.set(string(params.sessionId), update.availableCommands);
          });
        this.sessionHooks.release();
      } else
        try {
          if (completed) await this.process?.finish();
          else await this.process?.stop();
          this.process = undefined;
          this.transport = undefined;
        } finally {
          await bridge?.close();
          this.bridge = undefined;
          this.session = undefined;
          this.capabilities = undefined;
          this.sessionHooks.release();
          this.interactions.clear();
        }
    }
  }

  async abort(): Promise<void> {
    this.stopped = true;
    const rpc = this.transport;
    try {
      if (rpc && !this.process?.paused) {
        for (const [id, kind] of this.interactions)
          rpc.reply(
            id,
            kind === "permission" ? { outcome: { outcome: "cancelled" } } : { action: "cancel" },
          );
        this.interactions.clear();
        if (this.nativeSessionId) {
          rpc.send({ method: "session/cancel", params: { sessionId: this.nativeSessionId } });
          if (this.keepAlive) {
            await this.sessionHooks.waitForTurn(this.process);
            return;
          }
          await timeout(
            this.process?.exited.promise ?? Promise.resolve(),
            1500,
            "等待 OpenCode 取消。",
          ).catch(() => undefined);
        }
      }
    } finally {
      if (!this.keepAlive) await this.process?.stop();
    }
  }

  async dispose(): Promise<void> {
    await this.process?.stop();
    await this.bridge?.close();
    this.process = undefined;
    this.transport = undefined;
    this.bridge = undefined;
    this.session = undefined;
    this.capabilities = undefined;
    this.commands.clear();
    this.nativeSessionId = "";
    this.interactions.clear();
    this.sessionHooks.settleTurn();
    this.sessionHooks.release();
  }

  hasSession(): boolean {
    return this.process?.alive === true;
  }

  backgroundJob() {
    return this.process?.job;
  }
  canReuse() {
    return this.process?.running === true && Boolean(this.session) && this.sessionHooks.settled;
  }
}
