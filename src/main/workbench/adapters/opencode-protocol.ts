import { version } from "@/shared/app-info";
import type { BackendOptions, Choice } from "@/shared/workbench";
import { array, type JsonObject, type JsonTransport, object, string } from "./process";

/** OpenCode owns its tools and provider authentication; Oint is only its ACP client. */
export async function initializeOpenCode(rpc: JsonTransport): Promise<JsonObject> {
  const response = await rpc.request("initialize", {
    protocolVersion: 1,
    clientInfo: { name: "oint", title: "Oint CLI Workbench", version },
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
      elicitation: { form: {} },
    },
  });
  if (response.protocolVersion !== 1) throw new Error("OpenCode 返回了不支持的 ACP 版本。");
  return object(response.agentCapabilities);
}

export function opencodeError(error: unknown): unknown {
  if (object(error).code === -32000 || /auth(?:entication)?[ _-]required/i.test(String(error)))
    return new Error(
      "OpenCode 需要提供商认证。请先在终端运行 opencode auth login 完成登录，再重试。 / Sign in with opencode auth login, then retry.",
    );
  return error;
}

/** ACP select options may be grouped; group labels are never selectable values. */
export function configChoices(config: JsonObject): Choice[] {
  return array(config.options).flatMap((value) => {
    const item = object(value);
    if (Array.isArray(item.options)) return configChoices(item);
    const id = string(item.value);
    return id
      ? [{ id, label: string(item.name) || id, description: string(item.description) }]
      : [];
  });
}

export function configOption(session: JsonObject, category: string): JsonObject {
  return (
    array(session.configOptions)
      .map(object)
      .find(
        (item) => item.type === "select" && (item.category === category || item.id === category),
      ) ?? {}
  );
}

/** Provider and model IDs may contain slashes; exact catalog values always win. */
function modelVariant(value: string, models: Choice[]) {
  if (models.some((model) => model.id === value)) return;
  const base = models
    .filter((model) => model.id && value.startsWith(`${model.id}/`))
    .sort((left, right) => right.id.length - left.id.length)[0];
  return base ? { model: base.id, variant: value.slice(base.id.length + 1) } : undefined;
}

export function opencodeOptions(session: JsonObject): BackendOptions {
  const model = configOption(session, "model");
  const effort = configOption(session, "thought_level");
  const agent = configOption(session, "mode");
  const nativeModels = object(session.models);
  const nativeModes = object(session.modes);
  const currentModel = string(model.currentValue) || string(nativeModels.currentModelId);
  const models = model.id
    ? configChoices(model)
    : array(nativeModels.availableModels).map((value) => {
        const item = object(value);
        return {
          id: string(item.modelId),
          label: string(item.name) || string(item.modelId),
          description: string(item.description),
        };
      });
  const efforts = configChoices(effort).map((choice) => choice.id);
  const suffix = modelVariant(currentModel, models);
  const nativeVariant = suffix && efforts.includes(suffix.variant) ? suffix : undefined;
  const defaultModel = nativeVariant?.model || currentModel;
  const defaultReasoningEffort = string(effort.currentValue) || nativeVariant?.variant || "";
  return {
    models: models
      .filter((item) => item.id)
      .map((item) => ({
        ...item,
        // Effort config belongs to the current model only, never the whole catalog.
        ...(item.id === defaultModel
          ? {
              reasoningEfforts: efforts,
              defaultReasoningEffort,
            }
          : {}),
      })),
    permissionModes: [],
    defaultPermission: "",
    agentModes: agent.id
      ? configChoices(agent)
      : array(nativeModes.availableModes)
          .map((value) => {
            const item = object(value);
            return {
              id: string(item.id),
              label: string(item.name) || string(item.id),
              description: string(item.description),
            };
          })
          .filter((item) => item.id),
    defaultModel,
    defaultAgent: string(agent.currentValue) || string(nativeModes.currentModeId),
    defaultReasoningEffort,
  };
}

export interface OpenCodeConfiguration {
  model: string;
  permissionMode: string;
  reasoningEffort?: string;
  agent?: string;
}

/** Reset empty overrides on resume to directory defaults, not retained session state. */
export async function configureOpenCode(
  rpc: JsonTransport,
  sessionId: string,
  initial: JsonObject,
  configuration: OpenCodeConfiguration,
  defaults?: BackendOptions,
): Promise<JsonObject> {
  if (configuration.permissionMode)
    throw new Error("OpenCode 的权限由原生配置控制，主代理不是权限模式。");
  let session = initial;
  async function set(category: string, value: string) {
    if (!value) return;
    const config = configOption(session, category);
    if (config.id) {
      const choices = configChoices(config);
      if (!choices.some((choice) => choice.id === value))
        throw new Error(`OpenCode 当前不支持 ${category}: ${value}。`);
      session = {
        ...session,
        ...(await rpc.request("session/set_config_option", {
          sessionId,
          configId: config.id,
          value,
        })),
      };
      return;
    }
    const native = category === "model" ? object(session.models) : object(session.modes);
    const options = opencodeOptions(session);
    const choices = category === "model" ? options.models : (options.agentModes ?? []);
    if (category !== "thought_level" && choices.some((choice) => choice.id === value)) {
      const model = category === "model";
      await rpc.request(model ? "session/set_model" : "session/set_mode", {
        sessionId,
        [model ? "modelId" : "modeId"]: value,
      });
      session = {
        ...session,
        [model ? "models" : "modes"]: {
          ...native,
          [model ? "currentModelId" : "currentModeId"]: value,
        },
      };
      return;
    }
    throw new Error(`OpenCode 未提供 ${category} 配置接口或不支持 ${value}。`);
  }

  const requestedModel = configuration.model || defaults?.defaultModel || "";
  const suffix = modelVariant(requestedModel, opencodeOptions(session).models);
  // ACP advertises variants only for the selected model. Select its known base
  // first, then validate a suffix against the refreshed native effort choices.
  await set("model", suffix?.model || requestedModel);
  await set("mode", configuration.agent || defaults?.defaultAgent || "");
  const effort = configOption(session, "thought_level");
  if (suffix && !configChoices(effort).some((choice) => choice.id === suffix.variant))
    throw new Error(`OpenCode 当前不支持 thought_level: ${suffix.variant}。`);
  const requestedEffort = configuration.reasoningEffort || suffix?.variant;
  if (requestedEffort) await set("thought_level", requestedEffort);
  else if (configChoices(effort).some((choice) => choice.id === "default"))
    await set("thought_level", "default");
  else if (effort.id && defaults) {
    const selected = opencodeOptions(session).defaultModel;
    const defaultEffort =
      defaults.models.find((model) => model.id === selected)?.defaultReasoningEffort ??
      (selected === defaults.defaultModel ? defaults.defaultReasoningEffort : "");
    if (defaultEffort) await set("thought_level", defaultEffort);
  }
  return session;
}
