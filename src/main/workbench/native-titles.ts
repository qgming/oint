import { readClaudeSessionTitle } from "./adapters/claude";
import { readCodexSessionTitles } from "./adapters/codex";
import { readOpenCodeSessionTitles } from "./adapters/opencode-titles";
import { readPiSessionTitle } from "./adapters/pi";
import type { NativeTitleReader, NativeTitleTarget } from "./backend";

/** Query only names belonging to Oint's known native sessions, without model requests. */
export const readNativeSessionTitles: NativeTitleReader = async (targets) => {
  const titles = new Map<string, string>();
  const nativeGroups = new Map<string, NativeTitleTarget[]>();
  const reads: Promise<void>[] = [];
  for (const target of targets) {
    if (target.backend === "codex" || target.backend === "opencode") {
      const key = JSON.stringify([target.backend, target.executable, target.cwd]);
      const group = nativeGroups.get(key) ?? [];
      group.push(target);
      nativeGroups.set(key, group);
    } else {
      reads.push(
        (async () => {
          const title =
            target.backend === "claude"
              ? await readClaudeSessionTitle(target.nativeSessionId, target.cwd)
              : target.backend === "pi" && target.nativeSessionFile
                ? await readPiSessionTitle(target.nativeSessionFile, target.nativeSessionId)
                : undefined;
          if (title) titles.set(target.sessionId, title);
        })().catch(() => undefined),
      );
    }
  }
  for (const group of nativeGroups.values()) {
    const first = group[0];
    if (!first) continue;
    reads.push(
      (async () => {
        const read =
          first.backend === "opencode" ? readOpenCodeSessionTitles : readCodexSessionTitles;
        const names = await read(
          first.executable,
          first.cwd,
          group.map((target) => target.nativeSessionId),
        );
        for (const target of group) {
          const title = names.get(target.nativeSessionId);
          if (title) titles.set(target.sessionId, title);
        }
      })().catch(() => undefined),
    );
  }
  await Promise.all(reads);
  return titles;
};
