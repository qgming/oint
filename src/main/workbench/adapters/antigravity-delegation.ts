import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import {
  type BackendHooks,
  type BuiltinTools,
  DELEGATION_DESCRIPTION,
  DELEGATION_SCHEMA,
  DELEGATION_TOOL_NAME,
  TEAM_DESCRIPTION,
  TEAM_SCHEMA,
  TEAM_TOOL_NAME,
} from "../backend";
import { findExecutable } from "../discovery";
import { delegationInput, dispatchOrchestration, dispatchTeam, teamInput } from "./delegation";
import { type JsonObject, messageOf, type OwnedProcess, object } from "./process";

const DEFAULT_TOOLS: BuiltinTools = { delegation: true, teams: true };

/** The native CLI owns this stdio MCP helper; only its authenticated loopback request reaches Oint. */
export function acpBridgeSource(
  backend: "antigravity" | "opencode",
  tools: BuiltinTools = DEFAULT_TOOLS,
): string {
  const toolList = [
    tools.delegation
      ? `{ name: ${JSON.stringify(DELEGATION_TOOL_NAME)}, description: ${JSON.stringify(DELEGATION_DESCRIPTION)}, inputSchema: ${JSON.stringify(DELEGATION_SCHEMA)} }`
      : "",
    tools.teams
      ? `{ name: ${JSON.stringify(TEAM_TOOL_NAME)}, description: ${JSON.stringify(TEAM_DESCRIPTION)}, inputSchema: ${JSON.stringify(TEAM_SCHEMA)} }`
      : "",
  ]
    .filter(Boolean)
    .join(",\n        ");
  const toolNames = [
    tools.delegation ? DELEGATION_TOOL_NAME : "",
    tools.teams ? TEAM_TOOL_NAME : "",
  ]
    .filter(Boolean)
    .map((name) => JSON.stringify(name))
    .join(", ");
  const urlExpression =
    tools.delegation && tools.teams
      ? `message.params?.name === ${JSON.stringify(TEAM_TOOL_NAME)} ? process.env.OINT_TEAM_URL : process.env.OINT_DELEGATE_URL`
      : tools.teams
        ? "process.env.OINT_TEAM_URL"
        : "process.env.OINT_DELEGATE_URL";
  return `const readline = require('node:readline');
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', async line => {
  let message;
  try {
    message = JSON.parse(line);
    if (message.id === undefined) return;
    if (message.method === 'initialize') {
      send(message.id, { protocolVersion: message.params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'oint', version: '1.0.0' } });
    } else if (message.method === 'ping') {
      send(message.id, {});
    } else if (message.method === 'tools/list') {
      send(message.id, { tools: [${toolList}] });
    } else if (message.method === 'tools/call' && [${toolNames}].includes(message.params?.name)) {
      const url = ${urlExpression};
      const response = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer ' + process.env.OINT_DELEGATE_TOKEN, 'content-type': 'application/json' }, body: JSON.stringify({ arguments: message.params.arguments, requestId: ${JSON.stringify(`${backend}-mcp:`)} + message.id }) });
      if (!response.ok) throw new Error('Oint tool failed (' + response.status + ')');
      send(message.id, await response.json());
    } else {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } }) + '\\n');
    }
  } catch (error) {
    if (message?.id !== undefined) send(message.id, { content: [{ type: 'text', text: String(error.message || error) }], isError: true });
  }
});
`;
}

export function antigravityDelegationBridge(
  directory: string,
  hooks: BackendHooks,
  owned: () => OwnedProcess | undefined,
  allowed: () => boolean,
  teamAllowed: () => boolean,
  tools: BuiltinTools = DEFAULT_TOOLS,
) {
  return acpDelegationBridge("antigravity", directory, hooks, owned, allowed, teamAllowed, tools);
}

export async function acpDelegationBridge(
  backend: "antigravity" | "opencode",
  directory: string,
  hooks: BackendHooks,
  owned: () => OwnedProcess | undefined,
  allowed: () => boolean,
  teamAllowed: () => boolean,
  tools: BuiltinTools = DEFAULT_TOOLS,
) {
  const label = backend === "opencode" ? "OpenCode" : "Antigravity";
  const node = await findExecutable("node");
  if (!node) throw new Error(`${label} 跨 CLI 派遣需要本机 Node.js。`);
  await mkdir(directory, { recursive: true });
  const entry = path.join(directory, "oint-delegate.cjs");
  await writeFile(entry, acpBridgeSource(backend, tools), "utf8");
  const token = randomUUID();
  const requests = new Map<string, { fingerprint: string; result: Promise<JsonObject> }>();
  let turnSignal = hooks.signal;
  const server = createServer(async (request, response) => {
    const team = request.url === "/team";
    if (
      request.method !== "POST" ||
      (request.url !== "/delegate" && !team) ||
      request.headers.authorization !== `Bearer ${token}`
    ) {
      response.writeHead(403).end();
      return;
    }
    try {
      let body = "";
      for await (const chunk of request) {
        body += String(chunk);
        if (body.length > 1024 * 1024) throw new Error("派遣输入超过 1 MiB。");
      }
      const input = object(JSON.parse(body));
      if (typeof input.requestId !== "string" || !input.requestId)
        throw new Error("缺少原生工具请求 ID。");
      hooks.signal.throwIfAborted();
      if (turnSignal !== hooks.signal) {
        requests.clear();
        turnSignal = hooks.signal;
      }
      if (team ? !teamAllowed() : !allowed())
        throw new Error(`当前 ${label} 会话没有${team ? "团队" : "派遣"}权限。`);
      if (!owned()) throw new Error("父会话已停止。");
      const task = team
        ? teamInput(input.arguments)
        : delegationInput(input.arguments, input.requestId);
      const fingerprint = JSON.stringify(task);
      let accepted = requests.get(input.requestId);
      if (accepted && accepted.fingerprint !== fingerprint)
        throw new Error("同一工具请求不能改变任务内容。");
      if (!accepted) {
        accepted = {
          fingerprint,
          result: team
            ? dispatchTeam(hooks, teamInput(input.arguments)).then((text) => ({
                content: [{ type: "text", text }],
                isError: false,
              }))
            : dispatchOrchestration(hooks, delegationInput(input.arguments, input.requestId)).then(
                (text) => ({
                  content: [{ type: "text", text }],
                  isError: object(JSON.parse(text)).status === "failed",
                }),
              ),
        };
        requests.set(input.requestId, accepted);
      }
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify(await accepted.result));
    } catch (error) {
      response.setHeader("Content-Type", "application/json");
      response.end(
        JSON.stringify({ content: [{ type: "text", text: messageOf(error) }], isError: true }),
      );
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error(`无法启动 ${label} 派遣桥接。`);
  }
  let closing: Promise<void> | undefined;
  return {
    config: {
      name: "oint",
      command: node,
      args: [entry],
      env: [
        ...(tools.delegation
          ? [{ name: "OINT_DELEGATE_URL", value: `http://127.0.0.1:${address.port}/delegate` }]
          : []),
        ...(tools.teams
          ? [{ name: "OINT_TEAM_URL", value: `http://127.0.0.1:${address.port}/team` }]
          : []),
        { name: "OINT_DELEGATE_TOKEN", value: token },
      ],
    },
    close() {
      closing ??= new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }).catch((error: unknown) => {
        closing = undefined;
        throw error;
      });
      return closing;
    },
  };
}
