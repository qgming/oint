import type { AgentCommand, AgentCommandCatalog } from "@/shared/workbench";
import { array, type JsonObject, object, string } from "./process";

/** Preserve native list order, including same-named skills at different paths. */
export function commandCatalog(commands: AgentCommand[]): AgentCommandCatalog {
  const seen = new Set<string>();
  return {
    commands: commands.filter((command) => {
      const key = JSON.stringify([command.invocation, command.path ?? ""]);
      if (!command.name || !/^[/$][^\s]+$/u.test(command.invocation) || seen.has(key)) return false;
      seen.add(key);
      return true;
    }),
  };
}

export function claudeCommands(value: unknown): AgentCommandCatalog {
  const builtinNames = new Set(
    array(value)
      .filter((value) => object(value).builtin === true)
      .map((value) => string(object(value).name)),
  );
  return commandCatalog(
    array(value)
      .filter(
        (value) => object(value).builtin === true || !builtinNames.has(string(object(value).name)),
      )
      .map((value) => {
        const item = object(value);
        const name = string(item.name);
        return {
          name,
          invocation: `/${name}`,
          description: string(item.description),
          argumentHint: string(item.argumentHint),
          aliases: array(item.aliases).filter(
            (value): value is string => typeof value === "string",
          ),
          kind: item.builtin === true ? "builtin" : "command",
        };
      }),
  );
}

export function piCommands(value: unknown): AgentCommandCatalog {
  return commandCatalog([
    ...array(value).map((value): AgentCommand => {
      const item = object(value);
      const source = object(item.sourceInfo);
      const scope = string(source.scope);
      return {
        name: string(item.name),
        invocation: `/${string(item.name)}`,
        description: string(item.description),
        kind:
          item.source === "skill"
            ? "skill"
            : item.source === "prompt"
              ? "prompt"
              : item.source === "extension"
                ? "extension"
                : "command",
        ...(["user", "project", "temporary"].includes(scope)
          ? { scope: scope as AgentCommand["scope"] }
          : {}),
        ...(string(source.path) ? { path: string(source.path) } : {}),
      };
    }),
    {
      name: "compact",
      invocation: "/compact",
      description: "Compact the current conversation context",
      argumentHint: "[instructions]",
      kind: "builtin",
    },
  ]);
}

export function acpCommands(value: unknown): AgentCommandCatalog {
  return commandCatalog(
    array(value).map((value): AgentCommand => {
      const item = object(value);
      const meta = object(item._meta);
      const kind = string(item.type) || string(meta.kind);
      return {
        name: string(item.name),
        invocation: `/${string(item.name)}`,
        description: string(item.description),
        argumentHint: string(object(item.input).hint),
        kind: kind === "skill" ? "skill" : item.name === "compact" ? "builtin" : "command",
      };
    }),
  );
}

/** Only TUI actions with real app-server methods belong in this catalog. */
export function codexCommands(response: JsonObject): AgentCommandCatalog {
  return commandCatalog([
    {
      name: "compact",
      invocation: "/compact",
      description: "Compact the current conversation context",
      kind: "builtin",
    },
    {
      name: "review",
      invocation: "/review",
      description: "Review uncommitted changes, or provide custom review instructions",
      argumentHint: "[instructions]",
      kind: "builtin",
    },
    ...array(response.data)
      .flatMap((entry) => array(object(entry).skills))
      .flatMap((value): AgentCommand[] => {
        const item = object(value);
        if (item.enabled === false || !string(item.path)) return [];
        const scope = string(item.scope);
        return [
          {
            name: string(item.name),
            invocation: `$${string(item.name)}`,
            description:
              string(item.description) ||
              string(object(item.interface).shortDescription) ||
              string(item.shortDescription),
            shortDescription:
              string(object(item.interface).shortDescription) || string(item.shortDescription),
            kind: "skill",
            path: string(item.path),
            scope: scope === "repo" ? "project" : scope === "user" ? "user" : "system",
          },
        ];
      }),
  ]);
}

export function slashCommand(prompt: string): { name: string; arguments: string } | undefined {
  const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/u.exec(prompt.trim());
  return match?.[1] ? { name: match[1], arguments: match[2] ?? "" } : undefined;
}
