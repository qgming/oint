import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import type { BackendHooks, BackendRunInput } from "../backend";
import { DELEGATION_TOOL_NAME, TEAM_TOOL_NAME } from "../backend";
import { findExecutable } from "../discovery";
import { type PermissionOperation, permissionDecision } from "../permission-policy";
import { array, type JsonObject, type JsonTransport, object, string } from "./process";

const events = ["PreToolUse", "PermissionRequest"] as const;

function operation(payload: JsonObject): PermissionOperation {
  const name = string(payload.tool_name);
  const input = object(payload.tool_input);
  return {
    name,
    input:
      name === "apply_patch"
        ? { patch: input.command, cwd: payload.cwd }
        : { ...input, cwd: payload.cwd },
  };
}

function fingerprint(payload: JsonObject): string {
  // Native PermissionRequest adds a description to Bash, but uses the same
  // command and cwd as PreToolUse. Other tools retain their exact arguments.
  const name = string(payload.tool_name);
  const input = object(payload.tool_input);
  return JSON.stringify([
    payload.session_id,
    payload.turn_id,
    payload.agent_id,
    payload.cwd,
    name,
    (name === "Bash" && !string(input.description).startsWith("network-access ")) ||
    name === "apply_patch"
      ? input.command
      : payload.tool_input,
  ]);
}

/** PreToolUse also runs for commands covered by saved native allow rules. */
export function codexHookPolicy(input: BackendRunInput, hooks: BackendHooks) {
  const decisions = new Map<string, { fingerprint: string; allowed: Promise<boolean> }>();
  const reviewed = new Map<string, number>();
  let turnSignal = hooks.signal;
  return async (payload: JsonObject): Promise<JsonObject> => {
    const signal = hooks.signal;
    signal.throwIfAborted();
    if (turnSignal !== signal) {
      decisions.clear();
      reviewed.clear();
      turnSignal = signal;
    }
    const event = payload.hook_event_name;
    if (
      !events.includes(event as (typeof events)[number]) ||
      !string(payload.session_id) ||
      !string(payload.turn_id)
    )
      throw new Error("Invalid Codex permission hook request");
    const name = string(payload.tool_name);
    // These are native identities, not display titles. The host separately
    // checks orchestration scope; genuine questions must reach their UI.
    if (["request_user_input", DELEGATION_TOOL_NAME, TEAM_TOOL_NAME].includes(name)) return {};
    const key = fingerprint(payload);
    const ask = async () => {
      const network = string(object(payload.tool_input).description).startsWith("network-access ");
      if (
        !network &&
        permissionDecision(input.permissionMode, operation(payload), input.cwd) === "allow"
      )
        return true;
      const answer = await hooks.approve({
        kind: "permission",
        title: `Codex 请求使用 ${name}`,
        description: [string(payload.cwd), JSON.stringify(payload.tool_input, null, 2)].join("\n"),
        choices: [
          { id: "allow", label: "允许这次" },
          { id: "deny", label: "拒绝" },
        ],
      });
      signal.throwIfAborted();
      return answer.choice === "allow";
    };
    if (event === "PreToolUse") {
      const id = string(payload.tool_use_id);
      if (!id) throw new Error("Missing Codex tool call ID");
      const call = `${payload.session_id}:${payload.turn_id}:${id}`;
      let decision = decisions.get(call);
      if (decision && decision.fingerprint !== key)
        throw new Error("Codex tool call changed after permission review");
      if (!decision) {
        decision = { fingerprint: key, allowed: ask() };
        decisions.set(call, decision);
        if (await decision.allowed) reviewed.set(key, (reviewed.get(key) ?? 0) + 1);
      }
      return (await decision.allowed)
        ? {}
        : {
            hookSpecificOutput: {
              hookEventName: event,
              permissionDecision: "deny",
              permissionDecisionReason: "用户拒绝了此操作。",
            },
          };
    }
    // Only an identical, turn-scoped operation can consume an earlier approval.
    // Changed inputs and additional permissions are classified independently.
    const count = reviewed.get(key) ?? 0;
    if (count) reviewed.set(key, count - 1);
    const allowed = count > 0 || (await ask());
    return {
      hookSpecificOutput: {
        hookEventName: event,
        decision: { behavior: allowed ? "allow" : "deny" },
      },
    };
  };
}

export function codexPermissionHookSource(url: string, token: string): string {
  return `let body = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { body += chunk; if (body.length > 1048576) process.exit(2); });
process.stdin.on('end', async () => {
  try {
    const response = await fetch(${JSON.stringify(url)}, { method: 'POST', headers: { authorization: ${JSON.stringify(`Bearer ${token}`)}, 'content-type': 'application/json' }, body });
    if (!response.ok) throw new Error('Oint permission policy unavailable');
    const result = await response.json();
    process.stdout.write(JSON.stringify(result));
  } catch { process.stderr.write('Oint permission policy unavailable'); process.exitCode = 2; }
});
`;
}

/** Session-only flags; neither user config nor trust for unrelated hooks is changed. */
export async function prepareCodexPermissionHooks(input: BackendRunInput, hooks: BackendHooks) {
  const node = await findExecutable("node");
  if (!node) throw new Error("Codex 统一权限控制需要本机 Node.js。");
  const directory = path.join(input.dataDir, "native", "codex", input.sessionId, "permissions");
  await mkdir(directory, { recursive: true });
  const token = randomUUID();
  const entry = path.join(directory, `hook-${token}.cjs`);
  const decide = codexHookPolicy(input, hooks);
  const server = createServer(async (request, response) => {
    if (
      request.method !== "POST" ||
      request.url !== "/permission" ||
      request.headers.authorization !== `Bearer ${token}`
    ) {
      response.writeHead(403).end();
      return;
    }
    try {
      let body = "";
      for await (const chunk of request) {
        body += String(chunk);
        if (body.length > 1024 * 1024) throw new Error("Permission input too large");
      }
      const result = await decide(object(JSON.parse(body)));
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify(result));
    } catch {
      response.writeHead(403).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const close = async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    await rm(entry, { force: true });
  };
  try {
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Cannot start Codex permission bridge");
    await writeFile(
      entry,
      codexPermissionHookSource(`http://127.0.0.1:${address.port}/permission`, token),
    );
    // Only base64 alphabet appears inside shell quotes, including on Windows.
    const command = `node -e "require(Buffer.from('${Buffer.from(entry).toString("base64")}','base64').toString())"`;
    // Codex selects the hook shell. Resolve node from the installed runtime's
    // directory, and disable cmd.exe's implicit lookup in the tool's cwd.
    const env = {
      PATH: `${path.dirname(path.resolve(node))}${path.delimiter}${process.env.PATH ?? ""}`,
      NoDefaultCurrentDirectoryInExePath: "1",
    };
    const config: JsonObject = {
      "features.hooks": true,
      ...Object.fromEntries(
        events.map((event) => [
          `hooks.${event}`,
          [{ hooks: [{ type: "command", command, env, timeout: 3600, onFailure: "block" }] }],
        ]),
      ),
    };
    const list = async (transport: JsonTransport, threadId: string) => {
      const response = await transport.request("hooks/list", { threadId }, 10_000);
      const found = array(response.data)
        .flatMap((entry) => array(object(entry).hooks).map(object))
        .filter(
          (hook) =>
            hook.command === command && hook.source === "sessionFlags" && hook.enabled === true,
        );
      if (
        !["preToolUse", "permissionRequest"].every((event) =>
          found.some(
            (hook) => hook.eventName === event && string(hook.key) && string(hook.currentHash),
          ),
        )
      )
        throw new Error(
          "Codex 未加载统一权限钩子，请升级 CLI 后重试。 / Codex did not load the permission policy hooks.",
        );
      return found;
    };
    return {
      config,
      close,
      async trust(transport: JsonTransport, threadId: string) {
        const found = await list(transport, threadId);
        config["hooks.state"] = Object.fromEntries(
          found.map((hook) => [
            string(hook.key),
            { enabled: true, trusted_hash: hook.currentHash },
          ]),
        );
      },
      async verify(transport: JsonTransport, threadId: string) {
        if ((await list(transport, threadId)).some((hook) => hook.trustStatus !== "trusted"))
          throw new Error(
            "Codex 未启用统一权限钩子。 / Codex permission policy hooks are not trusted.",
          );
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
