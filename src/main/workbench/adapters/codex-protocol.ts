import { runLocalCommand, validateCliVersion } from "../discovery";
import type { JsonObject, JsonTransport } from "./process";

/** Codex derives its HTTP originator and User-Agent from this handshake. */
export async function initializeCodex(
  rpc: JsonTransport,
  executable: string,
  cwd: string,
  timeout?: number,
  signal?: AbortSignal,
): Promise<JsonObject> {
  // Read the executable we are launching, including after an in-place CLI update.
  // Oint's version must never become part of the CLI's provider identity.
  const output = await runLocalCommand(executable, ["--version"], { cwd, signal });
  signal?.throwIfAborted();
  validateCliVersion("codex", output);
  const version = output.match(/\bv?(\d+\.\d+\.\d+)\b/i)?.[1];
  if (!version) throw new Error("Codex CLI 没有返回有效的版本信息。");
  return rpc.request(
    "initialize",
    {
      clientInfo: { name: "codex-tui", version },
      capabilities: { experimentalApi: true },
    },
    timeout,
  );
}
