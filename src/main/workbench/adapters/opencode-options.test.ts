import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readOpenCodeOptions } from "./opencode-options";
import { configureOpenCode, initializeOpenCode, opencodeOptions } from "./opencode-protocol";
import { JsonTransport, OwnedProcess } from "./process";

const directories: string[] = [];
const processes: OwnedProcess[] = [];

const protocol = `
const fs = require('node:fs');
const path = require('node:path');
fs.writeFileSync(path.join(__dirname, 'args.json'), JSON.stringify(process.argv.slice(2)));
let model = 'provider/first', agent = 'build', effort = 'default';
const choices = [{value:'provider/first',name:'First'}, {value:'provider/second',name:'Second'}, {value:'provider/plain',name:'Plain'}];
const session = () => ({sessionId:'catalog-session', configOptions:[
 {id:'model',category:'model',type:'select',currentValue:model,options:[{name:'Provider',options:choices}]},
 ...(model==='provider/plain'?[]:[{id:'effort',category:'thought_level',type:'select',currentValue:effort,options:(model==='provider/first'?['low','high','default']:['medium','max','default']).map(value=>({value,name:value}))}]),
 {id:'mode',category:'mode',type:'select',currentValue:agent,options:[{value:'build',name:'Build'},{value:'plan',name:'Plan'},{value:'review',name:'Review'}]}
]});
const send = m => process.stdout.write(JSON.stringify({...m,jsonrpc:'2.0'})+'\\n');
require('node:readline').createInterface({input:process.stdin}).on('line', line=>{
 const m=JSON.parse(line); fs.appendFileSync(path.join(__dirname,'requests.jsonl'),line+'\\n');
 const reply=result=>send({id:m.id,result});
 const fail=message=>send({id:m.id,error:{code:-32602,message}});
 if(m.method==='initialize') { reply({protocolVersion:1,agentCapabilities:{sessionCapabilities:{resume:{},delete:{},close:{},list:{}}}});return; }
 if(m.method==='session/new') { reply(session());return; }
 if(m.method==='session/resume') { model='provider/second';agent='plan';effort='max';reply(session());return; }
 if(m.method==='session/set_config_option') {
  if(m.params.configId==='model') { if(!choices.some(choice=>choice.value===m.params.value)){fail('Unknown model');return;}if(model!==m.params.value)effort='default';model=m.params.value; }
  if(m.params.configId==='mode') agent=m.params.value;
  if(m.params.configId==='effort') { const available=session().configOptions.find(c=>c.id==='effort');if(!available?.options.some(choice=>choice.value===m.params.value)){fail('Unsupported effort');return;}effort=m.params.value; }
  const result=session();delete result.sessionId;reply(result);return;
 }
 if(m.method==='session/delete'||m.method==='session/close') {reply({});return;}
 fail('Unexpected method '+m.method);
});
`;

async function fixture(script = protocol) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-opencode-options-"));
  directories.push(directory);
  const executable = path.join(directory, "cli.cjs");
  await writeFile(executable, script);
  return {
    executable,
    directory,
    requests: async () =>
      (await readFile(path.join(directory, "requests.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    async rpc() {
      const process = await OwnedProcess.start(executable, ["acp"], directory);
      processes.push(process);
      return new JsonTransport(process, "acp");
    },
  };
}

afterEach(async () => {
  for (const process of processes.splice(0)) await process.stop();
  for (const directory of directories.splice(0)) {
    if (
      path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir()) ||
      !path.basename(directory).startsWith("oint-opencode-options-")
    )
      throw new Error("Unexpected OpenCode test cleanup target");
    await rm(directory, { recursive: true, force: true });
  }
});

describe("OpenCode native configuration", () => {
  it("reads grouped model choices and each model's real variants, then deletes its empty session", async () => {
    const cli = await fixture();
    const options = await readOpenCodeOptions(cli.executable, cli.directory);
    expect(options.models.map((model) => model.id)).toEqual([
      "provider/first",
      "provider/second",
      "provider/plain",
    ]);
    expect(options.models.map((model) => model.reasoningEfforts)).toEqual([
      ["low", "high", "default"],
      ["medium", "max", "default"],
      [],
    ]);
    expect(options).toMatchObject({
      defaultModel: "provider/first",
      defaultReasoningEffort: "default",
      defaultAgent: "build",
      permissionModes: [],
      defaultPermission: "",
    });
    expect(options.agentModes?.map((agent) => agent.id)).toEqual(["build", "plan", "review"]);
    const requests = await cli.requests();
    expect(requests[0].params).toMatchObject({
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        elicitation: { form: {} },
      },
    });
    expect(requests[0].params).not.toHaveProperty("clientInfo");
    expect(requests.find((request) => request.method === "session/new").params).toEqual({
      cwd: cli.directory,
      mcpServers: [],
    });
    expect(requests.at(-1)).toMatchObject({
      method: "session/delete",
      params: { sessionId: "catalog-session" },
    });
    expect(requests.some((request) => request.method === "session/prompt")).toBe(false);
  }, 20_000);

  it("resets resumed model, primary agent and effort overrides to fresh directory defaults", async () => {
    const cli = await fixture();
    const rpc = await cli.rpc();
    await initializeOpenCode(rpc);
    const defaults = opencodeOptions(await rpc.request("session/new", { cwd: cli.directory }));
    const resumed = await rpc.request("session/resume", { sessionId: "catalog-session" });
    const configured = await configureOpenCode(
      rpc,
      "catalog-session",
      resumed,
      { model: "", permissionMode: "", reasoningEffort: "", agent: "" },
      defaults,
    );
    expect(opencodeOptions(configured)).toMatchObject({
      defaultModel: "provider/first",
      defaultAgent: "build",
      defaultReasoningEffort: "default",
    });
    expect(
      (await cli.requests())
        .filter((request) => request.method === "session/set_config_option")
        .map((request) => [request.params.configId, request.params.value]),
    ).toEqual([
      ["model", "provider/first"],
      ["mode", "build"],
      ["effort", "default"],
    ]);
  }, 20_000);

  it("validates effort after model selection and keeps primary agent selection separate from permissions", async () => {
    const cli = await fixture();
    const rpc = await cli.rpc();
    await initializeOpenCode(rpc);
    const session = await rpc.request("session/new", { cwd: cli.directory });
    const configured = await configureOpenCode(rpc, "catalog-session", session, {
      model: "provider/second",
      permissionMode: "",
      reasoningEffort: "max",
      agent: "review",
    });
    expect(opencodeOptions(configured)).toMatchObject({
      defaultModel: "provider/second",
      defaultAgent: "review",
      defaultReasoningEffort: "max",
      defaultPermission: "",
    });
    await expect(
      configureOpenCode(rpc, "catalog-session", configured, {
        model: "provider/plain",
        permissionMode: "",
        reasoningEffort: "max",
      }),
    ).rejects.toThrow("thought_level");
    await expect(
      configureOpenCode(rpc, "catalog-session", configured, {
        model: "",
        permissionMode: "plan",
      }),
    ).rejects.toThrow("权限");
  }, 20_000);

  it("resets a retained variant when reselecting the same resumed model", async () => {
    const cli = await fixture();
    const rpc = await cli.rpc();
    await initializeOpenCode(rpc);
    const resumed = await rpc.request("session/resume", { sessionId: "catalog-session" });
    const configured = await configureOpenCode(rpc, "catalog-session", resumed, {
      model: "provider/second",
      permissionMode: "",
    });
    expect(opencodeOptions(configured).defaultReasoningEffort).toBe("default");
    expect(
      (await cli.requests())
        .filter((request) => request.method === "session/set_config_option")
        .map((request) => [request.params.configId, request.params.value]),
    ).toEqual([
      ["model", "provider/second"],
      ["effort", "default"],
    ]);
  }, 20_000);

  it("validates model suffixes using the selected model's native variants and prefers exact model IDs", async () => {
    const cli = await fixture(
      protocol.replace(
        "const session =",
        "choices.push({value:'provider/team',name:'Short prefix'},{value:'provider/team/second',name:'Nested ID'},{value:'provider/second/max',name:'Exact ID'});const session =",
      ),
    );
    const rpc = await cli.rpc();
    await initializeOpenCode(rpc);
    const initial = await rpc.request("session/new", { cwd: cli.directory });
    const selected = await configureOpenCode(rpc, "catalog-session", initial, {
      model: "provider/team/second/max",
      permissionMode: "",
    });
    expect(opencodeOptions(selected)).toMatchObject({
      defaultModel: "provider/team/second",
      defaultReasoningEffort: "max",
    });
    const explicit = await configureOpenCode(rpc, "catalog-session", selected, {
      model: "provider/team/second/max",
      permissionMode: "",
      reasoningEffort: "medium",
    });
    expect(opencodeOptions(explicit).defaultReasoningEffort).toBe("medium");
    const exact = await configureOpenCode(rpc, "catalog-session", explicit, {
      model: "provider/second/max",
      permissionMode: "",
    });
    expect(opencodeOptions(exact)).toMatchObject({
      defaultModel: "provider/second/max",
      defaultReasoningEffort: "default",
    });
    await expect(
      configureOpenCode(rpc, "catalog-session", exact, {
        model: "provider/team/second/high",
        permissionMode: "",
      }),
    ).rejects.toThrow("thought_level: high");
    await expect(
      configureOpenCode(rpc, "catalog-session", exact, {
        model: "provider/unlisted/max",
        permissionMode: "",
      }),
    ).rejects.toThrow("model: provider/unlisted/max");
    expect(
      (await cli.requests())
        .filter((request) => request.method === "session/set_config_option")
        .slice(0, 2)
        .map((request) => [request.params.configId, request.params.value]),
    ).toEqual([
      ["model", "provider/team/second"],
      ["effort", "max"],
    ]);
  }, 20_000);

  it("normalizes a native model suffix only with matching native variant metadata", () => {
    const model = {
      id: "model",
      category: "model",
      type: "select",
      currentValue: "provider/team/second/max",
      options: [{ value: "provider/team/second", name: "Nested ID" }],
    };
    const effort = {
      id: "effort",
      category: "thought_level",
      type: "select",
      currentValue: "max",
      options: ["medium", "max", "default"].map((value) => ({ value, name: value })),
    };
    const normalized = opencodeOptions({ configOptions: [model, effort] });
    expect(normalized).toMatchObject({
      defaultModel: "provider/team/second",
      defaultReasoningEffort: "max",
    });
    expect(normalized.models[0]).toMatchObject({
      reasoningEfforts: ["medium", "max", "default"],
      defaultReasoningEffort: "max",
    });
    expect(opencodeOptions({ configOptions: [model] }).defaultModel).toBe(model.currentValue);
    expect(
      opencodeOptions({ configOptions: [model, { ...effort, currentValue: "" }] })
        .defaultReasoningEffort,
    ).toBe("max");
    model.options.push({ value: model.currentValue, name: "Exact ID" });
    expect(opencodeOptions({ configOptions: [model, effort] }).defaultModel).toBe(
      model.currentValue,
    );
    expect(
      opencodeOptions({ configOptions: [{ ...model, options: [] }, effort] }).defaultModel,
    ).toBe(model.currentValue);
  });

  it("bounds model-specific queries while retaining every native model without invented variants", async () => {
    const cli = await fixture(
      protocol.replace(
        "const session =",
        "choices.push(...Array.from({length:180},(_,i)=>({value:'provider/extra-'+i,name:'Extra '+i})));const session =",
      ),
    );
    const options = await readOpenCodeOptions(cli.executable, cli.directory);
    expect(options.models).toHaveLength(183);
    expect(options.models.at(-1)?.reasoningEfforts).toBeUndefined();
    const requests = await cli.requests();
    expect(
      requests.filter((request) => request.method === "session/set_config_option").length,
    ).toBeLessThanOrEqual(128);
    expect(requests.at(-1)?.method).toBe("session/delete");
  }, 20_000);

  it("closes its catalog session when the CLI cannot delete it", async () => {
    const cli = await fixture(protocol.replace("delete:{},", ""));
    await readOpenCodeOptions(cli.executable, cli.directory);
    const requests = await cli.requests();
    expect(requests.at(-1)).toMatchObject({
      method: "session/close",
      params: { sessionId: "catalog-session" },
    });
    expect(requests.some((request) => request.method === "session/delete")).toBe(false);
  }, 20_000);

  it("reports native authentication requirements with the supported terminal login command", async () => {
    const cli = await fixture(
      protocol.replace(
        "reply(session());return;",
        "send({id:m.id,error:{code:-32000,message:'Authentication required'}});return;",
      ),
    );
    await expect(readOpenCodeOptions(cli.executable, cli.directory)).rejects.toThrow(
      "opencode auth login",
    );
    expect((await cli.requests()).some((request) => request.method === "authenticate")).toBe(false);
  }, 20_000);
});
