import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { readCodexSessionTitles } from "./codex";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) {
    if (
      path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir()) ||
      !path.basename(directory).startsWith("oint-codex-identity-")
    )
      throw new Error("Unexpected Codex identity test cleanup target");
    await rm(directory, { recursive: true, force: true });
  }
});

it("uses the installed Codex version after an in-place upgrade, never Oint's version", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-codex-identity-"));
  directories.push(directory);
  const executable = path.join(directory, "cli.cjs");
  const versionFile = path.join(directory, "version");
  await writeFile(
    executable,
    `const fs=require('node:fs'),path=require('node:path');
if(process.argv.includes('--version')){console.log('codex-cli '+fs.readFileSync(path.join(__dirname,'version'),'utf8'));process.exit(0);}
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);
 if(m.method==='initialize'){fs.appendFileSync(path.join(__dirname,'identities.jsonl'),JSON.stringify(m.params.clientInfo)+'\\n');console.log(JSON.stringify({id:m.id,result:{}}));}
 if(m.method==='thread/read')console.log(JSON.stringify({id:m.id,result:{thread:{id:m.params.threadId,name:'Native title'}}}));
});`,
  );
  for (const version of ["0.174.0", "0.175.1"]) {
    await writeFile(versionFile, version);
    expect(await readCodexSessionTitles(executable, directory, ["thread"])).toEqual(
      new Map([["thread", "Native title"]]),
    );
  }
  expect(
    (await readFile(path.join(directory, "identities.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
  ).toEqual([
    { name: "codex-tui", version: "0.174.0" },
    { name: "codex-tui", version: "0.175.1" },
  ]);
}, 20_000);
