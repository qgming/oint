import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isPermissionMode } from "@/shared/permissions";
import type { BackendInfo } from "@/shared/workbench";
import type { BackendAdapter, BackendHooks, BackendRunInput, BackendRunResult } from "../backend";
import { readBackendOptions } from "../options";
import { acpAutomaticChoice } from "../permission-policy";
import { antigravityDelegationBridge } from "./antigravity-delegation";
import { startAntigravity } from "./antigravity-launch";
import {
  antigravityError,
  antigravityOptions,
  configureAntigravity,
  initializeAntigravity,
} from "./antigravity-protocol";
import { acpCommands, slashCommand } from "./commands";
import {
  array,
  cancelled,
  deferred,
  type JsonObject,
  JsonTransport,
  type OwnedProcess,
  object,
  string,
  timeout,
} from "./process";
import { idleTransport, SessionHooks } from "./session-lifetime";
import { toolOutput } from "./tool-output";

function serialized(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value ?? {});
}

function toolName(tool: JsonObject): string {
  if (tool.kind === "execute") return "run_command";
  if (tool.kind === "edit" || tool.kind === "delete" || tool.kind === "move") return "edit_file";
  return string(tool.title) || string(tool.kind) || "Antigravity tool";
}

function outputOf(tool: JsonObject): string | undefined {
  if (tool.rawOutput !== undefined) return serialized(tool.rawOutput);
  if (!Array.isArray(tool.content)) return undefined;
  const content = array(tool.content)
    .map(object)
    .filter((item) => item.type === "content")
    .map((item) => object(item.content));
  const text = content
    .map((item) => string(item.text))
    .filter(Boolean)
    .join("\n");
  return toolOutput(content, text);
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

async function promptBlocks(
  input: BackendRunInput,
  capabilities: JsonObject,
): Promise<JsonObject[]> {
  const prompt: JsonObject[] = [{ type: "text", text: input.prompt }];
  for (const attachment of input.attachments.filter((item) => item.mimeType.startsWith("image/"))) {
    if (object(capabilities.promptCapabilities).image !== true)
      throw new Error("当前 Antigravity CLI 的 ACP 接口不支持图片输入。");
    prompt.push({
      type: "image",
      mimeType: attachment.mimeType,
      data: (await readFile(attachment.path)).toString("base64"),
      uri: pathToFileURL(attachment.path).href,
    });
  }
  return prompt;
}

export class AntigravityAdapter implements BackendAdapter {
  private process?: OwnedProcess;
  private transport?: JsonTransport;
  private nativeSessionId = "";
  private stopped = false;
  private readonly sessionHooks = new SessionHooks();
  private bridge?: Awaited<ReturnType<typeof antigravityDelegationBridge>>;
  private capabilities?: JsonObject;
  private session?: JsonObject;
  private readonly commands = new Map<string, unknown>();
  private keepAlive = false;
  private readonly permissions = new Set<unknown>();

  constructor(private readonly info: BackendInfo) {}

  async run(input: BackendRunInput, hooks: BackendHooks): Promise<BackendRunResult> {
    if (!this.info.path) throw new Error("未找到 Antigravity CLI (agy)。");
    if (this.sessionHooks.busy) throw new Error("Antigravity 会话已在执行。");
    hooks.signal.throwIfAborted();
    const reusing = Boolean(this.process);
    if (input.keepAlive) this.sessionHooks.bind(hooks);
    this.keepAlive = Boolean(input.keepAlive);
    this.stopped = false;
    this.nativeSessionId = this.nativeSessionId || input.nativeSessionId || "";
    let bridge = this.bridge;
    let completed = false;
    let delegationAllowed = false;
    let teamsAllowed = false;
    const abort = () => {
      void this.abort().catch(() => undefined);
    };
    hooks.signal.addEventListener("abort", abort, { once: true });
    try {
      if (!bridge && (input.allowDelegation || input.allowTeams))
        this.bridge = bridge = await antigravityDelegationBridge(
          path.join(input.dataDir, "native", "antigravity", input.sessionId),
          input.keepAlive ? this.sessionHooks.hooks : hooks,
          () => this.process,
          () => delegationAllowed,
          () => teamsAllowed,
          { delegation: input.allowDelegation, teams: Boolean(input.allowTeams) },
        );
      hooks.signal.throwIfAborted();
      const process =
        this.process ??
        (await startAntigravity(
          this.info.path,
          input.cwd,
          this.info,
          input.permissionMode,
          input.keepAlive,
        ));
      this.process = process;
      hooks.signal.throwIfAborted();
      if (this.stopped) throw cancelled();
      const rpc = this.transport ?? new JsonTransport(process, "acp");
      this.transport = rpc;
      const failed = deferred<never>();
      const tools = new Map<string, JsonObject>();
      const commandUpdates = this.commands;
      const commandReady = deferred<unknown>();
      let live = false;
      let text = "";
      let segment = 0;
      let lastWasText = false;
      const publishTool = (update: JsonObject) => {
        const id = string(update.toolCallId);
        if (!id) return;
        const previous = tools.get(id) ?? {};
        const tool = { ...previous, ...update };
        tools.set(id, tool);
        lastWasText = false;
        hooks.event({
          type: "tool",
          id,
          name: toolName(tool),
          input: inputOf(tool),
          output: outputOf(tool),
          status:
            tool.status === "completed"
              ? "completed"
              : tool.status === "failed"
                ? "error"
                : "running",
        });
      };
      rpc.onMessage = (message) => {
        const params = object(message.params);
        if (message.id !== undefined && message.method) {
          if (
            !live ||
            params.sessionId !== this.nativeSessionId ||
            this.stopped ||
            hooks.signal.aborted
          ) {
            if (message.method === "session/request_permission")
              rpc.reply(message.id, { outcome: { outcome: "cancelled" } });
            else rpc.reject(message.id, "此会话当前不接受交互请求。");
            return;
          }
          if (message.method !== "session/request_permission") {
            rpc.reject(message.id, `暂不支持 Antigravity 请求 ${string(message.method)}。`);
            failed.reject(
              new Error(`Antigravity CLI 请求了不支持的交互接口：${string(message.method)}。`),
            );
            return;
          }
          publishTool(object(params.toolCall));
          this.permissions.add(message.id);
          void (async () => {
            try {
              const options = array(params.options).map(object);
              const automatic = acpAutomaticChoice(
                input.permissionMode,
                object(params.toolCall),
                options,
                input.cwd,
              );
              const answer =
                automatic !== undefined
                  ? { choice: automatic }
                  : await hooks.approve({
                      kind: "permission",
                      title: string(object(params.toolCall).title) || "Antigravity CLI 请求权限",
                      description: serialized(params.toolCall),
                      choices: options
                        .map((item) => ({
                          id: string(item.optionId),
                          label: string(item.name) || string(item.optionId),
                        }))
                        .filter((item) => item.id),
                    });
              if (!this.permissions.delete(message.id)) return;
              const selected = options.find((item) => item.optionId === answer.choice);
              rpc.reply(message.id, {
                outcome:
                  selected && !this.stopped && !hooks.signal.aborted
                    ? { outcome: "selected", optionId: selected.optionId }
                    : { outcome: "cancelled" },
              });
            } catch (error) {
              if (this.permissions.delete(message.id))
                rpc.reply(message.id, { outcome: { outcome: "cancelled" } });
              if (!this.stopped && !hooks.signal.aborted) failed.reject(error);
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
        switch (update.sessionUpdate) {
          case "agent_message_chunk": {
            const chunk = string(object(update.content).text);
            if (!chunk) break;
            if (!lastWasText) segment++;
            lastWasText = true;
            text += chunk;
            hooks.event({
              type: "text",
              text: chunk,
              sourceId:
                string(update.messageId) || `antigravity:${input.turnId}:message:${segment}`,
            });
            break;
          }
          case "agent_thought_chunk":
            lastWasText = false;
            if (string(object(update.content).text))
              hooks.event({ type: "reasoning", text: string(object(update.content).text) });
            break;
          case "tool_call":
          case "tool_call_update":
            publishTool(update);
            break;
          case "session_info_update":
            if (string(update.title).trim())
              hooks.event({ type: "session-title", title: string(update.title) });
            break;
          case "config_option_update": {
            delegationAllowed = input.allowDelegation;
            teamsAllowed = Boolean(input.allowTeams);
            const permissionMode = antigravityOptions(update).defaultPermission;
            if (permissionMode) hooks.event({ type: "effective-permission", permissionMode });
            break;
          }
          case "current_mode_update":
            delegationAllowed = input.allowDelegation;
            teamsAllowed = Boolean(input.allowTeams);
            if (string(update.currentModeId))
              hooks.event({
                type: "effective-permission",
                permissionMode: string(update.currentModeId),
              });
            break;
          case "plan":
            lastWasText = false;
            hooks.event({
              type: "tool",
              id: `antigravity:${input.turnId}:plan`,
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
      const capabilities = this.capabilities ?? (await initializeAntigravity(rpc, this.info));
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
      if (!method) throw new Error("当前 Antigravity CLI 不支持恢复会话，请升级 CLI。");
      const session =
        this.session ??
        (await rpc.request(method, {
          cwd: input.cwd,
          mcpServers: bridge ? [bridge.config] : [],
          ...(input.nativeSessionId ? { sessionId: input.nativeSessionId } : {}),
        }));
      this.session = session;
      this.nativeSessionId = input.nativeSessionId || string(session.sessionId);
      if (!this.nativeSessionId) throw new Error("Antigravity CLI 未返回原生会话 ID。");
      hooks.event({ type: "native-session", id: this.nativeSessionId });
      const commands = commandUpdates.get(this.nativeSessionId) ?? session.availableCommands;
      if (commands !== undefined) hooks.event({ type: "commands", ...acpCommands(commands) });
      // Oint already owns history. Replay during session/load must not enter the new turn.
      const nativeOptions = antigravityOptions(session);
      const controlledMode = nativeOptions.permissionModes.find(
        (mode) => mode.id === "default",
      )?.id;
      if (
        isPermissionMode(input.permissionMode) &&
        nativeOptions.permissionModes.length &&
        !controlledMode
      )
        throw new Error("Antigravity CLI 未提供可供统一权限控制的 default 模式。");
      const defaults =
        !reusing &&
        input.nativeSessionId &&
        ((!input.model && nativeOptions.models.length > 0) ||
          (!input.permissionMode && nativeOptions.permissionModes.length > 0) ||
          (!input.reasoningEffort && nativeOptions.defaultReasoningEffort))
          ? await readBackendOptions("antigravity", this.info.path, input.cwd, false, this.info)
          : undefined;
      const defaultModel = defaults?.models.find(
        (model) => model.id === (input.model || defaults.defaultModel),
      );
      const configured = await configureAntigravity(rpc, this.nativeSessionId, session, {
        model: input.model || defaults?.defaultModel || "",
        permissionMode: isPermissionMode(input.permissionMode)
          ? (controlledMode ?? "")
          : input.permissionMode || defaults?.defaultPermission || "",
        reasoningEffort:
          input.reasoningEffort ||
          (defaultModel ? defaultModel.defaultReasoningEffort : defaults?.defaultReasoningEffort),
      });
      delegationAllowed = input.allowDelegation;
      teamsAllowed = Boolean(input.allowTeams);
      const permissionMode = antigravityOptions(configured).defaultPermission;
      if (permissionMode) hooks.event({ type: "effective-permission", permissionMode });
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
            `/${selectedCommand.name} 不在 Antigravity 当前会话的可用命令中。 / This command is unavailable for the current Antigravity session.`,
          );
      }
      const prompt = await promptBlocks(input, capabilities);
      hooks.signal.throwIfAborted();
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
      if (hooks.signal.aborted || this.stopped || result.stopReason === "cancelled")
        throw cancelled();
      if (result.stopReason !== "end_turn")
        throw new Error(
          `Antigravity CLI 未完成本轮：${string(result.stopReason) || "缺少 stopReason"}。`,
        );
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
      throw antigravityError(error, this.info);
    } finally {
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
          this.permissions.clear();
        }
    }
  }

  async abort(): Promise<void> {
    this.stopped = true;
    const rpc = this.transport;
    try {
      if (rpc && !this.process?.paused) {
        for (const id of this.permissions) rpc.reply(id, { outcome: { outcome: "cancelled" } });
        this.permissions.clear();
        if (this.nativeSessionId) {
          rpc.send({ method: "session/cancel", params: { sessionId: this.nativeSessionId } });
          if (this.keepAlive) {
            await this.sessionHooks.waitForTurn(this.process);
            return;
          }
          await timeout(
            this.process?.exited.promise ?? Promise.resolve(),
            1500,
            "等待 Antigravity 取消。",
          ).catch(() => undefined);
        }
      }
    } catch (error) {
      if (this.keepAlive && this.process?.running) throw error;
      // Notification failure must not skip owned-process shutdown.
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
    this.permissions.clear();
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
