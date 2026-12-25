const { randomUUID } = require("node:crypto");
const request = require("./bridge.cjs")(configuration);
const questions = new Set(["AskUserQuestion", "request_user_input"]);
const published = new Set(configuration.publishedTools || []);
const available = new Set(configuration.availableTools || []);
const ointTools = new Set([...published, ...Array.from(published, name => `mcp__oint__${name}`)]);
function decision(event, allow, reason) {
  return event === "PermissionRequest" ? {
    hookSpecificOutput: {
      hookEventName: event,
      decision: { behavior: allow ? "allow" : "deny" },
    },
  } : {
    hookSpecificOutput: {
      hookEventName: event,
      permissionDecision: allow ? "allow" : "deny",
      permissionDecisionReason: reason,
    },
  };
}
let body = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => {
  body += chunk;
  if (Buffer.byteLength(body) > 1048576) process.exit(2);
});
process.stdin.on("end", async () => {
  try {
    const payload = JSON.parse(body);
    const event = payload.hook_event_name;
    if (event === "SessionStart" && configuration.backend === "claude") {
      await request("/ready", { backend: configuration.backend, token: configuration.token });
      process.stdout.write("{}");
      return;
    }
    if (!["PreToolUse", "PermissionRequest"].includes(event)) throw new Error("Unsupported permission hook event");
    if (typeof payload.tool_name !== "string" || !payload.tool_name) throw new Error("Permission tool name is missing");
    if (!payload.tool_input || typeof payload.tool_input !== "object") throw new Error("Permission tool input is missing");
    if (questions.has(payload.tool_name)) {
      process.stdout.write("{}");
      return;
    }
    const isGateway = payload.tool_name === "oint_tools"
      || payload.tool_name === "mcp__oint__oint_tools"
      || payload.tool_name === "oint__oint_tools";
    if (isGateway) {
      const input = payload.tool_input;
      if (!published.has("oint_tools") || !["list", "describe", "call"].includes(input.op)
        || (input.op === "call" && !available.has(input.tool))) {
        throw new Error("Oint tool is unavailable");
      }
    } else if (ointTools.has(payload.tool_name)) {
      process.stdout.write(JSON.stringify(decision(event, true, "Oint 内置持续工具已自动允许。")));
      return;
    }
    const result = await request("/permission", {
      requestId: randomUUID(),
      kind: "permission",
      title: (configuration.backend === "claude" ? "Claude Code" : "Codex") + " 请求使用 " + payload.tool_name,
      input: { ...payload, backend: configuration.backend },
    });
    if (typeof result.allow !== "boolean") throw new Error("Invalid permission decision");
    process.stdout.write(JSON.stringify(decision(
      event,
      result.allow,
      result.allow ? "Oint 已批准这次操作。" : "用户拒绝了此操作。",
    )));
  } catch {
    process.stderr.write("Oint permission policy is unavailable");
    process.exitCode = 2;
  }
});
