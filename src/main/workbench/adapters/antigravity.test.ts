import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BackendInfo } from "@/shared/workbench";
import type { BackendEvent, BackendHooks, BackendRunInput } from "../backend";
import { disposeBackendOptions, readBackendOptions } from "../options";
import { AntigravityAdapter } from "./antigravity";
import { antigravityOptions } from "./antigravity-protocol";
import { object } from "./process";

const directories: string[] = [];
afterEach(async () => {
  // Restored defaults may revalidate in the background; drain their owned processes before rm.
  await disposeBackendOptions();
  for (const directory of directories.splice(0)) {
    const resolved = path.resolve(directory);
    if (
      path.dirname(resolved) !== path.resolve(os.tmpdir()) ||
      !path.basename(resolved).startsWith("oint-antigravity-")
    )
      throw new Error("Unexpected Antigravity test cleanup target");
    await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

const configOptions = [
  {
    id: "model",
    category: "model",
    type: "select",
    currentValue: "native-model",
    options: [
      { value: "native-model", name: "Native model" },
      { value: "second-model", name: "Second model" },
    ],
  },
  {
    id: "thought_level",
    category: "thought_level",
    type: "select",
    currentValue: "high",
    options: [
      { value: "low", name: "Low" },
      { value: "high", name: "High" },
    ],
  },
];

const protocol = `
const fs = require('node:fs'); const path = require('node:path');
const send = m => process.stdout.write(JSON.stringify({jsonrpc:'2.0',...m})+'\\n');
const update = value => send({method:'session/update',params:{sessionId:'agy-native',update:value}});
const configs = ${JSON.stringify(configOptions)};
fs.appendFileSync(path.join(__dirname,'args.jsonl'),JSON.stringify(process.argv.slice(2))+'\\n');
let promptId;
require('node:readline').createInterface({input:process.stdin}).on('line', async line => {
 const m = JSON.parse(line);
 fs.appendFileSync(path.join(__dirname,'requests.jsonl'),line+'\\n');
 if(m.jsonrpc!=='2.0') throw new Error('ACP requires JSON-RPC 2.0');
 const reply = result => send({id:m.id,result});
 if(m.method==='initialize') reply({protocolVersion:1, agentCapabilities:{loadSession:true,promptCapabilities:{image:true},sessionCapabilities:{resume:{},close:{}}}});
 if(m.method==='session/new'||m.method==='session/resume'||m.method==='session/load') {
   if(m.method!=='session/new') update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'OLD HISTORY MUST NOT DUPLICATE'}});
   reply({sessionId:'agy-native',configOptions:configs});
 }
 if(m.method==='session/set_config_option') { const config=configs.find(c=>c.id===m.params.configId); if(config) config.currentValue=m.params.value; reply({configOptions:configs}); }
 if(m.method==='session/close') reply({});
 if(m.method==='session/cancel') { if(promptId) send({id:promptId,result:{stopReason:'cancelled'}}); }
 if(m.method==='session/prompt') {
   promptId=m.id;
   PROMPT
 }
 REQUEST
});
`;

const ordinaryPrompt = `
update({sessionUpdate:'session_info_update',title:'Native Antigravity title'});
update({sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'Native thinking'}});
send({method:'session/update',params:{sessionId:'foreign-session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'FOREIGN'}}}});
update({sessionUpdate:'agent_message_chunk',messageId:'progress',content:{type:'text',text:'Inspecting. '}});
update({sessionUpdate:'tool_call',toolCallId:'edit',title:'Edit a.ts',kind:'edit',status:'in_progress',content:[{type:'diff',path:'a.ts',oldText:'old',newText:'new'}]});
update({sessionUpdate:'tool_call_update',toolCallId:'edit',status:'completed',rawOutput:{success:true}});
update({sessionUpdate:'plan',entries:[{content:'Inspect a.ts',status:'completed'},{content:'Verify change',status:'pending'}]});
update({sessionUpdate:'usage_update',used:1200,size:200000});
update({sessionUpdate:'agent_message_chunk',messageId:'final',content:{type:'text',text:'Done.'}});
reply({stopReason:'end_turn',usage:{inputTokens:1000,outputTokens:80,cachedReadTokens:600,thoughtTokens:40}});
`;

const delegationPrompt = `
const configs=JSON.parse(fs.readFileSync(path.join(__dirname,'requests.jsonl'),'utf8').trim().split('\\n').find(line=>JSON.parse(line).method==='session/new')).params.mcpServers;
const config=configs[0];
const helper=require('node:child_process').spawn(config.command,config.args,{windowsHide:true,env:{...process.env,...Object.fromEntries(config.env.map(item=>[item.name,item.value]))},stdio:'pipe'});
let buffer='';
helper.stdout.on('data',chunk=>{buffer+=chunk;let end;while((end=buffer.indexOf('\\n'))>=0){const reply=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);if(reply.id==='call'){update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:reply.result.content[0].text}});send({id:promptId,result:{stopReason:'end_turn'}});helper.stdin.end();}}});
helper.stdin.write(JSON.stringify({jsonrpc:'2.0',id:'call',method:'tools/call',params:{name:'oint_delegate',arguments:{backend:'codex',task:'Read proof',files:['proof.txt']}}})+'\\n');
`;

async function fixture(prompt = ordinaryPrompt, request = "", custom = protocol) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-antigravity-"));
  directories.push(directory);
  const executable = path.join(directory, "agy.cjs");
  await writeFile(executable, custom.replace("PROMPT", prompt).replace("REQUEST", request));
  const info: BackendInfo = {
    id: "antigravity",
    label: "Antigravity CLI",
    path: executable,
    available: true,
    version: "1.5.24",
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
    approve: vi.fn(async () => ({ choice: "allow-once" })),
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

describe("Antigravity ACP adapter", () => {
  it.each(["ask-for-approval", "auto-edit", "full-access"])(
    "enforces %s with opaque ACP options",
    async (permissionMode) => {
      const test = await fixture(
        `send({id:'permission',method:'session/request_permission',params:{sessionId:'agy-native',toolCall:{kind:'edit',locations:[{path:'a.ts'}]},options:[{optionId:'reject',kind:'reject_once',name:'Reject'},{optionId:'opaque-grant',kind:'allow_once',name:'Allow'}]}});`,
        `if(m.id==='permission'&&m.result)send({id:promptId,result:{stopReason:'end_turn'}});`,
      );
      test.input.permissionMode = permissionMode;
      vi.mocked(test.hooks.approve).mockResolvedValue({ choice: "opaque-grant" });
      await new AntigravityAdapter(test.info).run(test.input, test.hooks);
      expect(test.hooks.approve).toHaveBeenCalledTimes(
        permissionMode === "ask-for-approval" ? 1 : 0,
      );
      expect(await test.requests()).toContainEqual(
        expect.objectContaining({
          id: "permission",
          result: { outcome: { outcome: "selected", optionId: "opaque-grant" } },
        }),
      );
      const args = JSON.parse(
        (await readFile(path.join(test.directory, "args.jsonl"), "utf8")).trim(),
      );
      expect(args.includes("--dangerously-skip-permissions")).toBe(
        permissionMode === "full-access",
      );
    },
    20_000,
  );
  it("keeps ACP command updates separate from history and submits the native slash prompt unchanged", async () => {
    const custom = protocol.replace(
      "reply({sessionId:'agy-native',configOptions:configs});",
      `
      update({sessionUpdate:'available_commands_update',availableCommands:[{name:'review',description:'Native review',input:{hint:'[instructions]'}}]});
      reply({sessionId:'agy-native',configOptions:configs});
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
    await new AntigravityAdapter(test.info).run(test.input, test.hooks);
    expect(test.events.filter((event) => event.type === "commands")).toMatchObject([
      { commands: [{ invocation: "/review", argumentHint: "[instructions]" }] },
      { commands: [{ invocation: "/next" }] },
    ]);
    expect(
      (await test.requests()).find((request) => request.method === "session/prompt").params
        .prompt[0],
    ).toEqual({ type: "text", text: "/review exact arguments" });
  }, 20_000);
  it("uses Magpie for discovery and execution with API-key authentication, literal args and isolated caches", async () => {
    const test = await fixture(
      ordinaryPrompt,
      "",
      protocol.replace(
        "if(m.method==='initialize') reply({protocolVersion:1,",
        "if(m.method==='authenticate') { if(!process.env.GEMINI_API_KEY||!process.env.GOOGLE_GEMINI_BASE_URL) throw new Error('Missing fixture gateway'); reply({}); }\nif(m.method==='initialize') reply({authMethods:[{id:'gemini-api-key',name:'Gemini API key'}],protocolVersion:1,",
      ),
    );
    const magpie = path.join(test.directory, "magpie helper.cjs");
    const settingsFile = path.join(test.directory, "literal $(echo never) settings.json");
    await writeFile(
      magpie,
      `const fs=require('node:fs');const path=require('node:path');fs.appendFileSync(path.join(__dirname,'magpie-calls.jsonl'),JSON.stringify(process.argv.slice(2))+'\\n');process.stdout.write(${JSON.stringify(`GEMINI_API_KEY=fixture-private-key\nGOOGLE_GEMINI_BASE_URL=http://localhost:1234/\nsettings=${settingsFile}\nmodel=magpie/group/fixture\n`)});`,
    );
    const launch = { launchMode: "magpie" as const, magpieExecutable: magpie };
    await readBackendOptions("antigravity", test.executable, test.directory);
    const options = await readBackendOptions(
      "antigravity",
      test.executable,
      test.directory,
      false,
      launch,
    );
    expect(options.models[0]?.id).toBe("native-model");
    expect(
      await readBackendOptions("antigravity", test.executable, test.directory, false, launch),
    ).toEqual(options);
    test.info = { ...test.info, ...launch };
    expect((await new AntigravityAdapter(test.info).run(test.input, test.hooks)).text).toBe(
      "Inspecting. Done.",
    );
    const requests = await test.requests();
    expect(requests.filter((m) => m.method === "initialize")).toHaveLength(3);
    for (const message of requests.filter((m) => m.method === "initialize"))
      expect(message.params).not.toHaveProperty("clientInfo");
    expect(requests.filter((m) => m.method === "authenticate")).toHaveLength(2);
    expect(
      requests
        .filter((m) => m.method === "authenticate")
        .every((m) => m.params.methodId === "gemini-api-key"),
    ).toBe(true);
    const args = (await readFile(path.join(test.directory, "args.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(args).toEqual([
      ["acp"],
      ["--settings", settingsFile, "--model", "magpie/group/fixture", "acp"],
      ["--settings", settingsFile, "--model", "magpie/group/fixture", "acp"],
    ]);
    expect(
      (await readFile(path.join(test.directory, "magpie-calls.jsonl"), "utf8")).trim().split("\n"),
    ).toHaveLength(2);
    expect(JSON.stringify(requests)).not.toContain("fixture-private-key");
  }, 30000);

  it("stops before opening a session if Magpie API-key authentication is unavailable or rejected", async () => {
    const test = await fixture();
    const magpie = path.join(test.directory, "magpie.cjs");
    await writeFile(
      magpie,
      `process.stdout.write('GEMINI_API_KEY=fixture-key\\nGOOGLE_GEMINI_BASE_URL=http://localhost:1234/\\n');`,
    );
    test.info = { ...test.info, launchMode: "magpie", magpieExecutable: magpie };
    await expect(new AntigravityAdapter(test.info).run(test.input, test.hooks)).rejects.toThrow(
      "未提供 API Key 认证",
    );
    expect((await test.requests()).some((m) => m.method === "session/new")).toBe(false);
    await writeFile(
      test.executable,
      protocol
        .replace("PROMPT", ordinaryPrompt)
        .replace("REQUEST", "")
        .replace(
          "if(m.method==='initialize') reply({protocolVersion:1,",
          "if(m.method==='authenticate') send({id:m.id,error:{code:-32000,message:'Authentication required'}});\nif(m.method==='initialize') reply({authMethods:[{id:'gemini-api-key'}],protocolVersion:1,",
        ),
    );
    await expect(new AntigravityAdapter(test.info).run(test.input, test.hooks)).rejects.toThrow(
      "Magpie 模式认证失败",
    );
    expect(
      (await test.requests()).some(
        (m) => m.method === "session/new" || m.method === "session/prompt",
      ),
    ).toBe(false);
  }, 25000);

  it("maps native streaming, tools, diffs, plans, titles and usage while ignoring other sessions", async () => {
    const test = await fixture();
    const result = await new AntigravityAdapter(test.info).run(test.input, test.hooks);
    expect(result).toEqual({ text: "Inspecting. Done.", nativeSessionId: "agy-native" });
    expect(test.events).toContainEqual({ type: "reasoning", text: "Native thinking" });
    expect(test.events).toContainEqual({
      type: "session-title",
      title: "Native Antigravity title",
    });
    expect(test.events.filter((event) => event.type === "text")).toEqual([
      { type: "text", sourceId: "progress", text: "Inspecting. " },
      { type: "text", sourceId: "final", text: "Done." },
    ]);
    expect(test.events).toContainEqual(
      expect.objectContaining({
        type: "tool",
        id: "edit",
        name: "edit_file",
        status: "completed",
        input: JSON.stringify({
          changes: [{ type: "diff", path: "a.ts", oldText: "old", newText: "new" }],
        }),
        output: '{"success":true}',
      }),
    );
    expect(test.events).toContainEqual(
      expect.objectContaining({ type: "tool", name: "update_plan", status: "completed" }),
    );
    expect(test.events).toContainEqual({
      type: "usage",
      usage: { contextTokens: 1200, contextWindow: 200000 },
    });
    expect(test.events).toContainEqual({
      type: "usage",
      usage: { inputTokens: 1000, outputTokens: 80, cachedInputTokens: 600, reasoningTokens: 40 },
    });
    expect((await test.requests()).filter((m) => m.method === "session/prompt")).toHaveLength(1);
  }, 20000);

  it("discovers grouped native options once, closes the catalog session and honors explicit refresh", async () => {
    const test = await fixture();
    const [first, concurrent] = await Promise.all([
      readBackendOptions("antigravity", test.executable, test.directory),
      readBackendOptions("antigravity", test.executable, test.directory),
    ]);
    expect(concurrent).toEqual(first);
    expect(first).toMatchObject({
      models: [
        { id: "native-model", reasoningEfforts: ["low", "high"] },
        { id: "second-model", reasoningEfforts: ["low", "high"] },
      ],
      permissionModes: [],
      defaultModel: "native-model",
      defaultReasoningEffort: "high",
    });
    expect(await readBackendOptions("antigravity", test.executable, test.directory)).toEqual(first);
    expect((await test.requests()).filter((m) => m.method === "session/new")).toHaveLength(1);
    expect((await test.requests()).some((m) => m.method === "session/prompt")).toBe(false);
    await readBackendOptions("antigravity", test.executable, test.directory, true);
    expect((await test.requests()).filter((m) => m.method === "session/close")).toHaveLength(2);
    expect(
      antigravityOptions({
        configOptions: [
          {
            ...configOptions[0],
            options: [
              {
                group: "gemini",
                name: "Gemini",
                options: [{ value: "exact-id", name: "Exact model" }],
              },
            ],
          },
        ],
      }).models,
    ).toEqual([{ id: "exact-id", label: "Exact model", description: "", reasoningEfforts: [] }]);
  }, 20000);

  it.each([true, false])(
    "restores saved model and reasoning without replaying old history (resume=%s)",
    async (resume) => {
      const custom = resume
        ? protocol
        : protocol.replace(
            "sessionCapabilities:{resume:{},close:{}}",
            "sessionCapabilities:{close:{}}",
          );
      const test = await fixture(ordinaryPrompt, "", custom);
      test.input.nativeSessionId = "agy-native";
      test.input.model = "second-model";
      test.input.reasoningEffort = "low";
      const result = await new AntigravityAdapter(test.info).run(test.input, test.hooks);
      expect(result.text).toBe("Inspecting. Done.");
      const requests = await test.requests();
      expect(requests).toContainEqual(
        expect.objectContaining({
          method: resume ? "session/resume" : "session/load",
          params: expect.objectContaining({ sessionId: "agy-native", cwd: test.directory }),
        }),
      );
      expect(requests).toContainEqual(
        expect.objectContaining({
          method: "session/set_config_option",
          params: { sessionId: "agy-native", configId: "model", value: "second-model" },
        }),
      );
      expect(requests).toContainEqual(
        expect.objectContaining({
          method: "session/set_config_option",
          params: { sessionId: "agy-native", configId: "thought_level", value: "low" },
        }),
      );
    },
    20000,
  );

  it("clears restored model/reasoning overrides using CLI defaults from the shared catalog", async () => {
    const test = await fixture();
    await readBackendOptions("antigravity", test.executable, test.directory, false, test.info);
    test.input.nativeSessionId = "agy-native";
    const result = await new AntigravityAdapter(test.info).run(test.input, test.hooks);
    expect(result.nativeSessionId).toBe("agy-native");
    const requests = await test.requests();
    expect(requests.filter((m) => m.method === "session/new")).toHaveLength(1);
    expect(requests).toContainEqual(
      expect.objectContaining({
        method: "session/set_config_option",
        params: expect.objectContaining({ configId: "model", value: "native-model" }),
      }),
    );
    expect(requests).toContainEqual(
      expect.objectContaining({
        method: "session/set_config_option",
        params: expect.objectContaining({ configId: "thought_level", value: "high" }),
      }),
    );
  }, 20000);

  it("discovers per-model thought levels and restores that model's CLI default", async () => {
    const custom = protocol.replace(
      "if(config) config.currentValue=m.params.value;",
      `if(config) config.currentValue=m.params.value;
       if(m.params.configId==='model') {
         const thought=configs.find(c=>c.id==='thought_level');
         thought.options=m.params.value==='second-model'?[{value:'medium',name:'Medium'}]:[{value:'high',name:'High'}];
         thought.currentValue=m.params.value==='second-model'?'medium':'high';
       }`,
    );
    const test = await fixture(ordinaryPrompt, "", custom);
    const options = await readBackendOptions("antigravity", test.executable, test.directory);
    expect(options.models[1]).toMatchObject({
      id: "second-model",
      reasoningEfforts: ["medium"],
      defaultReasoningEffort: "medium",
    });
    test.input.nativeSessionId = "agy-native";
    test.input.model = "second-model";
    await new AntigravityAdapter(test.info).run(test.input, test.hooks);
    expect(await test.requests()).toContainEqual(
      expect.objectContaining({
        method: "session/set_config_option",
        params: { sessionId: "agy-native", configId: "thought_level", value: "medium" },
      }),
    );
    test.input.reasoningEffort = "high";
    await expect(new AntigravityAdapter(test.info).run(test.input, test.hooks)).rejects.toThrow(
      "不支持 thought_level: high",
    );
    expect((await test.requests()).filter((m) => m.method === "session/prompt")).toHaveLength(1);
  }, 25000);

  it("uses native ACP model/mode selectors without invented permission modes", async () => {
    const custom = protocol.replace(
      "reply({sessionId:'agy-native',configOptions:configs});",
      "reply({sessionId:'agy-native',models:{currentModelId:'native-model',availableModels:[{modelId:'native-model',name:'Native'},{modelId:'second-model',name:'Second'}]},modes:{currentModeId:'ask',availableModes:[{id:'ask',name:'Ask'},{id:'code',name:'Code'}]}});",
    );
    const test = await fixture(
      ordinaryPrompt,
      "if(m.method==='session/set_model'||m.method==='session/set_mode') reply({});",
      custom,
    );
    test.input.nativeSessionId = "agy-native";
    test.input.model = "second-model";
    test.input.permissionMode = "code";
    await new AntigravityAdapter(test.info).run(test.input, test.hooks);
    const requests = await test.requests();
    expect(requests).toContainEqual(
      expect.objectContaining({
        method: "session/set_model",
        params: { sessionId: "agy-native", modelId: "second-model" },
      }),
    );
    expect(requests).toContainEqual(
      expect.objectContaining({
        method: "session/set_mode",
        params: { sessionId: "agy-native", modeId: "code" },
      }),
    );
    expect(requests.some((m) => m.method === "session/new")).toBe(false);
  }, 20000);

  it("routes exact native permission options and responses", async () => {
    const test = await fixture(
      `send({id:'permission',method:'session/request_permission',params:{sessionId:'agy-native',toolCall:{toolCallId:'command',title:'Run tests',kind:'execute',rawInput:{command:'npm test'},status:'pending'},options:[{optionId:'allow-once',name:'Allow once',kind:'allow_once'},{optionId:'deny-once',name:'Deny once',kind:'reject_once'}]}});`,
      `if(m.id==='permission'&&m.result){ update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:m.result.outcome.optionId}}); send({id:promptId,result:{stopReason:'end_turn'}}); }`,
    );
    const result = await new AntigravityAdapter(test.info).run(test.input, test.hooks);
    expect(result.text).toBe("allow-once");
    expect(test.hooks.approve).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "permission",
        title: "Run tests",
        choices: [
          { id: "allow-once", label: "Allow once" },
          { id: "deny-once", label: "Deny once" },
        ],
      }),
    );
    expect(await test.requests()).toContainEqual({
      jsonrpc: "2.0",
      id: "permission",
      result: { outcome: { outcome: "selected", optionId: "allow-once" } },
    });
  }, 20000);

  it("cancels pending approval and stops the owned process", async () => {
    const test = await fixture(
      `send({id:'permission',method:'session/request_permission',params:{sessionId:'agy-native',toolCall:{toolCallId:'pending',title:'Pending'},options:[{optionId:'allow-once',name:'Allow once'}]}});`,
    );
    vi.mocked(test.hooks.approve).mockImplementation(() => new Promise(() => {}));
    const adapter = new AntigravityAdapter(test.info);
    const run = adapter.run(test.input, test.hooks);
    const rejected = expect(run).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(test.hooks.approve).toHaveBeenCalled(), { timeout: 15000 });
    test.controller.abort();
    await rejected;
    await adapter.dispose();
    const requests = await test.requests();
    expect(requests).toContainEqual({
      jsonrpc: "2.0",
      id: "permission",
      result: { outcome: { outcome: "cancelled" } },
    });
    expect(requests).toContainEqual(
      expect.objectContaining({ method: "session/cancel", params: { sessionId: "agy-native" } }),
    );
  }, 25000);

  it("reports missing authentication without sending a prompt or changing login state", async () => {
    const custom = protocol.replace(
      "reply({sessionId:'agy-native',configOptions:configs});",
      "send({id:m.id,error:{code:-32000,message:'Authentication required'}});",
    );
    const test = await fixture(ordinaryPrompt, "", custom);
    await expect(
      readBackendOptions("antigravity", test.executable, test.directory),
    ).rejects.toThrow("请先在终端运行 agy");
    await expect(new AntigravityAdapter(test.info).run(test.input, test.hooks)).rejects.toThrow(
      "需要登录",
    );
    expect(
      (await test.requests()).some(
        (m) => m.method === "authenticate" || m.method === "session/prompt",
      ),
    ).toBe(false);
  }, 20000);

  it("sends image attachments as native ACP image blocks", async () => {
    const test = await fixture();
    const image = path.join(test.directory, "image.png");
    const bytes = Buffer.from("89504e470d0a1a0a", "hex");
    await writeFile(image, bytes);
    test.input.attachments = [
      { id: "image", name: "image.png", path: image, mimeType: "image/png", size: bytes.length },
    ];
    await new AntigravityAdapter(test.info).run(test.input, test.hooks);
    const prompt = (await test.requests()).find((m) => m.method === "session/prompt").params.prompt;
    expect(prompt[1]).toMatchObject({
      type: "image",
      data: bytes.toString("base64"),
      mimeType: "image/png",
    });
  }, 20000);

  it("runs the stdio delegation helper, keeps the parent responsive and returns real child results", async () => {
    const test = await fixture(delegationPrompt);
    test.input.allowDelegation = true;
    vi.mocked(test.hooks.delegate).mockImplementation(async () => {
      expect(object(Reflect.get(adapter, "process")).paused).toBe(false);
      return { taskId: "task", childSessionId: "child", status: "completed", text: "child proof" };
    });
    const adapter = new AntigravityAdapter(test.info);
    const result = await adapter.run(test.input, test.hooks);
    expect(JSON.parse(result.text)).toMatchObject({
      childSessionId: "child",
      text: "child proof",
      status: "completed",
    });
    expect(test.hooks.delegate).toHaveBeenCalledWith(
      expect.objectContaining({
        backend: "codex",
        task: "Read proof",
        requestId: "antigravity-mcp:call",
      }),
    );
  }, 35000);

  it("reports native plan mode to the host for permission inheritance", async () => {
    const test = await fixture(
      `update({sessionUpdate:'config_option_update',configOptions:[{id:'mode',category:'mode',type:'select',currentValue:'plan',options:[{value:'plan',name:'Plan'}]}]});
update({sessionUpdate:'config_option_update',configOptions:[{id:'model',category:'model',type:'select',currentValue:'second-model',options:[{value:'second-model',name:'Second model'}]}]});
update({sessionUpdate:'current_mode_update'});
${delegationPrompt}`,
    );
    test.input.allowDelegation = true;
    const result = await new AntigravityAdapter(test.info).run(test.input, test.hooks);
    expect(result.text).toContain("child proof");
    expect(test.events.filter((event) => event.type === "effective-permission")).toEqual([
      { type: "effective-permission", permissionMode: "plan" },
    ]);
    expect(test.hooks.delegate).toHaveBeenCalled();
  }, 20000);

  it("deduplicates concurrent ACP bridge retries and rejects changed arguments", async () => {
    const test = await fixture(`
const bridge=JSON.parse(fs.readFileSync(path.join(__dirname,'requests.jsonl'),'utf8').trim().split('\\n').find(line=>JSON.parse(line).method==='session/new')).params.mcpServers[0];
const env=Object.fromEntries(bridge.env.map(item=>[item.name,item.value]));
const call=async arguments => (await fetch(env.OINT_DELEGATE_URL,{method:'POST',headers:{authorization:'Bearer '+env.OINT_DELEGATE_TOKEN},body:JSON.stringify({requestId:'retry',arguments})})).json();
const arguments={backend:'codex',task:'Read proof'};
const results=await Promise.all([call(arguments),call(arguments)]);
results.push(await call({...arguments,task:'Changed work'}));
update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:JSON.stringify(results)}});
reply({stopReason:'end_turn'});
`);
    test.input.allowDelegation = true;
    const result = await new AntigravityAdapter(test.info).run(test.input, test.hooks);
    const replies = JSON.parse(result.text);
    expect(replies[0]).toEqual(replies[1]);
    expect(replies[2]).toMatchObject({ isError: true });
    expect(replies[2].content[0].text).toContain("不能改变任务内容");
    expect(test.hooks.delegate).toHaveBeenCalledTimes(1);
  }, 20000);

  it("stops the parent and MCP helper when a delegated turn is cancelled", async () => {
    const test = await fixture(delegationPrompt);
    test.input.allowDelegation = true;
    vi.mocked(test.hooks.delegate).mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          test.hooks.signal.addEventListener("abort", () => reject(new Error("child cancelled")), {
            once: true,
          });
        }),
    );
    const adapter = new AntigravityAdapter(test.info);
    const run = adapter.run(test.input, test.hooks);
    const rejected = expect(run).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(test.hooks.delegate).toHaveBeenCalled(), { timeout: 15000 });
    test.controller.abort();
    await rejected;
    await adapter.dispose();
    expect(Reflect.get(adapter, "process")).toBeUndefined();
  }, 35000);

  it.each(["max_tokens", "refusal", ""])(
    "preserves an unfinished native stop reason as failure (%s)",
    async (stopReason) => {
      const test = await fixture(`reply({stopReason:${JSON.stringify(stopReason)}});`);
      await expect(new AntigravityAdapter(test.info).run(test.input, test.hooks)).rejects.toThrow(
        "未完成本轮",
      );
    },
    20000,
  );
});
