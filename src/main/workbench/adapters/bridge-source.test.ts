import { describe, expect, it } from "vitest";
import { acpBridgeSource } from "./antigravity-delegation";
import { piBridgeSource } from "./pi";

describe("native bridge tool exposure", () => {
  it("only advertises enabled tools to ACP backends", () => {
    const delegation = acpBridgeSource("antigravity", { delegation: true, teams: false });
    expect(delegation).toContain("oint_delegate");
    expect(delegation).not.toContain("oint_team");
    expect(() => new Function(delegation)).not.toThrow();

    const teams = acpBridgeSource("opencode", { delegation: false, teams: true });
    expect(teams).toContain("oint_team");
    expect(teams).not.toContain("oint_delegate");
    expect(() => new Function(teams)).not.toThrow();
  });

  it("only registers enabled tools in the Pi extension", () => {
    const delegation = piBridgeSource("token", "", { delegation: true, teams: false });
    expect(delegation).toContain("oint_delegate");
    expect(delegation).not.toContain("oint_team");
    expect(
      () => new Function(`return (${delegation.replace("export default ", "")})`),
    ).not.toThrow();

    const teams = piBridgeSource("token", "", { delegation: false, teams: true });
    expect(teams).toContain("oint_team");
    expect(teams).not.toContain("oint_delegate");
    expect(() => new Function(`return (${teams.replace("export default ", "")})`)).not.toThrow();
  });
});
