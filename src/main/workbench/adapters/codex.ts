import { elicitationContent, elicitationForm } from "@/shared/elicitation";
import { isPermissionMode } from "@/shared/permissions";
import type { AssistantTextPhase, BackendInfo, Choice } from "@/shared/workbench";
import {
  type BackendAdapter,
  type BackendHooks,
  BackendNotices,
  type BackendRunInput,
  type BackendRunResult,
  DELEGATION_DESCRIPTION,
  DELEGATION_SCHEMA,
  DELEGATION_TOOL_NAME,
  TEAM_DESCRIPTION,
  TEAM_SCHEMA,
  TEAM_TOOL_NAME,
} from "../backend";
import { codexPermissionOverrides } from "../codex-permissions";
import { isPermissionElicitation, permissionDecision } from "../permission-policy";
import { prepareCodexPermissionHooks } from "./codex-permission-hooks";
import { initializeCodex } from "./codex-protocol";
import { codexCommands, slashCommand } from "./commands";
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
} from "./process";
import { idleTransport, SessionHooks } from "./session-lifetime";

const permissionChoices: Choice[] = [
  { id: "accept", label: "允许这次" },
  { id: "acceptForSession", label: "允许本会话" },
  { id: "decline", label: "拒绝" },
  { id: "cancel", label: "停止此次请求" },
];

function textPhase(value: unknown): AssistantTextPhase | undefined {
  return value === "commentary" || value === "partial_answer" || value === "final_answer"
    ? value
    : undefined;
}

function toolName(item: JsonObject): string {
  if (item.type === "commandExecution") return "shell";
  if (item.type === "fileChange") return "file_change";
  if (item.type === "mcpToolCall") return `${string(item.server)} / ${string(item.tool)}`;
  return string(item.tool) || string(item.type);
}

function toolInput(item: JsonObject): string {
  // These are native app-server ThreadItem shapes, not dynamic tool arguments.
  if (item.type === "commandExecution")
    return JSON.stringify({ command: item.command, cwd: item.cwd });
  if (item.type === "collabAgentToolCall" || item.type === "webSearch") return JSON.stringify(item);
  if (item.type === "imageView") return JSON.stringify({ path: item.path });
  if (item.type === "imageGeneration")
    return JSON.stringify({
      ...(typeof item.savedPath === "string" ? { path: item.savedPath } : {}),
      ...(typeof item.revisedPrompt === "string" ? { revisedPrompt: item.revisedPrompt } : {}),
      ...(Array.isArray(item.inputImages) ? { inputImages: item.inputImages } : {}),
    });
  return string(item.command) || JSON.stringify(item.arguments ?? item.changes ?? {});
}

function itemOutput(item: JsonObject, streamedOutput?: string): string | undefined {
  if (["collabAgentToolCall", "imageGeneration", "webSearch"].includes(string(item.type)))
    return JSON.stringify(item);
  if (item.type === "mcpToolCall" && item.error)
    return JSON.stringify({ result: item.result, error: item.error });
  if (item.type === "commandExecution") {
    const output =
      typeof item.aggregatedOutput === "string" ? item.aggregatedOutput : streamedOutput;
    if (output !== undefined || typeof item.exitCode === "number")
      return JSON.stringify({
        ...(output !== undefined ? { aggregatedOutput: output } : {}),
        ...(typeof item.exitCode === "number" ? { exitCode: item.exitCode } : {}),
        ...(typeof item.durationMs === "number" ? { durationMs: item.durationMs } : {}),
      });
  }
  return (
    string(item.aggregatedOutput) ||
    (item.result
      ? JSON.stringify(item.result)
      : item.contentItems
        ? JSON.stringify(item.contentItems)
        : streamedOutput)
  );
}

/** Read persisted native names without loading a thread or requesting model output. */
export async function readCodexSessionTitles(
  executable: string,
  cwd: string,
  ids: string[],
): Promise<Map<string, string>> {
  const requested = [...new Set(ids.filter(Boolean))];
  const titles = new Map<string, string>();
  if (!requested.length) return titles;
  const process = await OwnedProcess.start(executable, ["app-server", "--listen", "stdio://"], cwd);
  const transport = new JsonTransport(process, "jsonrpc");
  try {
    await initializeCodex(transport, executable, cwd, 5000);
    transport.send({ method: "initialized", params: {} });
    await Promise.all(
      requested.map(async (id) => {
        const response = await transport
          .request("thread/read", { threadId: id, includeTurns: false }, 3000)
          .catch(() => undefined);
        const thread = object(response?.thread);
        const title = string(thread.name).trim();
        if (string(thread.id) === id && title) titles.set(id, title);
      }),
    );
    return titles;
  } finally {
    await process.stop();
  }
}

export class CodexAdapter implements BackendAdapter {
  private process?: OwnedProcess;
  private transport?: JsonTransport;
  private threadId = "";
  private turnId = "";
  private readonly sessionHooks = new SessionHooks();
  private threadResponse?: JsonObject;
  private permissionHooks?: Awaited<ReturnType<typeof prepareCodexPermissionHooks>>;
  private keepAlive = false;

  constructor(private readonly info: BackendInfo) {}

  async run(input: BackendRunInput, hooks: BackendHooks): Promise<BackendRunResult> {
    if (!this.info.path) throw new Error("未找到 Codex CLI。");
    if (this.sessionHooks.busy) throw new Error("Codex 会话已在执行。");
    hooks.signal.throwIfAborted();
    const command = slashCommand(input.prompt);
    const compact = command?.name === "compact";
    if (command && !["compact", "review"].includes(command.name))
      throw new Error(
        `/${command.name} 是 Codex 终端界面命令，app-server 未提供对应执行接口。请使用输入框的 Agent、模型或权限设置。 / This Codex TUI command is unavailable through app-server.`,
      );
    const reusing = Boolean(this.process);
    const process =
      this.process ??
      (await OwnedProcess.start(
        this.info.path,
        ["app-server", "--listen", "stdio://"],
        input.cwd,
        undefined,
        input.keepAlive,
      ));
    this.process = process;
    const transport = this.transport ?? new JsonTransport(process, "jsonrpc");
    this.transport = transport;
    if (input.keepAlive) this.sessionHooks.bind(hooks);
    this.keepAlive = Boolean(input.keepAlive);
    const done = deferred<void>();
    const messages = new Map<string, string>();
    let messageSegments: { id: string; text: string }[] = [];
    const messagePhases = new Map<string, AssistantTextPhase>();
    const finishedMessages = new Set<string>();
    const reasoning = new Map<string, string>();
    const reasoningChannels = new Map<string, "summary" | "content">();
    const finishedReasoning = new Set<string>();
    const toolOutput = new Map<string, string>();
    const fileChanges = new Map<string, unknown>();
    const compactingItems = new Set<string>();
    const compactionKeys = new Map<string, string>();
    const notices = new BackendNotices(input.turnId, hooks);
    let manualCompactionKey = "";
    let manualCompactionItem = "";
    let retryEpisode = 0;
    let retryKey = "";
    let retrying = false;
    const processStatus = () =>
      hooks.event({
        type: "process-status",
        status: compactingItems.size
          ? { phase: "compacting" }
          : retrying
            ? { phase: "retrying" }
            : null,
      });
    const nativeProgress = () => {
      if (!retrying) return;
      retrying = false;
      notices.set(retryKey, "retry", "completed");
      retryKey = "";
      processStatus();
    };
    const delegated = new Map<string, Promise<string>>();
    let readOnly = ["read-only", ":read-only"].includes(input.permissionMode);
    let text = "";
    let completed = false;
    let closing = false;
    let refreshingSkills = false;
    let skillsChanged = false;
    const refreshSkills = async () => {
      skillsChanged = true;
      if (refreshingSkills) return;
      refreshingSkills = true;
      try {
        while (skillsChanged && !closing && !hooks.signal.aborted) {
          skillsChanged = false;
          const skills = await transport.request("skills/list", { cwds: [input.cwd] }, 10_000);
          if (!skillsChanged && !closing && !hooks.signal.aborted)
            hooks.event({ type: "commands", ...codexCommands(skills) });
        }
      } catch {
        // Command metadata must not fail a running native turn.
      } finally {
        refreshingSkills = false;
      }
    };
    let nativeSessionFile = input.nativeSessionFile;
    let resolvingDefaults = false;
    let permissionHooks = this.permissionHooks;
    const ignoredThreads = new Set<string>();
    const pendingThreadNames = new Map<string, string>();
    let emittedThreadName = "";
    const threadName = (id: string, value: unknown) => {
      const title = string(value).trim();
      if (!id || !title) return;
      if (!this.threadId) {
        // Notifications can share the response's stdout chunk and arrive before
        // the awaited start/resume response establishes the authoritative ID.
        pendingThreadNames.set(id, title);
        return;
      }
      if (id !== this.threadId || title === emittedThreadName) return;
      emittedThreadName = title;
      hooks.event({ type: "session-title", title });
    };
    const abort = () => {
      void this.abort().catch((error: unknown) => done.reject(error));
    };
    hooks.signal.addEventListener("abort", abort, { once: true });
    if (hooks.signal.aborted) abort();

    const reasoningPart = (
      id: string,
      channel: "summary" | "content",
      index: number,
      value: string,
      delta: boolean,
    ) => {
      if (!id || !value) return;
      const selected = reasoningChannels.get(id);
      if (selected && selected !== channel) return;
      reasoningChannels.set(id, channel);
      const key = `${id}:${channel}:${index}`;
      const previous = reasoning.get(key) ?? "";
      // A completed native item may repeat streamed text or fill its suffix.
      // Re-emitting a differing whole snapshot would duplicate existing content.
      const added = delta ? value : value.startsWith(previous) ? value.slice(previous.length) : "";
      if (!added) return;
      reasoning.set(key, previous + added);
      hooks.event({ type: "reasoning", text: added });
    };

    const delegate = async (params: JsonObject): Promise<JsonObject> => {
      const callId = string(params.callId);
      if (!callId) throw new Error("Codex 未提供工具调用 ID。");
      let result = delegated.get(callId);
      if (!result) {
        if (params.tool === DELEGATION_TOOL_NAME && input.allowDelegation)
          result = dispatchOrchestration(hooks, delegationInput(params.arguments, callId));
        else if (params.tool === TEAM_TOOL_NAME && input.allowTeams)
          result = dispatchTeam(hooks, teamInput(params.arguments));
        else throw new Error("此会话没有派遣权限，或团队工具未启用。");
        delegated.set(callId, result);
      }
      try {
        return { contentItems: [{ type: "inputText", text: await result }], success: true };
      } catch (error) {
        return {
          contentItems: [
            {
              type: "inputText",
              text: JSON.stringify({ status: "failed", text: messageOf(error) }),
            },
          ],
          success: false,
        };
      }
    };

    transport.onMessage = (message) => {
      const threadId = string(object(message.params).threadId);
      if (threadId && this.threadId && threadId !== this.threadId) return;
      if (message.method === "turn/started") {
        this.turnId = string(object(object(message.params).turn).id);
        if (hooks.signal.aborted) abort();
      }
      if (
        message.method === "turn/completed" ||
        (compact && message.method === "thread/compacted")
      ) {
        this.sessionHooks.settleTurn();
        if (hooks.signal.aborted) {
          done.reject(cancelled());
          return;
        }
      }
      if (hooks.signal.aborted) return;
      const method = string(message.method);
      const params = object(message.params);
      if (method === "skills/changed") {
        void refreshSkills();
        return;
      }
      if (resolvingDefaults && message.id === undefined) return;
      if (ignoredThreads.has(string(params.threadId) || string(object(params.thread).id))) return;
      if (message.id !== undefined) {
        const response =
          method === "item/tool/call"
            ? delegate(params)
            : this.request(
                method,
                { ...params, changes: params.changes ?? fileChanges.get(string(params.itemId)) },
                hooks,
                input,
              );
        void response
          .then(
            (result) => {
              if (!hooks.signal.aborted) transport.reply(message.id, result);
            },
            (error: unknown) => {
              if (!hooks.signal.aborted) transport.reject(message.id, messageOf(error));
            },
          )
          .catch((error: unknown) => done.reject(error));
        return;
      }
      if (params.threadId && this.threadId && params.threadId !== this.threadId) return;
      switch (method) {
        case "thread/tokenUsage/updated": {
          const usage = object(params.tokenUsage);
          const last = object(usage.last);
          hooks.event({
            type: "usage",
            usage: {
              inputTokens: Number(last.inputTokens ?? 0),
              outputTokens: Number(last.outputTokens ?? 0),
              cachedInputTokens: Number(last.cachedInputTokens ?? 0),
              reasoningTokens: Number(last.reasoningOutputTokens ?? 0),
              contextTokens: Number(last.totalTokens ?? 0),
              estimated: false,
              ...(typeof usage.modelContextWindow === "number"
                ? { contextWindow: usage.modelContextWindow }
                : {}),
            },
          });
          break;
        }
        case "thread/started": {
          const thread = object(params.thread);
          const id = string(thread.id);
          threadName(id, thread.name);
          // Only the start/resume response may establish this run's thread.
          // Other threads can be broadcast by the app server as well.
          if (!this.threadId || id !== this.threadId) break;
          nativeSessionFile = string(thread.path) || nativeSessionFile;
          hooks.event({ type: "native-session", id: this.threadId, file: nativeSessionFile });
          break;
        }
        case "thread/name/updated": {
          // This field is threadName in the native protocol, not name. A
          // thread's preview is its first user message and is never a title.
          threadName(string(params.threadId), params.threadName);
          break;
        }
        case "turn/started":
          this.turnId = string(object(params.turn).id);
          break;
        case "turn/plan/updated": {
          nativeProgress();
          // One real plan snapshot per Oint turn. Receiving an update completes
          // this presentation event, not any of the native plan's own steps.
          const plan = JSON.stringify({ explanation: params.explanation, plan: params.plan });
          hooks.event({
            type: "tool",
            id: `plan:${input.turnId}`,
            name: "update_plan",
            input: plan,
            output: plan,
            status: "completed",
          });
          break;
        }
        case "item/agentMessage/delta": {
          const delta = string(params.delta);
          const id = string(params.itemId);
          if (finishedMessages.has(id)) break;
          nativeProgress();
          messages.set(id, (messages.get(id) ?? "") + delta);
          const last = messageSegments.at(-1);
          if (last?.id === id) last.text += delta;
          else if (delta) messageSegments.push({ id, text: delta });
          text += delta;
          const phase = messagePhases.get(id);
          hooks.event({ type: "text", text: delta, sourceId: id, ...(phase ? { phase } : {}) });
          break;
        }
        case "item/reasoning/summaryTextDelta":
        case "item/reasoning/textDelta": {
          const id = string(params.itemId);
          if (finishedReasoning.has(id)) break;
          nativeProgress();
          const summary = method === "item/reasoning/summaryTextDelta";
          const index = summary ? params.summaryIndex : params.contentIndex;
          reasoningPart(
            id,
            summary ? "summary" : "content",
            typeof index === "number" ? index : 0,
            string(params.delta),
            true,
          );
          break;
        }
        case "item/fileChange/patchUpdated":
          nativeProgress();
          if (params.changes) fileChanges.set(string(params.itemId), params.changes);
          hooks.event({
            type: "tool",
            id: string(params.itemId),
            name: "file_change",
            input: JSON.stringify(params.changes ?? []),
            status: "running",
          });
          break;
        case "item/commandExecution/outputDelta":
        case "item/fileChange/outputDelta": {
          nativeProgress();
          const id = string(params.itemId);
          const output = (toolOutput.get(id) ?? "") + string(params.delta);
          toolOutput.set(id, output);
          hooks.event({
            type: "tool",
            id,
            name: method.includes("commandExecution") ? "shell" : "file_change",
            output,
            status: "running",
          });
          break;
        }
        case "item/started":
        case "item/completed": {
          const item = object(params.item);
          if (item.type === "fileChange") fileChanges.set(string(item.id), item.changes);
          const id = string(item.id);
          const complete = method === "item/completed";
          if (item.type === "agentMessage" && !complete && finishedMessages.has(id)) break;
          nativeProgress();
          if (item.type === "contextCompaction") {
            let key = compactionKeys.get(id);
            if (!key) {
              // The first native item belongs to the explicit command; any
              // overlapping native compaction still keeps its own identity.
              if (manualCompactionKey && !manualCompactionItem) {
                manualCompactionItem = id;
                key = manualCompactionKey;
              } else key = `compaction:${id}`;
              compactionKeys.set(id, key);
            }
            if (complete) compactingItems.delete(id);
            else compactingItems.add(id);
            notices.set(
              key,
              "compaction",
              !complete
                ? "running"
                : item.status === "interrupted"
                  ? "interrupted"
                  : item.status === "failed" || item.success === false
                    ? "error"
                    : "completed",
              string(object(item.error).message) || undefined,
            );
            processStatus();
          } else if (item.type === "reasoning" && complete) {
            // Summary and raw reasoning can describe the same work. Keep the
            // channel already streaming; otherwise prefer the native summary.
            const channel =
              reasoningChannels.get(id) ??
              (array(item.summary).some((value) => typeof value === "string" && value)
                ? "summary"
                : "content");
            array(item[channel]).forEach((value, index) => {
              reasoningPart(id, channel, index, string(value), false);
            });
            finishedReasoning.add(id);
          } else if (item.type === "agentMessage" || item.type === "exitedReviewMode") {
            const phase = item.type === "exitedReviewMode" ? "final_answer" : textPhase(item.phase);
            if (phase) messagePhases.set(id, phase);
            const previous = messages.get(id) ?? "";
            if (complete) {
              const body = string(item.type === "exitedReviewMode" ? item.review : item.text);
              messages.set(id, body);
              if (body !== previous) {
                const index = messageSegments.findIndex((segment) => segment.id === id);
                const last = [...messageSegments].reverse().find((segment) => segment.id === id);
                if (last && body.startsWith(previous)) {
                  last.text += body.slice(previous.length);
                } else {
                  messageSegments = messageSegments.filter((segment) => segment.id !== id);
                  if (body)
                    messageSegments.splice(index < 0 ? messageSegments.length : index, 0, {
                      id,
                      text: body,
                    });
                }
              }
              text = messageSegments.map((segment) => segment.text).join("");
              const knownPhase = messagePhases.get(id);
              if (body || previous)
                hooks.event({
                  type: "text",
                  sourceId: id,
                  text: body,
                  replace: true,
                  ...(knownPhase ? { phase: knownPhase } : {}),
                });
              finishedMessages.add(id);
            } else if (phase && previous) {
              // A late started snapshot can still classify earlier deltas from
              // this exact item without touching another item's current text.
              hooks.event({ type: "text", sourceId: id, text: previous, replace: true, phase });
            }
          } else if (
            [
              "commandExecution",
              "fileChange",
              "mcpToolCall",
              "dynamicToolCall",
              "collabAgentToolCall",
              "webSearch",
              "imageView",
              "imageGeneration",
            ].includes(string(item.type))
          ) {
            hooks.event({
              type: "tool",
              id,
              name: toolName(item),
              input: toolInput(item),
              output: itemOutput(item, toolOutput.get(id)),
              status: !complete
                ? "running"
                : ["failed", "declined", "interrupted"].includes(string(item.status)) ||
                    item.success === false
                  ? "error"
                  : "completed",
            });
          }
          break;
        }
        case "thread/compacted":
          if (manualCompactionKey) notices.set(manualCompactionKey, "compaction", "completed");
          else if (compactingItems.size === 1) {
            const id = compactingItems.values().next().value;
            if (id !== undefined) {
              notices.set(compactionKeys.get(id) || `compaction:${id}`, "compaction", "completed");
              compactingItems.delete(id);
              processStatus();
            }
          } else if (!compactionKeys.size)
            notices.set("compaction:thread", "compaction", "completed");
          if (compact) done.resolve();
          break;
        case "turn/completed": {
          const turn = object(params.turn);
          if (turn.status === "failed")
            done.reject(new Error(string(object(turn.error).message) || "Codex 执行失败。"));
          else if (turn.status === "interrupted") done.reject(cancelled());
          else done.resolve();
          break;
        }
        case "error": {
          const description = string(object(params.error).message) || "Codex 请求失败。";
          if (params.willRetry === true) {
            retryKey ||= `retry:${++retryEpisode}`;
            retrying = true;
            processStatus();
            notices.set(retryKey, "retry", "running", description);
          } else {
            if (retryKey) notices.set(retryKey, "retry", "error", description);
            done.reject(new Error(description));
          }
          break;
        }
        case "warning":
        case "configWarning":
        case "deprecationNotice":
          hooks.event({
            type: "notice",
            topic: "warning",
            text: string(params.message) || string(params.summary),
          });
          break;
      }
    };

    try {
      if (!reusing) {
        await initializeCodex(transport, this.info.path, input.cwd);
        transport.send({ method: "initialized", params: {} });
      }
      const skillRequested = input.command?.path !== undefined || /^\$[^\s]+/u.test(input.prompt);
      const skills = skillRequested
        ? await transport.request("skills/list", { cwds: [input.cwd] }, 10_000)
        : undefined;
      const catalog = codexCommands(skills ?? {});
      if (skills) hooks.event({ type: "commands", ...catalog });
      const skillName = /^\$([^\s]+)/u.exec(input.prompt)?.[1];
      const matchingSkills = catalog.commands.filter(
        (item) => item.kind === "skill" && item.name === skillName,
      );
      const skill = input.command?.path
        ? matchingSkills.find((item) => item.path === input.command?.path)
        : matchingSkills.length === 1
          ? matchingSkills[0]
          : undefined;
      if (skillRequested && !skill)
        throw new Error(
          "技能不存在、已停用或名称重复，请刷新命令列表后重新选择。 / Refresh the command list and select an available skill.",
        );
      const options: JsonObject = {
        cwd: input.cwd,
        ...codexPermissionOverrides(input.permissionMode),
        ...(input.model ? { model: input.model } : {}),
        // Remove our previous turn's hook declarations when resuming in Full access.
        ...(input.permissionMode === "full-access"
          ? { config: { "hooks.PreToolUse": [], "hooks.PermissionRequest": [] } }
          : {}),
      };
      if (
        !reusing &&
        isPermissionMode(input.permissionMode) &&
        input.permissionMode !== "full-access"
      ) {
        permissionHooks = await prepareCodexPermissionHooks(
          input,
          input.keepAlive ? this.sessionHooks.hooks : hooks,
        );
        options.config = permissionHooks.config;
        resolvingDefaults = true;
        const probe = await transport.request(
          "thread/start",
          { ...options, ephemeral: true },
          60_000,
        );
        const probeId = string(object(probe.thread).id);
        if (probeId) ignoredThreads.add(probeId);
        try {
          await permissionHooks.trust(transport, probeId);
        } finally {
          if (probeId)
            await transport
              .request("thread/unsubscribe", { threadId: probeId }, 3000)
              .catch(() => undefined);
          resolvingDefaults = false;
        }
      }
      if (!reusing && input.nativeSessionId) {
        // Resume restores prior per-thread overrides. Resolve a fresh ephemeral
        // thread first so "Default" really follows this project's current CLI config.
        resolvingDefaults = true;
        const defaults = await transport.request(
          "thread/start",
          { ...options, ephemeral: true },
          60_000,
        );
        const probeId = string(object(defaults.thread).id);
        if (probeId) ignoredThreads.add(probeId);
        resolvingDefaults = false;
        const profile = string(object(defaults.activePermissionProfile).id);
        const sandbox = (
          {
            readOnly: "read-only",
            workspaceWrite: "workspace-write",
            dangerFullAccess: "danger-full-access",
          } as Record<string, string>
        )[string(object(defaults.sandbox).type)];
        if (!string(defaults.model) || (!profile && !sandbox) || !defaults.approvalPolicy)
          throw new Error(
            "Codex 未返回可恢复的默认配置。 / Codex did not resolve session defaults.",
          );
        options.model = defaults.model;
        options.modelProvider = defaults.modelProvider;
        options.approvalPolicy = defaults.approvalPolicy;
        options.approvalsReviewer = defaults.approvalsReviewer;
        delete options.sandbox;
        delete options.permissions;
        if (profile) options.permissions = profile;
        else options.sandbox = sandbox;
        if (input.reasoningEffort || defaults.reasoningEffort)
          options.config = {
            ...object(options.config),
            model_reasoning_effort: input.reasoningEffort || defaults.reasoningEffort,
          };
        if (probeId)
          await transport
            .request("thread/unsubscribe", { threadId: probeId }, 3000)
            .catch(() => undefined);
      }
      // Native defaults resolve the model/effort, never replace an explicit product policy.
      if (isPermissionMode(input.permissionMode))
        Object.assign(options, codexPermissionOverrides(input.permissionMode));
      const threadResponse =
        this.threadResponse ??
        (input.nativeSessionId
          ? await transport.request(
              "thread/resume",
              { ...options, threadId: input.nativeSessionId, excludeTurns: true },
              60_000,
            )
          : await transport.request(
              "thread/start",
              {
                ...options,
                ephemeral: false,
                ...((input.registerDelegation ?? input.allowDelegation) ||
                (input.registerTeams ?? input.allowTeams)
                  ? {
                      dynamicTools: [
                        ...((input.registerDelegation ?? input.allowDelegation)
                          ? [
                              {
                                type: "function",
                                name: DELEGATION_TOOL_NAME,
                                description: DELEGATION_DESCRIPTION,
                                inputSchema: DELEGATION_SCHEMA,
                              },
                            ]
                          : []),
                        ...((input.registerTeams ?? input.allowTeams)
                          ? [
                              {
                                type: "function",
                                name: TEAM_TOOL_NAME,
                                description: TEAM_DESCRIPTION,
                                inputSchema: TEAM_SCHEMA,
                              },
                            ]
                          : []),
                      ],
                    }
                  : {}),
              },
              60_000,
            ));
      this.threadResponse = threadResponse;
      this.permissionHooks = permissionHooks;
      const thread = object(threadResponse.thread);
      // The CLI resolves inherited defaults and named profiles for this project.
      readOnly ||=
        object(threadResponse.sandbox).type === "readOnly" ||
        object(threadResponse.activePermissionProfile).id === ":read-only";
      const resolvedSandbox = string(object(threadResponse.sandbox).type);
      const resolvedProfile = string(object(threadResponse.activePermissionProfile).id);
      hooks.event({
        type: "effective-permission",
        permissionMode: isPermissionMode(input.permissionMode)
          ? input.permissionMode
          : readOnly
            ? ":read-only"
            : resolvedSandbox === "dangerFullAccess" || resolvedProfile === ":danger-full-access"
              ? ":full-access"
              : input.permissionMode || ":ask-for-approval",
      });
      this.threadId = string(thread.id);
      if (!this.threadId) throw new Error("Codex 未返回 thread ID，请升级 Codex CLI 后重试。");
      await permissionHooks?.verify(transport, this.threadId);
      nativeSessionFile = string(thread.path) || nativeSessionFile;
      hooks.event({ type: "native-session", id: this.threadId, file: nativeSessionFile });
      threadName(this.threadId, pendingThreadNames.get(this.threadId) ?? thread.name);
      pendingThreadNames.clear();
      hooks.signal.throwIfAborted();
      if (compact) {
        if (command.arguments || input.attachments.length)
          throw new Error(
            "Codex /compact 不接受参数或图片附件。 / Codex /compact does not accept arguments or attachments.",
          );
        manualCompactionKey = "compaction:manual";
        notices.set(manualCompactionKey, "compaction", "running");
        hooks.event({ type: "process-status", status: { phase: "compacting" } });
        this.sessionHooks.startTurn();
        await transport.request("thread/compact/start", { threadId: this.threadId }, 60_000);
      } else if (command?.name === "review") {
        if (input.attachments.length)
          throw new Error("/review 不接受图片附件。 / /review does not accept image attachments.");
        this.sessionHooks.startTurn();
        const review = await transport.request(
          "review/start",
          {
            threadId: this.threadId,
            target: command.arguments
              ? { type: "custom", instructions: command.arguments }
              : { type: "uncommittedChanges" },
            delivery: "inline",
          },
          60_000,
        );
        this.turnId = string(object(review.turn).id) || this.turnId;
      } else {
        this.sessionHooks.startTurn();
        const turnResponse = await transport.request(
          "turn/start",
          {
            threadId: this.threadId,
            input: [
              { type: "text", text: input.prompt, text_elements: [] },
              ...(skill ? [{ type: "skill", name: skill.name, path: skill.path }] : []),
              ...input.attachments.map((attachment) => ({
                type: "localImage",
                path: attachment.path,
              })),
            ],
            ...(input.model ? { model: input.model } : {}),
            ...(input.reasoningEffort ? { effort: input.reasoningEffort } : {}),
          },
          60_000,
        );
        this.turnId = string(object(turnResponse.turn).id) || this.turnId;
      }
      // Stop may arrive before turn/start replies with the ID required by interrupt.
      if (hooks.signal.aborted) await this.abort();
      await Promise.race([done.promise, transport.failed.promise]);
      hooks.signal.throwIfAborted();
      if (compact) {
        hooks.event({ type: "process-status", status: null });
        notices.set(manualCompactionKey, "compaction", "completed");
      }
      completed = true;
      return { text, nativeSessionId: this.threadId, nativeSessionFile };
    } catch (error) {
      if (manualCompactionKey)
        notices.set(
          manualCompactionKey,
          "compaction",
          hooks.signal.aborted || (error instanceof Error && error.name === "AbortError")
            ? "interrupted"
            : "error",
          hooks.signal.aborted ? undefined : messageOf(error),
        );
      throw error;
    } finally {
      closing = true;
      hooks.signal.removeEventListener("abort", abort);
      this.turnId = "";
      if (input.keepAlive && process.alive) {
        this.permissionHooks = permissionHooks;
        idleTransport(transport);
        this.sessionHooks.release();
      } else {
        if (completed) await process.finish();
        else await process.stop();
        await permissionHooks?.close();
        this.clearSession();
      }
    }
  }

  private async request(
    method: string,
    params: JsonObject,
    hooks: BackendHooks,
    input: BackendRunInput,
  ): Promise<JsonObject> {
    if (
      [
        "item/commandExecution/requestApproval",
        "item/fileChange/requestApproval",
        "execCommandApproval",
        "applyPatchApproval",
      ].includes(method)
    ) {
      const available = array(params.availableDecisions);
      const decisions = available.length ? available : permissionChoices.map((choice) => choice.id);
      const fileChange = method.includes("fileChange") || method === "applyPatchApproval";
      const changes = Array.isArray(params.changes)
        ? array(params.changes).map(object)
        : Object.entries(object(params.changes)).map(([path, change]) => ({
            ...object(change),
            path,
          }));
      const destructive = changes.some((change) => {
        const kind = object(change.kind);
        return (
          [change.type, change.kind, kind.type].includes("delete") ||
          Boolean(kind.movePath || change.move_path || change.movePath)
        );
      });
      const operation = fileChange
        ? {
            name: "file_change",
            kind: destructive ? "delete" : "edit",
            paths: changes.map((change) => string(change.path)),
          }
        : { name: "shell", input: { command: params.command, cwd: params.cwd } };
      if (permissionDecision(input.permissionMode, operation, input.cwd) === "allow")
        return {
          decision: decisions.includes("accept")
            ? "accept"
            : decisions.includes("acceptForSession")
              ? "acceptForSession"
              : "decline",
        };
      const choices = decisions.map((decision) => {
        const id = typeof decision === "string" ? decision : JSON.stringify(decision);
        return {
          id,
          label:
            permissionChoices.find((choice) => choice.id === id)?.label ||
            (object(decision).acceptWithExecpolicyAmendment
              ? "允许并记住命令规则"
              : object(decision).applyNetworkPolicyAmendment
                ? "应用网络规则"
                : id),
        };
      });
      const answer = await hooks.approve({
        kind: "permission",
        title:
          method.includes("fileChange") || method === "applyPatchApproval"
            ? "Codex 请求修改文件"
            : "Codex 请求执行命令",
        description: [
          string(params.command),
          string(params.reason),
          string(params.cwd),
          string(params.grantRoot),
          ...(fileChange ? [JSON.stringify(params.changes ?? {}, null, 2)] : []),
        ]
          .filter(Boolean)
          .join("\n"),
        choices,
      });
      const decision =
        decisions.find(
          (candidate) =>
            (typeof candidate === "string" ? candidate : JSON.stringify(candidate)) ===
            answer.choice,
        ) ?? "decline";
      return { decision };
    }
    if (method === "item/tool/requestUserInput") {
      const questions = array(params.questions).map((value) => {
        const question = object(value);
        return {
          id: string(question.id),
          label: string(question.question) || string(question.header),
          secret: question.isSecret === true,
          options: array(question.options).map((option) => ({
            id: string(object(option).label),
            label: string(object(option).label),
            description: string(object(option).description),
          })),
        };
      });
      const answer = await hooks.approve({
        kind: "question",
        title: "Codex 需要补充信息",
        description: "",
        choices: [
          { id: "submit", label: "提交" },
          { id: "cancel", label: "取消" },
        ],
        questions,
      });
      return {
        answers: Object.fromEntries(
          questions.map((question) => [
            question.id,
            {
              answers:
                answer.choice === "cancel"
                  ? []
                  : (answer.answers?.[question.id] ?? (answer.text ? [answer.text] : [])),
            },
          ]),
        ),
      };
    }
    if (method === "item/permissions/requestApproval") {
      if (input.permissionMode === "full-access")
        return { permissions: params.permissions, scope: "turn" };
      const answer = await hooks.approve({
        kind: "permission",
        title: "Codex 请求额外权限",
        description: [string(params.reason), JSON.stringify(params.permissions, null, 2)]
          .filter(Boolean)
          .join("\n"),
        choices: [
          { id: "turn", label: "允许本轮" },
          { id: "session", label: "允许本会话" },
          { id: "deny", label: "拒绝" },
        ],
      });
      return {
        permissions: answer.choice === "deny" ? {} : params.permissions,
        scope: answer.choice === "session" ? "session" : "turn",
      };
    }
    if (method === "mcpServer/elicitation/request") {
      const permission = isPermissionElicitation(params);
      if (permission && input.permissionMode === "full-access")
        return { action: "accept", content: {}, _meta: null };
      const mode = string(params.mode);
      if (mode && !["form", "openai/form", "openaiForm", "url"].includes(mode))
        throw new Error(
          `暂不支持 Codex MCP 输入模式 ${mode}。 / Unsupported Codex MCP elicitation mode: ${mode}.`,
        );
      const urlMode = mode === "url";
      const schema = params.requestedSchema;
      const fields = urlMode ? {} : elicitationForm(schema);
      const answer = await hooks.approve({
        kind: permission ? "permission" : "question",
        title: `${string(params.serverName)} 请求输入`,
        description: [string(params.message), string(params.url)].filter(Boolean).join("\n"),
        ...(urlMode && string(params.url) ? { url: string(params.url) } : {}),
        choices: [
          { id: "accept", label: "提交" },
          { id: "decline", label: "拒绝" },
        ],
        ...fields,
      });
      return {
        action: answer.choice === "accept" ? "accept" : "decline",
        content:
          answer.choice === "accept" && !urlMode
            ? elicitationContent(schema, answer.answers)
            : null,
        _meta: null,
      };
    }
    throw new Error(`暂不支持 Codex 请求 ${method}。请在原生 CLI 完成登录或设备验证。`);
  }

  async steer(text: string): Promise<boolean> {
    if (!this.transport || !this.threadId || !this.turnId) return false;
    try {
      await this.transport.request(
        "turn/steer",
        { threadId: this.threadId, expectedTurnId: this.turnId, input: [{ type: "text", text }] },
        15_000,
      );
    } catch (error) {
      if (object(error).code === -32601) return false;
      throw error;
    }
    return true;
  }

  async abort(): Promise<void> {
    if (this.transport && this.threadId && this.turnId && !this.process?.paused) {
      await this.transport
        .request("turn/interrupt", { threadId: this.threadId, turnId: this.turnId }, 2000)
        .catch((error) => {
          if (this.keepAlive && this.process?.running) throw error;
        });
    }
    if (this.keepAlive) return this.sessionHooks.waitForTurn(this.process);
    await this.process?.stop();
  }

  async dispose(): Promise<void> {
    await this.process?.stop();
    await this.permissionHooks?.close();
    this.clearSession();
  }

  hasSession(): boolean {
    return this.process?.alive === true;
  }

  backgroundJob() {
    return this.process?.job;
  }
  canReuse() {
    return (
      this.process?.running === true && Boolean(this.threadResponse) && this.sessionHooks.settled
    );
  }

  private clearSession(): void {
    this.process = undefined;
    this.transport = undefined;
    this.threadResponse = undefined;
    this.permissionHooks = undefined;
    this.threadId = "";
    this.turnId = "";
    this.sessionHooks.settleTurn();
    this.sessionHooks.release();
  }
}
