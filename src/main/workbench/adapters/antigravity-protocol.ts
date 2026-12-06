import { version } from "@/shared/app-info";
import type { BackendLaunchConfiguration, BackendOptions, Choice } from "@/shared/workbench";
import { array, type JsonObject, type JsonTransport, object, string } from "./process";

export async function initializeAntigravity(
  rpc: JsonTransport,
  launch: BackendLaunchConfiguration = {},
): Promise<JsonObject> {
  const result = await rpc.request("initialize", {
    protocolVersion: 1,
    clientInfo: { name: "oint", title: "Oint CLI Workbench", version },
    // Native tools execute inside the owned CLI; Oint does not implement a second filesystem.
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  });
  if (result.protocolVersion !== 1) throw new Error("Antigravity CLI 返回了不支持的 ACP 版本。");
  if (launch.launchMode === "magpie") {
    if (!array(result.authMethods).some((method) => object(method).id === "gemini-api-key"))
      throw new Error("当前 Antigravity ACP 未提供 API Key 认证，无法使用 Magpie，请升级 CLI。");
    await rpc.request("authenticate", { methodId: "gemini-api-key" });
  }
  return object(result.agentCapabilities);
}

export function antigravityError(error: unknown, launch: BackendLaunchConfiguration = {}): unknown {
  if (object(error).code === -32000 || /authentication required/i.test(String(error)))
    return new Error(
      launch.launchMode === "magpie"
        ? "Magpie 模式认证失败。请检查 Magpie 中 Antigravity CLI 的连接与网关状态，再重新检测。 / Check Antigravity CLI's connection and gateway in Magpie, then retry."
        : "Antigravity CLI 需要登录。请先在终端运行 agy 完成登录，或在设置中切换到 Magpie，再重新检测。 / Sign in with agy or select Magpie in settings, then retry.",
    );
  return error;
}

/** ACP permits grouped select values; never turn a group heading into a model. */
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

export function antigravityOptions(session: JsonObject): BackendOptions {
  const model = configOption(session, "model");
  const thought = configOption(session, "thought_level");
  const mode = configOption(session, "mode");
  const nativeModels = object(session.models);
  const nativeModes = object(session.modes);
  const efforts = configChoices(thought).map((choice) => choice.id);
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
  return {
    models: models
      .filter((item) => item.id)
      .map((item) => ({ ...item, reasoningEfforts: efforts })),
    // Only publish modes actually exposed over ACP, which can differ from the terminal UI.
    permissionModes: mode.id
      ? configChoices(mode)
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
    defaultModel: string(model.currentValue) || string(nativeModels.currentModelId),
    defaultPermission: string(mode.currentValue) || string(nativeModes.currentModeId),
    defaultReasoningEffort: string(thought.currentValue),
  };
}

/** Apply overrides after every native resume; an empty override keeps the CLI-resolved default. */
export async function configureAntigravity(
  rpc: JsonTransport,
  sessionId: string,
  initial: JsonObject,
  configuration: { model: string; permissionMode: string; reasoningEffort?: string },
): Promise<JsonObject> {
  let session = initial;
  for (const [category, value] of [
    ["model", configuration.model],
    ["mode", configuration.permissionMode],
    ["thought_level", configuration.reasoningEffort],
  ]) {
    if (!value || !category) continue;
    const config = configOption(session, category);
    if (config.id) {
      if (!configChoices(config).some((choice) => choice.id === value))
        throw new Error(`Antigravity CLI 当前不支持 ${category}: ${value}。`);
      // Always reapply explicit selections; the session can retain an old native override.
      session = {
        ...session,
        ...(await rpc.request("session/set_config_option", {
          sessionId,
          configId: config.id,
          value,
        })),
      };
    } else if (category === "model" && object(session.models).availableModels) {
      await rpc.request("session/set_model", { sessionId, modelId: value });
      session = { ...session, models: { ...object(session.models), currentModelId: value } };
    } else if (category === "mode" && object(session.modes).availableModes) {
      await rpc.request("session/set_mode", { sessionId, modeId: value });
      session = { ...session, modes: { ...object(session.modes), currentModeId: value } };
    } else {
      throw new Error(`Antigravity CLI 未提供 ${category} 配置接口。`);
    }
  }
  return session;
}
