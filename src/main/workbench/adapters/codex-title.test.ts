import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BackendInfo } from "@/shared/workbench";
import type { BackendEvent, BackendHooks, BackendRunInput } from "../backend";
import { CodexAdapter, readCodexSessionTitles } from "./codex";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) {
    const resolved = path.resolve(directory);
    if (!resolved.startsWith(path.resolve(os.tmpdir()) + path.sep))
      throw new Error("Refusing to remove a fixture outside the temporary directory.");
    await rm(resolved, { recursive: true, force: true });
  }
});

async function fixture({ resume = false, previewOnly = false, earlyUpdate = false } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-codex-title-"));
  directories.push(directory);
  const executable = path.join(directory, "mock-cli.cjs");
  await writeFile(
    executable,
    `
const fs = require('node:fs');
const path = require('node:path');
if (process.argv.includes('--version')) { process.stdout.write('codex-cli 0.174.0\\n'); process.exit(0); }
const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');
const notify = (method, params) => send({method, params});
let buffer = '';
process.stdin.on('data', chunk => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf('\\n')) >= 0) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    handle(message);
  }
});
function handle(message) {
  fs.appendFileSync(path.join(__dirname, 'requests.jsonl'), JSON.stringify(message) + '\\n');
  const {method, params = {}, id} = message;
  if (method === 'initialize') send({id, result: {userAgent: 'mock'}});
  if (method === 'thread/read') {
    if (params.threadId === 'unavailable') send({id, error: {code: -32000, message: 'Unavailable'}});
    else send({id, result: {thread: {
      id: params.threadId === 'mismatched' ? 'foreign-thread' : params.threadId,
      name: params.threadId === 'preview-only' ? null : '  Persisted ' + params.threadId + '  ',
      preview: 'A user message is not a real title'
    }}});
  }
  if (method === 'thread/start' || method === 'thread/resume') {
    const threadId = params.ephemeral ? 'defaults-probe' : 'native-thread';
    notify('thread/started', {thread: {id: 'unrelated-thread', name: 'Foreign thread must not win'}});
    if (${earlyUpdate} && !params.ephemeral)
      notify('thread/name/updated', {threadId, threadName: 'Latest native update before response'});
    send({id, result: {
      thread: {id: threadId, path: 'native-session.jsonl', name: ${previewOnly} ? null : 'Persisted native title', preview: 'First user message is not a generated title'},
      model: 'native-model', modelProvider: 'fixture', reasoningEffort: 'medium',
      approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: {type: 'workspaceWrite'},
      activePermissionProfile: {id: ':workspace'}
    }});
  }
  if (method === 'thread/unsubscribe') {
    send({id, result: {status: 'unsubscribed'}});
    notify('thread/started', {thread: {id: 'defaults-probe', name: 'Ephemeral probe title'}});
    notify('thread/name/updated', {threadId: 'defaults-probe', threadName: 'Probe update must not win'});
  }
  if (method === 'turn/start') {
    send({id, result: {turn: {id: 'native-turn'}}});
    notify('thread/started', {thread: {id: 'unrelated-thread', name: 'Foreign started title'}});
    notify('thread/name/updated', {threadId: 'unrelated-thread', threadName: 'Foreign updated title'});
    notify('thread/name/updated', {threadName: 'Missing thread id'});
    notify('thread/name/updated', {threadId: 'native-thread', name: 'Wrong native field'});
    notify('thread/name/updated', {threadId: 'native-thread', threadName: '  '});
    notify('thread/name/updated', {threadId: 'native-thread'});
    if (!${previewOnly} && !${earlyUpdate}) {
      notify('thread/started', {thread: {id: 'native-thread', name: 'Persisted native title'}});
      notify('thread/name/updated', {threadId: 'native-thread', threadName: '  Native CLI renamed title  '});
      notify('thread/name/updated', {threadId: 'native-thread', threadName: 'Native CLI renamed title'});
    }
    notify('item/agentMessage/delta', {threadId: 'native-thread', itemId: 'answer', delta: 'Native response'});
    notify('turn/completed', {threadId: 'native-thread', turn: {id: 'native-turn', status: 'completed'}});
  }
  if (method === 'thread/backgroundTerminals/clean') send({id, result: {}});
}
`,
  );
  const info: BackendInfo = {
    id: "codex",
    label: "Codex",
    path: executable,
    version: "mock",
    available: true,
    capabilities: { images: true, resume: true, delegation: true },
  };
  const input: BackendRunInput = {
    sessionId: "oint-session",
    turnId: "oint-turn",
    cwd: directory,
    dataDir: directory,
    prompt: "The actual user request",
    model: "",
    permissionMode: "",
    attachments: [],
    allowDelegation: false,
    ...(resume ? { nativeSessionId: "native-thread" } : {}),
  };
  const events: BackendEvent[] = [];
  const hooks: BackendHooks = {
    signal: new AbortController().signal,
    event: (event) => events.push(event),
    approve: async () => {
      throw new Error("Title discovery must not request an approval.");
    },
    delegate: async () => {
      throw new Error("Title discovery must not delegate.");
    },
  };
  return {
    input,
    info,
    hooks,
    events,
    requests: async () =>
      (await readFile(path.join(directory, "requests.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
  };
}

describe("Codex native session titles", () => {
  it.each([false, true])(
    "reads real thread names and scoped updates without generating a separate turn (resume=%s)",
    async (resume) => {
      const test = await fixture({ resume });
      const result = await new CodexAdapter(test.info).run(test.input, test.hooks);
      expect(test.events.filter((event) => event.type === "session-title")).toEqual([
        { type: "session-title", title: "Persisted native title" },
        { type: "session-title", title: "Native CLI renamed title" },
      ]);
      expect(
        test.events.filter((event) => event.type === "native-session").map((event) => event.id),
      ).toEqual(["native-thread", "native-thread"]);
      expect(result).toMatchObject({ nativeSessionId: "native-thread", text: "Native response" });
      const requests = await test.requests();
      expect(requests.find((message) => message.method === "initialize").params.clientInfo).toEqual(
        {
          name: "codex-tui",
          version: "0.174.0",
        },
      );
      expect(requests.filter((message) => message.method === "turn/start")).toHaveLength(1);
      expect(requests.filter((message) => message.method === "turn/start")[0].params.input).toEqual(
        [{ type: "text", text: "The actual user request", text_elements: [] }],
      );
      expect(requests.some((message) => message.method === "thread/name/set")).toBe(false);
    },
    15_000,
  );

  it("never promotes the preview or invalid/unscoped notifications to a title", async () => {
    const test = await fixture({ previewOnly: true });
    await new CodexAdapter(test.info).run(test.input, test.hooks);
    expect(test.events.filter((event) => event.type === "session-title")).toEqual([]);
  }, 15_000);

  it("keeps a matching name update received before the start response and ignores other threads", async () => {
    const test = await fixture({ earlyUpdate: true });
    const result = await new CodexAdapter(test.info).run(test.input, test.hooks);
    expect(test.events.filter((event) => event.type === "session-title")).toEqual([
      { type: "session-title", title: "Latest native update before response" },
    ]);
    expect(result.nativeSessionId).toBe("native-thread");
  }, 15_000);

  it("refreshes only requested native metadata and tolerates missing/foreign/unnamed threads", async () => {
    const test = await fixture();
    const titles = await readCodexSessionTitles(test.info.path!, test.input.cwd, [
      "native-thread",
      "other-known-thread",
      "native-thread",
      "preview-only",
      "mismatched",
      "unavailable",
      "",
    ]);
    expect([...titles]).toEqual([
      ["native-thread", "Persisted native-thread"],
      ["other-known-thread", "Persisted other-known-thread"],
    ]);
    const requests = await test.requests();
    expect(requests[0].params.clientInfo).toEqual({ name: "codex-tui", version: "0.174.0" });
    expect(requests.map((message) => message.method)).toEqual([
      "initialize",
      "initialized",
      "thread/read",
      "thread/read",
      "thread/read",
      "thread/read",
      "thread/read",
    ]);
    expect(
      requests
        .filter((message) => message.method === "thread/read")
        .map((message) => message.params),
    ).toEqual([
      { threadId: "native-thread", includeTurns: false },
      { threadId: "other-known-thread", includeTurns: false },
      { threadId: "preview-only", includeTurns: false },
      { threadId: "mismatched", includeTurns: false },
      { threadId: "unavailable", includeTurns: false },
    ]);
  }, 15_000);

  it("does not start an app server when there are no native thread IDs", async () => {
    expect(await readCodexSessionTitles("not-an-executable", process.cwd(), [])).toEqual(new Map());
  });
});
