import type { BackendOptions } from "@/shared/workbench";
import { executableCommand } from "../discovery";
import {
  configOption,
  initializeOpenCode,
  opencodeError,
  opencodeOptions,
} from "./opencode-protocol";
import {
  cancelled,
  deferred,
  type JsonObject,
  JsonTransport,
  OwnedProcess,
  object,
  spawnOwned,
  string,
} from "./process";

const maximumModelProbes = 128;
const modelProbeBudgetMs = 10_000;

/** Discover native configuration without a prompt, then delete only our empty session. */
export async function readOpenCodeOptions(
  executable: string,
  cwd: string,
  signal?: AbortSignal,
): Promise<BackendOptions> {
  const command = await executableCommand(executable, ["acp"], signal);
  signal?.throwIfAborted();
  const process = new OwnedProcess(spawnOwned(command.executable, command.args, cwd, command.env));
  const rpc = new JsonTransport(process, "acp");
  const aborted = deferred<never>();
  const abort = () => {
    aborted.reject(signal?.reason ?? cancelled());
    void process.stop().catch(() => undefined);
  };
  signal?.addEventListener("abort", abort, { once: true });
  let sessionId = "";
  let disposeMethod = "";
  let discovery: Promise<BackendOptions> | undefined;
  try {
    signal?.throwIfAborted();
    discovery = (async () => {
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
    })();
    return await Promise.race([discovery, aborted.promise]);
  } catch (error) {
    if (signal?.aborted) throw signal.reason ?? cancelled();
    throw opencodeError(error);
  } finally {
    try {
      if (sessionId && disposeMethod && !signal?.aborted)
        await Promise.race([rpc.request(disposeMethod, { sessionId }, 5_000), aborted.promise]);
    } finally {
      signal?.removeEventListener("abort", abort);
      await process.stop();
      await discovery?.catch(() => undefined);
      signal?.throwIfAborted();
    }
  }
}
