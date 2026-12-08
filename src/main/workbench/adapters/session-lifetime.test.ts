import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Options, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, expect, it, vi } from "vitest";
import { BACKEND_IDS, type BackendId, type BackendInfo } from "@/shared/workbench";
import type { BackendAdapter, BackendHooks, BackendRunInput } from "../backend";
import { readBackgroundTasks } from "../background-tasks";
import { AntigravityAdapter } from "./antigravity";
import { ClaudeAdapter } from "./claude";
import { CodexAdapter } from "./codex";
import { OpenCodeAdapter } from "./opencode";
import { PiAdapter } from "./pi";
import { JsonLines } from "./process";
import { SessionQueue } from "./session-lifetime";

// Exercise the SDK streaming contract with a real owned CLI process and HTTP
// child. Protocol fixtures never contact a model provider or use real credentials.
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  resolveSettings: async () => ({ effective: {}, provenance: {}, sources: [] }),
  filterEscalatingDefaultMode: (value: { effective: unknown }) => value.effective,
  query: ({ prompt, options }: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => {
    const child = options.spawnClaudeCodeProcess!({
      command: process.execPath,
      args: [options.pathToClaudeCodeExecutable!],
      cwd: options.cwd,
      env: process.env,
      signal: new AbortController().signal,
    });
    const output = new SessionQueue<SDKMessage>();
    const parser = new JsonLines(
      (message) => output.push(message as SDKMessage),
      () => {},
    );
    child.stdout.on("data", (chunk: Buffer) => parser.push(chunk));
    child.on("exit", () => output.close());
    const send = (value: unknown) => child.stdin.write(`${JSON.stringify(value)}\n`);
    void (async () => {
      for await (const message of prompt)
        send({ method: "prompt", message: message.message.content });
    })();
    return {
      next: () => output.next(),
      interrupt: async () => {
        send({ method: "cancel" });
      },
      initializationResult: async () => ({ models: [] }),
      setModel: async () => {},
      setPermissionMode: async () => {},
      applyFlagSettings: async () => {},
      getContextUsage: async () => ({ totalTokens: 10, maxTokens: 1000 }),
      close: () => output.close(),
    };
  },
}));

const factories = {
  claude: ClaudeAdapter,
  codex: CodexAdapter,
  pi: PiAdapter,
  antigravity: AntigravityAdapter,
  opencode: OpenCodeAdapter,
};
const directories: string[] = [];
const adapters: BackendAdapter[] = [];
afterEach(async () => {
  for (const adapter of adapters.splice(0)) await adapter.dispose();
  for (const directory of directories.splice(0)) {
    if (
      path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir()) ||
      !path.basename(directory).startsWith("oint-session-lifetime-")
    )
      throw new Error("Invalid session fixture cleanup target");
    await rm(directory, { recursive: true, force: true });
  }
});

const service = `
const http=require('node:http');
const server=http.createServer((req,res)=>res.end('service '+process.pid));
server.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({port:server.address().port,pid:process.pid})));
`;

function protocol(backend: BackendId) {
  return String.raw`
const backend=${JSON.stringify(backend)};
if(process.argv.includes('--version')){console.log('codex-cli 0.174.0');process.exit(0);}
const fs=require('node:fs');const path=require('node:path');
const child=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(service)}],{windowsHide:true,detached:true,stdio:['ignore','pipe','ignore']});
const ready=new Promise(resolve=>child.stdout.once('data',chunk=>{fs.writeFileSync(path.join(__dirname,'service.json'),chunk);resolve();}));
const send=m=>process.stdout.write(JSON.stringify(m)+'\n');
const log=m=>fs.appendFileSync(path.join(__dirname,'requests.jsonl'),JSON.stringify(m)+'\n');
let pending;let turn=0;
function finish(kind){
 if(backend==='codex')send({method:'turn/completed',params:{threadId:'native',turn:{id:'turn-'+turn,status:kind==='fail'?'failed':kind==='cancel'?'interrupted':'completed',error:{message:'fixture failure'}}}});
 else if(backend==='pi'){
  if(kind==='fail')send({type:'message_end',message:{role:'assistant',stopReason:'error',errorMessage:'fixture failure'}});
  send({type:'agent_settled',aborted:kind==='cancel'});
 }else if(backend==='claude')send({type:'result',subtype:kind==='fail'?'error_during_execution':'success',is_error:kind==='fail',session_id:'native',result:kind==='fail'?'fixture failure':'done'});
 else send({id:pending,result:{stopReason:kind==='cancel'?'cancelled':kind==='fail'?'max_turn_requests':'end_turn'}});
}
require('node:readline').createInterface({input:process.stdin}).on('line',async line=>{
 const m=JSON.parse(line);log(m);const method=m.method||m.type;
 const reply=result=>send(backend==='pi'?{id:m.id,type:'response',success:true,data:result}:{id:m.id,result});
 if(method==='initialize')reply({protocolVersion:1,userAgent:'fixture',agentCapabilities:{promptCapabilities:{},sessionCapabilities:{resume:{},close:{}}}});
 if(method==='thread/start'||method==='thread/resume')reply({thread:{id:'native'},sandbox:{type:'workspaceWrite'}});
 if(method==='session/new'||method==='session/resume'){
  send({method:'session/update',params:{sessionId:'native',update:{sessionUpdate:'available_commands_update',availableCommands:[{name:'fixture',description:'Fixture command'}]}}});
  reply({sessionId:'native'});
 }
 if(method==='get_state')reply({sessionId:'native',sessionFile:'native.jsonl'});
 if(method==='get_session_stats')reply({});
 if(['turn/start','session/prompt','prompt'].includes(method)){
  await ready;pending=m.id;turn++;
  if(backend==='codex')reply({turn:{id:'turn-'+turn}});
  if(backend==='pi')reply({disposition:'started'});
  const content=m.params?.input||m.params?.prompt||m.message;
  const text=typeof content==='string'?content:content.map(p=>p.text||'').join('');
  fs.writeFileSync(path.join(__dirname,'started'),text);
  if(text==='wait')return;
  if(text==='root-exit'){process.stderr.write('diagnostic without newline');process.exit(0);return;}
  finish(text);
 }
 if(['turn/interrupt','abort','session/cancel','cancel'].includes(method)){if(m.id!==undefined)reply({});finish('cancel');}
 if(method==='clear_queue')reply({});
});
`;
}

async function fixture(backend: BackendId) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-session-lifetime-"));
  directories.push(directory);
  const executable = path.join(directory, "cli.cjs");
  await writeFile(executable, protocol(backend));
  const info: BackendInfo = {
    id: backend,
    label: backend,
    path: executable,
    available: true,
    version: "fixture",
    capabilities: { images: false, resume: true, delegation: false },
  };
  const adapter = new factories[backend](info);
  adapters.push(adapter);
  const input: BackendRunInput = {
    sessionId: "session",
    turnId: "first",
    cwd: directory,
    dataDir: directory,
    prompt: "done",
    model: "",
    permissionMode: "",
    attachments: [],
    allowDelegation: false,
    keepAlive: true,
  };
  const hooks = (controller = new AbortController()): BackendHooks => ({
    signal: controller.signal,
    event: () => {},
    approve: async () => ({ choice: "deny" }),
    delegate: async () => {
      throw new Error("No delegation");
    },
  });
  const first = await adapter.run(input, hooks());
  const server = JSON.parse(await readFile(path.join(directory, "service.json"), "utf8")) as {
    port: number;
    pid: number;
  };
  const url = `http://127.0.0.1:${server.port}`;
  const check = async () => expect(await (await fetch(url)).text()).toBe(`service ${server.pid}`);
  const next = (prompt: string, controller?: AbortController) =>
    adapter.run({ ...input, ...first, prompt, turnId: prompt }, hooks(controller));
  return { adapter, directory, next, check, url, server };
}

it.each(BACKEND_IDS)(
  "%s retains a real service across turns, interruption and failure; dispose stops it",
  async (backend) => {
    const test = await fixture(backend);
    const job = test.adapter.backgroundJob();
    await test.check();
    expect(test.adapter.canReuse()).toBe(true);
    await test.next("second");
    if (backend === "antigravity" || backend === "opencode") await test.next("/fixture");
    expect(test.adapter.backgroundJob()?.name).toBe(job?.name);
    await test.check();
    const controller = new AbortController();
    const waiting = test.next("wait", controller);
    const rejected = expect(waiting).rejects.toThrow();
    await vi.waitFor(
      async () => expect(await readFile(path.join(test.directory, "started"), "utf8")).toBe("wait"),
      { timeout: 5000 },
    );
    controller.abort();
    await test.adapter.abort();
    await rejected;
    await test.check();
    expect(test.adapter.canReuse()).toBe(true);
    await test.next("after-stop");
    await expect(test.next("fail")).rejects.toThrow();
    await test.check();
    const requests = (await readFile(path.join(test.directory, "requests.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(requests.filter((m) => m.method === "initialize")).toHaveLength(
      backend === "claude" || backend === "pi" ? 0 : 1,
    );
    expect(
      requests.some((m) =>
        ["session/close", "thread/backgroundTerminals/clean"].includes(m.method),
      ),
    ).toBe(false);
    if (job) {
      const tasks = await readBackgroundTasks([{ ...job, backend }]);
      expect(tasks).toContainEqual(
        expect.objectContaining({ pid: test.server.pid, backend, status: "running" }),
      );
      expect(tasks.some((task) => task.pid === job.rootPid)).toBe(false);
    }
    await test.adapter.dispose();
    expect(test.adapter.hasSession()).toBe(false);
    await expect(fetch(test.url)).rejects.toThrow();
    if (job) expect(await readBackgroundTasks([{ ...job, backend }])).toEqual([]);
  },
  30_000,
);

it.skipIf(process.platform !== "win32").each(BACKEND_IDS)(
  "%s preserves a detached service even when the native CLI exits",
  async (backend) => {
    const test = await fixture(backend);
    await expect(test.next("root-exit")).rejects.toThrow();
    expect(test.adapter.hasSession()).toBe(true);
    expect(test.adapter.canReuse()).toBe(false);
    await test.check();
    await test.adapter.dispose();
    await expect(fetch(test.url)).rejects.toThrow();
  },
  20_000,
);

it.each(BACKEND_IDS)(
  "%s closes an active reply and its background service during application shutdown",
  async (backend) => {
    const test = await fixture(backend);
    const controller = new AbortController();
    const reply = test.next("wait", controller);
    const rejected = expect(reply).rejects.toThrow();
    await vi.waitFor(
      async () => expect(await readFile(path.join(test.directory, "started"), "utf8")).toBe("wait"),
      { timeout: 5000 },
    );
    controller.abort();
    await Promise.all([test.adapter.abort(), test.adapter.dispose()]);
    await rejected;
    expect(test.adapter.hasSession()).toBe(false);
    await expect(fetch(test.url)).rejects.toThrow();
  },
  20_000,
);
