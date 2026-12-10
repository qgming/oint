import { copyFile, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { query, resolveSettings, type Settings } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { executableCommand } from "./discovery";
import { configureMetadataScheduler, sharedMetadataScheduler } from "./metadata-scheduler";
import {
  claudePermissionModes,
  disposeBackendOptions,
  piReasoningEfforts,
  readBackendOptions,
} from "./options";

vi.mock("@anthropic-ai/claude-agent-sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@anthropic-ai/claude-agent-sdk")>()),
  query: vi.fn(),
  resolveSettings: vi.fn(),
}));

const directories: string[] = [];
async function fixture(script: string) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-options-"));
  directories.push(directory);
  const executable = path.join(directory, "cli.cjs");
  await writeFile(executable, script);
  vi.stubEnv("CODEX_HOME", path.join(directory, "codex-home"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(directory, "claude-home"));
  vi.stubEnv("PI_CODING_AGENT_DIR", path.join(directory, "pi-home"));
  vi.stubEnv("XDG_CONFIG_HOME", path.join(directory, "config-home"));
  vi.stubEnv("XDG_DATA_HOME", path.join(directory, "data-home"));
  return { executable, directory };
}
afterEach(async () => {
  disposeBackendOptions();
  await sharedMetadataScheduler().close();
  configureMetadataScheduler();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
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
if(process.argv.includes('--version')){process.stdout.write('codex-cli 0.174.0\\n');process.exit(0);}
fs.writeFileSync(path.join(__dirname,'args.json'),JSON.stringify(process.argv.slice(2)));
const send=(m)=>process.stdout.write(JSON.stringify(m)+'\\n');
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);fs.appendFileSync(path.join(__dirname,'requests.jsonl'),line+'\\n');
 const reply=result=>send({id:m.id,result});
 HANDLE
});
`;

describe("native model and permission discovery", () => {
  it("closes a pending Claude initialization when option discovery is disposed", async () => {
    const { executable, directory } = await fixture(
      "process.stdout.write('  --permission-mode <mode> Mode (choices: \"default\")');",
    );
    const close = vi.fn();
    vi.mocked(query).mockReturnValue({
      initializationResult: () => new Promise(() => {}),
      close,
    } as unknown as ReturnType<typeof query>);
    vi.mocked(resolveSettings).mockResolvedValue({
      effective: {},
      provenance: {},
      sources: [],
    });
    const request = readBackendOptions("claude", executable, directory);
    const rejected = request.catch((error: unknown) => error);
    await vi.waitFor(() => expect(query).toHaveBeenCalledOnce(), { timeout: 12_000 });
    await disposeBackendOptions();
    expect(await rejected).toMatchObject({ name: "AbortError" });
    expect(close).toHaveBeenCalledOnce();
  }, 20_000);

  it.each(["js", "mjs", "cjs", "native"])(
    "keeps the resolved executable for Claude %s catalog discovery in a project",
    async (extension) => {
      const script = `
if(process.argv.includes('--help')) process.stdout.write('  --permission-mode <mode> Mode (choices: "default", "plan")\\n  --model <model> Model');
else {process.stdout.write(JSON.stringify({execPath:process.execPath,cwd:process.cwd()})+'\\n');setInterval(()=>{},1000);}
`;
      const test = await fixture(script);
      let executable = process.execPath;
      if (extension !== "native") {
        executable = path.join(test.directory, `claude.${extension}`);
        await writeFile(executable, script);
      }
      await copyFile(process.execPath, path.join(test.directory, "node"));
      await copyFile(process.execPath, path.join(test.directory, "node.exe"));
      const resolved = await executableCommand(executable, []);
      let launched: { execPath: string; cwd: string } | undefined;
      const closed = vi.fn();
      vi.mocked(query).mockImplementation(({ options }) => {
        expect(options?.systemPrompt).toEqual({ type: "preset", preset: "claude_code" });
        const child = options!.spawnClaudeCodeProcess!({
          command: extension === "native" || extension === "cjs" ? executable : "node",
          args: extension === "native" ? ["-e", script] : extension === "cjs" ? [] : [executable],
          cwd: options!.cwd,
          env: process.env,
          signal: new AbortController().signal,
        });
        const initialized = new Promise<{ models: [] }>((resolve, reject) => {
          let output = "";
          child.stdout.on("data", (chunk) => {
            output += chunk.toString();
            if (output.includes("\n")) {
              launched = JSON.parse(output.trim());
              resolve({ models: [] });
            }
          });
          child.on("error", reject);
          child.on("exit", (code) => {
            if (!launched)
              reject(new Error(`Catalog process exited before initialization: ${code}`));
          });
        });
        return {
          initializationResult: () => initialized,
          close: closed,
        } as unknown as ReturnType<typeof query>;
      });
      vi.mocked(resolveSettings).mockResolvedValue({
        effective: {},
        provenance: {},
        sources: [],
      });
      await readBackendOptions("claude", executable, test.directory);
      expect(launched).toBeDefined();
      expect(await realpath(launched!.execPath)).toBe(await realpath(resolved.executable));
      expect(launched!.cwd).toBe(test.directory);
      expect(closed).toHaveBeenCalledOnce();
    },
    20_000,
  );

  it("reuses pending and completed discoveries, scopes projects and explicitly refreshes", async () => {
    const { executable, directory } = await fixture(
      protocol.replace(
        "HANDLE",
        `
      if(m.type==='get_available_models') send({id:m.id,type:'response',success:true,data:{models:[{provider:'native',id:'model',name:'Native model'}]}});
      if(m.type==='get_state') send({id:m.id,type:'response',success:true,data:{model:{provider:'native',id:'model'}}});
    `,
      ),
    );
    const [first, concurrent] = await Promise.all([
      readBackendOptions("pi", executable, directory),
      readBackendOptions("pi", executable, directory),
    ]);
    expect(concurrent).toEqual(first);
    expect(await readBackendOptions("pi", executable, directory)).toEqual(first);
    const countDiscoveries = async () =>
      (await readFile(path.join(directory, "requests.jsonl"), "utf8"))
        .split("\n")
        .filter((line) => line.includes('"get_available_models"')).length;
    expect(await countDiscoveries()).toBe(1);

    await readBackendOptions("pi", executable, os.tmpdir());
    expect(await countDiscoveries()).toBe(2);
    await readBackendOptions("pi", executable, directory, true);
    expect(await countDiscoveries()).toBe(3);
  }, 20_000);

  it("retries failed discovery and keeps the last successful catalog after a failed refresh", async () => {
    const { executable, directory } = await fixture(
      protocol.replace(
        "HANDLE",
        `
      const failed=fs.existsSync(path.join(__dirname,'fail'));
      if(m.type==='get_available_models') send({id:m.id,type:'response',success:!failed,...(failed?{error:'Catalog unavailable'}:{}),data:{models:[{provider:'native',id:'model'}]}});
      if(m.type==='get_state') send({id:m.id,type:'response',success:true,data:{}});
    `,
      ),
    );
    const failure = path.join(directory, "fail");
    await writeFile(failure, "");
    await expect(readBackendOptions("pi", executable, directory)).rejects.toThrow(
      "Catalog unavailable",
    );
    await rm(failure);
    const successful = await readBackendOptions("pi", executable, directory);
    expect(successful.models[0]?.id).toBe("native/model");

    await writeFile(failure, "");
    await expect(readBackendOptions("pi", executable, directory, true)).rejects.toThrow(
      "Catalog unavailable",
    );
    const retained = await readBackendOptions("pi", executable, directory);
    expect(retained.models).toEqual(successful.models);
    expect(retained.defaultModel).toBe(successful.defaultModel);
    expect(retained.metadata).toMatchObject({ stale: true, error: "Catalog unavailable" });
  }, 20_000);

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
      '  --permission-mode <mode> Permission mode\n      (choices: "auto", "manual", "default",\n       "plan", "new-native-mode")\n  --model <model> Next option';
    expect(claudePermissionModes(help).map((item) => item.id)).toEqual([
      "auto",
      "default",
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
      if(m.method==='configRequirements/read') reply({requirements:null});
      if(m.method==='experimentalFeature/list') reply({data:[]});
    `,
      ),
    );
    const result = await readBackendOptions("codex", executable, directory);
    expect(result.models.map((model) => model.id)).toEqual([
      "provider/first",
      "provider/second",
      "configured-model",
    ]);
    expect(result.permissionModes.map((mode) => mode.id)).toEqual(["custom-policy"]);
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
    expect(requests.find((request) => request.method === "initialize").params.clientInfo).toEqual({
      name: "codex-tui",
      version: "0.174.0",
    });
    expect(requests.find((request) => request.method === "config/read").params.cwd).toBe(directory);
    expect(
      requests.some((request) => ["thread/start", "turn/start"].includes(request.method)),
    ).toBe(false);
  }, 20_000);

  it("reads all feature pages and turns native permission tuples into supported presets", async () => {
    const { executable, directory } = await fixture(
      protocol.replace(
        "HANDLE",
        `
      if(m.method==='initialize') reply({});
      if(m.method==='model/list') reply({data:[{model:'native-model',displayName:'Native model',isDefault:true}]});
      if(m.method==='permissionProfile/list') reply(m.params.cursor ? {data:[{id:':danger-full-access',allowed:true},{id:'custom-policy',allowed:true}]} : {data:[{id:':read-only',allowed:true},{id:':workspace',allowed:true}],nextCursor:'profiles-2'});
      if(m.method==='config/read') reply({config:{default_permissions:':workspace',approval_policy:'on-request',approvals_reviewer:'auto_review'}});
      if(m.method==='configRequirements/read') reply({requirements:{allowedApprovalPolicies:['on-request','never'],allowedApprovalsReviewers:['user','auto_review']}});
      if(m.method==='experimentalFeature/list') reply(m.params.cursor ? {data:[{name:'guardian_approval',enabled:true}]} : {data:[{name:'unrelated',enabled:true}],nextCursor:'features-2'});
    `,
      ),
    );
    const result = await readBackendOptions("codex", executable, directory);
    expect(result.permissionModes.map((mode) => mode.id)).toEqual([
      ":ask-for-approval",
      ":approve-for-me",
      ":full-access",
      "custom-policy",
    ]);
    expect(result.defaultPermission).toBe(":approve-for-me");
    const requests = (await readFile(path.join(directory, "requests.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(
      requests
        .filter((request) => request.method === "experimentalFeature/list")
        .map((request) => request.params.cursor),
    ).toEqual([undefined, "features-2"]);
    expect(
      requests
        .filter((request) => request.method === "permissionProfile/list")
        .every((request) => request.params.cwd === directory),
    ).toBe(true);
    expect(
      requests.some((request) => ["thread/start", "turn/start"].includes(request.method)),
    ).toBe(false);
  }, 20_000);

  it.each([
    ["permissionProfile/list", []],
    ["configRequirements/read", ["custom-policy"]],
    ["experimentalFeature/list", [":ask-for-approval", ":full-access", "custom-policy"]],
  ])(
    "keeps model discovery working when %s is unsupported",
    async (unsupported, expected) => {
      const { executable, directory } = await fixture(
        protocol.replace(
          "HANDLE",
          `
      if(m.method===${JSON.stringify(unsupported)}) {send({id:m.id,error:{code:-32601,message:'Method not found'}});return;}
      if(m.method==='initialize') reply({});
      if(m.method==='model/list') reply({data:[{model:'native-model',displayName:'Native model',isDefault:true}]});
      if(m.method==='permissionProfile/list') reply({data:[{id:':workspace',allowed:true},{id:':danger-full-access',allowed:true},{id:'custom-policy',allowed:true}]});
      if(m.method==='config/read') reply({config:{}});
      if(m.method==='configRequirements/read') reply({requirements:null});
      if(m.method==='experimentalFeature/list') reply({data:[{name:'guardian_approval',enabled:true}]});
    `,
        ),
      );
      const result = await readBackendOptions("codex", executable, directory);
      expect(result.models).toContainEqual(expect.objectContaining({ id: "native-model" }));
      expect(result.permissionModes.map((mode) => mode.id)).toEqual(expected);
      expect(result.defaultPermission).toBe("");
    },
    20_000,
  );

  it.each([
    [{}, true, true],
    [{ disableAutoMode: "disable" }, true, false],
    [{ permissions: { disableAutoMode: "disable" } }, true, false],
    [{}, false, false],
    [{}, undefined, false],
    [{ permissions: { disableBypassPermissionsMode: "disable" } }, true, true],
  ] as [Settings, boolean | undefined, boolean][])(
    "filters Claude auto mode by native policy %j and model capability %s",
    async (settings, supportsAutoMode, available) => {
      const { executable, directory } = await fixture(
        `process.stdout.write('  --permission-mode <mode> Mode (choices: "manual", "default", "auto", "bypassPermissions", "plan")\\n  --model <model> Model');`,
      );
      const closed = vi.fn();
      vi.mocked(query).mockReturnValue({
        initializationResult: async () => ({
          models: [
            { value: "default", displayName: "Default", resolvedModel: "native-model" },
            {
              value: "native-model",
              displayName: "Native model",
              description: "Native model description",
              supportsAutoMode,
            },
          ],
        }),
        close: closed,
      } as unknown as ReturnType<typeof query>);
      vi.mocked(resolveSettings).mockResolvedValue({
        effective: { permissions: { defaultMode: "manual" }, ...settings } as unknown as Settings,
        provenance: {},
        sources: [],
      });
      const result = await readBackendOptions("claude", executable, directory);
      expect(result.permissionModes.map((mode) => mode.id)).toContain("default");
      expect(result.permissionModes.filter((mode) => mode.id === "default")).toHaveLength(1);
      expect(result.permissionModes.some((mode) => mode.id === "auto")).toBe(available);
      expect(result.permissionModes.some((mode) => mode.id === "bypassPermissions")).toBe(
        settings.permissions?.disableBypassPermissionsMode !== "disable",
      );
      expect(result.models[0]?.supportsAutoMode).toBe(supportsAutoMode);
      expect(result.defaultPermission).toBe("default");
      expect(closed).toHaveBeenCalledOnce();
    },
    20_000,
  );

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
