import { describe, expect, it } from "vitest";
import { acpCommands, claudeCommands, codexCommands, piCommands, slashCommand } from "./commands";

describe("native command catalogs", () => {
  it("keeps Claude descriptions, aliases and builtin identity without guessing command sources", () => {
    expect(
      claudeCommands([
        {
          name: "context",
          description: "Native context",
          argumentHint: "[detail]",
          aliases: ["ctx"],
          builtin: true,
        },
        { name: "plugin:check", description: "Project check" },
        { name: "two words" },
        { name: "" },
        { name: "context" },
      ]).commands,
    ).toEqual([
      {
        name: "context",
        invocation: "/context",
        description: "Native context",
        argumentHint: "[detail]",
        aliases: ["ctx"],
        kind: "builtin",
      },
      {
        name: "plugin:check",
        invocation: "/plugin:check",
        description: "Project check",
        argumentHint: "",
        aliases: [],
        kind: "command",
      },
    ]);
  });

  it("distinguishes Pi extensions, templates and skills using the native source metadata", () => {
    const catalog = piCommands([
      {
        name: "deploy",
        source: "extension",
        sourceInfo: { scope: "project", path: "/project/deploy.ts" },
      },
      { name: "explain", source: "prompt", sourceInfo: { scope: "user" } },
      { name: "skill:test", source: "skill", sourceInfo: { scope: "temporary" } },
    ]);
    expect(
      catalog.commands.map((command) => [command.invocation, command.kind, command.scope]),
    ).toEqual([
      ["/deploy", "extension", "project"],
      ["/explain", "prompt", "user"],
      ["/skill:test", "skill", "temporary"],
      ["/compact", "builtin", undefined],
    ]);
    expect(catalog.commands[0]?.path).toBe("/project/deploy.ts");
  });

  it("keeps ACP command hints and leaves undisclosed command types generic", () => {
    expect(
      acpCommands([
        { name: "review", description: "Review", input: { hint: "[branch]" } },
        { name: "skill:test", type: "skill" },
      ]).commands,
    ).toMatchObject([
      { invocation: "/review", argumentHint: "[branch]", kind: "command" },
      { invocation: "/skill:test", kind: "skill" },
    ]);
  });

  it("preserves Codex native skill sigils and duplicate names with different native paths", () => {
    const catalog = codexCommands({
      data: [
        {
          skills: [
            {
              name: "test",
              path: "/repo/SKILL.md",
              scope: "repo",
              enabled: true,
              interface: { shortDescription: "Repo test" },
            },
            { name: "test", path: "/user/SKILL.md", scope: "user", description: "User test" },
            { name: "test", path: "/repo/SKILL.md" },
            { name: "disabled", path: "/disabled/SKILL.md", enabled: false },
          ],
        },
      ],
    });
    expect(catalog.commands.map((command) => command.invocation)).toEqual([
      "/compact",
      "/review",
      "$test",
      "$test",
    ]);
    expect(catalog.commands.slice(2)).toMatchObject([
      { scope: "project", description: "Repo test", path: "/repo/SKILL.md" },
      { scope: "user", path: "/user/SKILL.md" },
    ]);
  });

  it("only parses an actual leading slash command and preserves multiline arguments", () => {
    expect(slashCommand(" /review check\nthis ")).toEqual({
      name: "review",
      arguments: "check\nthis",
    });
    expect(slashCommand("explain /review")).toBeUndefined();
    expect(slashCommand("$skill")).toBeUndefined();
  });
});
