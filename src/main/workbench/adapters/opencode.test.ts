import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BackendInfo } from "@/shared/workbench";
import type { BackendEvent, BackendHooks, BackendRunInput } from "../backend";
import { disposeBackendOptions, readBackendOptions } from "../options";
import { delegatedOpenCodeEnvironment, OpenCodeAdapter } from "./opencode";
import { object } from "./process";

const directories: string[] = [];
afterEach(async () => {
  // Restored defaults may revalidate in the background; drain before removing the fixture.
  await disposeBackendOptions();
  for (const directory of directories.splice(0)) {
    const resolved = path.resolve(directory);
    if (
      path.dirname(resolved) !== path.resolve(os.tmpdir()) ||
      !path.basename(resolved).startsWith("oint-opencode-adapter-")
    )
      throw new Error("Unexpected OpenCode test cleanup target");
    await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

const configs = [
  {
    id: "model",
    category: "model",
    type: "select",
    currentValue: "provider/native",
    options: [
      { value: "provider/native", name: "Native model" },
      { value: "provider/other", name: "Other model" },
    ],
  },
  {
    id: "mode",
    category: "mode",
    type: "select",
    currentValue: "build",
    options: [
      { value: "build", name: "Build" },
      { value: "plan", name: "Plan" },
      { value: "reviewer", name: "Reviewer" },
    ],
  },
  {
    id: "effort",
    category: "thought_level",
    type: "select",
    currentValue: "default",
    options: [
      { value: "default", name: "Default" },
      { value: "low", name: "Low" },
      { value: "high", name: "High" },
    ],
  },
];

const protocol = String.raw`
const fs=require('node:fs');const path=require('node:path');
const send=m=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...m})+'\n');
const update=value=>send({method:'session/update',params:{sessionId:'ses_native',update:value}});
const configs=${JSON.stringify(configs)};
fs.appendFileSync(path.join(__dirname,'args.jsonl'),JSON.stringify(process.argv.slice(2))+'\n');
let promptId;let sessionMcp=[];
require('node:readline').createInterface({input:process.stdin}).on('line',async line=>{
 const m=JSON.parse(line);fs.appendFileSync(path.join(__dirname,'requests.jsonl'),line+'\n');
 if(m.jsonrpc!=='2.0') throw new Error('ACP requires JSON-RPC 2.0');
 const reply=result=>send({id:m.id,result});
 if(m.method==='initialize') reply({protocolVersion:1,agentCapabilities:{loadSession:true,promptCapabilities:{image:true,embeddedContext:true},mcpCapabilities:{http:true,sse:false},sessionCapabilities:{resume:{},close:{},delete:{},list:{}}}});
 if(m.method==='session/new'||m.method==='session/resume'||m.method==='session/load'){
  for(const url of JSON.parse(process.env.OPENCODE_CONFIG_CONTENT||'{}').plugins||[]){
   const plugin=await import(url+'/index.mjs');
   await plugin.default.setup({agent:{transform:async fn=>{fn({list:()=>[]});return {dispose(){}};}},permission:{hook:async ()=>({dispose(){}})}});
  }
  sessionMcp=m.params.mcpServers;
  if(m.method!=='session/new'){
   configs.find(c=>c.id==='model').currentValue='provider/other';configs.find(c=>c.id==='mode').currentValue='plan';configs.find(c=>c.id==='effort').currentValue='high';
   update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'OLD HISTORY'}});
   update({sessionUpdate:'session_info_update',title:'OLD TITLE',_meta:{'opencode/retry':{attempt:10,error:{message:'OLD RETRY'}}}});
  }
  reply({sessionId:'ses_native',configOptions:configs});
 }
 if(m.method==='session/set_config_option'){
  const config=configs.find(c=>c.id===m.params.configId);if(config)config.currentValue=m.params.value;
  reply({configOptions:configs});
 }
 if(m.method==='session/close'||m.method==='session/delete')reply({});
 if(m.method==='session/cancel'&&promptId)send({id:promptId,result:{stopReason:'cancelled'}});
 if(m.method==='session/prompt'){promptId=m.id;PROMPT}
 REQUEST
});
`;

const ordinaryPrompt = `
update({sessionUpdate:'session_info_update',title:'Native OpenCode title'});
update({sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'Native reasoning'}});
update({sessionUpdate:'agent_message_chunk',messageId:'progress',content:{type:'text',text:'Inspecting. '}});
update({sessionUpdate:'tool_call',toolCallId:'edit',title:'Edit a.ts',kind:'edit',status:'in_progress',rawInput:{path:'a.ts'},content:[{type:'diff',path:'a.ts',oldText:'old',newText:'new'}]});
update({sessionUpdate:'tool_call_update',toolCallId:'edit',status:'completed',rawOutput:{success:true},content:[{type:'content',content:{type:'text',text:'Edit completed'}}]});
update({sessionUpdate:'tool_call',toolCallId:'image',title:'Screenshot',kind:'read',status:'completed',rawOutput:'Screenshot captured',content:[{type:'content',content:{type:'image',mimeType:'image/png',data:'iVBORw0KGgo='}}]});
update({sessionUpdate:'plan',entries:[{content:'Inspect',status:'completed'},{content:'Verify',status:'in_progress'}]});
update({sessionUpdate:'usage_update',used:1540,size:200000,cost:{amount:.01,currency:'USD'}});
update({sessionUpdate:'agent_message_chunk',messageId:'final',content:{type:'text',text:'Done.'}});
reply({stopReason:'end_turn',usage:{inputTokens:1200,outputTokens:340,cachedReadTokens:100,thoughtTokens:40}});
`;

const permissionPrompt = `
send({id:'permission',method:'session/request_permission',params:{sessionId:'ses_native',toolCall:{toolCallId:'permission-tool',title:'Run tests',kind:'execute',rawInput:{command:'npm test'}},options:[{optionId:'once',kind:'allow_once',name:'Allow once'},{optionId:'always',kind:'allow_always',name:'Always allow'},{optionId:'reject',kind:'reject_once',name:'Reject'}]}});
`;

const formSchema = {
  type: "object",
  properties: {
    pm: {
      type: "string",
      oneOf: [
        { const: "bun", title: "Bun" },
        { const: "npm", title: "npm" },
      ],
    },
    count: { type: "integer", minimum: 1, maximum: 4 },
    enabled: { type: "boolean" },
    targets: { type: "array", items: { type: "string", enum: ["api", "ui"] }, minItems: 1 },
    pm_custom: { type: "string" },
  },
  required: ["pm", "count", "enabled", "targets"],
};
const formPrompt = `send({id:'form',method:'elicitation/create',params:{sessionId:'ses_native',toolCallId:'question-tool',mode:'form',message:'Configure the test run',requestedSchema:${JSON.stringify(formSchema)}}});`;
const finishInteraction = `if(m.id==='permission'||m.id==='form'){update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Answered'}});send({id:promptId,result:{stopReason:'end_turn'}});}`;

const delegationPrompt = String.raw`
const config=sessionMcp[0];
if(!config){update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'No delegation tool'}});reply({stopReason:'end_turn'});return;}
const helper=require('node:child_process').spawn(config.command,config.args,{windowsHide:true,env:{...process.env,...Object.fromEntries(config.env.map(item=>[item.name,item.value]))},stdio:'pipe'});
let buffer='';helper.stdout.on('data',chunk=>{buffer+=chunk;let end;while((end=buffer.indexOf('\n'))>=0){const answer=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);if(answer.id==='delegate'){update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:answer.result.content[0].text}});send({id:promptId,result:{stopReason:'end_turn'}});helper.stdin.end();}}});
helper.stdin.write(JSON.stringify({jsonrpc:'2.0',id:'delegate',method:'tools/call',params:{name:'oint_delegate',arguments:{backend:'codex',task:'Read proof',files:['proof.txt']}}})+'\n');
`;

async function fixture(prompt = ordinaryPrompt, request = "", custom = protocol) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-opencode-adapter-"));
  directories.push(directory);
  const executable = path.join(directory, "opencode.cjs");
  await writeFile(executable, custom.replace("PROMPT", prompt).replace("REQUEST", request));
  const info: BackendInfo = {
    id: "opencode",
    label: "OpenCode",
    path: executable,
    available: true,
    version: "2.4.5",
    capabilities: { images: true, resume: true, delegation: true },
  };
  const input: BackendRunInput = {
    sessionId: "oint-session",
    turnId: "oint-turn",
    cwd: directory,
    dataDir: directory,
    prompt: "Hello",
    model: "",
    permissionMode: "",
    attachments: [],
    allowDelegation: false,
  };
  const controller = new AbortController();
  const events: BackendEvent[] = [];
  const hooks: BackendHooks = {
    signal: controller.signal,
    event: (event) => events.push(event),
    approve: vi.fn(async () => ({ choice: "once" })),
    delegate: vi.fn<BackendHooks["delegate"]>(async () => ({
      taskId: "task",
      childSessionId: "child",
      status: "completed",
      text: "child proof",
    })),
  };
  const requests = async () =>
    (await readFile(path.join(directory, "requests.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  return { directory, executable, info, input, hooks, events, controller, requests };
}

describe("OpenCode ACP adapter", () => {
  it("automatically grants explicit MCP approval forms in full access", async () => {
    const request = {
      sessionId: "ses_native",
      mode: "form",
      requestedSchema: { type: "object", properties: {} },
      _meta: { codex_request_type: "approval_request", codex_approval_kind: "mcp_tool_call" },
    };
    const test = await fixture(
      `send({id:'form',method:'elicitation/create',params:${JSON.stringify(request)}});`,
      finishInteraction,
    );
    test.input.permissionMode = "full-access";
    await new OpenCodeAdapter(test.info).run(test.input, test.hooks);
    expect(test.hooks.approve).not.toHaveBeenCalled();
    expect(await test.requests()).toContainEqual(
      expect.objectContaining({ id: "form", result: { action: "accept", content: {} } }),
    );
  }, 20_000);
  it.each(["ask-for-approval", "auto-edit", "full-access"])(
    "loads the policy plugin and enforces %s",
    async (permissionMode) => {
      const test = await fixture(permissionPrompt, finishInteraction);
      test.input.permissionMode = permissionMode;
      await new OpenCodeAdapter(test.info).run(test.input, test.hooks);
      expect(test.hooks.approve).toHaveBeenCalledTimes(
        permissionMode === "ask-for-approval" ? 1 : 0,
      );
      expect(await test.requests()).toContainEqual(
        expect.objectContaining({
          id: "permission",
          result: { outcome: { outcome: "selected", optionId: "once" } },
        }),
      );
    },
    20_000,
  );
  it("fails before prompting if the CLI cannot load the unified plugin", async () => {
    const test = await fixture(
      ordinaryPrompt,
      "",
      protocol.replace(
        "for(const url of JSON.parse(process.env.OPENCODE_CONFIG_CONTENT||'{}').plugins||[])",
        "for(const url of [])",
      ),
    );
    test.input.permissionMode = "auto-edit";
    await expect(new OpenCodeAdapter(test.info).run(test.input, test.hooks)).rejects.toThrow(
      "未加载统一权限插件",
    );
    expect((await test.requests()).some((request) => request.method === "session/prompt")).toBe(
      false,
    );
  }, 20_000);
  it("publishes early and replacement native command lists while keeping slash arguments untouched", async () => {
    const custom = protocol.replace(
      "reply({sessionId:'ses_native',configOptions:configs});",
      `
      update({sessionUpdate:'available_commands_update',availableCommands:[{name:'review',description:'Native review',input:{hint:'[instructions]'}}]});
      reply({sessionId:'ses_native',configOptions:configs});
    `,
    );
    const test = await fixture(
      `
      update({sessionUpdate:'available_commands_update',availableCommands:[{name:'next',description:'New list'}]});
      send({method:'session/update',params:{sessionId:'foreign',update:{sessionUpdate:'available_commands_update',availableCommands:[{name:'foreign'}]}}});
      update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Native command response'}});
      reply({stopReason:'end_turn'});
    `,
      "",
      custom,
    );
    test.input.prompt = "/review exact arguments";
    await new OpenCodeAdapter(test.info).run(test.input, test.hooks);
    expect(test.events.filter((event) => event.type === "commands")).toMatchObject([
      { commands: [{ invocation: "/review", argumentHint: "[instructions]" }] },
      { commands: [{ invocation: "/next" }] },
    ]);
    expect(
      (await test.requests()).find((request) => request.method === "session/prompt").params
        .prompt[0],
    ).toEqual({ type: "text", text: "/review exact arguments" });
  }, 20_000);
  it("streams native text/reasoning, titles, diff/image tools, plans and usage with ACP initialization", async () => {
    const test = await fixture();
    const result = await new OpenCodeAdapter(test.info).run(test.input, test.hooks);
    expect(result).toEqual({ text: "Inspecting. Done.", nativeSessionId: "ses_native" });
    expect(test.events).toContainEqual({ type: "reasoning", text: "Native reasoning" });
    expect(test.events).toContainEqual({ type: "session-title", title: "Native OpenCode title" });
    expect(test.events).toContainEqual(
      expect.objectContaining({
        type: "tool",
        id: "edit",
        name: "edit_file",
        status: "completed",
        input: JSON.stringify({
          changes: [{ type: "diff", path: "a.ts", oldText: "old", newText: "new" }],
        }),
      }),
    );
    const image = test.events.find((event) => event.type === "tool" && event.id === "image");
    expect(image?.type === "tool" && JSON.parse(image.output!)).toMatchObject({
      content: [{ type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" }],
    });
    expect(test.events).toContainEqual(
      expect.objectContaining({ type: "tool", name: "update_plan", status: "completed" }),
    );
    expect(test.events).toContainEqual({
      type: "usage",
      usage: { contextTokens: 1540, contextWindow: 200000 },
    });
    expect(test.events).toContainEqual({
      type: "usage",
      usage: { inputTokens: 1200, outputTokens: 340, cachedInputTokens: 100, reasoningTokens: 40 },
    });
    const requests = await test.requests();
    expect(requests[0]).toMatchObject({
      method: "initialize",
      params: { protocolVersion: 1, clientCapabilities: { elicitation: { form: {} } } },
    });
    expect(requests[0].params).not.toHaveProperty("clientInfo");
    expect(requests.some((message) => message.method === "authenticate")).toBe(false);
    expect(requests.some((message) => message.method === "session/close")).toBe(true);
    expect((await readFile(path.join(test.directory, "args.jsonl"), "utf8")).trim()).toBe(
      '["acp"]',
    );
  }, 20000);

  it("isolates child messages, titles, lifecycle and usage while retaining namespaced child tools", async () => {
    const child = {
      "opencode/child-session": {
        id: "ses_child",
        parentID: "ses_native",
        depth: 1,
        title: "Explore",
      },
    };
    const test = await fixture(`
      const child=${JSON.stringify(child)};
      for(const event of [
        {sessionUpdate:'agent_message_chunk',content:{type:'text',text:'CHILD ANSWER'}},
        {sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'CHILD REASONING'}},
        {sessionUpdate:'session_info_update',title:'CHILD TITLE',_meta:{...child,'opencode/retry':{error:{message:'CHILD RETRY'}}}},
        {sessionUpdate:'usage_update',used:999,size:999},
        {sessionUpdate:'current_mode_update',currentModeId:'plan'}
      ])update({...event,_meta:{...child,...event._meta}});
      update({sessionUpdate:'tool_call',toolCallId:'ses_child:read',title:'Explore: src/app.ts',kind:'read',status:'completed',_meta:child});
      send({method:'session/update',params:{sessionId:'foreign',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'FOREIGN'}}}});
      ${ordinaryPrompt}
    `);
    expect((await new OpenCodeAdapter(test.info).run(test.input, test.hooks)).text).toBe(
      "Inspecting. Done.",
    );
    expect(test.events).toContainEqual(
      expect.objectContaining({
        type: "tool",
        id: "ses_child:read",
        name: "Explore: src/app.ts",
        nativeAgent: { id: "ses_child", title: "Explore" },
      }),
    );
    expect(test.events).toContainEqual(
      expect.objectContaining({
        type: "native-message",
        agentId: "ses_child",
        kind: "text",
        text: "CHILD ANSWER",
      }),
    );
    expect(test.events).toContainEqual(
      expect.objectContaining({
        type: "native-message",
        agentId: "ses_child",
        kind: "reasoning",
        text: "CHILD REASONING",
      }),
    );
    expect(
      JSON.stringify(test.events.filter((event) => event.type !== "native-message")),
    ).not.toMatch(/CHILD|FOREIGN|999/);
  }, 20000);

  it("maps overlapping native retry and compaction markers and clears them at prompt completion", async () => {
    const test = await fixture(`
      update({sessionUpdate:'session_info_update',_meta:{'opencode/retry':{attempt:1,error:{message:'Rate limited'}}}});
      update({sessionUpdate:'session_info_update',_meta:{'opencode/compaction':{status:'started',messageId:'compact'}}});
      update({sessionUpdate:'session_info_update',_meta:{'opencode/compaction':{status:'completed',messageId:'compact'}}});
      update({sessionUpdate:'session_info_update',_meta:{'opencode/retry':null}});
      update({sessionUpdate:'session_info_update',_meta:{'opencode/compaction':{status:'failed',messageId:'other',error:{message:'Native compaction failed'}}}});
      update({sessionUpdate:'session_info_update',_meta:{'opencode/retry':{attempt:2,error:{message:'Retry again'}}}});
      reply({stopReason:'end_turn'});
    `);
    await new OpenCodeAdapter(test.info).run(test.input, test.hooks);
    expect(
      test.events.filter((event) => event.type === "process-status").map((event) => event.status),
    ).toEqual([
      { phase: "retrying", label: "Rate limited" },
      { phase: "compacting" },
      { phase: "retrying", label: "Rate limited" },
      null,
      null,
      { phase: "retrying", label: "Retry again" },
      null,
    ]);
    expect(test.events).toContainEqual(
      expect.objectContaining({
        type: "notice",
        topic: "compaction",
        status: "error",
        text: expect.stringContaining("Native compaction failed"),
      }),
    );
  }, 20000);

  it("keeps retry attempts together until native progress, without treating usage as recovery", async () => {
    const test = await fixture(`
      update({sessionUpdate:'session_info_update',_meta:{'opencode/retry':{attempt:1,error:{message:'Rate limited'}}}});
      update({sessionUpdate:'usage_update',used:30,size:1000});
      update({sessionUpdate:'session_info_update',_meta:{'opencode/retry':{attempt:2,error:{message:'Connection reset'}}}});
      update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Recovered'}});
      update({sessionUpdate:'session_info_update',_meta:{'opencode/retry':null}});
      update({sessionUpdate:'session_info_update',_meta:{'opencode/retry':{attempt:1,error:{message:'Retry second episode'}}}});
      reply({stopReason:'end_turn'});
    `);
    await new OpenCodeAdapter(test.info).run(test.input, test.hooks);
    const notices = test.events.filter((event) => event.type === "notice");
    expect(notices.map((event) => [event.id, event.status])).toEqual([
      ["oint-turn:retry:1", "running"],
      ["oint-turn:retry:1", "running"],
      ["oint-turn:retry:1", "completed"],
      ["oint-turn:retry:2", "running"],
      ["oint-turn:retry:2", "completed"],
    ]);
    expect(notices[2]?.text).toContain("Rate limited");
    expect(notices[2]?.text).toContain("Connection reset");
    const recoveredAt = test.events.findIndex(
      (event) => event.type === "text" && event.text === "Recovered",
    );
    expect(recoveredAt).toBeGreaterThan(0);
    expect(
      test.events
        .slice(0, recoveredAt)
        .filter((event) => event.type === "process-status")
        .at(-1),
    ).toEqual({ type: "process-status", status: null });
  }, 20000);

  it.each(["failure", "cancelled"])(
    "does not mistake retry marker removal for recovery on %s",
    async (outcome) => {
      const test = await fixture(`
      update({sessionUpdate:'session_info_update',_meta:{'opencode/retry':{attempt:1,error:{message:'Native reconnect failure'}}}});
      update({sessionUpdate:'session_info_update',_meta:{'opencode/retry':null}});
      ${outcome === "failure" ? "send({id:m.id,error:{code:-32603,message:'Provider failed'}});" : "reply({stopReason:'cancelled'});"}
    `);
      await expect(new OpenCodeAdapter(test.info).run(test.input, test.hooks)).rejects.toThrow();
      expect(
        test.events.flatMap((event) => (event.type === "notice" ? [event.status] : [])),
      ).toEqual(["running"]);
    },
    20000,
  );

  it("preserves overlapping native compaction identities and only records explicit outcomes", async () => {
    const test = await fixture(`
      update({sessionUpdate:'session_info_update',_meta:{'opencode/compaction':{status:'started',messageId:'compact-a'}}});
      update({sessionUpdate:'session_info_update',_meta:{'opencode/compaction':{status:'started',messageId:'compact-b'}}});
      update({sessionUpdate:'session_info_update',_meta:{'opencode/compaction':{status:'completed',messageId:'compact-a'}}});
      update({sessionUpdate:'session_info_update',_meta:{'opencode/compaction':{status:'failed',messageId:'compact-b',error:{message:'Native overlapping failure'}}}});
      update({sessionUpdate:'session_info_update',_meta:{'opencode/compaction':{status:'started',messageId:'compact-c'}}});
      update({sessionUpdate:'session_info_update',_meta:{'opencode/compaction':{status:'cancelled',messageId:'compact-c'}}});
      update({sessionUpdate:'session_info_update',_meta:{'opencode/compaction':{status:'started',messageId:'compact-dangling'}}});
      reply({stopReason:'end_turn'});
    `);
    await new OpenCodeAdapter(test.info).run(test.input, test.hooks);
    expect(
      test.events.flatMap((event) => (event.type === "notice" ? [[event.id, event.status]] : [])),
    ).toEqual([
      ["oint-turn:compaction:compact-a", "running"],
      ["oint-turn:compaction:compact-b", "running"],
      ["oint-turn:compaction:compact-a", "completed"],
      ["oint-turn:compaction:compact-b", "error"],
      ["oint-turn:compaction:compact-c", "running"],
      ["oint-turn:compaction:compact-c", "interrupted"],
      ["oint-turn:compaction:compact-dangling", "running"],
    ]);
  }, 20000);

  it.each([true, false])(
    "resumes native state without replaying history and reapplies model, agent and effort (resume=%s)",
    async (resume) => {
      const custom = resume ? protocol : protocol.replace("resume:{},close:{}", "close:{}");
      const test = await fixture(ordinaryPrompt, "", custom);
      Object.assign(test.input, {
        nativeSessionId: "ses_native",
        model: "provider/native",
        agent: "reviewer",
        reasoningEffort: "low",
      });
      expect((await new OpenCodeAdapter(test.info).run(test.input, test.hooks)).text).toBe(
        "Inspecting. Done.",
      );
      expect(JSON.stringify(test.events)).not.toContain("OLD");
      const requests = await test.requests();
      expect(
        requests.some((message) => message.method === (resume ? "session/resume" : "session/load")),
      ).toBe(true);
      expect(
        requests
          .filter((message) => message.method === "session/set_config_option")
          .map((message) => message.params),
      ).toEqual([
        { sessionId: "ses_native", configId: "model", value: "provider/native" },
        { sessionId: "ses_native", configId: "mode", value: "reviewer" },
        { sessionId: "ses_native", configId: "effort", value: "low" },
      ]);
    },
    20000,
  );

  it("resets restored model/agent/effort overrides to native directory defaults", async () => {
    const test = await fixture();
    await readBackendOptions("opencode", test.executable, test.directory, false, test.info);
    test.input.nativeSessionId = "ses_native";
    await new OpenCodeAdapter(test.info).run(test.input, test.hooks);
    const requests = await test.requests();
    expect(requests.filter((message) => message.method === "session/new")).toHaveLength(1);
    const prompt = requests.findIndex((message) => message.method === "session/prompt");
    expect(
      requests
        .slice(0, prompt)
        .filter((message) => message.method === "session/set_config_option")
        .slice(-3)
        .map((message) => message.params),
    ).toEqual([
      { sessionId: "ses_native", configId: "model", value: "provider/native" },
      { sessionId: "ses_native", configId: "mode", value: "build" },
      { sessionId: "ses_native", configId: "effort", value: "default" },
    ]);
  }, 25000);

  it("preserves a native resume error without silently creating a replacement session", async () => {
    const custom = protocol.replace(
      "sessionMcp=m.params.mcpServers;",
      "if(m.method!=='session/new'){send({id:m.id,error:{code:-32602,message:'Invalid params: session not found'}});return;}sessionMcp=m.params.mcpServers;",
    );
    const test = await fixture(ordinaryPrompt, "", custom);
    test.input.nativeSessionId = "ses_missing";
    await expect(new OpenCodeAdapter(test.info).run(test.input, test.hooks)).rejects.toThrow(
      "session not found",
    );
    expect((await test.requests()).map((message) => message.method)).toEqual([
      "initialize",
      "session/resume",
    ]);
    expect(test.events.some((event) => event.type === "native-session")).toBe(false);
  }, 20000);

  it("does not publish an empty native session when configuration fails before the prompt", async () => {
    const test = await fixture();
    test.input.model = "provider/unavailable";
    await expect(new OpenCodeAdapter(test.info).run(test.input, test.hooks)).rejects.toThrow(
      "provider/unavailable",
    );
    expect(test.events.some((event) => event.type === "native-session")).toBe(false);
    expect((await test.requests()).some((message) => message.method === "session/prompt")).toBe(
      false,
    );
  }, 20000);

  it("returns native permission IDs unchanged and supports permissions from a native child", async () => {
    const test = await fixture(
      permissionPrompt
        .replace("sessionId:'ses_native'", "sessionId:'ses_child'")
        .replace(
          "title:'Run tests'",
          "title:'Run tests',_meta:{'opencode/child-session':{id:'ses_child',parentID:'ses_native'}}",
        ),
      finishInteraction,
    );
    vi.mocked(test.hooks.approve).mockResolvedValue({ choice: "always" });
    await new OpenCodeAdapter(test.info).run(test.input, test.hooks);
    expect(test.hooks.approve).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "permission",
        choices: [
          { id: "once", label: "Allow once" },
          { id: "always", label: "Always allow" },
          { id: "reject", label: "Reject" },
        ],
      }),
    );
    expect(await test.requests()).toContainEqual({
      jsonrpc: "2.0",
      id: "permission",
      result: { outcome: { outcome: "selected", optionId: "always" } },
    });
  }, 20000);

  it("round-trips typed native form answers including numbers, booleans and multiple choices", async () => {
    const test = await fixture(formPrompt, finishInteraction);
    test.input.permissionMode = "full-access";
    vi.mocked(test.hooks.approve).mockResolvedValue({
      choice: "accept",
      answers: {
        pm: ["npm"],
        count: ["2"],
        enabled: ["false"],
        targets: ["api", "ui"],
        pm_custom: ["pnpm"],
      },
    });
    await new OpenCodeAdapter(test.info).run(test.input, test.hooks);
    expect(test.hooks.approve).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "question",
        form: {},
        questions: expect.arrayContaining([
          expect.objectContaining({
            id: "count",
            field: { type: "integer", required: true, minimum: 1, maximum: 4 },
          }),
        ]),
      }),
    );
    expect(await test.requests()).toContainEqual({
      jsonrpc: "2.0",
      id: "form",
      result: {
        action: "accept",
        content: { pm: "npm", count: 2, enabled: false, targets: ["api", "ui"], pm_custom: "pnpm" },
      },
    });
  }, 20000);

  it("accepts a known native child's form without merging its text into the parent", async () => {
    const test = await fixture(
      `update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Child answer'},_meta:{'opencode/child-session':{id:'ses_child',parentID:'ses_native',depth:1}}});${formPrompt.replace("sessionId:'ses_native'", "sessionId:'ses_child'")}`,
      finishInteraction,
    );
    vi.mocked(test.hooks.approve).mockResolvedValue({ choice: "decline" });
    expect((await new OpenCodeAdapter(test.info).run(test.input, test.hooks)).text).toBe(
      "Answered",
    );
    expect(test.hooks.approve).toHaveBeenCalledOnce();
    expect(await test.requests()).toContainEqual({
      jsonrpc: "2.0",
      id: "form",
      result: { action: "decline" },
    });
  }, 20000);

  it("preserves a declined form and never coerces invalid accepted fields", async () => {
    const test = await fixture(formPrompt, finishInteraction);
    vi.mocked(test.hooks.approve).mockResolvedValue({ choice: "decline" });
    await new OpenCodeAdapter(test.info).run(test.input, test.hooks);
    expect(await test.requests()).toContainEqual({
      jsonrpc: "2.0",
      id: "form",
      result: { action: "decline" },
    });
    vi.mocked(test.hooks.approve).mockResolvedValue({
      choice: "accept",
      answers: { count: ["not a number"] },
    });
    await expect(new OpenCodeAdapter(test.info).run(test.input, test.hooks)).rejects.toThrow(
      "required",
    );
    expect(await test.requests()).not.toContainEqual(
      expect.objectContaining({
        id: "form",
        result: expect.objectContaining({ action: "accept" }),
      }),
    );
  }, 25000);

  it.each(["permission", "form"])(
    "cancels pending %s requests and confirms owned process shutdown",
    async (kind) => {
      const test = await fixture(kind === "permission" ? permissionPrompt : formPrompt);
      vi.mocked(test.hooks.approve).mockImplementation(() => new Promise(() => {}));
      const adapter = new OpenCodeAdapter(test.info);
      const result = expect(adapter.run(test.input, test.hooks)).rejects.toMatchObject({
        name: "AbortError",
      });
      await vi.waitFor(() => expect(test.hooks.approve).toHaveBeenCalled(), { timeout: 15000 });
      test.controller.abort();
      await result;
      await adapter.dispose();
      expect(Reflect.get(adapter, "process")).toBeUndefined();
      expect(await test.requests()).toContainEqual({
        jsonrpc: "2.0",
        id: kind,
        result:
          kind === "permission" ? { outcome: { outcome: "cancelled" } } : { action: "cancel" },
      });
      expect(await test.requests()).toContainEqual(
        expect.objectContaining({ method: "session/cancel", params: { sessionId: "ses_native" } }),
      );
    },
    25000,
  );

  it("sends image bytes as native prompt blocks and reports native authentication without attempting login", async () => {
    const test = await fixture();
    const image = path.join(test.directory, "image.png");
    const bytes = Buffer.from("89504e470d0a1a0a", "hex");
    await writeFile(image, bytes);
    test.input.attachments = [
      { id: "image", name: "image.png", path: image, mimeType: "image/png", size: bytes.length },
    ];
    await new OpenCodeAdapter(test.info).run(test.input, test.hooks);
    expect(
      (await test.requests()).find((message) => message.method === "session/prompt")?.params
        .prompt[1],
    ).toMatchObject({ type: "image", mimeType: "image/png", data: bytes.toString("base64") });
    await writeFile(
      test.executable,
      protocol
        .replace("PROMPT", "send({id:m.id,error:{code:-32000,message:'Authentication required'}});")
        .replace("REQUEST", ""),
    );
    await expect(new OpenCodeAdapter(test.info).run(test.input, test.hooks)).rejects.toThrow(
      "opencode auth login",
    );
    expect((await test.requests()).some((message) => message.method === "authenticate")).toBe(
      false,
    );
  }, 25000);

  it("runs the MCP delegation helper without suspending the parent and returns the actual child result", async () => {
    const test = await fixture(
      `update({sessionUpdate:'current_mode_update',currentModeId:'plan',_meta:{'opencode/child-session':{id:'ses_child',parentID:'ses_native'}}});${delegationPrompt}`,
    );
    test.input.allowDelegation = true;
    const adapter = new OpenCodeAdapter(test.info);
    vi.mocked(test.hooks.delegate).mockImplementation(async () => {
      expect(object(Reflect.get(adapter, "process")).paused).toBe(false);
      return { taskId: "task", childSessionId: "child", status: "completed", text: "child proof" };
    });
    expect(JSON.parse((await adapter.run(test.input, test.hooks)).text)).toMatchObject({
      status: "completed",
      childSessionId: "child",
      text: "child proof",
    });
    expect(test.hooks.delegate).toHaveBeenCalledWith(
      expect.objectContaining({
        backend: "codex",
        task: "Read proof",
        requestId: "opencode-mcp:delegate",
      }),
    );
  }, 35000);

  it("reports native mode changes and registers orchestration only when enabled", async () => {
    const test = await fixture(
      `update({sessionUpdate:'config_option_update',configOptions:[{id:'mode',category:'mode',type:'select',currentValue:'plan',options:[{value:'plan',name:'Plan'}]}]});${delegationPrompt}`,
    );
    test.input.allowDelegation = true;
    expect((await new OpenCodeAdapter(test.info).run(test.input, test.hooks)).text).toContain(
      "child proof",
    );
    expect(test.hooks.delegate).toHaveBeenCalled();
    test.input.allowDelegation = false;
    expect((await new OpenCodeAdapter(test.info).run(test.input, test.hooks)).text).toBe(
      "No delegation tool",
    );
    test.input.allowDelegation = true;
    test.input.agent = "plan";
    expect((await new OpenCodeAdapter(test.info).run(test.input, test.hooks)).text).toContain(
      "child proof",
    );
    expect(test.events).toContainEqual({
      type: "effective-permission",
      permissionMode: "",
      agent: "plan",
    });
  }, 35000);

  it("kills the parent and MCP helper if the delegated turn is cancelled", async () => {
    const test = await fixture(delegationPrompt);
    test.input.allowDelegation = true;
    vi.mocked(test.hooks.delegate).mockImplementation(
      () =>
        new Promise((_resolve, reject) =>
          test.hooks.signal.addEventListener("abort", () => reject(new Error("child cancelled")), {
            once: true,
          }),
        ),
    );
    const adapter = new OpenCodeAdapter(test.info);
    const result = expect(adapter.run(test.input, test.hooks)).rejects.toMatchObject({
      name: "AbortError",
    });
    await vi.waitFor(() => expect(test.hooks.delegate).toHaveBeenCalled(), { timeout: 20000 });
    test.controller.abort();
    await result;
    await adapter.dispose();
    expect(Reflect.get(adapter, "process")).toBeUndefined();
  }, 35000);

  it.each(["max_tokens", "refusal", ""])(
    "preserves incomplete native stop reasons as failures (%s)",
    async (stopReason) => {
      const test = await fixture(`reply({stopReason:${JSON.stringify(stopReason)}});`);
      await expect(new OpenCodeAdapter(test.info).run(test.input, test.hooks)).rejects.toThrow(
        "未完成本轮",
      );
    },
    20000,
  );

  it("clears a native retry indicator when the prompt fails", async () => {
    const test = await fixture(
      `update({sessionUpdate:'session_info_update',_meta:{'opencode/retry':{attempt:1,error:{message:'Native retry'}}}});send({id:m.id,error:{code:-32603,message:'Provider failed'}});`,
    );
    await expect(new OpenCodeAdapter(test.info).run(test.input, test.hooks)).rejects.toThrow(
      "Provider failed",
    );
    expect(test.events.filter((event) => event.type === "process-status").at(-1)).toEqual({
      type: "process-status",
      status: null,
    });
  }, 20000);
});

describe("delegated OpenCode policy", () => {
  it("overrides global and selected agent policies without changing other inline settings", () => {
    const previous = process.env.OPENCODE_CONFIG_CONTENT;
    process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
      model: "retained",
      permissions: [{ action: "*", resource: "*", effect: "allow" }],
      agents: { plan: { system: "retained" } },
    });
    try {
      const env = delegatedOpenCodeEnvironment({
        permissionCeiling: 0,
        agent: "plan",
      } as BackendRunInput)!;
      const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT!);
      expect(config.model).toBe("retained");
      expect(config.agents.plan.system).toBe("retained");
      expect(config.permissions[0]).toEqual({ action: "*", resource: "*", effect: "deny" });
      expect(config.permissions).toEqual(config.agents.plan.permissions);
      expect(config.permissions.some((rule: { action: string }) => rule.action === "bash")).toBe(
        false,
      );
      expect(process.env.OPENCODE_CONFIG_CONTENT).toContain('"effect":"allow"');
    } finally {
      if (previous === undefined) delete process.env.OPENCODE_CONFIG_CONTENT;
      else process.env.OPENCODE_CONFIG_CONTENT = previous;
    }
  });
});
