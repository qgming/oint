import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initialElicitationAnswers } from "@/shared/elicitation";
import type { BackendId, BackendInfo, DelegationInput } from "@/shared/workbench";
import type { BackendEvent, BackendHooks, BackendRunInput } from "../backend";
import { codexPermissionOverrides } from "../codex-permissions";
import { acpBridgeSource } from "./antigravity-delegation";
import { CodexAdapter } from "./codex";
import { delegationInput } from "./delegation";
import { PiAdapter, piBridgeSource } from "./pi";
import { JsonTransport, OwnedProcess } from "./process";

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
if(process.argv.includes('--version')){process.stdout.write('codex-cli 0.174.0\\n');process.exit(0);}
const send=(m)=>process.stdout.write(JSON.stringify(m)+'\\n');
let buffer='';let hookConfig={};
process.stdin.on('data',chunk=>{buffer+=chunk;let end;while((end=buffer.indexOf('\\n'))>=0){let m=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);handle(m)}});
function handle(m){
 fs.appendFileSync(path.join(__dirname,'requests.jsonl'),JSON.stringify(m)+'\\n');
 if(m.method==='initialize')send({id:m.id,result:{userAgent:'mock'}});
 if(m.method==='thread/start'||m.method==='thread/resume')hookConfig=m.params.config||{};
 if(m.method==='hooks/list')send({id:m.id,result:{data:[{hooks:['PreToolUse','PermissionRequest'].flatMap(event=>(hookConfig['hooks.'+event]||[]).flatMap(group=>group.hooks.map(h=>({command:h.command,source:'sessionFlags',enabled:true,eventName:event[0].toLowerCase()+event.slice(1),key:event,currentHash:'hash',trustStatus:hookConfig['hooks.state']?.[event]?'trusted':'untrusted'}))))}]}});
 if(m.method==='thread/start'||m.method==='thread/resume')send({id:m.id,result:{thread:{id:m.params.ephemeral?'probe-thread':'native-thread',path:'native-session.jsonl'},model:'cli-model',modelProvider:'test',reasoningEffort:'medium',approvalPolicy:'on-request',approvalsReviewer:'user',sandbox:{type:'workspaceWrite'},activePermissionProfile:{id:':workspace'}}});
 if(m.method==='thread/unsubscribe'){
  send({id:m.id,result:{status:'unsubscribed'}});
  send({method:'thread/started',params:{thread:{id:'probe-thread'}}});
  send({method:'thread/tokenUsage/updated',params:{threadId:'probe-thread',tokenUsage:{last:{totalTokens:999999}}}});
 }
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
  send({method:'thread/tokenUsage/updated',params:{threadId:'native-thread',tokenUsage:{last:{inputTokens:1400,outputTokens:100,totalTokens:1500,cachedInputTokens:500,reasoningOutputTokens:30},total:{totalTokens:90000},modelContextWindow:200000}}});
  send({method:'turn/completed',params:{threadId:'native-thread',turn:{id:'native-turn',status:'completed'}}});
 }
 if(m.method==='thread/backgroundTerminals/clean')send({id:m.id,result:{}});
 if(m.method==='turn/interrupt'){send({id:m.id,result:{}});send({method:'turn/completed',params:{turn:{status:'interrupted'}}})}
}
`;

const piMock = `
const fs=require('fs');const args=process.argv;const extension=args.indexOf('--extension');
fs.appendFileSync(require('path').join(__dirname,'args.jsonl'),JSON.stringify(args.slice(2))+'\\n');
const marker=extension>=0?fs.readFileSync(args[extension+1],'utf8').match(/OINT_DELEGATE:[a-f0-9-]+/)[0]:'';
const send=(m)=>process.stdout.write(JSON.stringify(m)+'\\n');let buffer='';
const ready=extension>=0?fs.readFileSync(args[extension+1],'utf8').match(/OINT_POLICY_READY:[a-f0-9-]+/)?.[0]:'';
if(ready)send({type:'extension_ui_request',method:'notify',message:ready});
process.stdin.on('data',chunk=>{buffer+=chunk;let end;while((end=buffer.indexOf('\\n'))>=0){let m=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);handle(m)}});
function handle(m){
 if(m.type==='get_state')send({id:m.id,type:'response',success:true,data:{sessionId:'pi-native',sessionFile:'pi-native.jsonl',model:{provider:'test',id:'model',contextWindow:100000},thinkingLevel:'medium'}});
 if(m.type==='get_session_stats')send({id:m.id,type:'response',success:true,data:{contextUsage:{tokens:1800,contextWindow:100000}}});
 if(m.type==='prompt'){
  send({id:m.id,type:'response',success:true,data:{disposition:'started'}});
  send({type:'agent_end'});
  if(m.message==='no-settle')return;
  send({type:'tool_execution_start',toolCallId:'pi-call',toolName:'oint_delegate',args:{backend:'codex',task:'child'}});
  send({type:'extension_ui_request',id:'ui-delegate',method:'input',title:marker,placeholder:JSON.stringify({backend:'codex',task:'child',requestId:'pi-call'})});
 }
 if(m.type==='extension_ui_response'){
  send({type:'tool_execution_end',toolCallId:'pi-call',toolName:'oint_delegate',result:{content:[{type:'text',text:m.value}]},isError:false});
  send({type:'message_start'});
  send({type:'message_update',assistantMessageEvent:{type:'thinking_delta',delta:'streamed thought'}});
  send({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:'parent saw '+m.value}});
  send({type:'message_end',message:{role:'assistant',content:[{type:'thinking',thinking:'streamed thought'},{type:'text',text:'parent saw '+m.value}],usage:{input:1200,cacheRead:500,output:100,totalTokens:1800}}});
  send({type:'message_start'});
  send({type:'message_end',message:{role:'assistant',content:[{type:'thinking',thinking:'unstreamed thought'}]}});
  setTimeout(()=>send({type:'agent_settled',aborted:false}),60);
 }
 if(m.type==='clear_queue'||m.type==='abort')send({id:m.id,type:'response',success:true,data:{}});
}
`;

describe("native adapter protocol contracts", () => {
  it("Pi refuses a restricted turn if its policy extension did not load", async () => {
    const test = await fixture("pi", piMock.replace("if(ready)send", "if(false)send"));
    test.input.permissionMode = "auto-edit";
    await expect(new PiAdapter(test.info).run(test.input, test.hooks)).rejects.toThrow(
      "未加载统一权限扩展",
    );
    expect(test.hooks.approve).not.toHaveBeenCalled();
  }, 20_000);
  it.each(["auto-edit", "full-access"])(
    "Codex treats an explicit empty approval form as permission under %s",
    async (permissionMode) => {
      const form = {
        serverName: "example",
        mode: "form",
        requestedSchema: { type: "object", properties: {} },
        _meta: { codex_request_type: "approval_request", codex_approval_kind: "mcp_tool_call" },
      };
      const script = codexMock.replace(
        "send({id:'approval',method:'item/commandExecution/requestApproval',params:{command:'echo test',availableDecisions:['accept','decline']}});",
        `send({id:'approval',method:'mcpServer/elicitation/request',params:${JSON.stringify(form)}});`,
      );
      const test = await fixture("codex", script);
      test.input.permissionMode = permissionMode;
      if (permissionMode !== "full-access")
        vi.mocked(test.hooks.approve).mockResolvedValueOnce({ choice: "accept", answers: {} });
      await new CodexAdapter(test.info).run(test.input, test.hooks);
      expect(vi.mocked(test.hooks.approve).mock.calls.map(([request]) => request.kind)).toEqual(
        permissionMode === "full-access" ? ["question"] : ["permission", "question"],
      );
      const requests = (await readFile(path.join(test.input.cwd, "requests.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(requests.find((request) => request.id === "approval").result).toMatchObject({
        action: "accept",
        content: {},
      });
    },
    25_000,
  );
  it.each(["auto-edit", "full-access"])(
    "Codex resume reapplies %s instead of restoring native defaults",
    async (permissionMode) => {
      const test = await fixture("codex", codexMock);
      test.input.permissionMode = permissionMode;
      test.input.nativeSessionId = "native-thread";
      await new CodexAdapter(test.info).run(test.input, test.hooks);
      const requests = (await readFile(path.join(test.input.cwd, "requests.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const resume = requests.find((request) => request.method === "thread/resume").params;
      expect(resume).toMatchObject(codexPermissionOverrides(permissionMode));
      if (permissionMode === "full-access")
        expect(resume.config).toMatchObject({
          "hooks.PreToolUse": [],
          "hooks.PermissionRequest": [],
        });
      else
        expect(resume.config["hooks.state"]).toEqual({
          PreToolUse: { enabled: true, trusted_hash: "hash" },
          PermissionRequest: { enabled: true, trusted_hash: "hash" },
        });
    },
    25_000,
  );
  it.each(["ask-for-approval", "auto-edit", "full-access"])(
    "Codex %s keeps questions interactive and resolves native approvals",
    async (permissionMode) => {
      const test = await fixture(
        "codex",
        codexMock.replace("command:'echo test'", "command:'npm test'"),
      );
      test.input.permissionMode = permissionMode;
      await new CodexAdapter(test.info).run(test.input, test.hooks);
      const approvals = vi.mocked(test.hooks.approve).mock.calls.map(([request]) => request.kind);
      expect(approvals).toEqual(
        permissionMode === "ask-for-approval" ? ["permission", "question"] : ["question"],
      );
      const requests = (await readFile(path.join(test.input.cwd, "requests.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(requests.find((request) => request.method === "thread/start").params).toMatchObject(
        codexPermissionOverrides(permissionMode),
      );
      expect(requests.find((request) => request.id === "approval").result.decision).toBe("accept");
    },
    25_000,
  );

  it.each(["add", "delete"])(
    "Codex uses preceding file-change metadata to classify %s",
    async (kind) => {
      const script = codexMock.replace(
        "send({id:'approval',method:'item/commandExecution/requestApproval',params:{command:'echo test',availableDecisions:['accept','decline']}});",
        `send({method:'item/started',params:{threadId:'native-thread',item:{type:'fileChange',id:'patch',changes:[{path:'a.ts',kind:{type:'${kind}'},diff:'content'}]}}});send({id:'approval',method:'item/fileChange/requestApproval',params:{itemId:'patch',availableDecisions:['accept','decline']}});`,
      );
      const test = await fixture("codex", script);
      test.input.permissionMode = "auto-edit";
      await new CodexAdapter(test.info).run(test.input, test.hooks);
      expect(
        vi
          .mocked(test.hooks.approve)
          .mock.calls.filter(([request]) => request.kind === "permission"),
      ).toHaveLength(kind === "delete" ? 1 : 0);
    },
    25_000,
  );

  it.each(["ask-for-approval", "auto-edit", "full-access"])(
    "Pi %s classifies tool permissions separately from real input",
    async (permissionMode) => {
      const script = piMock
        .replace(/OINT_DELEGATE:/g, "OINT_PERMISSION:")
        .replace(
          "placeholder:JSON.stringify({backend:'codex',task:'child',requestId:'pi-call'})",
          "placeholder:JSON.stringify({name:'write',input:{path:'a.ts',content:'new'}})",
        );
      const test = await fixture("pi", script);
      test.input.permissionMode = permissionMode;
      vi.mocked(test.hooks.approve).mockResolvedValue({ choice: "allow" });
      await new PiAdapter(test.info).run(test.input, test.hooks);
      expect(test.hooks.approve).toHaveBeenCalledTimes(
        permissionMode === "ask-for-approval" ? 1 : 0,
      );
      if (permissionMode === "ask-for-approval")
        expect(test.hooks.approve).toHaveBeenCalledWith(
          expect.objectContaining({ kind: "permission" }),
        );
    },
    25_000,
  );

  it("Pi's generated hook blocks denied tools and is absent in full access", async () => {
    let handler: ((event: unknown, ctx: unknown) => Promise<unknown>) | undefined;
    const on = vi.fn((event, callback) => {
      if (event === "tool_call") handler = callback;
    });
    const build = (mode: string) =>
      new Function(
        `return (${piBridgeSource("token", mode, { delegation: false, teams: false }).replace("export default ", "")})`,
      )();
    build("auto-edit")({ on });
    const input = vi.fn(async () => "deny");
    expect(
      await handler!({ toolName: "bash", input: { command: "rm -rf src" } }, { ui: { input } }),
    ).toMatchObject({ block: true });
    expect(input).toHaveBeenCalledWith(
      "OINT_PERMISSION:token",
      JSON.stringify({ name: "bash", input: { command: "rm -rf src" } }),
    );
    on.mockClear();
    build("full-access")({ on });
    expect(on).not.toHaveBeenCalled();
  });

  const toolSelections = [
    { delegation: false, teams: false },
    { delegation: true, teams: false },
    { delegation: false, teams: true },
    { delegation: true, teams: true },
  ];

  for (const backend of ["antigravity", "opencode"] as const) {
    it.each(toolSelections)(
      `${backend} MCP advertises only enabled tools and rejects disabled calls: %j`,
      async (tools) => {
        const test = await fixture(backend, acpBridgeSource(backend, tools));
        const owned = await OwnedProcess.start(test.info.path!, [], test.input.cwd);
        const transport = new JsonTransport(owned, "acp");
        try {
          const result = await transport.request("tools/list");
          expect(result.tools).toEqual(
            [
              ...(tools.delegation ? ["oint_delegate"] : []),
              ...(tools.teams ? ["oint_team"] : []),
            ].map((name) => expect.objectContaining({ name, inputSchema: expect.any(Object) })),
          );
          for (const name of [
            ...(!tools.delegation ? ["oint_delegate"] : []),
            ...(!tools.teams ? ["oint_team"] : []),
            "unknown_tool",
          ])
            await expect(transport.request("tools/call", { name, arguments: {} })).rejects.toThrow(
              "Method not found",
            );
        } finally {
          await owned.stop();
        }
      },
      20_000,
    );
  }

  it.each(toolSelections)(
    "Pi executes the generated extension with enabled tools only: %j",
    (tools) => {
      const registerTool = vi.fn();
      const extension = new Function(
        `return (${piBridgeSource("test-token", "", tools).replace("export default ", "")})`,
      )();
      extension({ registerTool });
      expect(registerTool.mock.calls.map(([tool]) => tool.name)).toEqual([
        ...(tools.delegation ? ["oint_delegate"] : []),
        ...(tools.teams ? ["oint_team"] : []),
      ]);
    },
  );

  it.each(["/compact", "/review", "/review inspect edge cases"])(
    "Codex executes %s through its real app-server method",
    async (prompt) => {
      const script = codexMock.replace(
        "function handle(m){",
        `function handle(m){
      if(m.method==='thread/compact/start'||m.method==='review/start'){
        fs.appendFileSync(path.join(__dirname,'requests.jsonl'),JSON.stringify(m)+'\\n');
        send({id:m.id,result:{turn:{id:'command-turn'}}});
        send({method:'turn/started',params:{threadId:'native-thread',turn:{id:'command-turn'}}});
        if(m.method==='review/start'){
          send({method:'item/started',params:{threadId:'native-thread',item:{id:'review-enter',type:'enteredReviewMode',review:'current changes'}}});
          send({method:'item/completed',params:{threadId:'native-thread',item:{id:'review-result',type:'exitedReviewMode',review:'Native review findings'}}});
        }
        setTimeout(()=>send({method:'turn/completed',params:{threadId:'native-thread',turn:{id:'command-turn',status:'completed'}}}),60);
        return;
      }
    `,
      );
      const test = await fixture("codex", script);
      test.input.prompt = prompt;
      const result = await new CodexAdapter(test.info).run(test.input, test.hooks);
      if (prompt.startsWith("/review")) {
        expect(result.text).toBe("Native review findings");
        expect(test.events).toContainEqual({
          type: "text",
          sourceId: "review-result",
          text: "Native review findings",
          replace: true,
          phase: "final_answer",
        });
      }
      const requests = (await readFile(path.join(test.input.cwd, "requests.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(requests.some((request) => request.method === "turn/start")).toBe(false);
      const command = requests.find(
        (request) =>
          request.method === (prompt === "/compact" ? "thread/compact/start" : "review/start"),
      );
      expect(command.params).toEqual(
        prompt === "/compact"
          ? { threadId: "native-thread" }
          : {
              threadId: "native-thread",
              delivery: "inline",
              target:
                prompt === "/review"
                  ? { type: "uncommittedChanges" }
                  : { type: "custom", instructions: "inspect edge cases" },
            },
      );
    },
    20_000,
  );

  it("Codex binds a same-named skill to the selected native path without expanding it", async () => {
    const script = codexMock.replace(
      "function handle(m){",
      `function handle(m){if(m.method==='skills/list'){
      send({id:m.id,result:{data:[{skills:[{name:'test',path:'D:/repo/SKILL.md',enabled:true},{name:'test',path:'D:/user/SKILL.md',enabled:true}]}]}});return;}`,
    );
    const test = await fixture("codex", script);
    test.input.prompt = "$test check the whole project";
    test.input.command = { backend: "codex", invocation: "$test", path: "D:/user/SKILL.md" };
    await new CodexAdapter(test.info).run(test.input, test.hooks);
    const requests = (await readFile(path.join(test.input.cwd, "requests.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(requests.find((request) => request.method === "turn/start").params.input).toEqual([
      { type: "text", text: "$test check the whole project", text_elements: [] },
      { type: "skill", name: "test", path: "D:/user/SKILL.md" },
    ]);
  }, 20_000);

  it("Codex refreshes native skills when the app-server reports a change without altering the active prompt", async () => {
    const script = codexMock.replace(
      "function handle(m){",
      `function handle(m){
      if(m.method==='turn/start'){
        fs.appendFileSync(path.join(__dirname,'requests.jsonl'),JSON.stringify(m)+'\\n');
        send({id:m.id,result:{turn:{id:'native-turn'}}});
        send({method:'skills/changed',params:{}});
        send({method:'skills/changed',params:{}});
        return;
      }
      if(m.method==='skills/list'){
        fs.appendFileSync(path.join(__dirname,'requests.jsonl'),JSON.stringify(m)+'\\n');
        send({id:m.id,result:{data:[{skills:[{name:'updated',path:'D:/native/SKILL.md',enabled:true}]}]}});
        setTimeout(()=>send({method:'turn/completed',params:{threadId:'native-thread',turn:{id:'native-turn',status:'completed'}}}),100);
        return;
      }
    `,
    );
    const test = await fixture("codex", script);
    await new CodexAdapter(test.info).run(test.input, test.hooks);
    expect(test.events).toContainEqual({
      type: "commands",
      commands: expect.arrayContaining([
        expect.objectContaining({ invocation: "$updated", path: "D:/native/SKILL.md" }),
      ]),
    });
    const requests = (await readFile(path.join(test.input.cwd, "requests.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(requests.filter((request) => request.method === "turn/start")).toHaveLength(1);
    expect(requests.find((request) => request.method === "turn/start").params.input).toEqual([
      { type: "text", text: "test", text_elements: [] },
    ]);
    expect(
      requests.filter((request) => request.method === "skills/list").length,
    ).toBeLessThanOrEqual(2);
  }, 20_000);

  it("Pi executes an extension command natively and accepts handled without waiting for a model turn", async () => {
    const script = piMock.replace(
      "function handle(m){",
      `function handle(m){
      if(m.type==='get_commands'){send({id:m.id,type:'response',success:true,data:{commands:[{name:'check',source:'extension',description:'Native check'}]}});return;}
      if(m.type==='prompt'){if(m.message!=='/check exact native args')throw new Error('Prompt changed');send({id:m.id,type:'response',success:true,data:{disposition:'handled'}});return;}
    `,
    );
    const test = await fixture("pi", script);
    test.input.prompt = "/check exact native args";
    await new PiAdapter(test.info).run(test.input, test.hooks);
    expect(test.events).toContainEqual({
      type: "commands",
      commands: expect.arrayContaining([
        expect.objectContaining({ invocation: "/check", kind: "extension" }),
      ]),
    });
  }, 20_000);

  it("Pi maps /compact arguments to the documented native RPC", async () => {
    const script = piMock.replace(
      "function handle(m){",
      `function handle(m){
      if(m.type==='get_commands'){send({id:m.id,type:'response',success:true,data:{commands:[]}});return;}
      if(m.type==='compact'){if(m.customInstructions!=='keep code details')throw new Error('Instructions changed');send({id:m.id,type:'response',success:true,data:{summary:'Native summary'}});return;}
      if(m.type==='prompt')throw new Error('Compact must not be sent to prompt');
    `,
    );
    const test = await fixture("pi", script);
    test.input.prompt = "/compact keep code details";
    expect((await new PiAdapter(test.info).run(test.input, test.hooks)).text).toBe(
      "Native summary",
    );
    expect(
      test.events.flatMap((event) => (event.type === "notice" ? [[event.id, event.status]] : [])),
    ).toEqual([
      ["turn-test:compaction:manual", "running"],
      ["turn-test:compaction:manual", "completed"],
    ]);
  }, 20_000);
  it.each([false, true])(
    "Codex steering uses the live turn identity and only falls back for an unsupported RPC (%s)",
    async (unsupported) => {
      const script = codexMock.replace(
        "function handle(m){",
        `function handle(m){if(m.method==='turn/steer'){fs.appendFileSync(path.join(__dirname,'requests.jsonl'),JSON.stringify(m)+'\\n');send(${unsupported ? "{id:m.id,error:{code:-32601,message:'Method not found'}}" : "{id:m.id,result:{turnId:'native-turn'}}"});return;}`,
      );
      const test = await fixture("codex", script);
      const adapter = new CodexAdapter(test.info);
      test.hooks.delegate = vi.fn<BackendHooks["delegate"]>(async () => {
        expect(await adapter.steer("Follow the revised scope")).toBe(!unsupported);
        return { taskId: "t", childSessionId: "c", status: "completed", text: "steering tested" };
      });
      await adapter.run(test.input, test.hooks);
      const requests = (await readFile(path.join(test.input.cwd, "requests.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(requests.find((request) => request.method === "turn/steer").params).toEqual({
        threadId: "native-thread",
        expectedTurnId: "native-turn",
        input: [{ type: "text", text: "Follow the revised scope" }],
      });
      await adapter.dispose();
    },
    25_000,
  );

  it("Pi delivers live steering through its native RPC and surfaces rejection", async () => {
    const script = piMock.replace(
      "function handle(m){",
      `function handle(m){if(m.type==='steer'){send({id:m.id,type:'response',success:m.message==='accepted',error:m.message==='accepted'?undefined:'steer rejected',data:{}});return;}`,
    );
    const test = await fixture("pi", script);
    const adapter = new PiAdapter(test.info);
    test.hooks.delegate = vi.fn<BackendHooks["delegate"]>(async () => {
      expect(await adapter.steer("accepted")).toBe(true);
      await expect(adapter.steer("rejected")).rejects.toThrow("steer rejected");
      return { taskId: "t", childSessionId: "c", status: "completed", text: "steering tested" };
    });
    await adapter.run(test.input, test.hooks);
    expect(test.hooks.delegate).toHaveBeenCalledOnce();
    await adapter.dispose();
  }, 25_000);

  it("Pi preserves adjacent assistant text boundaries with stable turn-local sources", async () => {
    const notifications = [
      { type: "message_start", message: { role: "user", content: "Prompt" } },
      { type: "message_end", message: { role: "user", content: "Prompt" } },
      { type: "message_start", message: { role: "assistant", content: [] } },
      {
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: "Inspecting " },
      },
      {
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: "the change." },
      },
      {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "Inspecting the change." }] },
      },
      {
        type: "message_start",
        message: { role: "toolResult", content: [{ type: "text", text: "Tool output" }] },
      },
      {
        type: "message_end",
        message: { role: "toolResult", content: [{ type: "text", text: "Tool output" }] },
      },
      { type: "message_start", message: { role: "assistant", content: [] } },
      {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "Checked native fields." }] },
      },
      // Some producers provide only the complete message. Give each such
      // envelope its own deterministic local boundary instead of reusing one.
      {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "First fallback." }] },
      },
      {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "Second fallback." }] },
      },
      { type: "agent_settled", aborted: false },
    ];
    const script = piMock.replace(
      "send({type:'agent_end'});",
      `${notifications.map((event) => `send(${JSON.stringify(event)});`).join("")}return;`,
    );
    const test = await fixture("pi", script);
    const result = await new PiAdapter(test.info).run(test.input, test.hooks);
    expect(test.events.filter((event) => event.type === "text")).toEqual([
      { type: "text", text: "Inspecting ", sourceId: "pi:turn-test:message:1" },
      { type: "text", text: "the change.", sourceId: "pi:turn-test:message:1" },
      { type: "text", text: "Checked native fields.", sourceId: "pi:turn-test:message:2" },
      { type: "text", text: "First fallback.", sourceId: "pi:turn-test:message:3" },
      { type: "text", text: "Second fallback.", sourceId: "pi:turn-test:message:4" },
    ]);
    expect(result.text).toBe(
      "Inspecting the change.Checked native fields.First fallback.Second fallback.",
    );
    expect(test.events.some((event) => event.type === "tool")).toBe(false);
  }, 25_000);

  it("Codex marks actual retry notifications until native progress resumes and keeps active compaction", async () => {
    const params = { threadId: "native-thread", turnId: "native-turn" };
    const retry = {
      method: "error",
      params: {
        ...params,
        error: { message: "Native temporary connection failure" },
        willRetry: true,
      },
    };
    const compact = { type: "contextCompaction", id: "compact-retry" };
    const notifications = [
      retry,
      {
        method: "item/agentMessage/delta",
        params: { ...params, itemId: "recovered-text", delta: "Native recovery" },
      },
      { method: "item/started", params: { ...params, item: compact } },
      retry,
      {
        method: "item/reasoning/summaryTextDelta",
        params: {
          ...params,
          itemId: "recovered-reasoning",
          summaryIndex: 0,
          delta: "Native reasoning recovered",
        },
      },
      { method: "item/completed", params: { ...params, item: compact } },
    ];
    const script = codexMock.replace(
      "send({id:'approval',method:",
      `${notifications.map((event) => `send(${JSON.stringify(event)});`).join("")}send({id:'approval',method:`,
    );
    const test = await fixture("codex", script);
    await new CodexAdapter(test.info).run(test.input, test.hooks);
    expect(test.events.filter((event) => event.type === "process-status")).toEqual([
      { type: "process-status", status: { phase: "retrying" } },
      { type: "process-status", status: null },
      { type: "process-status", status: { phase: "compacting" } },
      { type: "process-status", status: { phase: "compacting" } },
      { type: "process-status", status: { phase: "compacting" } },
      { type: "process-status", status: null },
    ]);
    expect(
      test.events.filter(
        (event) =>
          event.type === "notice" &&
          event.status === "running" &&
          event.text.includes("Native temporary connection failure"),
      ),
    ).toHaveLength(2);
    const retryNotices = test.events
      .filter((event) => event.type === "notice")
      .filter((event) => event.topic === "retry");
    expect(retryNotices.map((event) => [event.id, event.status])).toEqual([
      ["turn-test:retry:1", "running"],
      ["turn-test:retry:1", "completed"],
      ["turn-test:retry:2", "running"],
      ["turn-test:retry:2", "completed"],
    ]);
    expect(
      retryNotices.every((event) => event.text.includes("Native temporary connection failure")),
    ).toBe(true);
  }, 25_000);

  it("Codex keeps retry diagnostics in one episode and does not mistake usage or warnings for recovery", async () => {
    const notifications = [
      { method: "error", params: { willRetry: true, error: { message: "Connection dropped" } } },
      {
        method: "thread/tokenUsage/updated",
        params: { tokenUsage: { last: { totalTokens: 12 } } },
      },
      { method: "warning", params: { message: "Native recoverable warning" } },
      {
        method: "error",
        params: { willRetry: true, error: { message: "Reconnect attempt failed" } },
      },
      { method: "error", params: { willRetry: false, error: { message: "Retries exhausted" } } },
    ];
    const script = codexMock.replace(
      "send({id:'approval',method:",
      `${notifications.map((event) => `send(${JSON.stringify(event)});`).join("")}send({id:'approval',method:`,
    );
    const test = await fixture("codex", script);
    await expect(new CodexAdapter(test.info).run(test.input, test.hooks)).rejects.toThrow(
      "Retries exhausted",
    );
    const notices = test.events.filter((event) => event.type === "notice");
    expect(
      notices.filter((event) => event.topic === "retry").map((event) => [event.id, event.status]),
    ).toEqual([
      ["turn-test:retry:1", "running"],
      ["turn-test:retry:1", "running"],
      ["turn-test:retry:1", "error"],
    ]);
    expect(notices.at(-1)?.text).toContain("Connection dropped");
    expect(notices.at(-1)?.text).toContain("Reconnect attempt failed");
    expect(notices.at(-1)?.text).toContain("Retries exhausted");
    expect(notices).toContainEqual({
      type: "notice",
      topic: "warning",
      text: "Native recoverable warning",
    });
  }, 25_000);

  it.each(["completed", "failed", "interrupted"])(
    "Codex coalesces manual and native compaction when %s",
    async (status) => {
      const script = codexMock.replace(
        "function handle(m){",
        `function handle(m){
        if(m.method==='thread/compact/start'){
          send({id:m.id,result:{}});
          send({method:'item/started',params:{threadId:'native-thread',item:{type:'contextCompaction',id:'manual-native'}}});
          send({method:'item/completed',params:{threadId:'native-thread',item:{type:'contextCompaction',id:'manual-native',status:'${status}',error:${status === "failed" ? "{message:'Native manual failure'}" : "null"}}}});
          ${status === "completed" ? "send({method:'thread/compacted',params:{threadId:'native-thread'}});" : ""}
          send({method:'turn/completed',params:{threadId:'native-thread',turn:{status:'${status}',error:{message:'Native manual failure'}}}});
          return;
        }
      `,
      );
      const test = await fixture("codex", script);
      test.input.prompt = "/compact";
      const run = new CodexAdapter(test.info).run(test.input, test.hooks);
      if (status === "completed") await run;
      else
        await expect(run).rejects.toThrow(
          status === "failed" ? "Native manual failure" : "任务已停止",
        );
      const compactions = test.events.filter((event) => event.type === "notice");
      expect(compactions.map((event) => [event.id, event.topic, event.status])).toEqual([
        ["turn-test:compaction:manual", "compaction", "running"],
        ["turn-test:compaction:manual", "compaction", "running"],
        ["turn-test:compaction:manual", "compaction", status === "failed" ? "error" : status],
      ]);
      expect(compactions.some((event) => event.topic === "info")).toBe(false);
    },
    25_000,
  );

  it("Codex preserves real commentary, partial and final phases and classifies late snapshots by item ID", async () => {
    const params = { threadId: "native-thread", turnId: "native-turn" };
    const item = (method: string, id: string, text: string, phase: unknown) => ({
      method,
      params: { ...params, item: { type: "agentMessage", id, text, phase } },
    });
    const delta = (id: string, text: string) => ({
      method: "item/agentMessage/delta",
      params: { ...params, itemId: id, delta: text },
    });
    const notifications = [
      item("item/started", "comment", "", "commentary"),
      delta("comment", "Inspecting "),
      item("item/started", "partial", "", "partial_answer"),
      delta("partial", "Partial answer"),
      delta("comment", "the parser."),
      item("item/completed", "comment", "Inspecting the parser.", "commentary"),
      item("item/completed", "partial", "Partial answer.", "partial_answer"),
      delta("late", "Late classification"),
      delta("unknown", "Keep this body visible"),
      item("item/completed", "late", "Late classification", "commentary"),
      item("item/completed", "unknown", "Keep this body visible", "future_unknown_phase"),
      item("item/completed", "snapshot-only", "Snapshot partial", "partial_answer"),
      item("item/started", "final", "", "final_answer"),
      delta("final", "Final answer"),
      item("item/completed", "final", "Final answer", null),
      item("item/completed", "final", "Final answer", "final_answer"),
      item("item/started", "final", "", "commentary"),
      delta("final", "duplicate late output"),
    ];
    const script = codexMock.replace(
      "send({id:'approval',method:",
      `${notifications.map((event) => `send(${JSON.stringify(event)});`).join("")}send({id:'approval',method:`,
    );
    const test = await fixture("codex", script);
    const result = await new CodexAdapter(test.info).run(test.input, test.hooks);
    const events = test.events.filter((event) => event.type === "text");
    expect(events).toContainEqual({
      type: "text",
      text: "Inspecting ",
      sourceId: "comment",
      phase: "commentary",
    });
    expect(events).toContainEqual({
      type: "text",
      text: "Partial answer",
      sourceId: "partial",
      phase: "partial_answer",
    });
    expect(events).toContainEqual({
      type: "text",
      text: "Late classification",
      sourceId: "late",
      replace: true,
      phase: "commentary",
    });
    expect(events).toContainEqual({
      type: "text",
      text: "Keep this body visible",
      sourceId: "unknown",
      replace: true,
    });
    expect(events).toContainEqual({
      type: "text",
      text: "Snapshot partial",
      sourceId: "snapshot-only",
      replace: true,
      phase: "partial_answer",
    });
    expect(events).toContainEqual({
      type: "text",
      text: "Final answer",
      sourceId: "final",
      replace: true,
      phase: "final_answer",
    });
    expect(events.some((event) => event.text === "duplicate late output")).toBe(false);
    expect(
      events
        .filter((event) => event.sourceId === "final")
        .every((event) => event.phase === "final_answer"),
    ).toBe(true);
    // Preserve actual delta interleaving when final snapshots repeat the same
    // native bodies; the aggregate is not regrouped in map-insertion order.
    expect(
      result.text.startsWith(
        "Inspecting Partial answer.the parser.Late classificationKeep this body visibleSnapshot partialFinal answer",
      ),
    ).toBe(true);
  }, 25_000);

  it("Codex returns typed MCP form values, keeps defaults and never accepts unsupported or invalid input", async () => {
    const schema = {
      type: "object",
      properties: {
        count: { type: "integer", title: "Count", minimum: 1, maximum: 5, default: 2 },
        enabled: { type: "boolean", description: "Use the native option", default: false },
        targets: {
          type: "array",
          minItems: 1,
          maxItems: 2,
          items: {
            anyOf: [
              { const: "a", title: "Target A" },
              { const: "b", title: "Target B" },
            ],
          },
          default: ["a"],
        },
        color: {
          type: "string",
          enum: ["blue", "green"],
          enumNames: ["Blue", "Green"],
          default: "blue",
        },
        note: { type: "string", minLength: 1 },
      },
      required: ["count", "enabled", "targets"],
    };
    const requests = [
      {
        id: "mcp-form",
        params: { mode: "form", message: "Typed native form", requestedSchema: schema },
      },
      {
        id: "mcp-url",
        params: {
          mode: "url",
          message: "Open native authorization",
          url: "https://example.com/authorize",
          elicitationId: "url-request",
        },
      },
      {
        id: "mcp-invalid-schema",
        params: {
          mode: "form",
          message: "Unsupported native constraint",
          requestedSchema: {
            type: "object",
            properties: { text: { type: "string", pattern: "^safe$" } },
          },
        },
      },
      {
        id: "mcp-invalid-answer",
        params: {
          mode: "form",
          message: "Missing native required value",
          requestedSchema: {
            type: "object",
            properties: { enabled: { type: "boolean" } },
            required: ["enabled"],
          },
        },
      },
      {
        id: "mcp-optional",
        params: {
          mode: "form",
          message: "Native form with optional fields",
          requestedSchema: { type: "object", properties: { optional: { type: "string" } } },
        },
      },
      {
        id: "mcp-unsupported-mode",
        params: {
          mode: "openai/userVerification",
          title: "Verify user",
          description: "Proof required",
          challenge: "native-challenge",
        },
      },
    ];
    const script = codexMock.replace(
      "send({id:'approval',method:",
      `${requests.map((request) => `send(${JSON.stringify({ ...request, method: "mcpServer/elicitation/request" })});`).join("")}send({id:'approval',method:`,
    );
    const test = await fixture("codex", script);
    const normalApprove = test.hooks.approve;
    test.hooks.approve = vi.fn(async (request) => {
      if (request.description === "Typed native form")
        return { choice: "accept", answers: initialElicitationAnswers(request.questions ?? []) };
      if (request.description.includes("native") && request.kind === "question")
        return { choice: "accept", answers: {} };
      if (request.description === "Native form with optional fields")
        return { choice: "accept", answers: {} };
      return normalApprove(request);
    });
    await new CodexAdapter(test.info).run(test.input, test.hooks);
    const messages = (await readFile(path.join(test.input.cwd, "requests.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(messages.find((message) => message.id === "mcp-form").result).toEqual({
      action: "accept",
      content: { count: 2, enabled: false, targets: ["a"], color: "blue" },
      _meta: null,
    });
    expect(messages.find((message) => message.id === "mcp-url").result).toEqual({
      action: "accept",
      content: null,
      _meta: null,
    });
    expect(messages.find((message) => message.id === "mcp-optional").result.content).toEqual({});
    expect(messages.find((message) => message.id === "mcp-invalid-schema").error.message).toContain(
      "pattern",
    );
    expect(messages.find((message) => message.id === "mcp-invalid-answer").error.message).toContain(
      "required",
    );
    expect(
      messages.find((message) => message.id === "mcp-unsupported-mode").error.message,
    ).toContain("Unsupported Codex MCP elicitation mode");
    const prompts = vi.mocked(test.hooks.approve).mock.calls.map(([request]) => request);
    expect(prompts.find((request) => request.description === "Typed native form")).toMatchObject({
      form: {},
      questions: [
        {
          id: "count",
          field: { type: "integer", required: true, minimum: 1, maximum: 5, default: 2 },
        },
        {
          id: "enabled",
          description: "Use the native option",
          field: { type: "boolean", required: true, default: false },
        },
        {
          id: "targets",
          multiple: true,
          options: [
            { id: "a", label: "Target A" },
            { id: "b", label: "Target B" },
          ],
          field: { type: "string-array", required: true, minItems: 1, maxItems: 2, default: ["a"] },
        },
        { id: "color", field: { type: "string", required: false, default: "blue" } },
        { id: "note", field: { type: "string", required: false, minLength: 1 } },
      ],
    });
    expect(
      prompts.find((request) => request.description.startsWith("Open native authorization"))?.form,
    ).toBeUndefined();
    expect(
      prompts.find((request) => request.description.startsWith("Open native authorization"))?.url,
    ).toBe("https://example.com/authorize");
    expect(
      prompts
        .find((request) => request.description === "Unsupported native constraint")
        ?.form?.errors?.join(" "),
    ).toContain("pattern");
    expect(prompts.some((request) => request.description === "Proof required")).toBe(false);
  }, 25_000);

  it("Codex reports only real context compaction item lifecycles without message or tool content", async () => {
    const params = { threadId: "native-thread", turnId: "native-turn" };
    const notification = (method: string, id: string) => ({
      method,
      params: { ...params, item: { type: "contextCompaction", id } },
    });
    const notifications = [
      notification("item/started", "compact-a"),
      notification("item/started", "compact-b"),
      notification("item/completed", "compact-a"),
      notification("item/completed", "compact-b"),
      {
        ...notification("item/started", "unrelated-compaction"),
        params: { threadId: "unrelated-thread", item: { type: "contextCompaction", id: "other" } },
      },
    ];
    const script = codexMock.replace(
      "send({id:'approval',method:",
      `${notifications.map((event) => `send(${JSON.stringify(event)});`).join("")}send({id:'approval',method:`,
    );
    const test = await fixture("codex", script);
    await new CodexAdapter(test.info).run(test.input, test.hooks);
    expect(test.events.filter((event) => event.type === "process-status")).toEqual([
      { type: "process-status", status: { phase: "compacting" } },
      { type: "process-status", status: { phase: "compacting" } },
      { type: "process-status", status: { phase: "compacting" } },
      { type: "process-status", status: null },
    ]);
    expect(
      test.events.some((event) => event.type === "tool" && event.name === "contextCompaction"),
    ).toBe(false);
    expect(
      test.events
        .filter((event) => event.type === "notice")
        .filter((event) => event.topic === "compaction")
        .map((event) => [event.id, event.status]),
    ).toEqual([
      ["turn-test:compaction:compact-a", "running"],
      ["turn-test:compaction:compact-b", "running"],
      ["turn-test:compaction:compact-a", "completed"],
      ["turn-test:compaction:compact-b", "completed"],
    ]);
  }, 25_000);

  it("Pi relays native compaction, retries and extension errors without inventing progress", async () => {
    const notifications = [
      { type: "compaction_start", reason: "threshold" },
      { type: "summarization_retry_scheduled", errorMessage: "Native summary error" },
      { type: "summarization_retry_attempt_start", source: "compaction", reason: "threshold" },
      { type: "summarization_retry_finished" },
      { type: "compaction_end", aborted: false, willRetry: false },
      { type: "auto_retry_start", errorMessage: "529 overloaded", attempt: 1, maxAttempts: 3 },
      { type: "auto_retry_end", success: true, attempt: 1 },
      { type: "compaction_start", reason: "overflow" },
      { type: "compaction_end", aborted: false, willRetry: true },
      { type: "message_start" },
      {
        type: "extension_error",
        extensionPath: "extension.ts",
        event: "tool_call",
        error: "Native extension failed",
      },
    ];
    const script = piMock.replace(
      "send({type:'agent_end'});",
      `send({type:'agent_end'});${notifications.map((event) => `send(${JSON.stringify(event)});`).join("")}`,
    );
    const test = await fixture("pi", script);
    await new PiAdapter(test.info).run(test.input, test.hooks);
    expect(test.events.filter((event) => event.type === "process-status")).toEqual([
      { type: "process-status", status: { phase: "compacting" } },
      { type: "process-status", status: { phase: "retrying", label: "Native summary error" } },
      { type: "process-status", status: { phase: "compacting" } },
      { type: "process-status", status: { phase: "compacting" } },
      { type: "process-status", status: null },
      { type: "process-status", status: { phase: "retrying", label: "529 overloaded" } },
      { type: "process-status", status: null },
      { type: "process-status", status: { phase: "compacting" } },
      { type: "process-status", status: null },
      { type: "process-status", status: { phase: "retrying" } },
      { type: "process-status", status: null },
    ]);
    expect(test.events).toContainEqual({
      type: "notice",
      topic: "extension",
      text: "Native extension failed",
    });
  }, 25_000);

  it.each([
    [{ aborted: false, willRetry: false }, "completed"],
    [{ aborted: false, errorMessage: "Native summary failed" }, "error"],
    [{ aborted: true, errorMessage: "Native summary cancelled" }, "interrupted"],
  ] as const)(
    "Pi preserves the native automatic compaction outcome %j",
    async (outcome, status) => {
      const notifications = [
        { type: "auto_compaction_start", reason: "threshold" },
        { type: "auto_compaction_end", ...outcome },
      ];
      const script = piMock.replace(
        "send({type:'agent_end'});",
        `send({type:'agent_end'});${notifications.map((event) => `send(${JSON.stringify(event)});`).join("")}`,
      );
      const test = await fixture("pi", script);
      await new PiAdapter(test.info).run(test.input, test.hooks);
      const notices = test.events.filter((event) => event.type === "notice");
      expect(notices.map((event) => [event.id, event.status])).toEqual([
        ["turn-test:compaction:1", "running"],
        ["turn-test:compaction:1", status],
      ]);
      if ("errorMessage" in outcome) expect(notices.at(-1)?.text).toContain(outcome.errorMessage);
    },
    25_000,
  );

  it.each([true, false])(
    "Pi waits for the manual compact RPC outcome after native completion (success=%s)",
    async (success) => {
      const script = piMock.replace(
        "function handle(m){",
        `function handle(m){
        if(m.type==='get_commands'){send({id:m.id,type:'response',success:true,data:{commands:[]}});return;}
        if(m.type==='compact'){
          send({type:'auto_compaction_start'});
          send({type:'auto_compaction_end',aborted:false,willRetry:false});
          send({id:m.id,type:'response',success:${success},${success ? "data:{summary:'Manual summary'}" : "error:'Native compact RPC failure'"}});
          return;
        }
      `,
      );
      const test = await fixture("pi", script);
      test.input.prompt = "/compact";
      const run = new PiAdapter(test.info).run(test.input, test.hooks);
      if (success) expect((await run).text).toBe("Manual summary");
      else await expect(run).rejects.toThrow("Native compact RPC failure");
      expect(
        test.events.flatMap((event) => (event.type === "notice" ? [[event.id, event.status]] : [])),
      ).toEqual([
        ["turn-test:compaction:manual", "running"],
        ["turn-test:compaction:manual", "running"],
        ["turn-test:compaction:manual", success ? "completed" : "error"],
      ]);
    },
    25_000,
  );

  it("Pi keeps an explicitly cancelled manual compact as interrupted", async () => {
    const script = piMock.replace(
      "function handle(m){",
      `function handle(m){
        if(m.type==='get_commands'){send({id:m.id,type:'response',success:true,data:{commands:[]}});return;}
        if(m.type==='compact'){send({type:'auto_compaction_start'});return;}
      `,
    );
    const test = await fixture("pi", script);
    test.input.prompt = "/compact";
    test.hooks.event = (event) => {
      test.events.push(event);
      // Cancel only after the native start, not while preparing the command.
      if (
        event.type === "notice" &&
        test.events.filter((item) => item.type === "notice").length === 2
      )
        test.controller.abort();
    };
    await expect(new PiAdapter(test.info).run(test.input, test.hooks)).rejects.toThrow();
    expect(test.events.flatMap((event) => (event.type === "notice" ? [event.status] : []))).toEqual(
      ["running", "running", "interrupted"],
    );
  }, 25_000);

  it.each([true, false])(
    "Pi persists native retry recovery/exhaustion without losing diagnostics (success=%s)",
    async (success) => {
      const notifications = [
        {
          type: "message_end",
          message: { role: "assistant", stopReason: "error", errorMessage: "Previous API failure" },
        },
        {
          type: "auto_retry_start",
          errorMessage: "Provider overloaded",
          attempt: 1,
          maxAttempts: 3,
        },
        { type: "auto_retry_start", errorMessage: "Connection reset", attempt: 2, maxAttempts: 3 },
        {
          type: "auto_retry_end",
          success,
          finalError: success ? undefined : "Retry budget exhausted",
        },
      ];
      const script = piMock.replace(
        "send({type:'agent_end'});",
        `send({type:'agent_end'});${notifications.map((event) => `send(${JSON.stringify(event)});`).join("")}`,
      );
      const test = await fixture("pi", script);
      const run = new PiAdapter(test.info).run(test.input, test.hooks);
      if (success) await run;
      else await expect(run).rejects.toThrow("Retry budget exhausted");
      const notices = test.events.filter((event) => event.type === "notice");
      expect(notices.map((event) => [event.id, event.status])).toEqual([
        ["turn-test:retry:1", "running"],
        ["turn-test:retry:1", "running"],
        ["turn-test:retry:1", success ? "completed" : "error"],
      ]);
      expect(notices.at(-1)?.text).toContain("Provider overloaded");
      expect(notices.at(-1)?.text).toContain("Connection reset");
    },
    25_000,
  );

  it("Pi leaves unfinished lifecycle notices running instead of treating settlement cleanup as success", async () => {
    const script = piMock.replace(
      "send({type:'agent_end'});",
      "send({type:'agent_end'});send({type:'auto_compaction_start'});send({type:'auto_retry_start',errorMessage:'Still retrying'});",
    );
    const test = await fixture("pi", script);
    await new PiAdapter(test.info).run(test.input, test.hooks);
    expect(test.events.flatMap((event) => (event.type === "notice" ? [event.status] : []))).toEqual(
      ["running", "running"],
    );
    expect(test.events.filter((event) => event.type === "process-status").at(-1)).toEqual({
      type: "process-status",
      status: null,
    });
  }, 25_000);

  it("Codex relays native approval, questions, stable delegation id and returns child result to parent", async () => {
    const test = await fixture("codex", codexMock);
    const adapter = new CodexAdapter(test.info);
    const result = await adapter.run(test.input, test.hooks);
    expect(result.nativeSessionId).toBe("native-thread");
    expect(result.text).toContain("child-result");
    expect(test.events).toContainEqual({
      type: "usage",
      usage: {
        inputTokens: 1400,
        outputTokens: 100,
        contextTokens: 1500,
        cachedInputTokens: 500,
        reasoningTokens: 30,
        contextWindow: 200000,
        estimated: false,
      },
    });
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

  it("Codex reports read-only mode so the host constrains delegated children", async () => {
    const test = await fixture("codex", codexMock);
    test.input.permissionMode = "read-only";
    test.input.allowDelegation = false;
    test.input.registerDelegation = true;
    const result = await new CodexAdapter(test.info).run(test.input, test.hooks);
    expect(test.hooks.delegate).not.toHaveBeenCalled();
    expect(result.text).toContain("没有派遣权限");
    const requests = (await readFile(path.join(test.input.cwd, "requests.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(
      requests.find((request) => request.method === "thread/start").params.dynamicTools[0].name,
    ).toBe("oint_delegate");
  }, 20_000);

  it("Codex preserves native subagents, streaming patches and image item identities", async () => {
    const collab = {
      type: "collabAgentToolCall",
      id: "spawn-1",
      tool: "spawnAgent",
      senderThreadId: "native-thread",
      receiverThreadIds: ["agent-child-1"],
      prompt: "Review the patch and report defects",
      model: "test-model",
      reasoningEffort: "high",
      status: "inProgress",
      agentsStates: { "agent-child-1": { status: "running", message: null } },
    };
    const completedCollab = {
      ...collab,
      status: "completed",
      agentsStates: { "agent-child-1": { status: "completed", message: "Found one defect" } },
    };
    const interruptedCollab = {
      ...collab,
      id: "wait-1",
      tool: "wait",
      prompt: null,
      status: "interrupted",
      agentsStates: { "agent-child-1": { status: "interrupted", message: null } },
    };
    const patch = {
      type: "fileChange",
      id: "patch-1",
      changes: [],
      status: "inProgress",
    };
    const changes = [
      {
        path: "src/a.ts",
        kind: { type: "update", move_path: null },
        diff: "@@ -1 +1 @@\n-old\n+new",
      },
    ];
    const view = { type: "imageView", id: "image-view-1", path: "D:/project/preview.png" };
    const generation = {
      type: "imageGeneration",
      id: "image-generate-1",
      status: "completed",
      fileId: "image-file-1",
      savedPath: "D:/project/generated.png",
      revisedPrompt: "A neutral product mockup",
      imageMetadata: { mimeType: "image/png" },
      inputImages: [{ path: "D:/project/input.png" }],
      transparentBackground: false,
      result: "data:image/png;base64,iVBORw0KGgo=",
    };
    const itemNotification = (item: unknown, completed = false) => ({
      method: completed ? "item/completed" : "item/started",
      params: { threadId: "native-thread", turnId: "native-turn", item },
    });
    const injected = [
      itemNotification(collab),
      itemNotification(completedCollab, true),
      itemNotification(interruptedCollab, true),
      itemNotification(patch),
      {
        method: "item/fileChange/patchUpdated",
        params: {
          threadId: "native-thread",
          turnId: "native-turn",
          itemId: patch.id,
          changes,
        },
      },
      itemNotification({ ...patch, changes, status: "completed" }, true),
      itemNotification(view, true),
      itemNotification(generation, true),
    ];
    const script = codexMock.replace(
      "send({id:'approval',method:",
      `${injected.map((event) => `send(${JSON.stringify(event)});`).join("")}send({id:'approval',method:`,
    );
    const test = await fixture("codex", script);
    await new CodexAdapter(test.info).run(test.input, test.hooks);
    const tools = test.events.filter((event) => event.type === "tool");
    expect(tools.filter((event) => event.id === collab.id)).toEqual([
      {
        type: "tool",
        id: collab.id,
        name: "spawnAgent",
        input: JSON.stringify(collab),
        output: JSON.stringify(collab),
        status: "running",
      },
      {
        type: "tool",
        id: collab.id,
        name: "spawnAgent",
        input: JSON.stringify(completedCollab),
        output: JSON.stringify(completedCollab),
        status: "completed",
      },
    ]);
    expect(tools).toContainEqual({
      type: "tool",
      id: interruptedCollab.id,
      name: "wait",
      input: JSON.stringify(interruptedCollab),
      output: JSON.stringify(interruptedCollab),
      status: "error",
    });
    expect(tools.filter((event) => event.id === patch.id).map((event) => event.input)).toEqual([
      "[]",
      JSON.stringify(changes),
      JSON.stringify(changes),
    ]);
    expect(tools).toContainEqual({
      type: "tool",
      id: view.id,
      name: "imageView",
      input: JSON.stringify({ path: view.path }),
      output: undefined,
      status: "completed",
    });
    expect(tools).toContainEqual({
      type: "tool",
      id: generation.id,
      name: "imageGeneration",
      input: JSON.stringify({
        path: generation.savedPath,
        revisedPrompt: generation.revisedPrompt,
        inputImages: generation.inputImages,
      }),
      output: JSON.stringify(generation),
      status: "completed",
    });
  }, 25_000);

  it("Codex preserves actual plan snapshots with one stable turn-scoped tool identity", async () => {
    const plans = [
      {
        explanation: null,
        plan: [
          { step: "Inspect the parser", status: "inProgress" },
          { step: "Verify the correction", status: "pending" },
        ],
      },
      {
        explanation: "The native parser check finished; verification is still in progress.",
        plan: [
          { step: "Inspect the parser", status: "completed" },
          { step: "Verify the correction", status: "inProgress" },
        ],
      },
    ];
    const notifications = plans.map((plan) => ({
      method: "turn/plan/updated",
      params: { threadId: "native-thread", turnId: "native-turn", ...plan },
    }));
    notifications.push({
      method: "turn/plan/updated",
      params: { threadId: "unrelated-thread", turnId: "unrelated-turn", ...plans[0]! },
    });
    const script = codexMock.replace(
      "send({id:'approval',method:",
      `${notifications.map((event) => `send(${JSON.stringify(event)});`).join("")}send({id:'approval',method:`,
    );
    const test = await fixture("codex", script);
    await new CodexAdapter(test.info).run(test.input, test.hooks);
    expect(
      test.events.filter((event) => event.type === "tool" && event.name === "update_plan"),
    ).toEqual(
      plans.map((plan) => ({
        type: "tool",
        id: `plan:${test.input.turnId}`,
        name: "update_plan",
        input: JSON.stringify(plan),
        output: JSON.stringify(plan),
        status: "completed",
      })),
    );
    // Completion of the native turn never fabricates a final "all completed" plan.
    const last = test.events
      .filter((event) => event.type === "tool" && event.name === "update_plan")
      .at(-1)!;
    expect(last.type === "tool" && JSON.parse(last.output!).plan[1].status).toBe("inProgress");

    const noPlan = await fixture("codex", codexMock);
    await new CodexAdapter(noPlan.info).run(noPlan.input, noPlan.hooks);
    expect(
      noPlan.events.some((event) => event.type === "tool" && event.name === "update_plan"),
    ).toBe(false);
  }, 25_000);

  it("Codex keeps complete native web search queries, actions and opaque results", async () => {
    const items = [
      {
        type: "webSearch",
        id: "web-search-1",
        query: "Codex app-server protocol",
        action: { type: "search", query: "Codex app-server protocol", queries: ["Codex schema"] },
        results: [
          {
            type: "searchResult",
            title: "Protocol",
            url: "https://developers.openai.com/codex/app-server",
            extra: { citation: "native-1" },
          },
        ],
      },
      {
        type: "webSearch",
        id: "web-open-1",
        query: "",
        action: { type: "openPage", url: "https://developers.openai.com/codex/app-server" },
        results: null,
      },
      {
        type: "webSearch",
        id: "web-find-1",
        query: "",
        action: {
          type: "findInPage",
          pattern: "turn/plan/updated",
          url: "https://developers.openai.com/codex/app-server",
        },
        results: [{ type: "nativeMatch", line: 42, text: "Plan update" }],
      },
    ];
    const notifications = items.flatMap((item) =>
      ["item/started", "item/completed"].map((method) => ({
        method,
        params: { threadId: "native-thread", turnId: "native-turn", item },
      })),
    );
    const script = codexMock.replace(
      "send({id:'approval',method:",
      `${notifications.map((event) => `send(${JSON.stringify(event)});`).join("")}send({id:'approval',method:`,
    );
    const test = await fixture("codex", script);
    await new CodexAdapter(test.info).run(test.input, test.hooks);
    expect(
      test.events.filter((event) => event.type === "tool" && event.name === "webSearch"),
    ).toEqual(
      items.flatMap((item) =>
        ["running", "completed"].map((status) => ({
          type: "tool",
          id: item.id,
          name: "webSearch",
          input: JSON.stringify(item),
          output: JSON.stringify(item),
          status,
        })),
      ),
    );
  }, 25_000);

  it("Codex preserves failed MCP details and exact native command output, cwd and exit status", async () => {
    const mcp = {
      type: "mcpToolCall",
      id: "mcp-failed",
      server: "native-server",
      tool: "inspect",
      arguments: { path: "src/parser.ts" },
      status: "failed",
      result: null,
      error: { message: "Native MCP connection closed before returning results" },
    };
    const command = {
      type: "commandExecution",
      id: "command-1",
      command: "npm test",
      cwd: "D:/native/project",
      commandActions: [],
      status: "inProgress",
      aggregatedOutput: null,
      exitCode: null,
      durationMs: null,
    };
    const completed = {
      ...command,
      status: "completed",
      aggregatedOutput: "  stdout and stderr remain in native order\nAssertion failed\n",
      exitCode: 7,
      durationMs: 150,
    };
    const empty = { ...completed, id: "command-empty", aggregatedOutput: "", exitCode: 0 };
    const streamed = { ...command, id: "command-streamed", status: "completed", exitCode: 0 };
    const notifications = [
      { method: "item/completed", params: { item: mcp } },
      { method: "item/started", params: { item: command } },
      {
        method: "item/commandExecution/outputDelta",
        params: { itemId: command.id, delta: "old streamed text" },
      },
      { method: "item/completed", params: { item: completed } },
      { method: "item/completed", params: { item: empty } },
      {
        method: "item/commandExecution/outputDelta",
        params: { itemId: streamed.id, delta: "Exact streamed output\n" },
      },
      { method: "item/completed", params: { item: streamed } },
    ].map((event) => ({
      ...event,
      params: { threadId: "native-thread", turnId: "native-turn", ...event.params },
    }));
    const script = codexMock.replace(
      "send({id:'approval',method:",
      `${notifications.map((event) => `send(${JSON.stringify(event)});`).join("")}send({id:'approval',method:`,
    );
    const test = await fixture("codex", script);
    await new CodexAdapter(test.info).run(test.input, test.hooks);
    const tools = test.events.filter((event) => event.type === "tool");
    expect(tools).toContainEqual({
      type: "tool",
      id: mcp.id,
      name: "native-server / inspect",
      input: JSON.stringify(mcp.arguments),
      output: JSON.stringify({ result: null, error: mcp.error }),
      status: "error",
    });
    expect(tools.filter((event) => event.id === command.id)).toEqual([
      {
        type: "tool",
        id: command.id,
        name: "shell",
        input: JSON.stringify({ command: command.command, cwd: command.cwd }),
        output: undefined,
        status: "running",
      },
      {
        type: "tool",
        id: command.id,
        name: "shell",
        output: "old streamed text",
        status: "running",
      },
      {
        type: "tool",
        id: command.id,
        name: "shell",
        input: JSON.stringify({ command: command.command, cwd: command.cwd }),
        output: JSON.stringify({
          aggregatedOutput: completed.aggregatedOutput,
          exitCode: 7,
          durationMs: 150,
        }),
        status: "completed",
      },
    ]);
    expect(tools).toContainEqual(
      expect.objectContaining({
        id: empty.id,
        output: JSON.stringify({ aggregatedOutput: "", exitCode: 0, durationMs: 150 }),
      }),
    );
    expect(tools).toContainEqual(
      expect.objectContaining({
        id: streamed.id,
        output: JSON.stringify({ aggregatedOutput: "Exact streamed output\n", exitCode: 0 }),
      }),
    );
  }, 25_000);

  it("Codex fills missing reasoning snapshots by native item and block without duplicating streamed channels", async () => {
    const params = { threadId: "native-thread", turnId: "native-turn" };
    const snapshot = (id: string, summary: string[], content: string[]) => ({
      method: "item/completed",
      params: { ...params, item: { type: "reasoning", id, summary, content } },
    });
    const notifications = [
      {
        method: "item/reasoning/summaryTextDelta",
        params: { ...params, itemId: "reasoning-a", summaryIndex: 0, delta: "Streamed " },
      },
      {
        method: "item/reasoning/textDelta",
        params: {
          ...params,
          itemId: "reasoning-a",
          contentIndex: 0,
          delta: "Alternate raw reasoning",
        },
      },
      {
        method: "item/reasoning/summaryTextDelta",
        params: { ...params, itemId: "reasoning-a", summaryIndex: 0, delta: "summary" },
      },
      snapshot(
        "reasoning-a",
        ["Streamed summary", "Native second block"],
        ["Alternate raw reasoning"],
      ),
      snapshot(
        "reasoning-a",
        ["Streamed summary", "Native second block"],
        ["Alternate raw reasoning"],
      ),
      {
        method: "item/reasoning/summaryTextDelta",
        params: { ...params, itemId: "reasoning-a", summaryIndex: 0, delta: "late duplicate" },
      },
      snapshot("reasoning-b", ["Snapshot-only summary"], ["Same work as full raw reasoning"]),
      snapshot("reasoning-c", [], ["Raw fallback"]),
      {
        method: "item/reasoning/textDelta",
        params: { ...params, itemId: "reasoning-d", contentIndex: 0, delta: "Partial" },
      },
      snapshot("reasoning-d", ["Alternate summary"], ["Partial completed suffix"]),
    ];
    const script = codexMock.replace(
      "send({id:'approval',method:",
      `${notifications.map((event) => `send(${JSON.stringify(event)});`).join("")}send({id:'approval',method:`,
    );
    const test = await fixture("codex", script);
    await new CodexAdapter(test.info).run(test.input, test.hooks);
    expect(test.events.filter((event) => event.type === "reasoning")).toEqual([
      { type: "reasoning", text: "Streamed " },
      { type: "reasoning", text: "summary" },
      { type: "reasoning", text: "Native second block" },
      { type: "reasoning", text: "Snapshot-only summary" },
      { type: "reasoning", text: "Raw fallback" },
      { type: "reasoning", text: "Partial" },
      { type: "reasoning", text: " completed suffix" },
    ]);
  }, 25_000);

  it.each([
    [":ask-for-approval", ":workspace", "on-request", "user", false],
    [":approve-for-me", ":workspace", "on-request", "auto_review", false],
    [":full-access", ":danger-full-access", "never", "user", false],
    [":ask-for-approval", ":workspace", "on-request", "user", true],
    [":approve-for-me", ":workspace", "on-request", "auto_review", true],
    [":full-access", ":danger-full-access", "never", "user", true],
  ])(
    "Codex applies preset %s as the real %s/%s/%s tuple (resume=%s)",
    async (selection, permissions, approvalPolicy, approvalsReviewer, resume) => {
      const script = codexMock.replace(
        "approvalPolicy:'on-request',approvalsReviewer:'user',sandbox:{type:'workspaceWrite'},activePermissionProfile:{id:':workspace'}",
        "approvalPolicy:m.params.approvalPolicy||'untrusted',approvalsReviewer:m.params.approvalsReviewer||'user',sandbox:{type:m.params.permissions===':danger-full-access'?'dangerFullAccess':'workspaceWrite'},activePermissionProfile:{id:m.params.permissions||':read-only'}",
      );
      const test = await fixture("codex", script);
      test.input.permissionMode = String(selection);
      if (resume) test.input.nativeSessionId = "previous-thread";
      await new CodexAdapter(test.info).run(test.input, test.hooks);
      const requests = (await readFile(path.join(test.input.cwd, "requests.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const permissionRequests = requests.filter((request) =>
        ["thread/start", "thread/resume"].includes(request.method),
      );
      expect(permissionRequests).toHaveLength(resume ? 2 : 1);
      for (const request of permissionRequests) {
        expect(request.params).toMatchObject({ permissions, approvalPolicy, approvalsReviewer });
        expect(request.params.sandbox).toBeUndefined();
        expect(request.params.permissions).not.toBe(selection);
      }
      if (resume) expect(permissionRequests[0]?.params.ephemeral).toBe(true);
      // Native mandatory-human prompts still go through the user's approval UI.
      expect(test.hooks.approve).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "permission", title: "Codex 请求执行命令" }),
      );
    },
    25_000,
  );

  it.each([
    "",
    "project-policy",
    ":workspace",
    ":danger-full-access",
    ":read-only",
    "workspace-write",
    "danger-full-access",
    "read-only",
  ])(
    "Codex sends native permission selection %j and respects resolved read-only defaults",
    async (selection) => {
      const script = codexMock.replace(
        "sandbox:{type:'workspaceWrite'},activePermissionProfile:{id:':workspace'}",
        "sandbox:{type:'readOnly'},activePermissionProfile:{id:'project-policy',extends:':read-only'}",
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
      expect(params.approvalPolicy).toBeUndefined();
      expect(params.approvalsReviewer).toBeUndefined();
      const builtin = ["read-only", "workspace-write", "danger-full-access"].includes(selection);
      expect(params.sandbox).toBe(builtin ? selection : undefined);
      expect(params.permissions).toBe(builtin ? undefined : selection || undefined);
      expect(test.hooks.delegate).toHaveBeenCalled();
      expect(test.events).toContainEqual({
        type: "effective-permission",
        permissionMode: ":read-only",
      });
      expect(result.text).toContain("child-result");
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
    expect(result.text.match(/parent saw/g)).toHaveLength(1);
    expect(test.events.filter((event) => event.type === "reasoning")).toEqual([
      { type: "reasoning", text: "streamed thought" },
      { type: "reasoning", text: "unstreamed thought" },
    ]);
    expect(test.events).toContainEqual({
      type: "usage",
      usage: {
        inputTokens: 1700,
        cachedInputTokens: 500,
        outputTokens: 100,
        contextTokens: 1800,
        estimated: false,
      },
    });
    expect(test.events).toContainEqual({
      type: "usage",
      usage: { contextTokens: 1800, contextWindow: 100000, estimated: true },
    });
    expect(test.hooks.delegate).toHaveBeenCalledWith(
      expect.objectContaining({ backend: "codex", requestId: "pi-call" }),
    );
    expect(test.events.some((event) => event.type === "tool" && event.status === "completed")).toBe(
      true,
    );
  }, 25_000);

  it("Pi preserves real image results and edit diffs in streaming and failed tool output", async () => {
    const image = {
      type: "image",
      mimeType: "image/png",
      data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlWQAAAAASUVORK5CYII=",
    };
    const result = {
      content: [{ type: "text", text: "edit produced this preview" }, image],
      details: { diff: "-1 old\n+1 new", unrelated: "do not copy" },
    };
    const injected = [
      { type: "tool_execution_start", toolCallId: "edit", toolName: "edit", args: {} },
      {
        type: "tool_execution_update",
        toolCallId: "edit",
        toolName: "edit",
        partialResult: result,
      },
      { type: "tool_execution_end", toolCallId: "edit", toolName: "edit", result, isError: true },
    ];
    const script = piMock.replace(
      "send({type:'agent_end'});",
      `send({type:'agent_end'});${injected.map((event) => `send(${JSON.stringify(event)});`).join("")}`,
    );
    const test = await fixture("pi", script);
    await new PiAdapter(test.info).run(test.input, test.hooks);
    const outputs = test.events.filter(
      (event) => event.type === "tool" && event.id === "edit" && event.output !== undefined,
    );
    expect(outputs).toHaveLength(2);
    expect(outputs.map((event) => event.type === "tool" && event.status)).toEqual([
      "running",
      "error",
    ]);
    for (const event of outputs) {
      expect(event.type === "tool" && JSON.parse(event.output!)).toEqual({
        content: result.content,
        details: { diff: result.details.diff },
      });
    }
    expect(test.events).toContainEqual(
      expect.objectContaining({
        type: "tool",
        id: "pi-call",
        status: "completed",
        output: expect.stringContaining('"text":"child-result"'),
      }),
    );
  }, 25_000);

  it.each(["", "high"])(
    "resolves Codex defaults on resume and sends explicit effort %j",
    async (effort) => {
      const test = await fixture("codex", codexMock);
      Object.assign(test.input, {
        nativeSessionId: "previous",
        model: "",
        permissionMode: "",
        reasoningEffort: effort,
      });
      await new CodexAdapter(test.info).run(test.input, test.hooks);
      expect(
        test.events
          .filter((event) => event.type === "native-session")
          .every((event) => event.id === "native-thread"),
      ).toBe(true);
      expect(
        test.events.some((event) => event.type === "usage" && event.usage.contextTokens === 999999),
      ).toBe(false);
      const requests = (await readFile(path.join(test.input.cwd, "requests.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(requests.find((item) => item.method === "thread/start").params.ephemeral).toBe(true);
      expect(requests.find((item) => item.method === "thread/resume").params).toMatchObject({
        model: "cli-model",
        permissions: ":workspace",
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
        config: { model_reasoning_effort: effort || "medium" },
      });
      expect(requests.find((item) => item.method === "turn/start").params.effort).toBe(
        effort || undefined,
      );
    },
    25_000,
  );

  it.each(["", "high"])(
    "resolves Pi per-model defaults on resume and sends effort %j",
    async (effort) => {
      const test = await fixture("pi", piMock);
      Object.assign(test.input, {
        nativeSessionFile: "old.jsonl",
        model: "",
        reasoningEffort: effort,
      });
      await new PiAdapter(test.info).run(test.input, test.hooks);
      const args = (await readFile(path.join(test.input.cwd, "args.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(args[0]).toContain("--no-session");
      expect(args[1][args[1].indexOf("--model") + 1]).toBe("test/model");
      expect(args[1][args[1].indexOf("--thinking") + 1]).toBe(effort || "medium");
    },
    25_000,
  );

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
    expect(delegationInput({ action: "list" }, "id")).toMatchObject({
      action: "list",
      requestId: "id",
    });
    expect(() => delegationInput({ backend: "pi", task: "x", files: [42] }, "id")).toThrow();
  });

  it("returns interrupted task receipts while the host owns shutdown policy", async () => {
    const test = await fixture("codex", codexMock);
    test.hooks.delegate = vi.fn(async () => ({
      taskId: "task-test",
      childSessionId: "child",
      status: "interrupted" as const,
      text: "child process may still be alive",
    }));
    const adapter = new CodexAdapter(test.info);
    expect((await adapter.run(test.input, test.hooks)).text).toContain("interrupted");
    await adapter.dispose();
  }, 25_000);
});
