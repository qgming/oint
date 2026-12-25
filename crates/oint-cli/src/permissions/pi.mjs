import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const request = require("./bridge.cjs")(configuration);
const tools = JSON.parse(readFileSync(new URL("./tools.json", import.meta.url), "utf8"));

export default function install(pi) {
  const published = new Set(tools.map(tool => tool.name));
  const available = new Set(configuration.availableTools || []);
  const isGateway = name => name === "oint_tools"
    || name === "mcp__oint__oint_tools"
    || name === "oint__oint_tools";
  if (configuration.restricted) pi.on("tool_call", async (event, context) => {
    if (isGateway(event.toolName)) {
      const input = event.input;
      if (!published.has("oint_tools") || !["list", "describe", "call"].includes(input?.op)
        || (input.op === "call" && !available.has(input.tool))) {
        return { block: true, reason: "Oint 工具不可用或请求格式无效。" };
      }
    } else if (published.has(event.toolName)) return;
    try {
      const result = await request("/permission", {
        requestId: require("node:crypto").randomUUID(),
        kind: "permission",
        title: "Pi 请求使用 " + event.toolName,
        input: { tool_name: event.toolName, tool_input: event.input, cwd: context.cwd },
      });
      if (result?.allow !== true) return { block: true, reason: "用户拒绝了此操作。" };
    } catch {
      return { block: true, reason: "Oint 权限策略不可用，已阻止此操作。" };
    }
  });
  pi.on("session_start", async () => {
    await request("/ready", { backend: "pi", token: configuration.token });
  });
  const labels = {
    oint_delegate: "Delegate to a CLI",
    oint_swarm: "Swarm orchestration",
    oint_board_post: "Swarm board post",
    oint_board_read: "Swarm board read",
    oint_kanban: "Kanban orchestration",
    oint_search: "Web search",
    oint_fetch: "Web page reader",
    oint_code_index: "Project code index",
    oint_todo: "Session todo list",
    oint_clock: "Persistent clock",
    oint_sleep: "Preemptible sleep",
    oint_checkpoint: "Persistent checkpoint",
  };
  for (const tool of tools) {
    pi.registerTool({
      name: tool.name,
      label: labels[tool.name] ?? tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
      executionMode: "parallel",
      async execute(toolCallId, parameters, signal) {
        const result = await request("/tool", { requestId: toolCallId, name: tool.name, arguments: parameters }, signal);
        const value = typeof result === "string" ? result : JSON.stringify(result);
        return { content: [{ type: "text", text: value }], details: result, isError: result?.status === "failed" || result?.isError === true };
      },
    });
  }
}
