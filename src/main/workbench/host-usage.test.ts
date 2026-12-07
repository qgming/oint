import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { BACKEND_IDS, type BackendId, type BackendInfo } from "@/shared/workbench";
import type { BackendAdapter } from "./backend";
import { createWorkbenchHost, type WorkbenchHost } from "./host";
import { WorkbenchStore } from "./store";

const directories: string[] = [];
const hosts: WorkbenchHost[] = [];
const infos: BackendInfo[] = BACKEND_IDS.map((id) => ({
  id,
  label: id,
  path: `${id}.exe`,
  version: "test",
  available: true,
  capabilities: { images: true, resume: true, delegation: true },
}));

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.dispose();
  const temporaryRoot = await realpath(os.tmpdir());
  for (const directory of directories.splice(0)) {
    const resolved = path.resolve(directory);
    if (
      // Windows runners can expose TEMP through a short path or directory junction.
      path.relative(temporaryRoot, path.dirname(resolved)) !== "" ||
      !path.basename(resolved).startsWith("oint-host-usage-")
    )
      throw new Error("Unexpected fixture cleanup target");
    await rm(resolved, { recursive: true, force: true });
  }
});

it("preserves all native execution identities through CLI changes, context resets and restart", async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "oint-host-usage-")));
  directories.push(directory);
  const roots = {
    home: directory,
    claudeRoot: path.join(directory, "claude"),
    codexRoot: path.join(directory, "codex"),
    piRoot: path.join(directory, "pi"),
    opencodeData: path.join(directory, "opencode"),
  };
  await mkdir(roots.claudeRoot);
  await mkdir(roots.codexRoot);
  let calls = 0;
  const factory = (backend: BackendId): BackendAdapter => ({
    async run(_input, hooks) {
      calls += 1;
      const id = `native-${calls}`;
      const at = new Date().toISOString();
      hooks.event({ type: "native-session", id });
      hooks.event({ type: "usage", usage: { inputTokens: 100, outputTokens: 20 } });
      // A CLI can rotate its native context in the middle of a conversation.
      if (calls === 3) {
        hooks.event({ type: "native-session", id: "native-final" });
        hooks.event({ type: "usage", usage: { inputTokens: 10, outputTokens: 2 } });
      }
      const entries =
        backend === "claude"
          ? [
              {
                type: "assistant",
                sessionId: id,
                cwd: directory,
                timestamp: at,
                message: {
                  id: `m${calls}`,
                  model: "sonnet",
                  usage: { input_tokens: 100, output_tokens: 20 },
                },
              },
            ]
          : [
              { type: "session_meta", payload: { id, cwd: directory } },
              { type: "turn_context", payload: { model: "gpt" } },
              {
                type: "event_msg",
                timestamp: at,
                payload: {
                  type: "token_count",
                  info: {
                    total_token_usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 },
                  },
                },
              },
            ];
      await writeFile(
        path.join(backend === "claude" ? roots.claudeRoot : roots.codexRoot, `${id}.jsonl`),
        entries.map((entry) => JSON.stringify(entry)).join("\n"),
      );
      return { text: "done", nativeSessionId: calls === 3 ? "native-final" : id };
    },
    async abort() {},
    async dispose() {},
  });
  const options = { dataDir: path.join(directory, "state"), factory, nativeUsage: roots };
  const host = await createWorkbenchHost(options);
  hosts.push(host);
  host.setBackends(infos);
  const project = await host.addProject(directory);
  const session = await host.createSession({ projectId: project.id, backend: "claude" });
  await host.send({ sessionId: session.id, text: "first" });
  await host.waitForIdle();
  await host.configureSession(session.id, {
    backend: "codex",
    model: "gpt",
    permissionMode: "",
    reasoningEffort: "",
  });
  await host.send({ sessionId: session.id, text: "second" });
  await host.waitForIdle();
  await host.send({ sessionId: session.id, text: "third" });
  await host.waitForIdle();
  await host.dispose();
  const store = new WorkbenchStore(options.dataDir);
  const saved = await store.load();
  expect(saved.sessions[0]?.nativeUsageSessions).toEqual([
    { backend: "claude", nativeSessionId: "native-1" },
    { backend: "codex", nativeSessionId: "native-2" },
    { backend: "codex", nativeSessionId: "native-3" },
    { backend: "codex", nativeSessionId: "native-final" },
  ]);
  expect(saved.usage.map((bucket) => bucket.nativeSessionId)).toEqual([
    "native-1",
    "native-2",
    "native-3",
    "native-final",
  ]);
  // An idle CLI change stages the next backend. The default report must keep
  // the old native identities even with no new backend turn yet.
  const reopened = await createWorkbenchHost(options);
  hosts.push(reopened);
  reopened.setBackends(infos);
  await reopened.configureSession(session.id, {
    backend: "pi",
    model: "",
    permissionMode: "",
    reasoningEffort: "",
  });
  expect((await reopened.usageStats()).totals.totalTokens).toBe(372);
  expect((await reopened.usageStats()).agents.map((entry) => entry.backend).sort()).toEqual([
    "claude",
    "codex",
  ]);
  expect((await reopened.usageStats({ projectId: "other" })).empty).toBe(true);
  expect(
    JSON.parse(await readFile(store.filePath, "utf8")).sessions[0].nativeUsageSessions,
  ).toHaveLength(4);
});
