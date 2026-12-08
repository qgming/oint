import { describe, expect, it, vi } from "vitest";
import { PERMISSION_MODES } from "@/shared/permissions";
import { openCodePermissionPlugin } from "./opencode-permissions";

describe("OpenCode policy plugin", () => {
  it.each(PERMISSION_MODES)(
    "enforces %s after remembered grants and on native subagents",
    async (mode) => {
      const source = openCodePermissionPlugin(mode, "ready", "token")
        .replace('import { writeFile } from "node:fs/promises";', "")
        .replace("export default", "return");
      const writeFile = vi.fn();
      const plugin = new Function("writeFile", source)(writeFile);
      const agents = [
        { id: "build", permissions: [] },
        { id: "subagent", permissions: [] },
      ];
      let evaluate!: (event: { effect: string }) => void;
      const dispose = vi.fn();
      const close = await plugin.setup({
        agent: {
          transform: async (fn: (editor: unknown) => void) => {
            fn({
              list: () => agents,
              update: (id: string, edit: (agent: unknown) => void) =>
                edit(agents.find((agent) => agent.id === id)),
            });
            return { dispose };
          },
        },
        permission: {
          hook: async (name: string, fn: typeof evaluate) => {
            expect(name).toBe("evaluate");
            evaluate = fn;
            return { dispose };
          },
        },
      });
      const effect = mode === "full-access" ? "allow" : "ask";
      for (const agent of agents)
        expect(agent.permissions).toEqual([{ action: "*", resource: "*", effect }]);
      const remembered = { effect: "allow" };
      evaluate(remembered);
      expect(remembered.effect).toBe(effect);
      expect(writeFile).toHaveBeenCalledExactlyOnceWith("ready", "token", "utf8");
      await close();
      expect(dispose).toHaveBeenCalledTimes(2);
    },
  );
});
