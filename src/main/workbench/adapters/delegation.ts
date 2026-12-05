import { BACKEND_IDS, type BackendId, type DelegationInput } from "@/shared/workbench";
import type { BackendHooks } from "../backend";
import { type OwnedProcess, object, string } from "./process";

export function delegationInput(value: unknown, requestId: string): DelegationInput {
  const input = object(value);
  if (!BACKEND_IDS.includes(input.backend as BackendId))
    throw new Error("请选择 claude、codex、pi 或 antigravity 子代理。");
  if (!string(input.task).trim()) throw new Error("子代理 task 不能为空。");
  if (
    input.files !== undefined &&
    (!Array.isArray(input.files) || input.files.some((file: unknown) => typeof file !== "string"))
  )
    throw new Error("files 必须是路径数组。");
  return {
    backend: input.backend as BackendId,
    task: string(input.task),
    requestId,
    context: string(input.context) || undefined,
    files: input.files as string[] | undefined,
    expectedResult: string(input.expectedResult) || undefined,
    childSessionId: string(input.childSessionId) || undefined,
  };
}

export async function delegatePaused(
  process: OwnedProcess,
  hooks: BackendHooks,
  input: DelegationInput,
): Promise<string> {
  hooks.signal.throwIfAborted();
  const resume = await process.pause();
  try {
    hooks.signal.throwIfAborted();
    const result = await Promise.race([hooks.delegate(input), process.pauseLost.promise]);
    if (result.status === "interrupted") {
      // The host uses interrupted when child shutdown cannot be confirmed. The
      // parent must not resume and write beside a possibly live child.
      await process.stop();
      throw new Error("子代理退出尚未确认，父代理已停止以保持目录互斥。");
    }
    return JSON.stringify(result);
  } finally {
    await resume();
  }
}
