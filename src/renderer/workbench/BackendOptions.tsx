import { Search } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { Button } from "@/renderer/components/ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
  ComboboxValue,
} from "@/renderer/components/ui/combobox";
import { InputGroupAddon } from "@/renderer/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/renderer/components/ui/select";
import { cn } from "@/renderer/lib/utils";
import { migratePermissionMode } from "@/shared/permissions";
import {
  type BackendId,
  type BackendOptions,
  type BackendOptionsUpdate,
  backendOptionsCatalogIdentity,
  type Choice,
  type WorkbenchApi,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import { permissionChoices, permissionLabel } from "./permissions";
import type { UIStrings } from "./strings";

interface CatalogState {
  options?: BackendOptions;
  loading: boolean;
  error: string;
}

const disabledCatalog: CatalogState = { loading: false, error: "" };
const catalogs = new WeakMap<WorkbenchApi, Map<string, ReturnType<typeof createCatalog>>>();

function createCatalog(
  api: WorkbenchApi,
  backend: BackendId,
  contextId: string | undefined,
  identity: string,
) {
  let state: CatalogState = { loading: true, error: "" };
  let requested = false;
  let generation = 0;
  let pending: Promise<void> | undefined;
  let forced: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retired = false;
  const listeners = new Set<() => void>();
  function publish(next: CatalogState) {
    if (retired) return;
    state = next;
    for (const listener of listeners) listener();
  }
  function older(options: BackendOptions) {
    return Boolean(
      options.metadata &&
        state.options?.metadata &&
        options.metadata.updatedAt < state.options.metadata.updatedAt,
    );
  }
  function receive(options: BackendOptions) {
    if (retired || older(options)) return;
    requested = true;
    publish({
      options,
      loading: Boolean(options.metadata?.refreshing || forced),
      error: options.metadata?.error ?? "",
    });
  }
  function load(refresh = false, revalidate = false): Promise<void> {
    if (retired) return Promise.resolve();
    if (forced) return forced;
    if (pending && !refresh) return pending;
    if (requested && !refresh && !revalidate) return Promise.resolve();
    requested = true;
    const current = ++generation;
    const previousUpdate = state.options?.metadata?.updatedAt ?? -1;
    const previous = pending;
    publish({ ...state, loading: true, error: "" });
    let request!: Promise<void>;
    const invoke = () => {
      if (retired) return Promise.resolve(undefined);
      return refresh
        ? api.backendOptions(backend, contextId, true)
        : api.backendOptions(backend, contextId);
    };
    // A force request follows an ordinary in-flight read. Repeated force
    // requests share this promise, so the renderer also avoids duplicate IPC.
    const response = refresh && previous ? previous.then(invoke, invoke) : invoke();
    request = response.then(
      (options) => {
        if (pending === request) pending = undefined;
        if (forced === request) forced = undefined;
        if (retired || !options) return;
        if (generation === current) {
          if (!older(options)) receive(options);
          else
            publish({
              ...state,
              loading: Boolean(state.options?.metadata?.refreshing),
              error: state.options?.metadata?.error ?? "",
            });
        }
      },
      (reason) => {
        if (pending === request) pending = undefined;
        if (forced === request) forced = undefined;
        if (retired) return;
        if (generation === current) {
          const newer =
            state.options?.metadata && state.options.metadata.updatedAt > previousUpdate;
          publish({
            ...state,
            loading: Boolean(newer && state.options?.metadata?.refreshing),
            error: newer
              ? (state.options?.metadata?.error ?? "")
              : reason instanceof Error
                ? reason.message
                : String(reason),
          });
        }
      },
    );
    if (refresh) forced = request;
    else pending = request;
    return request;
  }
  function schedule() {
    if (retired || timer || !listeners.size) return;
    timer = setTimeout(
      () => {
        timer = undefined;
        if (retired || !listeners.size) return;
        // Only mounted pickers remain active. The main process checks the TTL
        // and markers before deciding whether any native read is necessary.
        void load(false, true);
        schedule();
      },
      24 * 60 * 60 * 1000,
    );
  }
  return {
    backend,
    contextId,
    identity,
    getSnapshot: () => state,
    subscribe: (listener: () => void) => {
      if (retired) return () => {};
      listeners.add(listener);
      schedule();
      return () => {
        listeners.delete(listener);
        if (!listeners.size && timer) {
          clearTimeout(timer);
          timer = undefined;
        }
      };
    },
    load,
    update: receive,
    retire() {
      if (retired) return;
      retired = true;
      generation++;
      if (timer) clearTimeout(timer);
      timer = undefined;
      listeners.clear();
    },
  };
}

function catalogKey(backend: BackendId, contextId: string | undefined, identity: string) {
  return JSON.stringify([backend, contextId, identity]);
}

function getCatalog(
  api: WorkbenchApi,
  backend: BackendId,
  projectId: string | undefined,
  executable: string,
) {
  let cache = catalogs.get(api);
  if (!cache) {
    cache = new Map();
    catalogs.set(api, cache);
  }
  const key = catalogKey(backend, projectId, executable);
  let catalog = cache.get(key);
  if (!catalog) {
    catalog = createCatalog(api, backend, projectId, executable);
    cache.set(key, catalog);
  }
  return catalog;
}

function currentCatalog(
  catalog: ReturnType<typeof createCatalog>,
  snapshot: Pick<WorkbenchSnapshot, "backends" | "sessions" | "projects">,
) {
  const info = snapshot.backends.find((item) => item.id === catalog.backend);
  const session = snapshot.sessions.find((item) => item.id === catalog.contextId);
  const project = snapshot.projects.find(
    (item) => item.id === (session?.projectId ?? catalog.contextId),
  );
  return (
    info !== undefined &&
    Boolean(info.path) &&
    (catalog.contextId === undefined || project !== undefined) &&
    catalog.identity === backendOptionsCatalogIdentity(info, session?.cwd ?? project?.path)
  );
}

/** Restored contexts attach source watches through a new ordinary cache read. */
export function syncBackendOptions(api: WorkbenchApi, snapshot: WorkbenchSnapshot) {
  const cache = catalogs.get(api);
  if (!cache) return;
  for (const [key, catalog] of cache) {
    if (
      snapshot.settings.backends[catalog.backend].enabled === false ||
      !currentCatalog(catalog, snapshot)
    ) {
      catalog.retire();
      cache.delete(key);
    }
  }
}

/** Apply background results only to the installed CLI and context that requested them. */
export function updateBackendOptions(api: WorkbenchApi, update: BackendOptionsUpdate) {
  const cache = catalogs.get(api);
  cache
    ?.get(catalogKey(update.backend, update.projectOrSessionId, update.identity))
    ?.update(update.options);
}

export function preloadBackendOptions(
  api: WorkbenchApi,
  backend: BackendId,
  projectId: string | undefined,
  executable: string,
) {
  return getCatalog(api, backend, projectId, executable).load();
}

export function refreshBackendOptions(
  api: WorkbenchApi,
  backend: BackendId,
  projectId: string | undefined,
  executable: string,
) {
  return getCatalog(api, backend, projectId, executable).load(true);
}

export function useBackendOptions(
  api: WorkbenchApi,
  backend: BackendId,
  projectId: string | undefined,
  executable: string,
  enabled = true,
) {
  const catalog = useMemo(
    () => (enabled ? getCatalog(api, backend, projectId, executable) : undefined),
    [api, backend, projectId, executable, enabled],
  );
  const state = useSyncExternalStore(
    catalog?.subscribe ?? (() => () => {}),
    catalog?.getSnapshot ?? (() => disabledCatalog),
  );
  useEffect(() => {
    void catalog?.load();
  }, [catalog]);
  return { ...state, refresh: () => void catalog?.load(true) };
}

export function ChoiceSelect({
  id,
  label,
  value,
  choices,
  disabled,
  onChange,
  text,
  className,
  defaultLabel,
  unavailableLabel,
  loading,
  searchable = false,
  compact = false,
  icon,
  placeholder,
  showUnavailableChoice = true,
  includeDefault = true,
  resolvedValue,
}: {
  id?: string;
  label?: string;
  value: string;
  choices: Choice[];
  disabled?: boolean;
  onChange: (value: string) => void;
  text: UIStrings;
  className?: string;
  defaultLabel?: string;
  unavailableLabel?: string;
  loading?: boolean;
  searchable?: boolean;
  compact?: boolean;
  icon?: ReactNode;
  placeholder?: string;
  showUnavailableChoice?: boolean;
  includeDefault?: boolean;
  /** Display the resolved native choice while keeping inherited settings untouched until selection. */
  resolvedValue?: string;
}) {
  const typeaheadKey = useRef<KeyboardEvent | null>(null);
  const selectedId = resolvedValue ?? value;
  const items = useMemo(
    () => [
      ...(includeDefault
        ? [{ id: "", label: defaultLabel || text.nativeDefault, disabled: Boolean(placeholder) }]
        : []),
      ...(showUnavailableChoice && selectedId && !choices.some((choice) => choice.id === selectedId)
        ? [
            {
              id: selectedId,
              label: `${unavailableLabel || selectedId}${loading ? "" : ` (${text.unavailable})`}`,
              disabled: true,
            },
          ]
        : []),
      ...choices.map((choice) => ({ ...choice, disabled: false })),
    ],
    [
      choices,
      selectedId,
      defaultLabel,
      unavailableLabel,
      loading,
      placeholder,
      showUnavailableChoice,
      includeDefault,
      text.nativeDefault,
      text.unavailable,
    ],
  );
  const selected = items.find((item) => item.id === selectedId) ?? {
    id: selectedId,
    label:
      unavailableLabel || selectedId || (includeDefault ? text.nativeDefault : text.unavailable),
    disabled: true,
  };
  const triggerClass = cn("wb-choice-trigger", compact && "wb-choice-compact", className);
  const labelContent = (
    <>
      <span className="wb-choice-icon">{icon}</span>
      <span className="wb-choice-value">
        {selectedId || !placeholder ? selected.label : placeholder}
      </span>
    </>
  );
  if (searchable)
    return (
      <Combobox
        items={items}
        value={selected}
        onValueChange={(item, details) => {
          if (item && !item.disabled && item.id !== value && details.reason !== "none")
            onChange(item.id);
        }}
        itemToStringLabel={(item) => item.label}
        itemToStringValue={(item) => item.id}
        isItemEqualToValue={(a, b) => a.id === b.id}
        filter={(item, query) =>
          `${item.label} ${item.id}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
        }
        autoHighlight
        disabled={disabled}
      >
        <ComboboxTrigger
          id={id}
          aria-label={label}
          title={selected.label}
          data-value={selectedId}
          className={triggerClass}
          render={<Button variant="outline" />}
        >
          <ComboboxValue>{labelContent}</ComboboxValue>
        </ComboboxTrigger>
        <ComboboxContent className="wb-choice-popup" align="start">
          <ComboboxInput
            showTrigger={false}
            placeholder={text.searchOptions}
            aria-label={text.searchOptions}
          >
            <InputGroupAddon>
              <Search size={15} aria-hidden="true" />
            </InputGroupAddon>
          </ComboboxInput>
          <ComboboxEmpty>{text.noMatchingOptions}</ComboboxEmpty>
          <ComboboxList>
            {(item: (typeof items)[number]) => (
              <ComboboxItem
                key={item.id}
                value={item}
                disabled={item.disabled}
                data-value={item.id}
                className="wb-choice-item"
              >
                {item.label}
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
    );
  return (
    <Select
      value={selectedId}
      disabled={disabled}
      items={items.map((item) => ({ value: item.id, label: item.label }))}
      onValueChange={(next, details) => {
        // Catalog reconciliation can propose the initial value with no user
        // event. It must not overwrite a model change's saved permission.
        // Closed-trigger typeahead also omits its event, but runs during keydown.
        if (
          disabled ||
          (details.reason === "none" && details.event.type === "base-ui" && !typeaheadKey.current)
        ) {
          details.cancel();
          return;
        }
        if (next !== null && next !== value) onChange(next);
      }}
    >
      <SelectTrigger
        id={id}
        aria-label={label}
        title={selected.label}
        data-value={selectedId}
        className={triggerClass}
        onKeyDownCapture={(event) => {
          if (event.key.length !== 1 || event.ctrlKey || event.altKey || event.metaKey) return;
          const nativeEvent = event.nativeEvent;
          typeaheadKey.current = nativeEvent;
          queueMicrotask(() => {
            if (typeaheadKey.current === nativeEvent) typeaheadKey.current = null;
          });
        }}
      >
        <SelectValue>{labelContent}</SelectValue>
      </SelectTrigger>
      <SelectContent
        alignItemWithTrigger={false}
        align="start"
        className="wb-choice-popup wb-select-popup"
      >
        {items.map((item) => (
          <SelectItem
            key={item.id}
            value={item.id}
            disabled={item.disabled}
            data-value={item.id}
            className="wb-choice-item"
          >
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function PermissionSelect({
  backend,
  options,
  model,
  ...props
}: Omit<Parameters<typeof ChoiceSelect>[0], "choices"> & {
  backend: BackendId;
  options?: BackendOptions;
  model?: string;
}) {
  const choices = permissionChoices(backend, options, model);
  if (!choices.length) return null;
  const value = migratePermissionMode(backend, props.value);
  return (
    <ChoiceSelect
      {...props}
      resolvedValue={value}
      includeDefault={false}
      showUnavailableChoice={true}
      unavailableLabel={
        value ? permissionLabel(backend, value, props.text) : props.text.unavailable
      }
      choices={choices.map(({ id }) => ({
        id,
        label: permissionLabel(backend, id, props.text),
      }))}
    />
  );
}

export function ModelSelect({
  options,
  ...props
}: Omit<Parameters<typeof ChoiceSelect>[0], "choices"> & { options?: BackendOptions }) {
  const value = props.value || options?.defaultModel || "";
  const model = options?.models.find((item) => item.id === value || item.aliases?.includes(value));
  return (
    <ChoiceSelect
      {...props}
      resolvedValue={model?.id ?? value}
      choices={options?.models ?? []}
      includeDefault={false}
      searchable
    />
  );
}

export function AgentSelect({
  options,
  ...props
}: Omit<Parameters<typeof ChoiceSelect>[0], "choices"> & { options?: BackendOptions }) {
  const choices = options?.agentModes ?? [];
  if (!choices.length) return null;
  const nativeDefault = choices.find((choice) => choice.id === options?.defaultAgent);
  return (
    <ChoiceSelect
      {...props}
      choices={choices}
      defaultLabel={
        options?.defaultAgent
          ? `${props.text.defaultOption} (${nativeDefault?.label ?? options.defaultAgent})`
          : props.text.nativeDefault
      }
    />
  );
}

export function reasoningEffortLabel(value: string): string {
  const labels: Record<string, string> = {
    off: "Off",
    none: "None",
    minimal: "Minimal",
    low: "Low",
    medium: "Medium",
    high: "High",
    xhigh: "XHigh",
    max: "Max",
    ultra: "Ultra",
  };
  return labels[value] ?? value;
}
