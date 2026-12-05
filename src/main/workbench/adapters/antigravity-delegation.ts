import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import {
  type BackendHooks,
  DELEGATION_DESCRIPTION,
  DELEGATION_SCHEMA,
  DELEGATION_TOOL_NAME,
} from "../backend";
import { findExecutable } from "../discovery";
import { delegationInput, dispatchOrchestration } from "./delegation";
import { type JsonObject, messageOf, type OwnedProcess, object } from "./process";

/** The native CLI owns this stdio MCP helper; only its authenticated loopback request reaches Oint. */
export function acpBridgeSource(backend: "antigravity" | "opencode"): string {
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
      send(message.id, { tools: [{ name: ${JSON.stringify(DELEGATION_TOOL_NAME)}, description: ${JSON.stringify(DELEGATION_DESCRIPTION)}, inputSchema: ${JSON.stringify(DELEGATION_SCHEMA)} }] });
    } else if (message.method === 'tools/call' && message.params?.name === ${JSON.stringify(DELEGATION_TOOL_NAME)}) {
      const response = await fetch(process.env.OINT_DELEGATE_URL, { method: 'POST', headers: { authorization: 'Bearer ' + process.env.OINT_DELEGATE_TOKEN, 'content-type': 'application/json' }, body: JSON.stringify({ arguments: message.params.arguments, requestId: ${JSON.stringify(`${backend}-mcp:`)} + message.id }) });
      if (!response.ok) throw new Error('Oint delegation failed (' + response.status + ')');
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

export function antigravityBridgeSource(): string {
  return acpBridgeSource("antigravity");
}

export function antigravityDelegationBridge(
  directory: string,
  hooks: BackendHooks,
  owned: () => OwnedProcess | undefined,
  allowed: () => boolean,
) {
  return acpDelegationBridge("antigravity", directory, hooks, owned, allowed);
}

export async function acpDelegationBridge(
  backend: "antigravity" | "opencode",
  directory: string,
  hooks: BackendHooks,
  owned: () => OwnedProcess | undefined,
  allowed: () => boolean,
) {
  const label = backend === "opencode" ? "OpenCode" : "Antigravity";
  const node = await findExecutable("node");
  if (!node) throw new Error(`${label} 跨 CLI 派遣需要本机 Node.js。`);
  await mkdir(directory, { recursive: true });
  const entry = path.join(directory, "oint-delegate.cjs");
  await writeFile(entry, acpBridgeSource(backend), "utf8");
  const token = randomUUID();
  const requests = new Map<string, { fingerprint: string; result: Promise<JsonObject> }>();
  const server = createServer(async (request, response) => {
    if (
      request.method !== "POST" ||
      request.url !== "/delegate" ||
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
        throw new Error("缺少原生派遣请求 ID。");
      hooks.signal.throwIfAborted();
      if (!allowed()) throw new Error(`当前 ${label} 会话没有派遣权限。`);
      if (!owned()) throw new Error("父会话已停止。");
      const task = delegationInput(input.arguments, input.requestId);
      const fingerprint = JSON.stringify(task);
      let accepted = requests.get(input.requestId);
      if (accepted && accepted.fingerprint !== fingerprint)
        throw new Error("同一派遣请求不能改变任务内容。");
      if (!accepted) {
        accepted = {
          fingerprint,
          result: dispatchOrchestration(hooks, task).then((text) => ({
            content: [{ type: "text", text }],
            isError: object(JSON.parse(text)).status === "failed",
          })),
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
  return {
    config: {
      name: "oint",
      command: node,
      args: [entry],
      env: [
        { name: "OINT_DELEGATE_URL", value: `http://127.0.0.1:${address.port}/delegate` },
        { name: "OINT_DELEGATE_TOKEN", value: token },
      ],
    },
    async close() {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      });
    },
  };
}
