import { describe, expect, it } from "vitest";
import { PERMISSION_MODES } from "@/shared/permissions";
import { BACKEND_IDS, type WorkbenchSession } from "@/shared/workbench";
import { childConfiguration, delegationPolicyRank } from "./orchestration-permissions";

describe("unified delegation policies", () => {
  it.each(PERMISSION_MODES)("inherits %s across every backend", (permissionMode) => {
    for (const backend of BACKEND_IDS)
      for (const child of BACKEND_IDS) {
        const parent = { backend, permissionMode } as WorkbenchSession;
        expect(childConfiguration(parent, child, {}).permissionMode).toBe(permissionMode);
      }
  });
  it("rejects escalation through canonical modes and native aliases", () => {
    const parent = { backend: "claude", permissionMode: "ask-for-approval" } as WorkbenchSession;
    for (const permissionMode of [
      "auto-edit",
      "full-access",
      "acceptEdits",
      "bypassPermissions",
      "dontAsk",
    ])
      expect(() => childConfiguration(parent, "claude", { permissionMode })).toThrow(
        "不能高于父会话",
      );
    expect(() =>
      childConfiguration({ ...parent, permissionMode: "auto-edit" }, "codex", {
        permissionMode: ":full-access",
      }),
    ).toThrow();
  });
  it("allows deliberate narrowing and preserves the read-only ceiling", () => {
    const parent = { backend: "claude", permissionMode: "full-access" } as WorkbenchSession;
    expect(
      childConfiguration(parent, "pi", { permissionMode: "ask-for-approval" }).permissionMode,
    ).toBe("ask-for-approval");
    expect(
      childConfiguration(parent, "codex", { permissionMode: ":read-only" }).permissionCeiling,
    ).toBe(0);
    expect(() => childConfiguration({ ...parent, permissionCeiling: 0 }, "pi", {})).toThrow();
  });
  it("distinguishes approval, automatic edits and full access when respawning", () => {
    const rank = (permissionMode: string) =>
      delegationPolicyRank({ backend: "claude", permissionMode } as WorkbenchSession);
    expect(["plan", ...PERMISSION_MODES].map(rank)).toEqual([0, 1, 2, 3]);
  });
});
