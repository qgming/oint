import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BackendInfo } from "@/shared/workbench";
import type { BackendEvent, BackendHooks, BackendRunInput } from "../backend";
import { PiAdapter, readPiSessionTitle } from "./pi";

const directories: string[] = [];

afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function directory() {
  const value = await mkdtemp(path.join(os.tmpdir(), "oint-pi-title-"));
  directories.push(value);
  return value;
}

const sessionHeader = { type: "session", version: 3, id: "pi-native", cwd: "/project" };

async function sessionFile(entries: unknown[], suffix = "") {
  const file = path.join(await directory(), "native.jsonl");
  await writeFile(file, `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n${suffix}`);
  return file;
}

describe("Pi native session title metadata", () => {
  it("reads the last native session_info name and leaves the transcript untouched", async () => {
    const file = await sessionFile([
      sessionHeader,
      { type: "session_info", name: "Old title" },
      { type: "message", message: { role: "user", content: "Private prompt" } },
      { type: "session_info", name: "  用户设置的 Pi 会话名  " },
    ]);
    const before = await readFile(file, "utf8");
    await expect(readPiSessionTitle(file, "pi-native")).resolves.toBe("用户设置的 Pi 会话名");
    expect(await readFile(file, "utf8")).toBe(before);
  });

  it("does not use an older name when Pi explicitly clears it", async () => {
    const file = await sessionFile([
      sessionHeader,
      { type: "session_info", name: "Old title" },
      { type: "session_info", name: " " },
    ]);
    await expect(readPiSessionTitle(file, "pi-native")).resolves.toBeUndefined();
  });

  it("ignores an incomplete concurrent append and accepts a complete final line", async () => {
    const entries = [sessionHeader, { type: "session_info", name: "Latest persisted name" }];
    const file = await sessionFile(entries, '{"type":"session_info","name":"Partial');
    await expect(readPiSessionTitle(file, "pi-native")).resolves.toBe("Latest persisted name");
    await writeFile(file, entries.map((entry) => JSON.stringify(entry)).join("\n"));
    await expect(readPiSessionTitle(file, "pi-native")).resolves.toBe("Latest persisted name");
  });

  it("requires the tracked absolute file and matching native session header", async () => {
    const file = await sessionFile([sessionHeader, { type: "session_info", name: "Native name" }]);
    await expect(readPiSessionTitle(file, "another-session")).resolves.toBeUndefined();
    await expect(readPiSessionTitle(path.basename(file), "pi-native")).resolves.toBeUndefined();
    await expect(readPiSessionTitle(path.dirname(file), "pi-native")).resolves.toBeUndefined();
    await expect(readPiSessionTitle(`${file}.missing`, "pi-native")).resolves.toBeUndefined();
    await expect(readPiSessionTitle(file, "")).resolves.toBeUndefined();
    const invalid = await sessionFile([{ type: "message", id: "pi-native" }]);
    await expect(readPiSessionTitle(invalid, "pi-native")).resolves.toBeUndefined();
  });

  it("does not invent a title from ordinary Pi message text", async () => {
    const file = await sessionFile([
      sessionHeader,
      { type: "message", message: { role: "user", content: "First prompt preview" } },
    ]);
    await expect(readPiSessionTitle(file, "pi-native")).resolves.toBeUndefined();
  });

  it("uses a bounded tail and discards a cut JSON line before reading recent metadata", async () => {
    const file = await sessionFile([
      sessionHeader,
      { type: "session_info", name: "Outside the bounded tail" },
      { type: "message", message: { content: "x".repeat(4 * 1024 * 1024 + 64) } },
      { type: "session_info", name: "Recent native name" },
    ]);
    await expect(readPiSessionTitle(file, "pi-native")).resolves.toBe("Recent native name");
    const old = await sessionFile([
      sessionHeader,
      { type: "session_info", name: "Outside the bounded tail" },
      { type: "message", message: { content: "x".repeat(4 * 1024 * 1024 + 64) } },
    ]);
    await expect(readPiSessionTitle(old, "pi-native")).resolves.toBeUndefined();
  });
});

const mockCli = `
const fs=require('node:fs'),path=require('node:path');
const send=(value)=>process.stdout.write(JSON.stringify(value)+'\\n');
let buffer='',reads=0;
process.stdin.on('data',chunk=>{buffer+=chunk;let end;while((end=buffer.indexOf('\\n'))>=0){const request=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);handle(request)}});
function handle(m){
 fs.appendFileSync(path.join(__dirname,'requests.jsonl'),JSON.stringify(m)+'\\n');
 if(m.type==='get_state')send({id:m.id,type:'response',success:true,data:{sessionId:'pi-native',sessionFile:path.join(__dirname,'pi-native.jsonl'),sessionName:++reads===1?'Initial native name':'Final native name'}});
 if(m.type==='get_session_stats')send({id:m.id,type:'response',success:true,data:{}});
 if(m.type==='prompt'){
  send({id:m.id,type:'response',success:true,data:{disposition:'started'}});
  send({type:'session_info_changed',name:'Initial native name'});
  send({type:'session_info_changed',name:'  Live extension name  '});
  send({type:'session_info_changed',name:'Live extension name'});
  send({type:'session_info_changed'});
  send({type:'session_info_changed',name:' '});
  send({type:'message_end',message:{role:'assistant',content:[{type:'text',text:'Native answer'}]}});
  send({type:'agent_settled',aborted:false});
 }
}
`;

describe("Pi native session title RPC", () => {
  it("adapts initial state, live names and final state without requesting name generation", async () => {
    const cwd = await directory();
    const executable = path.join(cwd, "mock-cli.cjs");
    await writeFile(executable, mockCli);
    const info: BackendInfo = {
      id: "pi",
      label: "Pi",
      path: executable,
      version: "test",
      available: true,
      capabilities: { images: true, resume: true, delegation: true },
    };
    const input: BackendRunInput = {
      sessionId: "oint-session",
      turnId: "turn-test",
      cwd,
      dataDir: cwd,
      prompt: "User prompt",
      model: "",
      permissionMode: "",
      attachments: [],
      allowDelegation: false,
    };
    const events: BackendEvent[] = [];
    const hooks: BackendHooks = {
      signal: new AbortController().signal,
      event: (event) => events.push(event),
      approve: vi.fn(),
      delegate: vi.fn(),
    };
    const result = await new PiAdapter(info).run(input, hooks);
    expect(result.text).toBe("Native answer");
    expect(events.filter((event) => event.type === "session-title")).toEqual([
      { type: "session-title", title: "Initial native name" },
      { type: "session-title", title: "Live extension name" },
      { type: "session-title", title: "Final native name" },
    ]);
    const requests = (await readFile(path.join(cwd, "requests.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).type);
    expect(requests).toEqual(["get_state", "prompt", "get_state", "get_session_stats"]);
  }, 25_000);
});
