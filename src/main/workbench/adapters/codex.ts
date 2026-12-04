import type { BackendInfo, Choice } from "@/shared/workbench";
import {
  type BackendAdapter,
  type BackendHooks,
  type BackendRunInput,
  type BackendRunResult,
  DELEGATION_DESCRIPTION,
  DELEGATION_SCHEMA,
  DELEGATION_TOOL_NAME,
} from "../backend";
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
} from "./process";

const permissionChoices: Choice[] = [
  { id: "accept", label: "允许这次" },
  { id: "acceptForSession", label: "允许本会话" },
  { id: "decline", label: "拒绝" },
  { id: "cancel", label: "停止此次请求" },
];

function toolName(item: JsonObject): string {
  if (item.type === "commandExecution") return "shell";
  if (item.type === "fileChange") return "file_change";
  if (item.type === "mcpToolCall") return `${string(item.server)} / ${string(item.tool)}`;
  return string(item.tool) || string(item.type);
}

export class CodexAdapter implements BackendAdapter {
  private process?: OwnedProcess;
  private transport?: JsonTransport;
  private threadId = "";
  private turnId = "";

  constructor(private readonly info: BackendInfo) {}

  async run(input: BackendRunInput, hooks: BackendHooks): Promise<BackendRunResult> {
    if (!this.info.path) throw new Error("未找到 Codex CLI。");
    if (this.process) throw new Error("Codex 会话已在执行。");
    hooks.signal.throwIfAborted();
    const process = await OwnedProcess.start(
      this.info.path,
      ["app-server", "--listen", "stdio://"],
      input.cwd,
    );
    this.process = process;
    const transport = new JsonTransport(process, "jsonrpc");
    this.transport = transport;
    const done = deferred<void>();
    const messages = new Map<string, string>();
    const toolOutput = new Map<string, string>();
    const delegated = new Map<string, Promise<string>>();
    let delegationActive = false;
    let readOnly = ["read-only", ":read-only"].includes(input.permissionMode);
    let text = "";
    let completed = false;
    let nativeSessionFile = input.nativeSessionFile;
    let resolvingDefaults = false;
    const ignoredThreads = new Set<string>();
    const abort = () => {
      void this.abort().catch((error: unknown) => done.reject(error));
    };
    hooks.signal.addEventListener("abort", abort, { once: true });
    if (hooks.signal.aborted) abort();

    const delegate = async (params: JsonObject): Promise<JsonObject> => {
      if (params.tool !== DELEGATION_TOOL_NAME || !input.allowDelegation)
        throw new Error("此会话没有派遣权限。");
      if (readOnly) throw new Error("只读模式不能派遣有写入能力的子代理。");
      const callId = string(params.callId);
      if (!callId) throw new Error("Codex 未提供工具调用 ID。");
      let result = delegated.get(callId);
      if (!result) {
        if (delegationActive) throw new Error("已有子代理正在执行，请等待其结果。");
        const request = delegationInput(params.arguments, callId);
        delegationActive = true;
        result = delegatePaused(process, hooks, request).finally(() => {
          delegationActive = false;
        });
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
      if (hooks.signal.aborted) return;
      const method = string(message.method);
      const params = object(message.params);
      if (resolvingDefaults && message.id === undefined) return;
      if (ignoredThreads.has(string(params.threadId) || string(object(params.thread).id))) return;
      if (message.id !== undefined) {
        const response =
          method === "item/tool/call" ? delegate(params) : this.request(method, params, hooks);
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
          this.threadId = string(thread.id);
          nativeSessionFile = string(thread.path) || nativeSessionFile;
          if (this.threadId)
            hooks.event({ type: "native-session", id: this.threadId, file: nativeSessionFile });
          break;
        }
        case "turn/started":
          this.turnId = string(object(params.turn).id);
          break;
        case "item/agentMessage/delta": {
          const delta = string(params.delta);
          const id = string(params.itemId);
          messages.set(id, (messages.get(id) ?? "") + delta);
          text += delta;
          hooks.event({ type: "text", text: delta });
          break;
        }
        case "item/reasoning/summaryTextDelta":
        case "item/reasoning/textDelta":
          hooks.event({ type: "reasoning", text: string(params.delta) });
          break;
        case "item/commandExecution/outputDelta":
        case "item/fileChange/outputDelta": {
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
          const id = string(item.id);
          const complete = method === "item/completed";
          if (item.type === "agentMessage" && complete) {
            messages.set(id, string(item.text));
            const aggregate = [...messages.values()].join("");
            if (text !== aggregate) {
              text = aggregate;
              hooks.event({ type: "text", text, replace: true });
            }
          } else if (
            [
              "commandExecution",
              "fileChange",
              "mcpToolCall",
              "dynamicToolCall",
              "collabAgentToolCall",
              "webSearch",
            ].includes(string(item.type))
          ) {
            hooks.event({
              type: "tool",
              id,
              name: toolName(item),
              input: string(item.command) || JSON.stringify(item.arguments ?? item.changes ?? {}),
              output:
                string(item.aggregatedOutput) ||
                (item.result
                  ? JSON.stringify(item.result)
                  : item.contentItems
                    ? JSON.stringify(item.contentItems)
                    : toolOutput.get(id)),
              status: !complete
                ? "running"
                : ["failed", "declined"].includes(string(item.status)) || item.success === false
                  ? "error"
                  : "completed",
            });
          }
          break;
        }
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
          if (params.willRetry) hooks.event({ type: "notice", text: description });
          else done.reject(new Error(description));
          break;
        }
        case "warning":
        case "configWarning":
        case "deprecationNotice":
          hooks.event({ type: "notice", text: string(params.message) || string(params.summary) });
          break;
      }
    };

    try {
      await transport.request("initialize", {
        clientInfo: { name: "oint", title: "Oint CLI Workbench", version: "0.2.0" },
        capabilities: { experimentalApi: true },
      });
      transport.send({ method: "initialized", params: {} });
      const legacySandbox = ["read-only", "workspace-write", "danger-full-access"].includes(
        input.permissionMode,
      );
      const options: JsonObject = {
        cwd: input.cwd,
        ...(input.permissionMode
          ? legacySandbox
            ? { sandbox: input.permissionMode }
            : { permissions: input.permissionMode }
          : {}),
        ...(input.model ? { model: input.model } : {}),
      };
      if (input.nativeSessionId) {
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
            model_reasoning_effort: input.reasoningEffort || defaults.reasoningEffort,
          };
        if (probeId)
          await transport
            .request("thread/unsubscribe", { threadId: probeId }, 3000)
            .catch(() => undefined);
      }
      const threadResponse = input.nativeSessionId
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
              ...((input.registerDelegation ?? input.allowDelegation)
                ? {
                    dynamicTools: [
                      {
                        type: "function",
                        name: DELEGATION_TOOL_NAME,
                        description: DELEGATION_DESCRIPTION,
                        inputSchema: DELEGATION_SCHEMA,
                      },
                    ],
                  }
                : {}),
            },
            60_000,
          );
      const thread = object(threadResponse.thread);
      // The CLI resolves inherited defaults and named profiles for this project.
      readOnly ||=
        object(threadResponse.sandbox).type === "readOnly" ||
        object(threadResponse.activePermissionProfile).id === ":read-only";
      this.threadId = string(thread.id);
      if (!this.threadId) throw new Error("Codex 未返回 thread ID，请升级 Codex CLI 后重试。");
      nativeSessionFile = string(thread.path) || nativeSessionFile;
      hooks.event({ type: "native-session", id: this.threadId, file: nativeSessionFile });
      hooks.signal.throwIfAborted();
      const turnResponse = await transport.request(
        "turn/start",
        {
          threadId: this.threadId,
          input: [
            { type: "text", text: input.prompt, text_elements: [] },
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
      await Promise.race([done.promise, transport.failed.promise]);
      hooks.signal.throwIfAborted();
      // Native managed terminals are cleaned before the process tree is killed.
      // Older app-servers can lack this method; the owned tree kill still applies.
      await transport
        .request("thread/backgroundTerminals/clean", { threadId: this.threadId }, 5000)
        .catch(() => undefined);
      completed = true;
      return { text, nativeSessionId: this.threadId, nativeSessionFile };
    } finally {
      hooks.signal.removeEventListener("abort", abort);
      if (completed) await process.finish();
      else await process.stop();
      this.process = undefined;
      this.transport = undefined;
      this.threadId = "";
      this.turnId = "";
    }
  }

  private async request(
    method: string,
    params: JsonObject,
    hooks: BackendHooks,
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
      const properties = object(object(params.requestedSchema).properties);
      const questions = Object.entries(properties).map(([id, value]) => ({
        id,
        label: string(object(value).title) || id,
        options: array(object(value).enum).map((option) => ({
          id: String(option),
          label: String(option),
        })),
      }));
      const answer = await hooks.approve({
        kind: "question",
        title: `${string(params.serverName)} 请求输入`,
        description: [string(params.message), string(params.url)].filter(Boolean).join("\n"),
        choices: [
          { id: "accept", label: "提交" },
          { id: "decline", label: "拒绝" },
        ],
        questions,
      });
      const content = Object.fromEntries(
        questions.map((question) => {
          const value = answer.answers?.[question.id]?.[0] ?? answer.text ?? "";
          const type = object(properties[question.id]).type;
          return [
            question.id,
            type === "boolean"
              ? value === "true"
              : type === "number" || type === "integer"
                ? Number(value)
                : value,
          ];
        }),
      );
      return {
        action: answer.choice === "accept" ? "accept" : "decline",
        content: answer.choice === "accept" ? content : null,
        _meta: null,
      };
    }
    throw new Error(`暂不支持 Codex 请求 ${method}。请在原生 CLI 完成登录或设备验证。`);
  }

  async abort(): Promise<void> {
    if (this.transport && this.threadId && this.turnId && !this.process?.paused) {
      await this.transport
        .request("turn/interrupt", { threadId: this.threadId, turnId: this.turnId }, 2000)
        .catch(() => undefined);
    }
    await this.process?.stop();
  }

  async dispose(): Promise<void> {
    await this.process?.stop();
  }
}
