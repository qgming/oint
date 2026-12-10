import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BackendInfo } from "@/shared/workbench";
import { startAntigravity } from "./adapters/antigravity-launch";
import { initializeCodex } from "./adapters/codex-protocol";
import type { JsonTransport } from "./adapters/process";
import { disposeBackendCommands, readBackendCommands } from "./commands";
import { readMagpieAntigravityConfiguration } from "./magpie";

const directories: string[] = [];
const controllers: AbortController[] = [];
const pending: Promise<unknown>[] = [];

afterEach(async () => {
  for (const controller of controllers.splice(0)) controller.abort();
  await disposeBackendCommands();
  await Promise.allSettled(pending.splice(0));
  for (const directory of directories.splice(0)) {
    const resolved = path.resolve(directory);
    if (
      path.dirname(resolved) !== path.resolve(os.tmpdir()) ||
      !path.basename(resolved).startsWith("oint-native-cancel-")
    )
      throw new Error("Unexpected native metadata cancellation cleanup target");
    await rm(resolved, { recursive: true, force: true });
  }
});

async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-native-cancel-"));
  directories.push(directory);
  const helper = path.join(directory, "blocked.cjs");
  const native = path.join(directory, "native.cjs");
  const marker = path.join(directory, "ready.json");
  const nativeMarker = path.join(directory, "native-started");
  await writeFile(
    helper,
    String.raw`const fs=require('node:fs'),path=require('node:path');fs.writeFileSync(path.join(__dirname,'ready.json'),JSON.stringify({pid:process.pid,args:process.argv.slice(2)}));process.stdout.write('GEMINI_API_KEY=private-cancellation-fixture\nGOOGLE_GEMINI_BASE_URL=http://localhost:1234/\n');process.stderr.write('private-cancellation-fixture');setInterval(()=>{},1000);`,
  );
  await writeFile(
    native,
    `require('node:fs').writeFileSync(require('node:path').join(__dirname,'native-started'),String(process.pid));setInterval(()=>{},1000);`,
  );
  return { directory, helper, native, marker, nativeMarker };
}

function controller() {
  const value = new AbortController();
  controllers.push(value);
  return value;
}

function outcome(value: Promise<unknown>) {
  const settled = value.then(
    () => undefined,
    (error: unknown) => error,
  );
  pending.push(settled);
  return settled;
}

async function ready(marker: string) {
  let result: { pid: number; args: string[] } | undefined;
  await vi.waitFor(
    async () => {
      result = JSON.parse(await readFile(marker, "utf8"));
      expect(result?.pid).toBeGreaterThan(0);
    },
    { timeout: 10_000 },
  );
  if (!result) throw new Error("Fixture did not start");
  return result;
}

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

describe("native metadata process cancellation", () => {
  it("waits for the real Magpie helper to close and hides credential-bearing output", async () => {
    const test = await fixture();
    const abort = controller();
    const result = outcome(
      readMagpieAntigravityConfiguration(
        { launchMode: "magpie", magpieExecutable: test.helper },
        test.directory,
        abort.signal,
      ),
    );
    const process = await ready(test.marker);
    expect(process.args).toEqual(["agy", "env"]);
    abort.abort();
    const error = await result;
    expect(error).toMatchObject({ name: "AbortError" });
    expect(String(error)).not.toContain("private-cancellation-fixture");
    expect(alive(process.pid)).toBe(false);
  }, 20_000);

  it("cancels Magpie before an Antigravity ACP process can start", async () => {
    const test = await fixture();
    const abort = controller();
    const result = outcome(
      startAntigravity(
        test.native,
        test.directory,
        { launchMode: "magpie", magpieExecutable: test.helper },
        "",
        false,
        abort.signal,
      ),
    );
    const process = await ready(test.marker);
    abort.abort();
    expect(await result).toMatchObject({ name: "AbortError" });
    expect(alive(process.pid)).toBe(false);
    await expect(readFile(test.nativeMarker, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  }, 20_000);

  it("drains a cancelled Codex version helper before sending initialization", async () => {
    const test = await fixture();
    const abort = controller();
    const request = vi.fn();
    const rpc = { request } as unknown as JsonTransport;
    const result = outcome(
      initializeCodex(rpc, test.helper, test.directory, undefined, abort.signal),
    );
    const process = await ready(test.marker);
    expect(process.args).toEqual(["--version"]);
    abort.abort();
    expect(await result).toBeInstanceOf(Error);
    expect(alive(process.pid)).toBe(false);
    expect(request).not.toHaveBeenCalled();
  }, 20_000);

  it("command disposal also drains a Magpie query that has not yet created an owned CLI", async () => {
    const test = await fixture();
    const info: BackendInfo = {
      id: "antigravity",
      label: "Antigravity fixture",
      path: test.native,
      version: "1.5.24",
      available: true,
      launchMode: "magpie",
      magpieExecutable: test.helper,
      capabilities: { images: true, resume: true, delegation: true },
    };
    const result = outcome(readBackendCommands("antigravity", info, test.directory));
    const process = await ready(test.marker);
    await disposeBackendCommands();
    expect(await result).toMatchObject({ name: "AbortError" });
    expect(alive(process.pid)).toBe(false);
    await expect(readFile(test.nativeMarker, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  }, 20_000);
});
