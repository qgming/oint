import { expect, test } from "nsh/test";
import { setLocale } from "nsh/i18n";
import { canExecuteCommand, commandSourceKey, createCommandCatalogCache, insertCommand, slashCatalog, slashContext, type CommandSource } from "../src/conversation/slash-commands/command-catalog";
import type { CliCommand, CommandCatalog } from "../src/workbench";

setLocale("zh-CN");

const source: CommandSource = { sessionId: "session", projectId: "project", backend: "pi", model: "model", identity: "config", runtimeId: "runtime", revision: 1 };
const command: CliCommand = { name: "review", description: "Review changes", argumentHint: "", insertText: "/review", source: "extension" };
const catalog: CommandCatalog = { commands: [command], supported: true, notice: "" };

test("slash commands open only for the first token and an unselected caret inside it", () => {
  expect(slashContext("/")).toEqual({ query: "", end: 1 });
  expect(slashContext("/rev")).toEqual({ query: "rev", end: 4 });
  expect(slashContext("/review changes", { start: 3, end: 3 })).toEqual({ query: "re", end: 7 });
  for (const text of ["", "hello /rev", " /rev", "//server", "/usr/local", "/review changes", "/review\nchanges"]) expect(slashContext(text)).toBeNull();
  expect(slashContext("/review", { start: 0, end: 0 })).toBeNull();
  expect(slashContext("/review", { start: 1, end: 3 })).toBeNull();
});

test("command insertion replaces only the command token and preserves its parameters", () => {
  expect(insertCommand("/re", slashContext("/re")!, command)).toEqual({ text: "/review ", caret: 8 });
  const text = "/r  path/to/file\nextra context";
  const context = slashContext(text, { start: 2, end: 2 })!;
  expect(insertCommand(text, context, command)).toEqual({ text: "/review  path/to/file\nextra context", caret: 9 });
  expect(insertCommand("/r\tfile", { query: "r", end: 2 }, command)).toEqual({ text: "/review\tfile", caret: 8 });
});

test("Codex command selection inserts the native dollar skill invocation", () => {
  expect(insertCommand("/r changes", { query: "r", end: 2 }, { ...command, insertText: "$review", source: "skill" })).toEqual({ text: "$review changes", caret: 8 });
});

test("immediate execution conservatively requires input when a command has an argument hint", () => {
  expect(canExecuteCommand("/r", { query: "r", end: 2 }, command)).toBe(true);
  const withArguments = { ...command, argumentHint: "<file>" };
  expect(canExecuteCommand("/r  ", { query: "r", end: 2 }, withArguments)).toBe(false);
  expect(canExecuteCommand("/r file", { query: "r", end: 2 }, withArguments)).toBe(true);
});

test("skill and built-in precedence keeps the CLI's own syntax and excludes disabled skills", () => {
  const native = { ...command, name: "native", insertText: "$native" };
  const cli = { ...catalog, commands: [{ ...command, name: "REVIEW" }, { ...command, name: "Swarm" }, native] };
  const skill = { name: "review", description: "Managed review", enabled: true };
  const merged = slashCatalog(cli, [skill, { ...skill, name: "native", enabled: false }]);
  expect(merged.commands.map((row) => row.insertText)).toEqual(["/review", "/swarm", "$native"]);
  expect(merged.commands[0]!.source).toBe("oint-skill");
  expect(merged.commands[1]!.argumentHint).toBe("<task>");
  expect(merged.commands[2]).toBe(native);
  expect(merged.notice).toBe(cli.notice);
  expect(cli.commands[0]!.name).toBe("REVIEW");
  const override = slashCatalog(cli, [{ ...skill, name: "swarm" }]);
  expect(override.commands.filter((row) => row.name.toLowerCase() === "swarm").map((row) => row.source)).toEqual(["oint-skill"]);
});

test("the built-in swarm command follows the UI locale even when the CLI has no commands", () => {
  const empty = { ...catalog, supported: false, commands: [] };
  try {
    setLocale("en");
    expect(slashCatalog(empty, []).commands[0]!.description).toContain("swarm coordinator");
  } finally { setLocale("zh-CN"); }
  expect(slashCatalog(empty, []).commands[0]!.description).toContain("蜂群协调者");
  expect(slashCatalog(empty, []).supported).toBe(true);
});

test("command catalog requests share one in-flight lookup and cache the result", async () => {
  let calls = 0;
  let release!: (value: CommandCatalog) => void;
  const gate = new Promise<CommandCatalog>((resolve) => { release = resolve; });
  const cache = createCommandCatalogCache(async () => { calls++; return gate; });
  const first = cache.read(source);
  const second = cache.read(source, true);
  expect(second).toBe(first);
  await Promise.resolve();
  expect(calls).toBe(1);
  release(catalog);
  expect(await first).toBe(catalog);
  expect(await cache.read(source)).toBe(catalog);
  expect(calls).toBe(1);
});

test("command catalog TTL and explicit refresh avoid stale directories", async () => {
  let clock = 0;
  let calls = 0;
  const cache = createCommandCatalogCache(async () => { calls++; return catalog; }, () => clock, 32, 60);
  await cache.read(source);
  clock = 59;
  await cache.read(source);
  expect(calls).toBe(1);
  clock = 60;
  expect(cache.peek(source)).toBeUndefined();
  await cache.read(source);
  await cache.read(source, true);
  expect(calls).toBe(3);
});

test("command caches isolate sessions, projects, runtimes and CLI configurations", async () => {
  const alternatives: CommandSource[] = [source, { ...source, sessionId: "other" }, { ...source, projectId: "other" }, { ...source, backend: "codex" },
    { ...source, model: "other" }, { ...source, identity: "other" }, { ...source, runtimeId: "other" }, { ...source, revision: 2 }];
  const keys = new Set(alternatives.map(commandSourceKey));
  let calls = 0;
  const cache = createCommandCatalogCache(async () => { calls++; return catalog; });
  for (const current of alternatives) await cache.read(current);
  expect(keys.size).toBe(alternatives.length);
  expect(calls).toBe(alternatives.length);
});

test("a late command directory remains isolated from the newly selected CLI", async () => {
  let release!: (value: CommandCatalog) => void;
  const previous = new Promise<CommandCatalog>((resolve) => { release = resolve; });
  const nextSource = { ...source, backend: "codex" };
  const nextCatalog = { ...catalog, commands: [{ ...command, name: "new-skill", insertText: "$new-skill" }] };
  const cache = createCommandCatalogCache((current) => current.backend === source.backend ? previous : Promise.resolve(nextCatalog));
  const pending = cache.read(source);
  expect(await cache.read(nextSource)).toBe(nextCatalog);
  release(catalog);
  await pending;
  expect(cache.peek(nextSource)).toBe(nextCatalog);
  expect(cache.peek(source)).toBe(catalog);
});

test("command catalogs use bounded least-recently-used entries", async () => {
  const cache = createCommandCatalogCache(async () => catalog, Date.now, 2);
  const second = { ...source, sessionId: "second" };
  const third = { ...source, sessionId: "third" };
  await cache.read(source);
  await cache.read(second);
  cache.peek(source);
  await cache.read(third);
  expect(cache.peek(source)).toBe(catalog);
  expect(cache.peek(second)).toBeUndefined();
  expect(cache.peek(third)).toBe(catalog);
});

test("failed command refreshes evict old results and allow retry", async () => {
  let fail = false;
  const cache = createCommandCatalogCache(async () => { if (fail) throw new Error("CLI unavailable"); return catalog; });
  await cache.read(source);
  fail = true;
  await expect(cache.read(source, true)).rejects.toThrow("CLI unavailable");
  expect(cache.peek(source)).toBeUndefined();
  fail = false;
  expect(await cache.read(source)).toBe(catalog);
});

test("command cache bounds pending requests without rejecting shared lookups", async () => {
  let release!: (value: CommandCatalog) => void;
  const cache = createCommandCatalogCache(() => new Promise<CommandCatalog>((resolve) => { release = resolve; }), Date.now, 1);
  const pending = cache.read(source);
  expect(cache.read(source)).toBe(pending);
  await expect(cache.read({ ...source, sessionId: "other" })).rejects.toThrow("请稍后重试");
  release(catalog);
  await pending;
});
