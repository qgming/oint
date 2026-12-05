import { execFile } from "node:child_process";
import type { BackendLaunchConfiguration } from "@/shared/workbench";
import { executableCommand, findMagpieExecutable } from "./discovery";

export interface MagpieAntigravityConfiguration {
  args: string[];
  env: NodeJS.ProcessEnv;
}

/** Parse Magpie's literal KEY=value format. Shell evaluation would expose credentials. */
export function parseMagpieAntigravityEnvironment(output: string): MagpieAntigravityConfiguration {
  const fields = new Map<string, string>();
  const allowed = new Set(["GEMINI_API_KEY", "GOOGLE_GEMINI_BASE_URL", "settings", "model"]);
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator < 1) continue;
    const name = line.slice(0, separator);
    if (!allowed.has(name)) continue;
    if (fields.has(name)) throw new Error("Magpie 返回了重复的 Antigravity 配置字段。");
    const value = line.slice(separator + 1);
    if (value.includes("\0")) throw new Error("Magpie 返回了无效的 Antigravity 配置。");
    fields.set(name, value);
  }
  const key = fields.get("GEMINI_API_KEY");
  const base = fields.get("GOOGLE_GEMINI_BASE_URL");
  if (!key || !base)
    throw new Error(
      "Magpie 未提供 Antigravity 网关配置。请在 Magpie 中连接 Antigravity CLI 并启用网关，然后重试。 / Connect Antigravity CLI to the Magpie gateway, then retry.",
    );
  try {
    const url = new URL(base);
    if (!["http:", "https:"].includes(url.protocol)) throw new Error();
  } catch {
    throw new Error("Magpie 返回的 Antigravity 网关地址无效。");
  }
  const args: string[] = [];
  const settings = fields.get("settings");
  const model = fields.get("model");
  if (settings) args.push("--settings", settings);
  if (model) args.push("--model", model);
  return { args, env: { GEMINI_API_KEY: key, GOOGLE_GEMINI_BASE_URL: base } };
}

/** Credentials stay in the main process and the owned CLI's environment for this launch. */
export async function readMagpieAntigravityConfiguration(
  configuration: BackendLaunchConfiguration,
  cwd: string,
): Promise<MagpieAntigravityConfiguration> {
  const target = await findMagpieExecutable(configuration.magpieExecutable);
  if (!target) throw new Error("找不到 Magpie，请在 Antigravity 设置中检查 Magpie 路径。");
  let output: string;
  const failure =
    "无法读取 Magpie 的 Antigravity 配置。请检查 Magpie 路径与版本，并确认网关正在运行。 / Could not read Magpie configuration. Check its path, version and running gateway.";
  try {
    const command = await executableCommand(target, ["agy", "env"]);
    output = await new Promise<string>((resolve, reject) => {
      execFile(
        command.executable,
        command.args,
        { cwd, env: command.env, windowsHide: true, timeout: 12_000, maxBuffer: 1024 * 1024 },
        (error, stdout) => {
          // Errors may echo environment values: never forward stdout/stderr or the raw error.
          if (error) reject(new Error(failure));
          else resolve(stdout);
        },
      );
    });
  } catch {
    throw new Error(failure);
  }
  return parseMagpieAntigravityEnvironment(output);
}
