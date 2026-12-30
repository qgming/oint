const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const createBridge = require("./oint-bridge.cjs");
const tools = JSON.parse(fs.readFileSync(path.join(__dirname, "oint-tools.json"), "utf8"));
const endpoint = process.env.OINT_BRIDGE_ENDPOINT;
const token = process.env.OINT_BRIDGE_TOKEN;
const request = createBridge({ endpoint, token });
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
const failure = (id, code, message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }) + "\n");
readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  let message;
  try {
    message = JSON.parse(line);
    if (message.id === undefined) return;
    if (message.method === "initialize") {
      send(message.id, { protocolVersion: message.params?.protocolVersion || "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "oint", version: "1.0.0" } });
    } else if (message.method === "ping") {
      send(message.id, {});
    } else if (message.method === "tools/list") {
      send(message.id, { tools });
    } else if (message.method === "tools/call" && tools.some((tool) => tool.name === message.params?.name)) {
      const payload = { requestId: "mcp:" + String(message.id), name: message.params.name, arguments: message.params.arguments || {} };
      if (payload.name === "oint_sleep") {
        // Wait for the host reply with the bridge's explicit socket timeout.
        send(message.id, await request("/tool", payload));
        return;
      }
      const response = await fetch(new URL("tool", endpoint), {
        method: "POST",
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(3600000),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Oint tool bridge rejected the request");
      send(message.id, result);
    } else {
      failure(message.id, -32601, "Method not found");
    }
  } catch (error) {
    if (message?.id !== undefined) send(message.id, { content: [{ type: "text", text: String(error.message || error) }], isError: true });
  }
});
