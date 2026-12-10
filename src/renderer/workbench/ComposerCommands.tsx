import { BookOpen, Command, LoaderCircle, Puzzle, RefreshCw, Slash, Sparkles } from "lucide-react";
import {
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "@/renderer/components/ui/button";
import {
  type AgentCommand,
  type AgentCommandReference,
  BACKEND_LABELS,
  type BackendId,
  type WorkbenchApi,
  type WorkbenchSession,
} from "@/shared/workbench";
import { useBackendCommands } from "./BackendCommands";
import type { UIStrings } from "./strings";

const kinds = ["builtin", "command", "skill", "prompt", "extension"] as const;
const icons = {
  builtin: Command,
  command: Slash,
  skill: Sparkles,
  prompt: BookOpen,
  extension: Puzzle,
};

export function commandKindLabel(kind: AgentCommand["kind"], text: UIStrings): string {
  return {
    builtin: text.commandBuiltin,
    command: text.commandCustom,
    skill: text.commandSkill,
    prompt: text.commandPrompt,
    extension: text.commandExtension,
  }[kind];
}

export function commandScopeLabel(
  scope: AgentCommand["scope"],
  text: UIStrings,
): string | undefined {
  return scope
    ? {
        user: text.commandUser,
        project: text.commandProject,
        system: text.commandSystem,
        temporary: text.commandTemporary,
      }[scope]
    : undefined;
}

export function useComposerCommands({
  api,
  session,
  backend,
  executable,
  catalogIdentity = executable,
  enabled,
  value,
  textarea,
  onSelect,
  text,
}: {
  api: WorkbenchApi;
  session: WorkbenchSession;
  backend: BackendId;
  executable: string;
  catalogIdentity?: string;
  enabled: boolean;
  value: string;
  textarea: RefObject<HTMLTextAreaElement | null>;
  onSelect(value: string, command: AgentCommandReference): void;
  text: UIStrings;
}) {
  const id = useId();
  const panel = useRef<HTMLElement>(null);
  const [dismissed, setDismissed] = useState<string>();
  const [focused, setFocused] = useState(false);
  const [selection, setSelection] = useState({ key: "", index: 0 });
  const match = /^([/$])([^\s]*)$/u.exec(value);
  const open = enabled && focused && Boolean(match) && dismissed !== value;
  const query = match?.[2]?.toLocaleLowerCase() ?? "";
  const key = JSON.stringify([session.id, backend, catalogIdentity]);
  const liveKey =
    session.nativeCommands?.backend === backend && session.nativeCommands.identity === executable
      ? JSON.stringify(session.nativeCommands)
      : "";
  const state = useBackendCommands(api, backend, session.id, catalogIdentity, enabled, liveKey);

  useEffect(() => {
    setDismissed((previous) => (previous === value ? previous : undefined));
  }, [value]);

  const commands = useMemo(
    () =>
      kinds.flatMap((kind) =>
        (state.catalog?.commands ?? []).filter(
          (command) =>
            command.kind === kind &&
            (match?.[1] !== "$" || command.invocation.startsWith("$")) &&
            (!query ||
              [
                command.name,
                command.invocation,
                command.description,
                command.shortDescription ?? "",
                ...(command.aliases ?? []),
              ].some((value) => value.toLocaleLowerCase().includes(query))),
        ),
      ),
    [state.catalog, query, match?.[1]],
  );
  const selectionKey = JSON.stringify([
    key,
    value,
    commands.map((command) => [command.invocation, command.path]),
  ]);
  const selected = selection.key === selectionKey ? selection.index : 0;
  const setSelected = (index: number) => setSelection({ key: selectionKey, index });
  const active = commands[Math.min(selected, commands.length - 1)];
  const activeIndex = active ? commands.indexOf(active) : -1;

  function close() {
    setDismissed(value);
  }
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && target !== textarea.current) {
        setDismissed(value);
      }
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, value, textarea]);
  useEffect(() => {
    if (open && activeIndex >= 0)
      document.getElementById(`${id}-${activeIndex}`)?.scrollIntoView?.({ block: "nearest" });
  }, [open, activeIndex, id]);

  function choose(command: AgentCommand) {
    const remainder = /^[/$][^\s]*(?:\s([\s\S]*))?$/u.exec(value);
    const next = `${command.invocation} ${remainder ? (remainder[1] ?? "") : value}`;
    onSelect(next, {
      backend,
      invocation: command.invocation,
      ...(command.path ? { path: command.path } : {}),
    });
    setDismissed(next);
    textarea.current?.focus();
    requestAnimationFrame(() => textarea.current?.setSelectionRange(next.length, next.length));
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (!open || event.nativeEvent.isComposing || event.keyCode === 229) return false;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return true;
    }
    if (["ArrowDown", "ArrowUp"].includes(event.key)) {
      event.preventDefault();
      if (commands.length)
        setSelected(
          (activeIndex + (event.key === "ArrowDown" ? 1 : -1) + commands.length) % commands.length,
        );
      return true;
    }
    if (
      (event.key === "Enter" && !event.shiftKey) ||
      (event.key === "Tab" && active && !event.shiftKey)
    ) {
      event.preventDefault();
      if (active) choose(active);
      return true;
    }
    return false;
  }

  return {
    onKeyDown,
    textareaProps: {
      "aria-autocomplete": "list" as const,
      "aria-controls": open ? id : undefined,
      "aria-expanded": open,
      "aria-activedescendant": open && active ? `${id}-${activeIndex}` : undefined,
      onFocus: () => setFocused(true),
      onBlur: () => setFocused(false),
    },
    popup: open ? (
      <section
        ref={panel}
        aria-label={text.commands}
        className="wb-commands"
        data-slot="composer-commands"
        onMouseDown={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            close();
            textarea.current?.focus();
          }
        }}
      >
        <div className="wb-commands-heading">
          <span>
            <strong>{BACKEND_LABELS[backend]}</strong>
            <span>{text.commands}</span>
            <span className="wb-commands-count">{state.catalog?.commands.length ?? ""}</span>
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            type="button"
            aria-label={text.commandsRefresh}
            title={text.commandsRefresh}
            disabled={state.loading}
            onClick={state.refresh}
          >
            <RefreshCw className={state.loading ? "animate-spin" : undefined} />
          </Button>
        </div>
        <div
          id={id}
          className="wb-commands-list"
          role="listbox"
          aria-label={text.commandsNative}
          aria-busy={state.loading}
        >
          {state.loading && !state.catalog ? (
            <p className="wb-commands-state" role="status">
              <LoaderCircle className="animate-spin" />
              {text.commandsLoading}
            </p>
          ) : state.error && !state.catalog ? (
            <div className="wb-commands-state" role="alert">
              <span>{state.error}</span>
              <Button size="sm" variant="outline" type="button" onClick={state.refresh}>
                {text.retry}
              </Button>
            </div>
          ) : commands.length ? (
            kinds.map((kind) => {
              const items = commands.filter((item) => item.kind === kind);
              if (!items.length) return null;
              const Icon = icons[kind];
              return (
                // biome-ignore lint/a11y/useSemanticElements: ARIA listbox groups contain options, not form controls.
                <div
                  key={kind}
                  role="group"
                  className="wb-command-group"
                  aria-label={commandKindLabel(kind, text)}
                >
                  <div className="wb-commands-group">
                    <Icon aria-hidden="true" />
                    {commandKindLabel(kind, text)}
                    <span>{items.length}</span>
                  </div>
                  {items.map((command) => {
                    const index = commands.indexOf(command);
                    return (
                      <div
                        key={`${command.invocation}:${command.path ?? ""}`}
                        id={`${id}-${index}`}
                        role="option"
                        tabIndex={-1}
                        aria-selected={active === command}
                        className="wb-command-option"
                        onPointerMove={(event) => {
                          if (event.pointerType !== "touch") setSelected(index);
                        }}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => choose(command)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") choose(command);
                        }}
                      >
                        <div className="wb-command-name">
                          <code>{command.invocation}</code>
                          {command.argumentHint && <span>{command.argumentHint}</span>}
                          {command.scope && <small>{commandScopeLabel(command.scope, text)}</small>}
                        </div>
                        {(command.shortDescription || command.description) && (
                          <p title={command.description}>
                            {command.shortDescription || command.description}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })
          ) : (
            <p className="wb-commands-state">
              {state.catalog?.commands.length ? text.commandsNoMatch : text.commandsEmpty}
            </p>
          )}
        </div>
        {state.error && state.catalog && (
          <p className="wb-commands-error" role="alert">
            {state.error}
          </p>
        )}
        {!state.loading && !state.error && !commands.length && (
          <p className="wb-commands-limit">{text.commandsProtocolHint}</p>
        )}
      </section>
    ) : null,
  };
}
