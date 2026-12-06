import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const root = new URL("../", import.meta.url);
const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function releaseNotes(tag) {
  const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));
  if (!stableVersion.test(pkg.version)) throw new Error("package.json 必须使用稳定版语义版本号。");
  if (tag !== `v${pkg.version}`)
    throw new Error(`标签 ${tag} 与 package.json 的 v${pkg.version} 不一致。`);
  const file = `changelogs/${pkg.version}.md`;
  const body = readFileSync(new URL(file, root), "utf8").replace(/\r\n/g, "\n").trim();
  if (!body.startsWith(`# ${pkg.version}\n`) || body.length < 80)
    throw new Error(`${file} 必须以「# ${pkg.version}」开头，并包含完整发布说明。`);
  return `${body}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const version = JSON.parse(readFileSync(new URL("package.json", root), "utf8")).version;
  try {
    process.stdout.write(releaseNotes(process.argv[2] ?? `v${version}`));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
