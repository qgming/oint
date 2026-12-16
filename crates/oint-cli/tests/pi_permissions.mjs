import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";

const sourceUrl = new URL("../src/permissions/pi.mjs", import.meta.url);
const source = readFileSync(sourceUrl, "utf8");

async function install(request, restricted = true) {
  const context = createContext({ configuration: { restricted, token: "test-token" }, URL });
  const dependencies = new Map([
    ["node:module", new SyntheticModule(["createRequire"], function () {
      this.setExport("createRequire", () => specifier => {
        if (specifier === "node:crypto") return { randomUUID };
        assert.equal(specifier, "./bridge.cjs");
        return () => request;
      });
    }, { context })],
    ["node:fs", new SyntheticModule(["readFileSync"], function () {
      this.setExport("readFileSync", () => JSON.stringify([{ name: "oint_delegate", inputSchema: {} }]));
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

const event = { toolName: "bash", input: { command: "echo test" } };
const context = { cwd: "D:/test-workspace" };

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

test("Pi collaboration tools use their separate authenticated host route", async () => {
  const { handlers, tools } = await install(async (route, payload) => {
    assert.equal(route, "/tool");
    assert.equal(payload.requestId, "delegate-call");
    assert.equal(payload.name, "oint_delegate");
    return { status: "completed", result: "done" };
  });
  assert.equal(await handlers.get("tool_call")({ toolName: "oint_delegate" }, context), undefined);
  assert.equal(tools.length, 1);
  const result = await tools[0].execute("delegate-call", { task: "real task" });
  assert.equal(result.isError, false);
  assert.equal(result.details.result, "done");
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
