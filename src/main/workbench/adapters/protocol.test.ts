import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BackendId, BackendInfo, DelegationInput } from "@/shared/workbench";
import type { BackendEvent, BackendHooks, BackendRunInput } from "../backend";
import { CodexAdapter } from "./codex";
import { delegationInput } from "./delegation";
import { PiAdapter } from "./pi";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function fixture(id: BackendId, script: string) {
  const directory = await mkdtemp(path.join(os.tmpdir(), `oint-${id}-protocol-`));
  directories.push(directory);
  const executable = path.join(directory, "mock-cli.cjs");
  await writeFile(executable, script);
  const info: BackendInfo = {
    id,
    label: id,
    path: executable,
    version: "mock",
    available: true,
    capabilities: { images: true, resume: true, delegation: true },
  };
  const input: BackendRunInput = {
    sessionId: "session-test",
    turnId: "turn-test",
    cwd: directory,
    dataDir: directory,
    prompt: "test",
    model: "",
    permissionMode: "workspace-write",
    attachments: [],
    allowDelegation: true,
  };
  const events: BackendEvent[] = [];
  const controller = new AbortController();
  const hooks: BackendHooks = {
    signal: controller.signal,
    event: (event) => events.push(event),
    approve: vi.fn(async () => ({ choice: "accept", answers: { color: ["blue"] } })),
    delegate: vi.fn(async (task: DelegationInput) => ({
      taskId: "task-test",
      childSessionId: `child-${task.backend}`,
      status: "completed" as const,
      text: "child-result",
    })),
  };
  return { info, input, hooks, events, controller };
}

const codexMock = `
const fs=require('node:fs');const path=require('node:path');
const send=(m)=>process.stdout.write(JSON.stringify(m)+'\\n');
let buffer='';
process.stdin.on('data',chunk=>{buffer+=chunk;let end;while((end=buffer.indexOf('\\n'))>=0){let m=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);handle(m)}});
function handle(m){
 fs.appendFileSync(path.join(__dirname,'requests.jsonl'),JSON.stringify(m)+'\\n');
 if(m.method==='initialize')send({id:m.id,result:{userAgent:'mock'}});
 if(m.method==='thread/start'||m.method==='thread/resume')send({id:m.id,result:{thread:{id:'native-thread',path:'native-session.jsonl'}}});
 if(m.method==='turn/start'){
  send({id:m.id,result:{turn:{id:'native-turn'}}});
  send({method:'turn/started',params:{threadId:'native-thread',turn:{id:'native-turn'}}});
  send({id:'approval',method:'item/commandExecution/requestApproval',params:{command:'echo test',availableDecisions:['accept','decline']}});
 }
 if(m.id==='approval'&&m.result)send({id:'question',method:'item/tool/requestUserInput',params:{questions:[{id:'color',header:'Color',question:'Which color?',options:[{label:'blue',description:'Blue'}]}]}});
 if(m.id==='question'&&m.result)send({id:'delegate',method:'item/tool/call',params:{threadId:'native-thread',turnId:'native-turn',callId:'native-call',tool:'oint_delegate',arguments:{backend:'pi',task:'test child',context:'explicit context',files:['a.ts'],expectedResult:'report'}}});
 if(m.id==='delegate'&&(m.result||m.error)){
  const text=m.result?m.result.contentItems[0].text:m.error.message;
  send({method:'item/agentMessage/delta',params:{threadId:'native-thread',itemId:'answer',delta:text}});
  send({method:'item/completed',params:{threadId:'native-thread',item:{type:'agentMessage',id:'answer',text}}});
  send({method:'turn/completed',params:{threadId:'native-thread',turn:{id:'native-turn',status:'completed'}}});
 }
 if(m.method==='thread/backgroundTerminals/clean')send({id:m.id,result:{}});
 if(m.method==='turn/interrupt'){send({id:m.id,result:{}});send({method:'turn/completed',params:{turn:{status:'interrupted'}}})}
}
`;

const piMock = `
const fs=require('fs');const args=process.argv;const extension=args.indexOf('--extension');
const marker=extension>=0?fs.readFileSync(args[extension+1],'utf8').match(/OINT_DELEGATE:[a-f0-9-]+/)[0]:'';
const send=(m)=>process.stdout.write(JSON.stringify(m)+'\\n');let buffer='';
process.stdin.on('data',chunk=>{buffer+=chunk;let end;while((end=buffer.indexOf('\\n'))>=0){let m=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);handle(m)}});
function handle(m){
 if(m.type==='get_state')send({id:m.id,type:'response',success:true,data:{sessionId:'pi-native',sessionFile:'pi-native.jsonl'}});
 if(m.type==='prompt'){
  send({id:m.id,type:'response',success:true,data:{disposition:'started'}});
  send({type:'agent_end'});
  if(m.message==='no-settle')return;
  send({type:'tool_execution_start',toolCallId:'pi-call',toolName:'oint_delegate',args:{backend:'codex',task:'child'}});
  send({type:'extension_ui_request',id:'ui-delegate',method:'input',title:marker,placeholder:JSON.stringify({backend:'codex',task:'child',requestId:'pi-call'})});
 }
 if(m.type==='extension_ui_response'){
  send({type:'tool_execution_end',toolCallId:'pi-call',toolName:'oint_delegate',result:{content:[{type:'text',text:m.value}]},isError:false});
  send({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:'parent saw '+m.value}});
  setTimeout(()=>send({type:'agent_settled',aborted:false}),60);
 }
 if(m.type==='clear_queue'||m.type==='abort')send({id:m.id,type:'response',success:true,data:{}});
}
`;

describe("native adapter protocol contracts", () => {
  it("Codex relays native approval, questions, stable delegation id and returns child result to parent", async () => {
    const test = await fixture("codex", codexMock);
    const adapter = new CodexAdapter(test.info);
    const result = await adapter.run(test.input, test.hooks);
    expect(result.nativeSessionId).toBe("native-thread");
    expect(result.text).toContain("child-result");
    expect(test.hooks.approve).toHaveBeenCalledTimes(2);
    expect(test.hooks.delegate).toHaveBeenCalledWith(
      expect.objectContaining({
        backend: "pi",
        requestId: "native-call",
        context: "explicit context",
        files: ["a.ts"],
        expectedResult: "report",
      }),
    );
    expect(
      test.events.some((event) => event.type === "native-session" && event.id === "native-thread"),
    ).toBe(true);
    await adapter.dispose();
  }, 25_000);

  it("Codex read-only cannot delegate a write-capable child", async () => {
    const test = await fixture("codex", codexMock);
    test.input.permissionMode = "read-only";
    const result = await new CodexAdapter(test.info).run(test.input, test.hooks);
    expect(test.hooks.delegate).not.toHaveBeenCalled();
    expect(result.text).toContain("只读模式");
  }, 20_000);

  it.each(["", "project-policy"])(
    "Codex sends native permission selection %j and respects resolved read-only defaults",
    async (selection) => {
      const script = codexMock.replace(
        "thread:{id:'native-thread',path:'native-session.jsonl'}",
        "thread:{id:'native-thread',path:'native-session.jsonl'},sandbox:{type:'readOnly'},activePermissionProfile:{id:'project-policy',extends:':read-only'}",
      );
      const test = await fixture("codex", script);
      test.input.permissionMode = selection;
      const result = await new CodexAdapter(test.info).run(test.input, test.hooks);
      const requests = (await readFile(path.join(test.input.cwd, "requests.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const params = requests.find((request) => request.method === "thread/start").params;
      expect(params.model).toBeUndefined();
      expect(params.sandbox).toBeUndefined();
      expect(params.approvalPolicy).toBeUndefined();
      expect(params.approvalsReviewer).toBeUndefined();
      expect(params.permissions).toBe(selection || undefined);
      expect(test.hooks.delegate).not.toHaveBeenCalled();
      expect(result.text).toContain("只读模式");
    },
    20_000,
  );

  it("Pi waits past agent_end and feeds a stable child result through extension UI", async () => {
    const test = await fixture("pi", piMock);
    const result = await new PiAdapter(test.info).run(test.input, test.hooks);
    expect(result.nativeSessionId).toBe("pi-native");
    expect(result.nativeSessionFile).toBe("pi-native.jsonl");
    expect(result.text).toContain("parent saw");
    expect(result.text).toContain("child-result");
    expect(test.hooks.delegate).toHaveBeenCalledWith(
      expect.objectContaining({ backend: "codex", requestId: "pi-call" }),
    );
    expect(test.events.some((event) => event.type === "tool" && event.status === "completed")).toBe(
      true,
    );
  }, 25_000);

  it("Pi cancellation settles a run that has no agent_settled event", async () => {
    const test = await fixture("pi", piMock);
    test.input.prompt = "no-settle";
    const adapter = new PiAdapter(test.info);
    const pending = adapter.run(test.input, test.hooks);
    const stopped = expect(pending).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 1200));
    test.controller.abort();
    await stopped;
    await adapter.dispose();
  }, 20_000);

  it("validates child data before starting work", () => {
    expect(() => delegationInput({ backend: "unknown", task: "x" }, "id")).toThrow();
    expect(() => delegationInput({ backend: "claude", task: "" }, "id")).toThrow();
    expect(() => delegationInput({ backend: "pi", task: "x", files: [42] }, "id")).toThrow();
  });

  it("keeps the parent stopped when the child exit is unconfirmed", async () => {
    const test = await fixture("codex", codexMock);
    test.hooks.delegate = vi.fn(async () => ({
      taskId: "task-test",
      childSessionId: "child",
      status: "interrupted" as const,
      text: "child process may still be alive",
    }));
    const adapter = new CodexAdapter(test.info);
    await expect(adapter.run(test.input, test.hooks)).rejects.toThrow();
    expect(test.events.some((event) => event.type === "text")).toBe(false);
    await adapter.dispose();
  }, 25_000);
});
