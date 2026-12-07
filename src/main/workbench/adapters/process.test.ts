import { type ChildProcess, spawn } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JsonLines, JsonTransport, OwnedProcess, ownedWindowsCommand, timeout } from "./process";

const directories: string[] = [];
const processes: OwnedProcess[] = [];
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const process of processes.splice(0)) await process.stop().catch(() => undefined);
  for (const directory of directories.splice(0)) {
    if (
      path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir()) ||
      !/^oint-(?:process-test|orphan-test|pause-loss|owner-loss|system-shadow)-/.test(
        path.basename(directory),
      )
    )
      throw new Error("Invalid test cleanup target");
    await rm(directory, { recursive: true, force: true });
  }
});

describe("native process ownership", () => {
  it("passes CLI arguments and provider environments intact through the owned process", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "oint-process-test-"));
    directories.push(directory);
    const environment = {
      ANTHROPIC_BASE_URL: "http://127.0.0.1:3164/claude",
      ANTHROPIC_CUSTOM_HEADERS: "X-Native: fixture",
      OPENAI_BASE_URL: "http://127.0.0.1:3164/codex",
      GEMINI_API_KEY: "fixture-key",
      GOOGLE_GEMINI_BASE_URL: "http://127.0.0.1:3164/gemini",
      PI_CODING_AGENT_DIR: path.join(directory, "pi-config"),
      OPENCODE_CONFIG_CONTENT:
        '{"provider":{"fixture":{"options":{"headers":{"X-Native":"fixture"}}}}}',
      HTTPS_PROXY: "http://127.0.0.1:8080",
      NO_PROXY: "localhost,127.0.0.1",
    };
    for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value);
    vi.stubEnv("ELECTRON_RUN_AS_NODE", "1");
    const executable = path.join(directory, "cli.cjs");
    await writeFile(
      executable,
      `const names=${JSON.stringify(Object.keys(environment))};require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);console.log(JSON.stringify({id:m.id,result:{args:process.argv.slice(2),env:Object.fromEntries(names.map(name=>[name,process.env[name]])),electron:process.env.ELECTRON_RUN_AS_NODE??null}}));});`,
    );
    for (const args of [["app-server", "--listen", "stdio://"], ["--mode", "rpc"], ["acp"]]) {
      const child = await OwnedProcess.start(executable, args, directory);
      processes.push(child);
      expect(await new JsonTransport(child, "jsonrpc").request("environment")).toEqual({
        args,
        env: environment,
        electron: null,
      });
      await child.stop();
    }
  }, 20_000);

  it("splits only LF and preserves fragmented unicode and multiple messages", () => {
    const messages: unknown[] = [];
    const invalid: string[] = [];
    const parser = new JsonLines(
      (value) => messages.push(value),
      (line) => invalid.push(line),
    );
    const data = Buffer.from('{"text":"中文😀\u2028next"}\r\n{"id":2}\nnotice\n');
    for (let index = 0; index < data.length; index += 2)
      parser.push(data.subarray(index, index + 2));
    expect(messages).toEqual([{ text: "中文😀\u2028next" }, { id: 2 }]);
    expect(invalid).toEqual(["notice"]);
  });

  it("correlates JSON-RPC replies and fails pending requests on process exit", async () => {
    const script = `let buffer='';process.stdin.on('data',data=>{buffer+=data;let end;while((end=buffer.indexOf('\\n'))>=0){const frame=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);if(frame.method==='exit'){process.exit(0)}else process.stdout.write(JSON.stringify({id:frame.id,result:{method:frame.method}})+'\\n')}});`;
    const child = await OwnedProcess.start(process.execPath, ["-e", script], os.tmpdir());
    processes.push(child);
    const transport = new JsonTransport(child, "jsonrpc");
    expect(await transport.request("hello")).toEqual({ method: "hello" });
    await expect(transport.request("exit")).rejects.toThrow("CLI 已退出");
  });

  it.skipIf(process.platform !== "win32")(
    "ignores a powershell executable planted in the project working directory",
    async () => {
      const directory = await mkdtemp(path.join(os.tmpdir(), "oint-system-shadow-"));
      directories.push(directory);
      // A real executable in cwd used to replace our system launcher before the
      // configured CLI or its permission settings could even be consulted.
      await copyFile(process.execPath, path.join(directory, "powershell.exe"));
      const script = `process.stdin.on('data',data=>{const frame=JSON.parse(String(data));process.stdout.write(JSON.stringify({id:frame.id,result:{trusted:true}})+'\\n')});`;
      const child = await OwnedProcess.start(process.execPath, ["-e", script], directory);
      processes.push(child);
      const transport = new JsonTransport(child, "jsonrpc");
      expect(await transport.request("hello")).toEqual({ trusted: true });
    },
    20_000,
  );

  it("shares an in-flight stop but retries cleanup after a transient failure", async () => {
    const child = await OwnedProcess.start(
      process.execPath,
      ["-e", "setInterval(()=>{},1000)"],
      os.tmpdir(),
    );
    processes.push(child);
    const original = Reflect.get(child, "stopTree") as () => Promise<void>;
    const cleanup = vi
      .fn()
      .mockRejectedValueOnce(new Error("temporary cleanup failure"))
      .mockImplementation(() => original.call(child));
    Reflect.set(child, "stopTree", cleanup);
    const first = child.stop();
    expect(child.stop()).toBe(first);
    await expect(first).rejects.toThrow("temporary cleanup failure");
    const retry = child.stop();
    expect(retry).not.toBe(first);
    await retry;
    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(child.stop()).toBe(retry);
  }, 20_000);

  it("suspends the owned root and descendant, resumes both, and kills while suspended", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "oint-process-test-"));
    directories.push(directory);
    const heartbeat = path.join(directory, "heartbeat");
    const descendant = `const fs=require('fs');setInterval(()=>fs.appendFileSync(process.argv[1],'c'),20);`;
    const root = `const fs=require('fs');const cp=require('child_process');cp.spawn(process.execPath,['-e',${JSON.stringify(descendant)},process.argv[1]],{stdio:'ignore',windowsHide:true});setInterval(()=>fs.appendFileSync(process.argv[1],'p'),20);`;
    const child = await OwnedProcess.start(process.execPath, ["-e", root, heartbeat], directory);
    processes.push(child);
    for (let index = 0; index < 100; index++) {
      if ((await readFile(heartbeat, "utf8").catch(() => "")).includes("c")) break;
      await delay(50);
    }
    const before = await readFile(heartbeat, "utf8");
    expect(before).toContain("p");
    expect(before).toContain("c");
    const resume = await child.pause();
    const frozen = await readFile(heartbeat, "utf8");
    await delay(180);
    expect(await readFile(heartbeat, "utf8")).toBe(frozen);
    await resume();
    await delay(180);
    expect((await readFile(heartbeat, "utf8")).length).toBeGreaterThan(frozen.length);
    await child.pause();
    const kill = vi.spyOn(process, "kill");
    try {
      await child.stop();
      expect(kill.mock.calls.some(([, signal]) => signal === "SIGCONT")).toBe(false);
    } finally {
      kill.mockRestore();
    }
    const stopped = await readFile(heartbeat, "utf8");
    await delay(120);
    expect(await readFile(heartbeat, "utf8")).toBe(stopped);
    expect(child.child.exitCode !== null || child.child.signalCode !== null).toBe(true);
  }, 45_000);

  it.skipIf(process.platform !== "win32")(
    "contains orphaned detached grandchildren in its Windows job",
    async () => {
      const directory = await mkdtemp(path.join(os.tmpdir(), "oint-orphan-test-"));
      directories.push(directory);
      const heartbeat = path.join(directory, "heartbeat");
      const grandchild = `const fs=require('fs');setInterval(()=>fs.appendFileSync(process.argv[1],'g'),20);`;
      const transient = `require('child_process').spawn(process.execPath,['-e',${JSON.stringify(grandchild)},process.argv[1]],{stdio:'ignore',detached:true,windowsHide:true}).unref();`;
      const root = `require('child_process').spawn(process.execPath,['-e',${JSON.stringify(transient)},process.argv[1]],{stdio:'ignore',windowsHide:true});setInterval(()=>{},1000);`;
      const child = await OwnedProcess.start(process.execPath, ["-e", root, heartbeat], directory);
      processes.push(child);
      for (let index = 0; index < 100; index++) {
        if ((await readFile(heartbeat, "utf8").catch(() => "")).length > 4) break;
        await delay(50);
      }
      const resume = await child.pause();
      const frozen = await readFile(heartbeat, "utf8");
      await delay(160);
      expect(await readFile(heartbeat, "utf8")).toBe(frozen);
      await resume();
      await delay(120);
      expect((await readFile(heartbeat, "utf8")).length).toBeGreaterThan(frozen.length);
      await child.stop();
      const stopped = await readFile(heartbeat, "utf8");
      await delay(160);
      expect(await readFile(heartbeat, "utf8")).toBe(stopped);
    },
    30_000,
  );

  it.skipIf(process.platform !== "win32")(
    "fails closed when its suspension helper is forcibly lost",
    async () => {
      const directory = await mkdtemp(path.join(os.tmpdir(), "oint-pause-loss-"));
      directories.push(directory);
      const heartbeat = path.join(directory, "heartbeat");
      const script = `const fs=require('fs');setInterval(()=>fs.appendFileSync(process.argv[1],'p'),20);`;
      const child = await OwnedProcess.start(
        process.execPath,
        ["-e", script, heartbeat],
        directory,
      );
      processes.push(child);
      for (let index = 0; index < 100; index++) {
        if ((await readFile(heartbeat, "utf8").catch(() => "")).length > 2) break;
        await delay(50);
      }
      await child.pause();
      const frozen = await readFile(heartbeat, "utf8");
      const rejected = expect(child.pauseLost.promise).rejects.toThrow("暂停 CLI 失败");
      const helper = Reflect.get(child, "pauseHelper") as ChildProcess;
      helper.kill("SIGKILL");
      await rejected;
      await child.stop();
      await delay(120);
      expect(await readFile(heartbeat, "utf8")).toBe(frozen);
    },
    25_000,
  );

  it.skipIf(process.platform !== "win32")(
    "kills CLI and descendants when their Oint owner crashes",
    async () => {
      const directory = await mkdtemp(path.join(os.tmpdir(), "oint-owner-loss-"));
      directories.push(directory);
      const heartbeat = path.join(directory, "heartbeat");
      // A disposable middle process stands in for Electron main. Never terminate
      // the real test runner/agent. The native job watches this exact process handle.
      const owner = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
        windowsHide: true,
        stdio: "ignore",
      });
      const script = `const fs=require('fs');setInterval(()=>fs.appendFileSync(process.argv[1],'p'),20);`;
      const command = ownedWindowsCommand(
        process.execPath,
        ["-e", script, heartbeat],
        directory,
        owner.pid!,
      );
      const child = new OwnedProcess(
        spawn(command.executable, command.args, {
          cwd: directory,
          windowsHide: true,
          stdio: "pipe",
        }),
      );
      processes.push(child);
      try {
        for (let index = 0; index < 100; index++) {
          if ((await readFile(heartbeat, "utf8").catch(() => "")).length > 2) break;
          await delay(50);
        }
        owner.kill("SIGKILL");
        await timeout(child.exited.promise, 10_000, "Owner death did not stop CLI");
        const stopped = await readFile(heartbeat, "utf8");
        await delay(120);
        expect(await readFile(heartbeat, "utf8")).toBe(stopped);
      } finally {
        owner.kill("SIGKILL");
      }
    },
    20_000,
  );
});
