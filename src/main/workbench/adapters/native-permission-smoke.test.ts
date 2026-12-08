import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import type { BackendHooks, BackendRunInput } from "../backend";
import { codexPermissionOverrides } from "../codex-permissions";
import { findExecutable } from "../discovery";
import { prepareCodexPermissionHooks } from "./codex-permission-hooks";
import { initializeCodex } from "./codex-protocol";
import { deferred, JsonTransport, OwnedProcess, object, string, timeout } from "./process";

async function cleanup(directory: string) {
  if (
    path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir()) ||
    !path.basename(directory).startsWith("oint-permission-native-")
  )
    throw new Error("Unexpected cleanup target");
  await rm(directory, { recursive: true, force: true });
}

/** Real native execution, deterministic local Responses fixture; no paid model or user config. */
it.skipIf(process.env.OINT_NATIVE_SMOKE !== "1")(
  "installed Codex pre-tool policy blocks an execution allowed by a saved rule",
  async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "oint-permission-native-"));
    const nativeHome = path.join(directory, "home");
    const workspace = path.join(directory, "workspace");
    const marker = path.join(workspace, "executed.txt");
    await mkdir(path.join(nativeHome, "rules"), { recursive: true });
    await mkdir(workspace);
    const command = `node -e "require('fs').writeFileSync('executed.txt','ran')"`;
    await writeFile(
      path.join(nativeHome, "rules", "default.rules"),
      'prefix_rule(pattern = ["node"], decision = "allow")\n',
    );
    let responseNumber = 0;
    const provider = createServer(async (request, response) => {
      for await (const _chunk of request) {
        /* drain input */
      }
      if (!request.url?.endsWith("/responses")) {
        response.writeHead(404).end();
        return;
      }
      const first = responseNumber++ === 0;
      const id = `resp-${responseNumber}`;
      const events = [
        { type: "response.created", response: { id } },
        {
          type: "response.output_item.done",
          item: first
            ? {
                type: "function_call",
                call_id: "native-call",
                name: "exec_command",
                arguments: JSON.stringify({ cmd: command, yield_time_ms: 1000 }),
              }
            : {
                type: "message",
                role: "assistant",
                id: "message",
                content: [{ type: "output_text", text: "done" }],
              },
        },
        {
          type: "response.completed",
          response: { id, usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 } },
        },
      ];
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.end(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
    });
    await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
    const address = provider.address();
    if (!address || typeof address === "string") throw new Error("Missing fixture port");
    await writeFile(
      path.join(nativeHome, "config.toml"),
      `model = "mock-model"
model_provider = "oint_mock"
[model_providers.oint_mock]
name = "Local fixture"
base_url = "http://127.0.0.1:${address.port}/v1"
wire_api = "responses"
requires_openai_auth = false
request_max_retries = 0
stream_max_retries = 0
supports_websockets = false
`,
    );
    try {
      const target = await findExecutable("codex");
      for (const scenario of ["unguarded", "denied", "approved"]) {
        const guarded = scenario !== "unguarded";
        if (scenario === "approved")
          await writeFile(path.join(nativeHome, "rules", "default.rules"), "");
        responseNumber = 0;
        await rm(marker, { force: true });
        const input = {
          dataDir: directory,
          sessionId: "test",
          cwd: workspace,
          permissionMode: "auto-edit",
        } as BackendRunInput;
        const hooks = {
          signal: new AbortController().signal,
          approve: vi.fn(async () => ({ choice: scenario === "approved" ? "allow" : "deny" })),
        } as unknown as BackendHooks;
        const bridge = guarded ? await prepareCodexPermissionHooks(input, hooks) : undefined;
        const native = await OwnedProcess.start(
          target!,
          ["app-server", "--listen", "stdio://"],
          workspace,
          { ...process.env, CODEX_HOME: nativeHome },
        );
        const rpc = new JsonTransport(native, "jsonrpc");
        const done = deferred<void>();
        let nativeApprovals = 0;
        rpc.onMessage = (message) => {
          if (message.id !== undefined && message.method) {
            nativeApprovals++;
            rpc.reply(message.id, { decision: "decline" });
          }
          if (message.method === "turn/completed") {
            const turn = object(object(message.params).turn);
            if (turn.status === "failed") done.reject(new Error(JSON.stringify(turn.error)));
            else done.resolve();
          }
        };
        try {
          await initializeCodex(rpc, target!, workspace);
          rpc.send({ method: "initialized", params: {} });
          const options = {
            cwd: workspace,
            ephemeral: true,
            ...codexPermissionOverrides("auto-edit"),
            ...(bridge ? { config: bridge.config } : {}),
          };
          if (bridge) {
            const probe = await rpc.request("thread/start", options);
            const id = string(object(probe.thread).id);
            await bridge.trust(rpc, id);
            await rpc.request("thread/unsubscribe", { threadId: id });
          }
          const active = await rpc.request("thread/start", options);
          const threadId = string(object(active.thread).id);
          await bridge?.verify(rpc, threadId);
          await rpc.request("turn/start", {
            threadId,
            input: [{ type: "text", text: "Execute the fixture command", text_elements: [] }],
          });
          await timeout(
            Promise.race([done.promise, rpc.failed.promise]),
            25_000,
            "Native fixture did not complete",
          );
          expect(nativeApprovals).toBe(0);
          expect(await readFile(marker, "utf8").catch(() => "missing")).toBe(
            scenario === "denied" ? "missing" : "ran",
          );
          expect(hooks.approve).toHaveBeenCalledTimes(guarded ? 1 : 0);
        } finally {
          await native.stop();
          await bridge?.close();
        }
      }
    } finally {
      await new Promise<void>((resolve) => {
        provider.close(() => resolve());
        provider.closeAllConnections();
      });
      await cleanup(directory);
    }
  },
  90_000,
);
