import { cleanup, computed, linkedSignal, resource, signal } from "nsh";
import { backendCatalogIdentity } from "../../agents/models";
import { sameRecord } from "../../records";
import { sessionCommands, skills, watch, type AgentCatalog, type CliCommand, type CommandCatalog, type Session } from "../../workbench";
import { canExecuteCommand, createCommandCatalogCache, insertCommand, slashCatalog, slashContext, type CommandSource } from "./command-catalog";

const EMPTY: CommandCatalog = { commands: [], supported: false, notice: "" };
const cache = createCommandCatalogCache(async (source, refresh) => {
  const [cli, library] = await Promise.all([sessionCommands(source.sessionId, refresh), skills()]);
  // Don't retain every skill's file list in each session's command cache.
  return { cli, skills: library.map(({ name, description, enabled }) => ({ name, description, enabled })) };
});

interface SlashCommandProps {
  session: Session;
  catalog: AgentCatalog;
  value: string;
  disabled: boolean;
}

export function useSlashCommands(props: SlashCommandProps) {
  const selection = signal<{ start: number; end: number } | null>(null);
  const composing = signal(false);
  const dismissed = signal("");
  const version = signal<{ runtimeId: string; revision: number }>();
  cleanup(watch((stamp) => version.set({ runtimeId: stamp.runtimeId, revision: stamp.catalogSequence ?? stamp.sequence }), "catalog"));

  const context = computed(() => composing() ? null : slashContext(props.value, selection()));
  const dismissKey = () => JSON.stringify([props.session.id, props.session.backend, props.value]);
  const open = computed(() => !props.disabled && !!context() && dismissed() !== dismissKey());
  const source = computed<CommandSource | undefined>((previous) => {
    const stamp = version();
    if (!open() || !stamp) return undefined;
    const backend = props.catalog.backends.find((entry) => entry.id === props.session.backend);
    if (!backend?.enabled || !backend.available) return undefined;
    const current = { sessionId: props.session.id, projectId: props.session.projectId, backend: backend.id,
      model: props.session.model, identity: backendCatalogIdentity(backend), ...stamp };
    return previous && sameRecord(previous, current) ? previous : current;
  });
  const highlighted = linkedSignal<string | null>(() => { source(); return null; });
  const result = resource(source, async (current, info) => ({ current, data: await cache.read(current, info.refetching) }));
  const pending = result.loading;
  const error = () => {
    const reason = source() && !pending() ? result.error() : undefined;
    return reason instanceof Error ? reason.message : String(reason ?? "");
  };
  // NSH keeps the previous result during a load. Commands must never cross
  // session/configuration boundaries or remain executable after a failed read.
  const catalog = computed(() => {
    const loaded = result();
    return loaded && loaded.current === source() && !result.error() ? slashCatalog(loaded.data.cli, loaded.data.skills) : EMPTY;
  });
  const ready = () => catalog() !== EMPTY;
  const indexed = computed(() => catalog().commands.map((command) => ({ command, search: (command.name + " " + command.description).toLowerCase() })));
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
  const dismiss = () => dismissed.set(dismissKey());
  const choose = (name: string): { text: string; caret: number; command: CliCommand } | undefined => {
    if (!open() || !ready() || pending()) return undefined;
    const command = commands().find((command) => command.name === name);
    const current = context();
    if (!command || !current) return undefined;
    return { ...insertCommand(props.value, current, command), command };
  };
  return { open, ready, pending, error, catalog, commands, chosen, highlighted, selection, composing, canExecute, choose, dismiss, refresh: result.refetch };
}
