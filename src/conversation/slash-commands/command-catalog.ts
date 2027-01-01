import type { CliCommand, CommandCatalog, SkillView } from "../../workbench";
import { t } from "../../i18n";

export interface CommandSource {
  sessionId: string;
  projectId: string;
  backend: string;
  model: string;
  identity: string;
  runtimeId: string;
  revision: number;
}

export interface SlashContext {
  query: string;
  end: number;
}

export function commandSourceKey(source: CommandSource): string {
  return JSON.stringify([source.runtimeId, source.sessionId, source.projectId, source.backend, source.model, source.identity, source.revision]);
}

export function slashContext(value: string, selection?: { start: number; end: number } | null): SlashContext | null {
  if (!value.startsWith("/") || value.startsWith("//")) return null;
  const end = value.search(/\s/);
  const tokenEnd = end < 0 ? value.length : end;
  const cursor = selection?.end ?? value.length;
  if (selection && selection.start !== selection.end) return null;
  if (cursor < 1 || cursor > tokenEnd || value.slice(1, tokenEnd).includes("/")) return null;
  return { query: value.slice(1, cursor), end: tokenEnd };
}

export function insertCommand(value: string, context: SlashContext, command: CliCommand) {
  const suffix = value.slice(context.end) || " ";
  return { text: command.insertText + suffix, caret: command.insertText.length + (suffix.match(/^\s+/)?.[0].length ?? 0) };
}

export function canExecuteCommand(value: string, context: SlashContext, command: CliCommand): boolean {
  return !command.argumentHint.trim() || !!value.slice(context.end).trim();
}

// The skill library already returns built-ins first. A managed skill wins over
// a built-in action or CLI command; never rewrite a native CLI's insert text.
export function slashCatalog(cli: CommandCatalog, skills: readonly Pick<SkillView, "name" | "description" | "enabled">[]): CommandCatalog {
  const commands: CliCommand[] = skills.filter((skill) => skill.enabled).map(({ name, description }) => ({
    name, description, argumentHint: "", insertText: `/${name}`, source: "oint-skill",
  }));
  const reserved = new Set(commands.map((command) => command.name.toLowerCase()));
  if (!reserved.has("swarm")) {
    commands.push({ name: "swarm", description: t("conversation.slash.swarm"), argumentHint: "<task>", insertText: "/swarm", source: "oint" });
    reserved.add("swarm");
  }
  for (const command of cli.commands) if (!reserved.has(command.name.toLowerCase())) commands.push(command);
  return { commands, supported: true, notice: cli.notice };
}

export function createCommandCatalogCache<T>(
  loader: (source: CommandSource, refresh: boolean) => Promise<T>,
  now = Date.now,
  limit = 32,
  ttl = 60_000,
) {
  const entries = new Map<string, { catalog: T; updatedAt: number }>();
  const requests = new Map<string, Promise<T>>();
  const peek = (source: CommandSource): T | undefined => {
    const key = commandSourceKey(source);
    const saved = entries.get(key);
    if (!saved || now() - saved.updatedAt >= ttl) return undefined;
    entries.delete(key);
    entries.set(key, saved);
    return saved.catalog;
  };
  const read = (source: CommandSource, refresh = false): Promise<T> => {
    const key = commandSourceKey(source);
    const pending = requests.get(key);
    if (pending) return pending;
    const saved = !refresh && peek(source);
    if (saved) return Promise.resolve(saved);
    if (requests.size >= limit) return Promise.reject(new Error(t("conversation.slash.busy")));
    const request = Promise.resolve().then(() => loader(source, refresh)).then((catalog) => {
      entries.delete(key);
      entries.set(key, { catalog, updatedAt: now() });
      while (entries.size > limit) entries.delete(entries.keys().next().value!);
      return catalog;
    }).catch((error) => {
      entries.delete(key);
      throw error;
    }).finally(() => { requests.delete(key); });
    requests.set(key, request);
    return request;
  };
  return { peek, read };
}
