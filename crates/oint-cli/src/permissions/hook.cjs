const { randomUUID } = require("node:crypto");
const request = require("./bridge.cjs")(configuration);
const exempt = new Set([
  "AskUserQuestion", "request_user_input",
  "oint_delegate", "oint_team", "oint_todo", "oint_clock", "oint_sleep", "oint_checkpoint",
  "mcp__oint__oint_delegate", "mcp__oint__oint_team", "mcp__oint__oint_todo",
  "mcp__oint__oint_clock", "mcp__oint__oint_sleep", "mcp__oint__oint_checkpoint",
]);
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
    if (exempt.has(payload.tool_name)) {
      process.stdout.write("{}");
      return;
    }
    const result = await request("/permission", {
      requestId: randomUUID(),
      kind: "permission",
      title: (configuration.backend === "claude" ? "Claude Code" : "Codex") + " 请求使用 " + payload.tool_name,
      input: { ...payload, backend: configuration.backend },
    });
    if (typeof result.allow !== "boolean") throw new Error("Invalid permission decision");
    process.stdout.write(JSON.stringify(event === "PermissionRequest" ? {
      hookSpecificOutput: {
        hookEventName: event,
        decision: { behavior: result.allow ? "allow" : "deny" },
      },
    } : {
      hookSpecificOutput: {
        hookEventName: event,
        permissionDecision: result.allow ? "allow" : "deny",
        permissionDecisionReason: result.allow ? "Oint 已批准这次操作。" : "用户拒绝了此操作。",
      },
    }));
  } catch {
    process.stderr.write("Oint permission policy is unavailable");
    process.exitCode = 2;
  }
});
