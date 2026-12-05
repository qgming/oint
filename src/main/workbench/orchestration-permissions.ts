import type { BackendId, DelegationInput, WorkbenchSession } from "@/shared/workbench";

function level(backend: BackendId, mode: string, agent?: string): 0 | 1 | 2 {
  if (backend === "pi") return mode === "oint-read-only" ? 0 : mode === "oint-ask" ? 1 : 2;
  if (backend === "opencode")
    return mode ? 2 : agent === "plan" ? 0 : !agent || agent === "build" ? 1 : 2;
  if (backend === "codex") {
    if (["read-only", ":read-only"].includes(mode)) return 0;
    return ["", ":ask-for-approval", ":workspace", "workspace-write"].includes(mode) ? 1 : 2;
  }
  if (mode === "plan") return 0;
  if (["", "default", "manual", "acceptEdits"].includes(mode)) return 1;
  // Native custom profiles and noninteractive modes may grant full access.
  return 2;
}

export function delegationCeiling(session: WorkbenchSession): 0 | 1 | 2 {
  return Math.min(
    session.permissionCeiling ?? 2,
    level(session.backend, session.permissionMode, session.agent),
  ) as 0 | 1 | 2;
}

/** Conservative cross-provider mapping. Providers without a restricted mode cannot inherit it. */
export function childConfiguration(
  parent: WorkbenchSession,
  backend: BackendId,
  input: DelegationInput,
) {
  const ceiling = delegationCeiling(parent);
  let permissionMode =
    backend === parent.backend
      ? parent.permissionMode
      : backend === "claude"
        ? ceiling === 0
          ? "plan"
          : "default"
        : backend === "codex"
          ? ceiling === 0
            ? ":read-only"
            : ":ask-for-approval"
          : backend === "antigravity"
            ? ceiling === 0
              ? "plan"
              : "default"
            : backend === "pi"
              ? ceiling === 0
                ? "oint-read-only"
                : "oint-ask"
              : "";
  let agent =
    backend === "opencode" ? (ceiling === 0 ? "plan" : (input.agent ?? "build")) : undefined;
  if (input.permissionMode !== undefined) permissionMode = input.permissionMode;
  if (input.agent !== undefined) agent = input.agent;
  if (!permissionMode && backend === "claude") permissionMode = ceiling === 0 ? "plan" : "default";
  if (!permissionMode && backend === "codex")
    permissionMode = ceiling === 0 ? ":read-only" : ":ask-for-approval";
  if (!permissionMode && backend === "antigravity")
    permissionMode = ceiling === 0 ? "plan" : "default";
  if (backend === "pi" && !permissionMode)
    permissionMode = ceiling === 0 ? "oint-read-only" : "oint-ask";
  if (level(backend, permissionMode, agent) > ceiling)
    throw new Error("子代理权限不能高于父会话。");
  if (backend === "opencode" && permissionMode)
    throw new Error("OpenCode 权限由原生配置控制，请使用 agent 选择主代理。");
  const permissionCeiling = Math.min(ceiling, level(backend, permissionMode, agent)) as 0 | 1 | 2;
  return { permissionMode, permissionCeiling, ...(agent ? { agent } : {}) };
}
