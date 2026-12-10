import { execFile } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import {
  BACKEND_IDS,
  BACKEND_LABELS,
  type BackendId,
  type BackendInfo,
  type WorkbenchSettings,
} from "@/shared/workbench";

export interface ExecutableCommand {
  executable: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

export const MINIMUM_CLI_VERSION: Record<BackendId, string> = {
  claude: "2.1.336",
  codex: "0.174.0",
  pi: "1.8.0",
  antigravity: "1.5.24",
  opencode: "2.4.5",
};

export function validateCliVersion(id: BackendId, output: string): void {
  const match = output.match(/\bv?(\d+)\.(\d+)\.(\d+)(-[\w.-]+)?\b/i);
  const requirement = MINIMUM_CLI_VERSION[id];
  if (!match || match[4])
    throw new Error(
      `无法确认 CLI 稳定版版本：${output.slice(0, 200)}。当前 Oint 要求 ${BACKEND_LABELS[id]} ${requirement} 或更新稳定版本。`,
    );
  const actual = [Number(match[1]), Number(match[2]), Number(match[3])];
  const minimum = requirement.split(".").map(Number);
  for (let index = 0; index < 3; index++) {
    if ((actual[index] ?? 0) > (minimum[index] ?? 0)) return;
    if ((actual[index] ?? 0) < (minimum[index] ?? 0))
      throw new Error(
        `当前 CLI 版本 ${match[0]} 过旧。当前 Oint 要求 ${BACKEND_LABELS[id]} ${requirement} 或更新稳定版本，请更新 CLI 后重新检测。`,
      );
  }
}

async function exists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

/** Resolve an npm shim without passing model/user input through cmd.exe. */
export async function executableCommand(
  target: string,
  args: string[],
  signal?: AbortSignal,
): Promise<ExecutableCommand> {
  signal?.throwIfAborted();
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  if (process.platform === "win32" && /\.(cmd|bat|ps1)$/i.test(target)) {
    const shim = await readFile(target, "utf8");
    signal?.throwIfAborted();
    const entries = [...shim.matchAll(/(?:%dp0%|\$basedir)[\\/]([^"\r\n]+\.(?:js|cjs|mjs|exe))/gi)]
      .map((match) => match[1])
      .filter((entry): entry is string => !!entry && !/^node\.exe$/i.test(entry));
    const relativeEntry = entries.find((entry) => /^node_modules[\\/]/i.test(entry));
    if (!relativeEntry) throw new Error(`无法解析 CLI 启动脚本，请指定实际可执行文件：${target}`);
    const entry = path.resolve(path.dirname(target), relativeEntry.replace(/\//g, path.sep));
    if (!(await exists(entry))) throw new Error(`CLI 入口不存在：${entry}`);
    if (/\.exe$/i.test(entry)) return { executable: entry, args, env };
    const node = await findExecutable("node", signal);
    if (!node) throw new Error("此 CLI 需要 Node.js，请安装 Node.js 并重新打开 Oint。");
    return { executable: node, args: [entry, ...args], env };
  }
  if (/\.(?:js|mjs|cjs)$/i.test(target)) {
    const node = await findExecutable("node", signal);
    if (!node) throw new Error("找不到 Node.js。");
    return { executable: node, args: [target, ...args], env };
  }
  return { executable: target, args, env };
}

export async function findExecutable(name: string, signal?: AbortSignal): Promise<string | null> {
  signal?.throwIfAborted();
  if (path.isAbsolute(name)) {
    const found = await exists(name);
    signal?.throwIfAborted();
    return found ? name : null;
  }
  const directories = (process.env.PATH ?? "")
    .split(path.delimiter)
    .map((value) => value.replace(/^"|"$/g, ""));
  const suffixes = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const directory of directories) {
    if (!directory) continue;
    for (const suffix of suffixes) {
      const candidate = path.join(directory, `${name}${suffix}`);
      const found = await exists(candidate);
      signal?.throwIfAborted();
      if (found) return candidate;
    }
  }
  return null;
}

export async function findMagpieExecutable(
  configured = "",
  signal?: AbortSignal,
): Promise<string | null> {
  if (configured.trim()) return findExecutable(configured.trim(), signal);
  const onPath = await findExecutable("magpie", signal);
  if (onPath) return onPath;
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA || path.join(homedir(), "AppData", "Local");
    const installed = path.join(local, "Programs", "magpie", "magpie.exe");
    const found = await exists(installed);
    signal?.throwIfAborted();
    if (found) return installed;
  }
  return null;
}

export async function runLocalCommand(
  executable: string,
  args: string[],
  options: {
    cwd?: string;
    timeout?: number;
    maxBuffer?: number;
    trim?: boolean;
    signal?: AbortSignal;
  } = {},
): Promise<string> {
  const command = await executableCommand(executable, args, options.signal);
  options.signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    let closed = false;
    let cancelled: Error | undefined;
    const child = execFile(
      command.executable,
      command.args,
      {
        cwd: options.cwd,
        env: command.env,
        windowsHide: true,
        timeout: options.timeout ?? 12_000,
        maxBuffer: options.maxBuffer ?? 2 * 1024 * 1024,
        encoding: "utf8",
        signal: options.signal,
      },
      (error, stdout, stderr) => {
        if (error) {
          const failure = new Error(`${error.message}\n${stderr}`.trim().slice(0, 2000));
          // AbortError can arrive before process exit. Keep the discovery slot
          // occupied until stdio and the old process have actually closed.
          if (options.signal?.aborted && !closed) cancelled = failure;
          else reject(failure);
        } else resolve(options.trim === false ? stdout : stdout.trim());
      },
    );
    child.once("close", () => {
      closed = true;
      if (cancelled) reject(cancelled);
    });
  });
}

export function backendInfo(id: BackendId): BackendInfo {
  return {
    id,
    label: BACKEND_LABELS[id],
    available: false,
    path: null,
    version: null,
    capabilities: { images: true, resume: true, delegation: true },
  };
}

/** Only launch-related preferences affect an installation probe. */
export function backendDetectionKey(settings: WorkbenchSettings, id: BackendId): string {
  const preference = settings.backends[id];
  return JSON.stringify([
    preference.enabled !== false,
    preference.executable.trim(),
    id === "antigravity" ? (preference.launchMode ?? "direct") : undefined,
    id === "antigravity" ? (preference.magpieExecutable?.trim() ?? "") : undefined,
  ]);
}

export async function detectBackend(
  id: BackendId,
  settings: WorkbenchSettings,
  signal?: AbortSignal,
): Promise<BackendInfo> {
  const info = backendInfo(id);
  if (settings.backends[id].enabled === false) return info;
  try {
    signal?.throwIfAborted();
    const preference = settings.backends[id];
    const configured = preference.executable.trim();
    if (id === "antigravity") {
      info.launchMode = preference.launchMode ?? "direct";
      if (info.launchMode === "magpie") {
        const magpie = await findMagpieExecutable(preference.magpieExecutable, signal);
        if (!magpie)
          throw new Error(
            "找不到 Magpie。请安装 Magpie，或在 Antigravity 设置中指定 Magpie 路径。 / Magpie not found. Set its executable path in Antigravity settings.",
          );
        info.magpieExecutable = magpie;
      }
    }
    const target = await findExecutable(configured || (id === "antigravity" ? "agy" : id), signal);
    if (!target)
      return {
        ...info,
        error: configured
          ? `找不到指定的 CLI：${configured}`
          : `未在 PATH 中找到 ${BACKEND_LABELS[id]}`,
      };
    const version = await runLocalCommand(target, ["--version"], { signal });
    signal?.throwIfAborted();
    if (!version) throw new Error("CLI 没有返回版本信息。");
    validateCliVersion(id, version);
    return {
      ...info,
      path: target,
      version: version.split(/\r?\n/)[0] ?? version,
      available: true,
    };
  } catch (error) {
    return { ...info, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Standalone callers can still request a complete catalog without a host. */
export async function detectBackends(settings: WorkbenchSettings): Promise<BackendInfo[]> {
  return Promise.all(BACKEND_IDS.map((id) => detectBackend(id, settings)));
}
