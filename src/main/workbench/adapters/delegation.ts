import type { DelegationInput, TeamInput } from "@/shared/workbench";
import { type BackendHooks, ORCHESTRATION_INPUT, TEAM_INPUT } from "../backend";

export function delegationInput(value: unknown, requestId: string): DelegationInput {
  return { ...ORCHESTRATION_INPUT.parse(value), requestId };
}

export function teamInput(value: unknown): TeamInput {
  return TEAM_INPUT.parse(value);
}

/** Never freeze a parent process: async tools return while independent children run. */
export async function dispatchOrchestration(
  hooks: BackendHooks,
  input: DelegationInput,
): Promise<string> {
  hooks.signal.throwIfAborted();
  return JSON.stringify(await hooks.delegate(input));
}

export async function dispatchTeam(hooks: BackendHooks, input: TeamInput): Promise<string> {
  hooks.signal.throwIfAborted();
  if (!hooks.team) throw new Error("团队工具未启用。");
  return JSON.stringify(await hooks.team(input));
}
