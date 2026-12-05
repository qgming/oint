import { directoryKey } from "../scheduler";
import { initializeOpenCode } from "./opencode-protocol";
import { array, JsonTransport, OwnedProcess, object, string } from "./process";

/** Read only known native IDs in this project; no resume, new session or model call. */
export async function readOpenCodeSessionTitles(
  executable: string,
  cwd: string,
  sessionIds: string[],
): Promise<Map<string, string>> {
  const wanted = new Set(sessionIds.filter(Boolean));
  const titles = new Map<string, string>();
  if (!wanted.size) return titles;
  const process = await OwnedProcess.start(executable, ["acp"], cwd);
  const rpc = new JsonTransport(process, "acp");
  try {
    const capabilities = await initializeOpenCode(rpc);
    if (object(capabilities.sessionCapabilities).list === undefined) return titles;
    const seen = new Set<string>();
    let cursor = "";
    for (let page = 0; page < 100; page++) {
      const response = await rpc.request("session/list", { cwd, ...(cursor ? { cursor } : {}) });
      for (const value of array(response.sessions)) {
        const session = object(value);
        const id = string(session.sessionId);
        const title = string(session.title).trim();
        const directory = string(session.cwd);
        if (
          wanted.has(id) &&
          title &&
          (!directory || directoryKey(directory) === directoryKey(cwd))
        )
          titles.set(id, title);
      }
      if (titles.size === wanted.size) break;
      cursor = string(response.nextCursor);
      if (!cursor) break;
      if (seen.has(cursor)) throw new Error("OpenCode 会话列表分页无效。");
      seen.add(cursor);
    }
    return titles;
  } finally {
    await process.stop();
  }
}
