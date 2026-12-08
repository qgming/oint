import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { PermissionMode } from "@/shared/permissions";

/** Runs inside the installed OpenCode. Re-evaluates saved grants and every native subagent. */
export function openCodePermissionPlugin(
  mode: PermissionMode,
  readyFile: string,
  token: string,
): string {
  return `import { writeFile } from "node:fs/promises";
export default {
  id: "oint.permissions",
  async setup(ctx) {
    const effect = ${JSON.stringify(mode === "full-access" ? "allow" : "ask")};
    const registrations = [];
    registrations.push(await ctx.agent.transform(editor => {
      for (const agent of editor.list())
        editor.update(agent.id, value => { value.permissions = [{ action: "*", resource: "*", effect }]; });
    }));
    registrations.push(await ctx.permission.hook("evaluate", event => { event.effect = effect; }));
    await writeFile(${JSON.stringify(readyFile)}, ${JSON.stringify(token)}, "utf8");
    return async () => { for (const registration of registrations.reverse()) await registration.dispose(); };
  }
};
`;
}

export async function prepareOpenCodePermissionPlugin(directory: string, mode: PermissionMode) {
  const plugin = path.join(directory, "permissions");
  const readyFile = path.join(plugin, "ready");
  const token = randomUUID();
  await mkdir(plugin, { recursive: true });
  await writeFile(
    path.join(plugin, "package.json"),
    JSON.stringify({
      name: "oint-permissions",
      type: "module",
      exports: { ".": "./index.mjs", "./server": "./index.mjs" },
    }),
  );
  await writeFile(path.join(plugin, "index.mjs"), openCodePermissionPlugin(mode, readyFile, token));
  return {
    url: pathToFileURL(plugin).href,
    async verify() {
      if ((await readFile(readyFile, "utf8").catch(() => "")) !== token)
        throw new Error(
          "OpenCode 未加载统一权限插件，请升级 CLI 后重试。 / OpenCode did not load the permission policy plugin.",
        );
    },
  };
}
