import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import { lstat, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type {
  AgentCommandCatalog,
  BackendId,
  BackendInfo,
  BackendLaunchConfiguration,
} from "@/shared/workbench";
import { commandSources } from "./command-sources";
import { executableCommand, findMagpieExecutable } from "./discovery";
import { directoryKey } from "./scheduler";

type MetadataLaunch = BackendLaunchConfiguration & Partial<Pick<BackendInfo, "version">>;

export interface MetadataSource {
  path: string;
  directory: boolean;
  /** Native initialization may rotate tokens or write counters in these files. */
  volatile?: boolean;
}

export interface BackendMetadataContext {
  /** Stable across version and configuration edits so a last good value remains visible. */
  key: string;
  identity: string;
  installationFingerprint: string;
  sourceFingerprint: string;
  /** Configuration and resource changes, excluding native token/counter self-writes. */
  configurationFingerprint: string;
}

const MAX_SOURCE_FILES = 4096;
const MAX_SOURCE_ROOTS = 2048;
const MAX_SOURCE_DEPTH = 10;

function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function normalized(target: string): string {
  return target ? directoryKey(path.resolve(target)) : "";
}

function launchIdentity(id: BackendId, launch: MetadataLaunch) {
  return id === "antigravity" && launch.launchMode === "magpie"
    ? ["magpie", normalized(launch.magpieExecutable ?? "")]
    : ["direct"];
}

export function metadataScopeKey(
  id: BackendId,
  executable: string,
  cwd: string,
  launch: MetadataLaunch = {},
): string {
  return hash([id, normalized(executable), normalized(cwd), launchIdentity(id, launch)]);
}

/** Source paths are observed/stat-ed only; native authentication contents stay native. */
export function metadataSources(
  id: BackendId,
  cwd: string,
  catalog: AgentCommandCatalog = { commands: [] },
): MetadataSource[] {
  const result: MetadataSource[] = commandSources(id, cwd, catalog);
  const home = homedir();
  const files = (root: string, names: string[], volatile = false) => {
    for (const name of names)
      result.push({
        path: path.join(root, name),
        directory: false,
        ...(volatile ? { volatile } : {}),
      });
  };
  if (id === "claude") {
    files(home, [".claude.json"], true);
    files(process.env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"), [".credentials.json"], true);
  }
  if (id === "codex") {
    const root = process.env.CODEX_HOME || path.join(home, ".codex");
    files(root, ["auth.json"], true);
    files(root, ["requirements.toml"]);
  }
  if (id === "pi") {
    const root = process.env.PI_CODING_AGENT_DIR || path.join(home, ".pi", "agent");
    files(root, ["models.json"]);
    files(root, ["auth.json"], true);
  }
  if (id === "opencode") {
    const data = process.env.XDG_DATA_HOME || path.join(home, ".local", "share");
    files(path.join(data, "opencode"), ["auth.json"], true);
  }
  return [
    ...new Map(
      result.map((source) => [JSON.stringify([normalized(source.path), source.directory]), source]),
    ).values(),
  ].sort((a, b) => normalized(a.path).localeCompare(normalized(b.path)));
}

function environmentIdentity(id: BackendId) {
  const names = ["HOME", "USERPROFILE", "XDG_CONFIG_HOME", "XDG_DATA_HOME"];
  if (id === "claude")
    names.push(
      "CLAUDE_CONFIG_DIR",
      "ANTHROPIC_MODEL",
      "ANTHROPIC_DEFAULT_OPUS_MODEL",
      "ANTHROPIC_DEFAULT_SONNET_MODEL",
      "ANTHROPIC_DEFAULT_HAIKU_MODEL",
      "ANTHROPIC_BASE_URL",
      "CLAUDE_CODE_USE_BEDROCK",
      "CLAUDE_CODE_USE_VERTEX",
      "CLAUDE_CODE_USE_FOUNDRY",
      "AWS_REGION",
      "ANTHROPIC_VERTEX_PROJECT_ID",
      "CLOUD_ML_REGION",
    );
  if (id === "codex") names.push("CODEX_HOME", "OPENAI_BASE_URL");
  if (id === "pi") names.push("PI_CODING_AGENT_DIR");
  if (id === "opencode")
    names.push(
      "OPENCODE_CONFIG",
      "OPENCODE_CONFIG_DIR",
      "OPENCODE_CONFIG_CONTENT",
      "OPENCODE_DISABLE_DEFAULT_PLUGINS",
    );
  return hash(names.sort().map((name) => [name, process.env[name] ?? ""]));
}

async function fileStamp(target: string) {
  try {
    const [link, resolved, details] = await Promise.all([
      lstat(target),
      realpath(target),
      stat(target),
    ]);
    return [
      normalized(target),
      normalized(resolved),
      link.isSymbolicLink() ? "link" : details.isDirectory() ? "directory" : "file",
      link.size,
      link.mtimeMs,
      link.ctimeMs,
      details.size,
      details.mtimeMs,
      details.ctimeMs,
    ];
  } catch (error) {
    return [normalized(target), "unavailable", (error as NodeJS.ErrnoException).code ?? "unknown"];
  }
}

async function packageStamps(entry: string) {
  const paths: string[] = [];
  for (let directory = path.dirname(entry), count = 0; count < 3; count++) {
    paths.push(path.join(directory, "package.json"));
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return Promise.all(paths.map(fileStamp));
}

/** Missing launch files produce a comparable fingerprint; execution owners validate availability. */
export async function installationFingerprint(
  id: BackendId,
  executable: string,
  launch: MetadataLaunch = {},
): Promise<string> {
  const stamps: unknown[] = [await fileStamp(executable)];
  try {
    const command = await executableCommand(executable, []);
    stamps.push(await fileStamp(command.executable));
    for (const entry of command.args.filter((value) => path.isAbsolute(value))) {
      stamps.push(await fileStamp(entry), await packageStamps(entry));
    }
  } catch (error) {
    stamps.push(["unresolved", (error as NodeJS.ErrnoException).code ?? "invalid-launcher"]);
  }
  if (id === "antigravity" && launch.launchMode === "magpie") {
    const executable = await findMagpieExecutable(launch.magpieExecutable).catch(() => null);
    stamps.push(executable ? await fileStamp(executable) : ["magpie", "missing"]);
  }
  return hash([id, launchIdentity(id, launch), stamps]);
}

async function sourceTree(root: string, budget: number) {
  const markers: unknown[] = [];
  let remaining = budget;
  const visit = async (directory: string, depth: number): Promise<void> => {
    if (remaining <= 0 || depth >= MAX_SOURCE_DEPTH) {
      markers.push([normalized(directory), "bounded"]);
      return;
    }
    let items: Dirent[];
    try {
      items = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      markers.push([normalized(directory), "unreadable", (error as NodeJS.ErrnoException).code]);
      return;
    }
    items.sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      if (remaining-- <= 0) {
        markers.push([normalized(directory), "bounded", items.length]);
        break;
      }
      const target = path.join(directory, item.name);
      markers.push(await fileStamp(target));
      // Never follow nested symbolic links or junctions into arbitrary directory trees.
      if (item.isDirectory() && !item.isSymbolicLink()) await visit(target, depth + 1);
    }
  };
  await visit(root, 0);
  return markers;
}

async function mapLimited<T, U>(items: T[], limit: number, map: (item: T) => Promise<U>) {
  const results = new Array<U>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      for (let index = next++; index < items.length; index = next++) {
        const item = items[index];
        if (item !== undefined) results[index] = await map(item);
      }
    }),
  );
  return results;
}

async function sourcesFingerprint(id: BackendId, cwd: string, catalog?: AgentCommandCatalog) {
  const sources = metadataSources(id, cwd, catalog);
  const roots = await mapLimited(sources.slice(0, MAX_SOURCE_ROOTS), 8, async (source) => ({
    source,
    stamp: await fileStamp(source.path),
    directory:
      source.directory &&
      (await stat(source.path).then(
        (value) => value.isDirectory(),
        () => false,
      )),
  }));
  const directories = roots.filter((item) => item.directory).length;
  const budget = Math.max(1, Math.floor(MAX_SOURCE_FILES / Math.max(1, directories)));
  const markers = await mapLimited(roots, 4, async ({ source, stamp, directory }) => ({
    volatile: source.volatile === true,
    value: [source.directory, stamp, ...(directory ? [await sourceTree(source.path, budget)] : [])],
  }));
  const configuration = hash([
    environmentIdentity(id),
    hash(
      sources.map((source) => [
        normalized(source.path),
        source.directory,
        source.volatile === true,
      ]),
    ),
    markers.filter((marker) => !marker.volatile).map((marker) => marker.value),
  ]);
  return {
    source: hash([
      configuration,
      markers.filter((marker) => marker.volatile).map((marker) => marker.value),
    ]),
    configuration,
  };
}

export async function metadataContext(
  id: BackendId,
  executable: string,
  cwd: string,
  launch: MetadataLaunch = {},
  catalog?: AgentCommandCatalog,
): Promise<BackendMetadataContext> {
  const key = metadataScopeKey(id, executable, cwd, launch);
  const [installation, source] = await Promise.all([
    installationFingerprint(id, executable, launch),
    sourcesFingerprint(id, cwd, catalog),
  ]);
  return {
    key,
    identity: hash([key, launch.version ?? "", installation, source.source]),
    installationFingerprint: installation,
    sourceFingerprint: source.source,
    configurationFingerprint: source.configuration,
  };
}
