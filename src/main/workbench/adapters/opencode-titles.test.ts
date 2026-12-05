import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { readOpenCodeSessionTitles } from "./opencode-titles";

const directories: string[] = [];

async function fixture(pages: string) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-opencode-titles-"));
  directories.push(directory);
  const executable = path.join(directory, "cli.cjs");
  await writeFile(
    executable,
    `const fs=require('node:fs'),path=require('node:path');
const send=m=>process.stdout.write(JSON.stringify({...m,jsonrpc:'2.0'})+'\\n');
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
const m=JSON.parse(line);fs.appendFileSync(path.join(__dirname,'requests.jsonl'),line+'\\n');
if(m.method==='initialize')send({id:m.id,result:{protocolVersion:1,agentCapabilities:{sessionCapabilities:{list:{}}}}});
else if(m.method==='session/list'){const cwd=m.params.cwd;send({id:m.id,result:${pages}});}
else send({id:m.id,error:{code:-32601,message:'Unexpected mutation'}});
});`,
  );
  return { executable, directory };
}

afterEach(async () => {
  for (const directory of directories.splice(0)) {
    if (
      path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir()) ||
      !path.basename(directory).startsWith("oint-opencode-titles-")
    )
      throw new Error("Unexpected OpenCode title test cleanup target");
    await rm(directory, { recursive: true, force: true });
  }
});

it("reads paginated exact native session IDs only from the requested project without opening sessions", async () => {
  const { executable, directory } = await fixture(`m.params.cursor
? {sessions:[{sessionId:'wanted',cwd,title:'Updated title'},{sessionId:'foreign',cwd:cwd+'-other',title:'Other project'}]}
: {sessions:[{sessionId:'wanted-prefix',cwd,title:'Wrong ID'},{sessionId:'unrelated',cwd,title:'Another session'}],nextCursor:'page-two'}`);
  const titles = await readOpenCodeSessionTitles(executable, directory, ["wanted", "foreign"]);
  expect([...titles]).toEqual([["wanted", "Updated title"]]);
  const requests = (await readFile(path.join(directory, "requests.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(requests.map((request) => request.method)).toEqual([
    "initialize",
    "session/list",
    "session/list",
  ]);
  expect(requests.slice(1).map((request) => request.params)).toEqual([
    { cwd: directory },
    { cwd: directory, cursor: "page-two" },
  ]);
}, 20_000);

it("stops repeated pagination tokens instead of scanning indefinitely", async () => {
  const { executable, directory } = await fixture("{sessions:[],nextCursor:'loop'}");
  await expect(readOpenCodeSessionTitles(executable, directory, ["missing"])).rejects.toThrow(
    "分页无效",
  );
}, 20_000);
