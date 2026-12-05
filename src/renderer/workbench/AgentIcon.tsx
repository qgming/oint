import { Antigravity, ClaudeCode, Codex, OpenCode, Pi } from "@lobehub/icons";
import type { BackendId } from "@/shared/workbench";

export function AgentIcon({ backend, size = 18 }: { backend: BackendId; size?: number }) {
  return (
    <span className={`wb-agent-icon wb-agent-icon-${backend}`} aria-hidden="true">
      {backend === "claude" ? (
        <ClaudeCode.Color size={size} />
      ) : backend === "codex" ? (
        <Codex.Color size={size} />
      ) : backend === "antigravity" ? (
        <Antigravity.Color size={size} />
      ) : backend === "opencode" ? (
        <OpenCode size={size} />
      ) : (
        <Pi size={size} />
      )}
    </span>
  );
}
