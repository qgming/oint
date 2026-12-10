import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type AgentCommandCatalogUpdate,
  type BackendId,
  type BackendInfo,
  backendCommandCatalogIdentity,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import { OwnedProcess } from "./adapters/process";
import {
  disposeBackendCommands,
  readBackendCommands,
  subscribeBackendCommands,
  syncBackendCommandSources,
} from "./commands";

const directories: string[] = [];
const subscriptions: (() => void)[] = [];
afterEach(async () => {
  for (const unsubscribe of subscriptions.splice(0)) unsubscribe();
  await disposeBackendCommands();
  vi.unstubAllEnvs();
  for (const directory of directories.splice(0)) {
    const resolved = path.resolve(directory);
    if (
      path.dirname(resolved) !== path.resolve(os.tmpdir()) ||
      !path.basename(resolved).startsWith("oint-commands-test-")
    )
      throw new Error("Unexpected fixture path");
    await rm(resolved, { recursive: true, force: true });
  }
});

async function fixture(id: BackendId, script: string) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-commands-test-"));
  directories.push(directory);
  const executable = path.join(directory, "cli.cjs");
  await writeFile(executable, script);
  const info: BackendInfo = {
    id,
    label: id,
    path: executable,
    available: true,
    version: "fixture",
    capabilities: { images: true, resume: true, delegation: true },
  };
  return {
    directory,
    info,
    requests: async () =>
      (await readFile(path.join(directory, "requests.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
  };
}

describe("native command discovery", () => {
  it("retries an unconfirmed native cleanup when disposal runs later", async () => {
    const test = await fixture(
      "pi",
      `const fs=require('node:fs'),path=require('node:path');fs.writeFileSync(path.join(__dirname,'pid'),String(process.pid));require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);process.stdout.write(JSON.stringify({id:m.id,type:'response',success:true,data:{commands:[]}})+'\\n');});`,
    );
    const stop = vi
      .spyOn(OwnedProcess.prototype, "stop")
      .mockRejectedValueOnce(new Error("Temporary cleanup failure"));
    try {
      await expect(readBackendCommands("pi", test.info, test.directory)).rejects.toThrow(
        "Temporary cleanup failure",
      );
      expect(stop).toHaveBeenCalledTimes(1);
      const pid = Number(await readFile(path.join(test.directory, "pid"), "utf8"));
      await disposeBackendCommands();
      expect(stop).toHaveBeenCalledTimes(2);
      expect(() => process.kill(pid, 0)).toThrow();
    } finally {
      stop.mockRestore();
    }
  }, 20_000);

  it.each(["antigravity", "opencode"] as BackendId[])(
    "buffers early and delayed ACP command lists for %s and cleans only the probe session",
    async (id) => {
      for (const delayed of [false, true]) {
        const test = await fixture(
          id,
          `
        const fs=require('node:fs'),path=require('node:path');
        const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');
        require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
          const m=JSON.parse(line);fs.appendFileSync(path.join(__dirname,'requests.jsonl'),line+'\\n');
          if(m.method==='initialize')send({id:m.id,result:{protocolVersion:1,agentCapabilities:{sessionCapabilities:{delete:{}}}}});
          if(m.method==='session/new'){
            send({method:'session/update',params:{sessionId:'foreign',update:{sessionUpdate:'available_commands_update',availableCommands:[{name:'foreign'}]}}});
            const update=()=>send({method:'session/update',params:{sessionId:'owned-probe',update:{sessionUpdate:'available_commands_update',availableCommands:[{name:'actual',description:'Actual CLI command',input:{hint:'[file]'}}]}}});
            ${delayed ? "send({id:m.id,result:{sessionId:'owned-probe'}});setTimeout(update,60);" : "update();send({id:m.id,result:{sessionId:'owned-probe'}});"}
          }
          if(m.method==='session/delete')send({id:m.id,result:{}});
        });`,
        );
        const catalog = await readBackendCommands(id, test.info, test.directory);
        expect(catalog.commands).toMatchObject([
          { invocation: "/actual", description: "Actual CLI command", argumentHint: "[file]" },
        ]);
        const requests = await test.requests();
        expect(requests.map((request) => request.method)).toEqual([
          "initialize",
          "session/new",
          "session/delete",
        ]);
        expect(requests.at(-1).params).toEqual({ sessionId: "owned-probe" });
      }
    },
    20_000,
  );

  it("coalesces native reads, caches by project and supports explicit refresh", async () => {
    const test = await fixture(
      "pi",
      `
      const fs=require('node:fs'),path=require('node:path');
      require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
        const m=JSON.parse(line);fs.appendFileSync(path.join(__dirname,'requests.jsonl'),line+'\\n');
        if(m.type==='get_commands')process.stdout.write(JSON.stringify({id:m.id,type:'response',success:true,data:{commands:[{name:'native',source:'extension'}]}})+'\\n');
      });`,
    );
    const [first, second] = await Promise.all([
      readBackendCommands("pi", test.info, test.directory),
      readBackendCommands("pi", test.info, test.directory),
    ]);
    expect(first).toEqual(second);
    await readBackendCommands("pi", test.info, test.directory);
    expect(await test.requests()).toHaveLength(1);
    await readBackendCommands("pi", test.info, test.directory, true);
    expect((await test.requests()).map((request) => request.type)).toEqual([
      "get_commands",
      "get_commands",
    ]);
  }, 20_000);

  it("runs one forced refresh after an in-flight preload and merges repeated refreshes", async () => {
    const test = await fixture(
      "pi",
      `
      const fs=require('node:fs'),path=require('node:path');
      require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
        const m=JSON.parse(line),log=path.join(__dirname,'requests.jsonl');
        fs.appendFileSync(log,line+'\\n');
        const count=fs.readFileSync(log,'utf8').trim().split('\\n').length;
        const send=name=>process.stdout.write(JSON.stringify({id:m.id,type:'response',success:true,data:{commands:[{name,source:'extension'}]}})+'\\n');
        if(count===1){
          const timer=setInterval(()=>{if(fs.existsSync(path.join(__dirname,'release'))){clearInterval(timer);send('old');}},20);
        }else send('fresh');
      });`,
    );
    const preload = readBackendCommands("pi", test.info, test.directory);
    await vi.waitFor(async () => expect(await test.requests()).toHaveLength(1), {
      timeout: 10_000,
    });
    const refresh = readBackendCommands("pi", test.info, test.directory, true);
    const duplicate = readBackendCommands("pi", test.info, test.directory, true);
    await delay(100);
    expect(await test.requests()).toHaveLength(1);
    await writeFile(path.join(test.directory, "release"), "ready");
    expect((await preload).commands[0]?.invocation).toBe("/old");
    const [refreshed, repeated] = await Promise.all([refresh, duplicate]);
    expect(refreshed.commands[0]?.invocation).toBe("/fresh");
    expect(repeated).toEqual(refreshed);
    expect(await readBackendCommands("pi", test.info, test.directory)).toEqual(refreshed);
    expect(await test.requests()).toHaveLength(2);
  }, 30_000);

  it("refreshes changed native resources in the background and stops obsolete CLI watchers", async () => {
    const test = await fixture(
      "pi",
      `
      const fs=require('node:fs'),path=require('node:path');
      require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
        const m=JSON.parse(line);fs.appendFileSync(path.join(__dirname,'requests.jsonl'),line+'\\n');
        if(m.type==='get_commands'){
          const file=path.join(process.cwd(),'.pi','prompts','native.md');
          const name=fs.readFileSync(file,'utf8').trim();
          process.stdout.write(JSON.stringify({id:m.id,type:'response',success:true,data:{commands:[{name,source:'prompt',sourceInfo:{scope:'project',path:file}}]}})+'\\n');
        }
      });`,
    );
    const prompts = path.join(test.directory, ".pi", "prompts");
    const resource = path.join(prompts, "native.md");
    await mkdir(prompts, { recursive: true });
    await writeFile(resource, "before");
    // Watch only the temporary CLI home, never the developer's actual configuration.
    vi.stubEnv("PI_CODING_AGENT_DIR", path.join(test.directory, "pi-home"));
    const updates: AgentCommandCatalogUpdate[] = [];
    subscriptions.push(subscribeBackendCommands((update) => updates.push(update)));
    expect(
      (await readBackendCommands("pi", test.info, test.directory)).commands[0]?.invocation,
    ).toBe("/before");
    await writeFile(resource, "after");
    await vi.waitFor(() => expect(updates.at(-1)?.catalog.commands[0]?.invocation).toBe("/after"), {
      timeout: 15_000,
    });
    expect(updates.at(-1)?.identity).toBe(backendCommandCatalogIdentity(test.info, test.directory));
    expect(
      (await readBackendCommands("pi", test.info, test.directory)).commands[0]?.invocation,
    ).toBe("/after");
    expect((await test.requests()).map((request) => request.type)).toEqual([
      "get_commands",
      "get_commands",
    ]);
    syncBackendCommandSources({
      backends: [{ ...test.info, version: "next-version" }],
      projects: [{ id: "project", name: "Test", createdAt: 1, path: test.directory }],
      sessions: [],
      settings: {
        theme: "system",
        language: "en-US",
        backends: {
          claude: { executable: "", model: "", permissionMode: "" },
          codex: { executable: "", model: "", permissionMode: "" },
          pi: { enabled: true, executable: "", model: "", permissionMode: "" },
          antigravity: { executable: "", model: "", permissionMode: "" },
          opencode: { executable: "", model: "", permissionMode: "" },
        },
      },
    } as Pick<WorkbenchSnapshot, "backends" | "projects" | "sessions" | "settings">);
    const count = updates.length;
    await writeFile(resource, "obsolete");
    await delay(1000);
    expect(await test.requests()).toHaveLength(2);
    expect(updates).toHaveLength(count);
    expect(
      updates.filter(
        (update) =>
          update.catalog.commands[0]?.invocation === "/after" &&
          update.catalog.metadata?.refreshing !== true,
      ),
    ).toHaveLength(1);
  }, 30_000);
});
