import type { SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
import type { ExecutableCommand } from "../discovery";

/** Preserve the resolved runtime when the SDK launches our JavaScript entry. */
export function claudeSpawnCommand(
  resolved: ExecutableCommand,
  requested: Pick<SpawnOptions, "command" | "args">,
): { executable: string; args: string[] } {
  const entry = resolved.args[0];
  if (entry && /\.(?:js|mjs|cjs)$/i.test(entry)) {
    // The SDK's runtime option accepts only bare names (node/bun/deno).
    if (requested.args[0] === entry)
      return { executable: resolved.executable, args: requested.args };
    // Some SDK versions classify .cjs entries as native executables.
    if (requested.command === entry)
      return { executable: resolved.executable, args: [entry, ...requested.args] };
  }
  return { executable: requested.command, args: requested.args };
}
