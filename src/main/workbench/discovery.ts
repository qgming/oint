import { execFile } from "node:child_process";
import { access, readFile } from "node:fs/promises";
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
};

export function validateCliVersion(id: BackendId, output: string): void {
  const match = output.match(/\b(\d+)\.(\d+)\.(\d+)(-[\w.-]+)?\b/);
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
): Promise<ExecutableCommand> {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  if (process.platform === "win32" && /\.(cmd|bat|ps1)$/i.test(target)) {
    const shim = await readFile(target, "utf8");
    const entries = [...shim.matchAll(/(?:%dp0%|\$basedir)[\\/]([^"\r\n]+\.(?:js|cjs|mjs|exe))/gi)]
      .map((match) => match[1])
      .filter((entry): entry is string => !!entry && !/^node\.exe$/i.test(entry));
    const relativeEntry = entries.find((entry) => /^node_modules[\\/]/i.test(entry));
    if (!relativeEntry) throw new Error(`无法解析 CLI 启动脚本，请指定实际可执行文件：${target}`);
    const entry = path.resolve(path.dirname(target), relativeEntry.replace(/\//g, path.sep));
    if (!(await exists(entry))) throw new Error(`CLI 入口不存在：${entry}`);
    if (/\.exe$/i.test(entry)) return { executable: entry, args, env };
    const node = await findExecutable("node");
    if (!node) throw new Error("此 CLI 需要 Node.js，请安装 Node.js 并重新打开 Oint。");
    return { executable: node, args: [entry, ...args], env };
  }
  if (/\.(?:js|mjs|cjs)$/i.test(target)) {
    const node = await findExecutable("node");
    if (!node) throw new Error("找不到 Node.js。");
    return { executable: node, args: [target, ...args], env };
  }
  return { executable: target, args, env };
}

export async function findExecutable(name: string): Promise<string | null> {
  if (path.isAbsolute(name)) return (await exists(name)) ? name : null;
  const directories = (process.env.PATH ?? "")
    .split(path.delimiter)
    .map((value) => value.replace(/^"|"$/g, ""));
  const suffixes = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const directory of directories) {
    if (!directory) continue;
    for (const suffix of suffixes) {
      const candidate = path.join(directory, `${name}${suffix}`);
      if (await exists(candidate)) return candidate;
    }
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
    truncate?: boolean;
  } = {},
): Promise<string> {
  const command = await executableCommand(executable, args);
  return new Promise((resolve, reject) => {
    execFile(
      command.executable,
      command.args,
      {
        cwd: options.cwd,
        env: command.env,
        windowsHide: true,
        timeout: options.timeout ?? 12_000,
        maxBuffer: options.maxBuffer ?? 2 * 1024 * 1024,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        if (error && options.truncate && error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
          resolve(`${stdout}\n\n[内容过长，已截断。完整差异请在项目中使用 Git 查看。]`);
        } else if (error) reject(new Error(`${error.message}\n${stderr}`.trim().slice(0, 2000)));
        else resolve(options.trim === false ? stdout : stdout.trim());
      },
    );
  });
}

function backendInfo(id: BackendId): BackendInfo {
  return {
    id,
    label: BACKEND_LABELS[id],
    available: false,
    path: null,
    version: null,
    models: [],
    permissionModes:
      id === "claude"
        ? [
            { id: "default", label: "默认审批", description: "使用 Claude Code 的原生审批。" },
            { id: "acceptEdits", label: "允许文件编辑" },
            { id: "plan", label: "计划模式" },
          ]
        : id === "codex"
          ? [
              {
                id: "workspace-write",
                label: "项目写入",
                description: "Codex workspace-write 与 on-request 审批。",
              },
              { id: "read-only", label: "只读沙箱" },
            ]
          : [
              {
                id: "native",
                label: "Pi 原生权限",
                description: "Pi 按当前用户权限运行，没有内建系统沙箱或默认逐工具审批。",
              },
            ],
    capabilities: { images: true, resume: true, delegation: true },
  };
}

export async function detectBackends(settings: WorkbenchSettings): Promise<BackendInfo[]> {
  return Promise.all(
    BACKEND_IDS.map(async (id) => {
      const info = backendInfo(id);
      try {
        const configured = settings.backends[id].executable.trim();
        const target = await findExecutable(configured || id);
        if (!target)
          return {
            ...info,
            error: configured
              ? `找不到指定的 CLI：${configured}`
              : `未在 PATH 中找到 ${BACKEND_LABELS[id]}`,
          };
        const version = await runLocalCommand(target, ["--version"]);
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
    }),
  );
}
