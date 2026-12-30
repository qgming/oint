import { batch, cleanup, computed, effect, signal } from "nsh";
import { backendCatalogIdentity } from "../../agents/models";
import { sessionCommands, watch, type AgentCatalog, type CliCommand, type CommandCatalog, type Session } from "../../workbench";
import { canExecuteCommand, commandSourceKey, createCommandCatalogCache, insertCommand, slashContext, type CommandSource } from "./command-catalog";

const EMPTY: CommandCatalog = { commands: [], supported: false, notice: "" };
const cache = createCommandCatalogCache((source, refresh) => sessionCommands(source.sessionId, refresh));

interface SlashCommandProps {
  session: Session;
  catalog: AgentCatalog;
  value: string;
  disabled: boolean;
}

export function useSlashCommands(props: SlashCommandProps) {
  const catalog = signal<CommandCatalog>(EMPTY);
  const loadedKey = signal("");
  const pending = signal(false);
  const error = signal("");
  const highlighted = signal<string | null>(null);
  const selection = signal<{ start: number; end: number } | null>(null);
  const composing = signal(false);
  const dismissed = signal("");
  const runtimeId = signal("");
  const revision = signal(0);
  let generation = 0;
  let requestKey = "";
  let disposed = false;
  const stop = watch((stamp) => batch(() => {
    runtimeId.set(stamp.runtimeId);
    revision.set(stamp.catalogSequence ?? stamp.sequence);
  }), "catalog");
  cleanup(() => { disposed = true; generation++; stop(); });

  const source = computed<CommandSource | undefined>(() => {
    const backend = props.catalog.backends.find((entry) => entry.id === props.session.backend);
    if (!runtimeId() || !backend?.enabled || !backend.available) return undefined;
    return { sessionId: props.session.id, projectId: props.session.projectId, backend: backend.id, model: props.session.model,
      identity: backendCatalogIdentity(backend), runtimeId: runtimeId(), revision: revision() };
  });
  const sourceKey = computed(() => { const current = source(); return current ? commandSourceKey(current) : ""; });
  const context = computed(() => composing() ? null : slashContext(props.value, selection()));
  const dismissKey = () => JSON.stringify([props.session.id, props.session.backend, props.value]);
  const open = computed(() => !props.disabled && !!context() && dismissed() !== dismissKey());
  const ready = computed(() => !!sourceKey() && loadedKey() === sourceKey());
  const indexed = computed(() => ready() ? catalog().commands.map((command) => ({ command, search: (command.name + " " + command.description).toLowerCase() })) : []);
  const commands = computed(() => {
    const query = context()?.query.toLowerCase() ?? "";
    return indexed().filter((entry) => !query || entry.search.includes(query)).map((entry) => entry.command);
  });
  const chosen = computed(() => {
    const available = commands();
    const query = context()?.query.toLowerCase() ?? "";
    return (query ? available.find((command) => command.name.toLowerCase().startsWith(query)) : undefined)
      ?? available.find((command) => command.name === highlighted())
      ?? available[0];
  });
  const canExecute = computed(() => {
    const command = chosen();
    const current = context();
    return !!command && !!current && !pending() && canExecuteCommand(props.value, current, command);
  });

  const refresh = async (force = true, requested = source()) => {
    if (!requested || disposed) return;
    const token = ++generation;
    const key = commandSourceKey(requested);
    requestKey = key;
    const saved = cache.peek(requested);
    batch(() => {
      if (saved) { catalog.set(saved); loadedKey.set(key); }
      pending.set(true); error.set("");
    });
    try {
      const next = await cache.read(requested, force);
      if (!disposed && token === generation && key === sourceKey()) {
        batch(() => { catalog.set(next); loadedKey.set(key); });
      }
    } catch (reason) {
      if (!disposed && token === generation && key === sourceKey()) {
        batch(() => { loadedKey.set(""); catalog.set(EMPTY); error.set(reason instanceof Error ? reason.message : String(reason)); });
      }
    } finally {
      if (!disposed && token === generation) pending.set(false);
    }
  };

  effect(() => {
    const current = open() ? source() : undefined;
    const key = current ? commandSourceKey(current) : "";
    if (key === requestKey) return;
    const token = ++generation;
    requestKey = key;
    queueMicrotask(() => {
      if (disposed || token !== generation) return;
      batch(() => { pending.set(false); error.set(""); highlighted.set(null); });
      if (current) void refresh(false, current);
    });
  });

  const dismiss = () => dismissed.set(dismissKey());
  const choose = (name: string): { text: string; caret: number; command: CliCommand } | undefined => {
    if (!open() || !ready() || pending()) return undefined;
    const command = commands().find((command) => command.name === name);
    const current = context();
    if (!command || !current) return undefined;
    return { ...insertCommand(props.value, current, command), command };
  };
  return { open, ready, pending, error, catalog, commands, chosen, highlighted, selection, composing, canExecute, choose, dismiss, refresh };
}
