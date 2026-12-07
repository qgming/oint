import { query, type SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
import type { ExecutableCommand } from "../discovery";

/** Use Claude Code's own prompt and contain the SDK's process.env mutation. */
export function claudeQuery(input: Parameters<typeof query>[0]): ReturnType<typeof query> {
  const sdkVersion = process.env.CLAUDE_AGENT_SDK_VERSION;
  try {
    return query({
      ...input,
      options: {
        ...input.options,
        systemPrompt: { type: "preset", preset: "claude_code" },
      },
    });
  } finally {
    if (sdkVersion === undefined) delete process.env.CLAUDE_AGENT_SDK_VERSION;
    else process.env.CLAUDE_AGENT_SDK_VERSION = sdkVersion;
  }
}

/** Keep the native environment; only the SDK's stdio coordination flags are needed. */
export function claudeSpawnEnvironment(
  resolved: ExecutableCommand,
  requested: Pick<SpawnOptions, "env">,
): NodeJS.ProcessEnv {
  const env = { ...resolved.env };
  for (const name of [
    "CLAUDE_CODE_SDK_READS_SESSION_STATE",
    "CLAUDE_CODE_SDK_READS_STARTUP_MARKS",
    "CLAUDE_CODE_SDK_HAS_OAUTH_REFRESH",
    "CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH",
  ]) {
    if (env[name] === undefined && requested.env[name] !== undefined)
      env[name] = requested.env[name];
  }
  return env;
}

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
