import { readClaudeSessionTitle } from "./adapters/claude";
import { readCodexSessionTitles } from "./adapters/codex";
import { readOpenCodeSessionTitles } from "./adapters/opencode-titles";
import { readPiSessionTitle } from "./adapters/pi";
import type { NativeTitleReader, NativeTitleTarget } from "./backend";

/** Query only names belonging to Oint's known native sessions, without model requests. */
export const readNativeSessionTitles: NativeTitleReader = async (targets) => {
  const titles = new Map<string, string>();
  const nativeGroups = new Map<string, NativeTitleTarget[]>();
  const reads: (() => Promise<void>)[] = [];
  for (const target of targets) {
    if (target.backend === "codex" || target.backend === "opencode") {
      const key = JSON.stringify([target.backend, target.executable, target.cwd]);
      const group = nativeGroups.get(key) ?? [];
      group.push(target);
      nativeGroups.set(key, group);
    } else {
      reads.push(async () => {
        try {
          const title =
            target.backend === "claude"
              ? await readClaudeSessionTitle(target.nativeSessionId, target.cwd)
              : target.backend === "pi" && target.nativeSessionFile
                ? await readPiSessionTitle(target.nativeSessionFile, target.nativeSessionId)
                : undefined;
          if (title) titles.set(target.sessionId, title);
        } catch {
          // A missing native title keeps the saved conversation title.
        }
      });
    }
  }
  for (const group of nativeGroups.values()) {
    const first = group[0];
    if (!first) continue;
    reads.push(async () => {
      try {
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
      } catch {
        // Failure in one CLI does not discard the other title readings.
      }
    });
  }
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(2, reads.length) }, async () => {
      for (let read = reads[next++]; read; read = reads[next++]) await read();
    }),
  );
  return titles;
};
