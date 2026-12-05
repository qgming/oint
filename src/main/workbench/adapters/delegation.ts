import type { DelegationInput } from "@/shared/workbench";
import { type BackendHooks, ORCHESTRATION_INPUT } from "../backend";

export function delegationInput(value: unknown, requestId: string): DelegationInput {
  return { ...ORCHESTRATION_INPUT.parse(value), requestId };
}

/** Never freeze a parent process: async tools return while independent children run. */
export async function dispatchOrchestration(
  hooks: BackendHooks,
  input: DelegationInput,
): Promise<string> {
  hooks.signal.throwIfAborted();
  return JSON.stringify(await hooks.delegate(input));
}
