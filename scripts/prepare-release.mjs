import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { releaseNotes } from "./release-notes.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const version = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version;
const tag = process.argv[2] ?? `v${version}`;
const input = path.resolve(process.argv[3] ?? path.join(root, "artifacts"));
const output = path.resolve(process.argv[4] ?? path.join(root, "release-assets"));
if (input === output) throw new Error("Input and output directories must differ.");
const body = releaseNotes(tag);
mkdirSync(output, { recursive: true });
if (readdirSync(output).length) throw new Error("Release output directory must be empty.");

const channels = new Map();
const assetNames = new Set();
const walk = (directory) => {
  for (const item of readdirSync(directory, { withFileTypes: true })) {
    const source = path.join(directory, item.name);
    if (item.isDirectory()) {
      walk(source);
      continue;
    }
    if (/^latest(?:-mac|-linux(?:-arm64)?)?\.yml$/.test(item.name)) {
      const info = yaml.load(readFileSync(source, "utf8"));
      if (info.version !== version || !Array.isArray(info.files) || !info.files.length)
        throw new Error(`Invalid update metadata: ${source}`);
      const previous = channels.get(item.name);
      channels.set(item.name, {
        ...info,
        files: [...(previous?.files ?? []), ...info.files],
        releaseNotes: body,
      });
      continue;
    }
    if (!/\.(exe|dmg|zip|AppImage|deb|blockmap)$/.test(item.name)) continue;
    if (!item.name.startsWith(`Oint-${version}-`))
      throw new Error(`Unexpected asset: ${item.name}`);
    if (assetNames.has(item.name)) throw new Error(`Duplicate asset: ${item.name}`);
    assetNames.add(item.name);
    copyFileSync(source, path.join(output, item.name));
  }
};
walk(input);

const expected = [
  `Oint-${version}-win-x64-setup.exe`,
  ...["x64", "arm64"].flatMap((arch) => [
    `Oint-${version}-mac-${arch}.dmg`,
    `Oint-${version}-mac-${arch}.zip`,
    `Oint-${version}-linux-${arch === "x64" ? "x86_64" : arch}.AppImage`,
    `Oint-${version}-linux-${arch === "x64" ? "amd64" : arch}.deb`,
  ]),
];
for (const name of expected)
  if (!assetNames.has(name)) throw new Error(`Missing installer: ${name}`);
for (const name of ["latest.yml", "latest-mac.yml", "latest-linux.yml", "latest-linux-arm64.yml"])
  if (!channels.has(name)) throw new Error(`Missing update channel: ${name}`);

for (const [name, info] of channels) {
  const files = new Map();
  for (const file of info.files) {
    if (typeof file.url !== "string" || path.basename(file.url) !== file.url)
      throw new Error(`Invalid update asset path in ${name}`);
    const asset = path.join(output, file.url);
    if (!existsSync(asset)) throw new Error(`${name} references missing ${file.url}`);
    const contents = readFileSync(asset);
    if (createHash("sha512").update(contents).digest("base64") !== file.sha512)
      throw new Error(`SHA512 mismatch: ${file.url}`);
    if (file.size !== undefined && file.size !== contents.length)
      throw new Error(`Size mismatch: ${file.url}`);
    files.set(file.url, file);
  }
  const required =
    name === "latest.yml"
      ? [`Oint-${version}-win-x64-setup.exe`]
      : name === "latest-mac.yml"
        ? ["x64", "arm64"].map((arch) => `Oint-${version}-mac-${arch}.zip`)
        : ["AppImage", "deb"].map((ext) => {
            const arch = name.includes("arm64") ? "arm64" : ext === "deb" ? "amd64" : "x86_64";
            return `Oint-${version}-linux-${arch}.${ext}`;
          });
  for (const asset of required)
    if (!files.has(asset)) throw new Error(`${name} is missing update asset: ${asset}`);
  const entries = [...files.values()];
  writeFileSync(
    path.join(output, name),
    yaml.dump({
      ...info,
      path: entries[0].url,
      sha512: entries[0].sha512,
      files: entries,
    }),
  );
}

writeFileSync(path.join(output, `Oint-${version}-release-notes.md`), body);
const checksums = readdirSync(output)
  .sort()
  .map((name) => {
    const hash = createHash("sha256")
      .update(readFileSync(path.join(output, name)))
      .digest("hex");
    return `${hash}  ${name}`;
  });
writeFileSync(path.join(output, "SHA256SUMS.txt"), `${checksums.join("\n")}\n`);
console.log(
  `Prepared ${expected.length} installers, ${channels.size} update channels and release notes.`,
);
