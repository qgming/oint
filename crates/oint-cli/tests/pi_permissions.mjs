import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";

const sourceUrl = new URL("../src/permissions/pi.mjs", import.meta.url);
const source = readFileSync(sourceUrl, "utf8");
const hookSource = readFileSync(new URL("./hook.cjs", sourceUrl), "utf8");
const availableTools = ["oint_code_index", "oint_todo", "oint_search"];
const gatewayRequests = [
  ["oint_tools", { op: "list" }],
  ["mcp__oint__oint_tools", { op: "describe", group: "progress" }],
  ["oint__oint_tools", { op: "list", input: {} }],
  ["oint_tools", { op: "call", tool: "oint_todo", input: { action: "read" } }],
  ["mcp__oint__oint_tools", { op: "call", tool: "oint_code_index", input: { action: "outline", path: "../private" } }],
  ["oint__oint_tools", { op: "call", tool: "oint_search", input: { query: "example" } }],
];

function requireBridge(request) {
  return specifier => {
    if (specifier === "node:crypto") return { randomUUID };
    assert.equal(specifier, "./bridge.cjs");
    return () => request;
  };
}

async function install(request, restricted = true, publishedTools = ["oint_tools"]) {
  const context = createContext({ configuration: { restricted, token: "test-token" }, URL });
  Object.assign(context.configuration, { availableTools, publishedTools });
  const dependencies = new Map([
    ["node:module", new SyntheticModule(["createRequire"], function () {
      this.setExport("createRequire", () => requireBridge(request));
    }, { context })],
    ["node:fs", new SyntheticModule(["readFileSync"], function () {
      this.setExport("readFileSync", () => JSON.stringify(publishedTools.map(name => ({ name, inputSchema: {} }))));
    }, { context })],
  ]);
  const module = new SourceTextModule(source, {
    context,
    identifier: sourceUrl.href,
    initializeImportMeta(meta) { meta.url = sourceUrl.href; },
  });
  await module.link(specifier => {
    assert.ok(dependencies.has(specifier));
    return dependencies.get(specifier);
  });
  await module.evaluate();
  const handlers = new Map();
  const tools = [];
  module.namespace.default({
    on(name, handler) { handlers.set(name, handler); },
    registerTool(tool) { tools.push(tool); },
  });
  return { handlers, tools };
}

async function claudeHook(request, payload, publishedTools = ["oint_tools"]) {
  const handlers = new Map();
  let output = "";
  const runtime = {
    stdin: { setEncoding() {}, on(name, handler) { handlers.set(name, handler); } },
    stdout: { write(text) { output += text; } },
    stderr: { write() {} },
  };
  const context = createContext({
    configuration: { backend: "claude", publishedTools, availableTools },
    require: requireBridge(request), process: runtime, Buffer,
  });
  const module = new SourceTextModule(hookSource, { context });
  await module.link(() => assert.fail("Unexpected hook import"));
  await module.evaluate();
  handlers.get("data")(JSON.stringify(payload));
  await handlers.get("end")();
  return { exitCode: runtime.exitCode, response: output ? JSON.parse(output) : null };
}

const event = { toolName: "bash", input: { command: "echo test" } };
const context = { cwd: "D:/test-workspace" };

test("Pi and Claude defer gateway discovery and calls to policy with the original envelope", async () => {
  const requests = [];
  const deny = async (route, payload) => {
    requests.push({ route, payload });
    return { allow: false };
  };
  const { handlers } = await install(deny);
  for (const [toolName, input] of gatewayRequests) {
    const blocked = await handlers.get("tool_call")({ toolName, input }, context);
    assert.equal(blocked?.block, true);
    const payload = { ...context, tool_name: toolName, tool_input: input };
    const before = await claudeHook(deny, { ...payload, hook_event_name: "PreToolUse" });
    assert.equal(before.response.hookSpecificOutput.permissionDecision, "deny");
    const prompt = await claudeHook(deny, { ...payload, hook_event_name: "PermissionRequest" });
    assert.equal(prompt.response.hookSpecificOutput.decision.behavior, "deny");
    assert.equal(requests.length, 3);
    for (const { route, payload } of requests.splice(0)) {
      assert.equal(route, "/permission");
      assert.equal(payload.kind, "permission");
      assert.equal(payload.input.tool_name, toolName);
      assert.deepEqual(structuredClone(payload.input.tool_input), input);
      assert.equal(payload.input.cwd, context.cwd);
    }
  }
});

test("Pi and Claude reject disabled gateway tools before requesting approval", async () => {
  let approvals = 0;
  const allow = async () => { approvals++; return { allow: true }; };
  for (const published of [["oint_tools"], ["oint_clock", "oint_sleep"]]) {
    const input = published.includes("oint_tools") ? { op: "call", tool: "oint_swarm", input: {} } : { op: "list" };
    const { handlers } = await install(allow, true, published);
    const blocked = await handlers.get("tool_call")({ toolName: "oint_tools", input }, context);
    assert.equal(blocked?.block, true);
    const hook = await claudeHook(allow, {
      hook_event_name: "PreToolUse", tool_name: "mcp__oint__oint_tools", tool_input: input,
    }, published);
    assert.equal(hook.exitCode, 2);
  }
  assert.equal(approvals, 0);
});

test("Approved Pi gateway calls retain their arguments on the host route", async () => {
  const input = { op: "call", tool: "oint_todo", input: { action: "read" } };
  const routes = [];
  const { handlers, tools } = await install(async (route, payload) => {
    routes.push(route);
    if (route === "/permission") return { allow: true };
    assert.equal(payload.name, "oint_tools");
    assert.equal(payload.arguments, input);
    return { status: "ok" };
  });
  assert.equal(await handlers.get("tool_call")({ toolName: "oint_tools", input }, context), undefined);
  assert.equal((await tools[0].execute("gateway-call", input)).isError, false);
  assert.deepEqual(routes, ["/permission", "/tool"]);
});

test("Pi allows only an explicit unified permission decision", async () => {
  const { handlers } = await install(async (route, payload) => {
    assert.equal(route, "/permission");
    assert.equal(payload.kind, "permission");
    assert.equal(payload.input.tool_name, event.toolName);
    assert.equal(payload.input.tool_input, event.input);
    assert.equal(payload.input.cwd, context.cwd);
    assert.ok(payload.requestId);
    return { allow: true };
  });
  assert.equal(await handlers.get("tool_call")(event, context), undefined);
});

test("Pi blocks denied and malformed permission responses", async () => {
  for (const response of [{ allow: false }, {}, null, { allow: "true" }, { allow: 1 }]) {
    const { handlers } = await install(async () => response);
    assert.equal((await handlers.get("tool_call")(event, context)).block, true);
  }
});

test("Pi blocks bridge failures instead of relying on runner exception handling", async () => {
  const { handlers } = await install(async () => { throw new Error("connection refused"); });
  const result = await handlers.get("tool_call")(event, context);
  assert.equal(result.block, true);
  assert.match(result.reason, /权限策略不可用/);
});

test("Legacy direct Pi tools still use their separate authenticated host route", async () => {
  const { handlers, tools } = await install(async (route, payload) => {
    assert.equal(route, "/tool");
    assert.equal(payload.requestId, "delegate-call");
    assert.equal(payload.name, "oint_delegate");
    return { status: "completed", result: "done" };
  }, true, ["oint_delegate"]);
  assert.equal(await handlers.get("tool_call")({ toolName: "oint_delegate" }, context), undefined);
  assert.equal(tools.length, 1);
  const result = await tools[0].execute("delegate-call", { task: "real task" });
  assert.equal(result.isError, false);
  assert.equal(result.details.result, "done");
});

test("Published persistent tools keep their direct Pi and Claude behavior", async () => {
  const published = ["oint_tools", "oint_clock", "oint_sleep"];
  const deny = async () => ({ allow: false });
  const { handlers } = await install(deny, true, published);
  for (const toolName of ["oint_clock", "oint_sleep"]) {
    const input = toolName === "oint_sleep" ? { seconds: 1 } : {};
    assert.equal(await handlers.get("tool_call")({ toolName, input }, context), undefined);
    const hook = await claudeHook(deny, {
      hook_event_name: "PreToolUse", tool_name: "mcp__oint__" + toolName, tool_input: input,
    }, published);
    assert.equal(hook.response.hookSpecificOutput.permissionDecision, "allow");
  }
});

test("Pi unrestricted mode leaves native tool policy untouched but keeps collaboration", async () => {
  const { handlers, tools } = await install(async () => ({}), false);
  assert.equal(handlers.has("tool_call"), false);
  assert.equal(tools.length, 1);
});

test("Pi reports readiness only through the configured authenticated bridge", async () => {
  const { handlers } = await install(async (route, payload) => {
    assert.equal(route, "/ready");
    assert.equal(payload.backend, "pi");
    assert.equal(payload.token, "test-token");
    throw new Error("bridge unavailable");
  });
  await assert.rejects(handlers.get("session_start")(), /bridge unavailable/);
});
