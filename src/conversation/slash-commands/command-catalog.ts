import type { CliCommand, CommandCatalog } from "../../workbench";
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

export function createCommandCatalogCache(
  loader: (source: CommandSource, refresh: boolean) => Promise<CommandCatalog>,
  now = Date.now,
  limit = 32,
  ttl = 60_000,
) {
  const entries = new Map<string, { catalog: CommandCatalog; updatedAt: number }>();
  const requests = new Map<string, Promise<CommandCatalog>>();
  const peek = (source: CommandSource): CommandCatalog | undefined => {
    const key = commandSourceKey(source);
    const saved = entries.get(key);
    if (!saved || now() - saved.updatedAt >= ttl) return undefined;
    entries.delete(key);
    entries.set(key, saved);
    return saved.catalog;
  };
  const read = (source: CommandSource, refresh = false): Promise<CommandCatalog> => {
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
