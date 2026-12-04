import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { claudePermissionModes, piReasoningEfforts, readBackendOptions } from "./options";

const directories: string[] = [];
async function fixture(script: string) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-options-"));
  directories.push(directory);
  const executable = path.join(directory, "cli.cjs");
  await writeFile(executable, script);
  return { executable, directory };
}
afterEach(async () => {
  for (const directory of directories.splice(0)) {
    if (
      path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir()) ||
      !path.basename(directory).startsWith("oint-options-")
    )
      throw new Error("Unexpected options test cleanup target");
    await rm(directory, { recursive: true, force: true });
  }
});

const protocol = `
const fs=require('node:fs');const path=require('node:path');
fs.writeFileSync(path.join(__dirname,'args.json'),JSON.stringify(process.argv.slice(2)));
const send=(m)=>process.stdout.write(JSON.stringify(m)+'\\n');
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);fs.appendFileSync(path.join(__dirname,'requests.jsonl'),line+'\\n');
 const reply=result=>send({id:m.id,result});
 HANDLE
});
`;

describe("native model and permission discovery", () => {
  it("derives Pi thinking levels only from native model capabilities", () => {
    expect(piReasoningEfforts({ reasoning: false })).toEqual([]);
    expect(piReasoningEfforts({ reasoning: true })).toEqual([
      "off",
      "minimal",
      "low",
      "medium",
      "high",
    ]);
    expect(
      piReasoningEfforts({
        reasoning: true,
        thinkingLevelMap: { minimal: null, xhigh: "xhigh", max: "max" },
      }),
    ).toEqual(["off", "low", "medium", "high", "xhigh", "max"]);
  });
  it("uses only the permission modes advertised by the installed Claude executable", () => {
    const help =
      '  --permission-mode <mode> Permission mode\n      (choices: "auto", "manual",\n       "plan", "new-native-mode")\n  --model <model> Next option';
    expect(claudePermissionModes(help).map((item) => item.id)).toEqual([
      "auto",
      "manual",
      "plan",
      "new-native-mode",
    ]);
    expect(claudePermissionModes("unrelated help")).toEqual([]);
  });

  it("reads paginated Codex catalogs and project configuration without starting a thread", async () => {
    const { executable, directory } = await fixture(
      protocol.replace(
        "HANDLE",
        `
      if(m.method==='initialize') reply({});
      if(m.method==='model/list') reply(m.params.cursor ? {data:[{id:'second',model:'provider/second',displayName:'Second'}]} : {data:[{id:'first',model:'provider/first',displayName:'First',isDefault:true,supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'high'}],defaultReasoningEffort:'high'}],nextCursor:'models-2'});
      if(m.method==='permissionProfile/list') reply({data:[{id:':read-only',allowed:true},{id:'custom-policy',allowed:true,description:'Project policy'},{id:':danger-full-access',allowed:false}]});
      if(m.method==='config/read') reply({config:{model:'configured-model',sandbox_mode:'read-only',approval_policy:'untrusted'}});
    `,
      ),
    );
    const result = await readBackendOptions("codex", executable, directory);
    expect(result.models.map((model) => model.id)).toEqual([
      "provider/first",
      "provider/second",
      "configured-model",
    ]);
    expect(result.permissionModes.map((mode) => mode.id)).toEqual([":read-only", "custom-policy"]);
    expect(result.defaultModel).toBe("configured-model");
    expect(result.models[0]).toMatchObject({
      reasoningEfforts: ["low", "high"],
      defaultReasoningEffort: "high",
    });
    expect(result.defaultPermission).toBe("read-only · untrusted");
    const requests = (await readFile(path.join(directory, "requests.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(requests.find((request) => request.method === "config/read").params.cwd).toBe(directory);
    expect(
      requests.some((request) => ["thread/start", "turn/start"].includes(request.method)),
    ).toBe(false);
  }, 20_000);

  it("retains Pi provider identity and native defaults without fabricating permission modes", async () => {
    const { executable, directory } = await fixture(
      protocol.replace(
        "HANDLE",
        `
      if(m.type==='get_available_models') send({id:m.id,type:'response',success:true,data:{models:[{provider:'a',id:'same',name:'Model A'},{provider:'b',id:'same',name:'Model B',headers:{Authorization:'must-not-return'}}]}});
      if(m.type==='get_state') send({id:m.id,type:'response',success:true,data:{model:{provider:'b',id:'same',name:'Model B'}}});
    `,
      ),
    );
    const result = await readBackendOptions("pi", executable, directory);
    expect(result.models.map((model) => model.id)).toEqual(["a/same", "b/same"]);
    expect(result.defaultModel).toBe("b/same");
    expect(result.permissionModes).toEqual([]);
    expect(JSON.stringify(result)).not.toContain("must-not-return");
    const args = JSON.parse(await readFile(path.join(directory, "args.json"), "utf8"));
    expect(args).toContain("--no-session");
    expect(args).not.toContain("--model");
    const requests = await readFile(path.join(directory, "requests.jsonl"), "utf8");
    expect(requests).not.toContain('"prompt"');
  }, 20_000);
});
