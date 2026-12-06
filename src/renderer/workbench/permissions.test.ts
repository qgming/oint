import { describe, expect, it } from "vitest";
import type { BackendOptions } from "@/shared/workbench";
import { permissionAfterModelChange, permissionChoices, permissionLabel } from "./permissions";
import { strings } from "./strings";

const options: BackendOptions = {
  models: [
    { id: "supports-auto", label: "Native", aliases: ["resolved-native"], supportsAutoMode: true },
    { id: "no-auto", label: "Manual", supportsAutoMode: false },
    { id: "unknown", label: "Unknown" },
  ],
  permissionModes: ["default", "auto", "acceptEdits", "dontAsk", "plan", "bypassPermissions"].map(
    (id) => ({ id, label: id }),
  ),
  defaultModel: "resolved-native",
  defaultPermission: "default",
};

describe("permission presentation", () => {
  it("uses the selected native model's explicit auto capability, including aliases and inherited defaults", () => {
    expect(permissionChoices("claude", options).map((item) => item.id)).toContain("auto");
    for (const model of ["no-auto", "unknown", "not-in-catalog"])
      expect(permissionChoices("claude", options, model).map((item) => item.id)).not.toContain(
        "auto",
      );
    expect(permissionChoices("pi", { ...options, permissionModes: [] })).toEqual([]);
  });

  it("falls back to manual approval only when an explicit model change removes Claude auto support", () => {
    expect(permissionAfterModelChange("claude", options, "no-auto", "auto")).toBe("default");
    expect(permissionAfterModelChange("claude", options, "unknown", "auto")).toBe("default");
    expect(permissionAfterModelChange("claude", options, "supports-auto", "auto")).toBe("auto");
    expect(permissionAfterModelChange("claude", options, "unknown", "plan")).toBe("plan");
    expect(permissionAfterModelChange("codex", options, "unknown", ":approve-for-me")).toBe(
      ":approve-for-me",
    );
    expect(permissionAfterModelChange("claude", undefined, "unknown", "")).toBe("");
  });

  it("keeps custom profiles and partial configuration truthful without confusing workspace access with an approval preset", () => {
    const zh = strings("zh-CN");
    const en = strings("en-US");
    expect(permissionLabel("codex", ":workspace", zh)).toBe("工作区访问");
    expect(permissionLabel("codex", ":workspace · on-request · auto_review", zh)).toBe(
      "工作区访问 · 请求批准 · 帮我批准",
    );
    expect(permissionLabel("codex", "Team policy", zh)).toBe("Team policy");
    expect(permissionLabel("codex", ":read-only · untrusted", en)).toBe(
      "Read only · Ask for untrusted actions",
    );
    expect(permissionLabel("claude", "dontAsk", zh)).toBe("不询问");
    expect(permissionLabel("claude", "default", zh)).toBe("请求批准");
    expect(permissionLabel("codex", "", en)).toBe("Default (follow CLI)");
  });
});
