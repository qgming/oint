import type { BackendOptions } from "@/shared/workbench";
import {
  configOption,
  initializeOpenCode,
  opencodeError,
  opencodeOptions,
} from "./opencode-protocol";
import { type JsonObject, JsonTransport, OwnedProcess, object, string } from "./process";

const maximumModelProbes = 128;
const modelProbeBudgetMs = 10_000;

/** Discover native configuration without a prompt, then delete only our empty session. */
export async function readOpenCodeOptions(
  executable: string,
  cwd: string,
): Promise<BackendOptions> {
  const process = await OwnedProcess.start(executable, ["acp"], cwd);
  const rpc = new JsonTransport(process, "acp");
  let sessionId = "";
  let disposeMethod = "";
  try {
    const capabilities = await initializeOpenCode(rpc);
    const sessions = object(capabilities.sessionCapabilities);
    disposeMethod =
      sessions.delete !== undefined
        ? "session/delete"
        : sessions.close !== undefined
          ? "session/close"
          : "";
    const session = await rpc.request("session/new", { cwd, mcpServers: [] });
    sessionId = string(session.sessionId);
    if (!sessionId) throw new Error("OpenCode 未返回配置会话 ID。");
    const options = opencodeOptions(session);
    const modelConfig = configOption(session, "model");
    if (!modelConfig.id) return options;

    // OpenCode reports variants only for the active model. Query actual native
    // choices serially; no parallel mutations of one session and no guesses for
    // huge provider catalogs. Unknown entries keep reasoningEfforts undefined.
    const deadline = Date.now() + modelProbeBudgetMs;
    let probes = 0;
    for (const model of options.models) {
      if (model.id === options.defaultModel) continue;
      if (probes >= maximumModelProbes || Date.now() >= deadline) break;
      probes++;
      let updated: JsonObject;
      try {
        updated = await rpc.request(
          "session/set_config_option",
          { sessionId, configId: modelConfig.id, value: model.id },
          Math.max(1, deadline - Date.now()),
        );
      } catch {
        // Preserve the model catalog if a provider disappears during discovery.
        // A timed-out change may still be running, so do not send another change.
        if (Date.now() >= deadline) break;
        continue;
      }
      const current = opencodeOptions(updated);
      if (current.defaultModel !== model.id) continue;
      const actual = current.models.find((candidate) => candidate.id === model.id);
      model.reasoningEfforts = actual?.reasoningEfforts ?? [];
      model.defaultReasoningEffort = actual?.defaultReasoningEffort ?? "";
    }
    return options;
  } catch (error) {
    throw opencodeError(error);
  } finally {
    try {
      if (sessionId && disposeMethod) await rpc.request(disposeMethod, { sessionId }, 5_000);
    } finally {
      await process.stop();
    }
  }
}
