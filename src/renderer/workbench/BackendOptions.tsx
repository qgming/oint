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
import type { BackendId, BackendOptions, Choice, WorkbenchApi } from "@/shared/workbench";
import { permissionChoices, permissionLabel, permissionValue } from "./permissions";
import type { UIStrings } from "./strings";

interface CatalogState {
  options?: BackendOptions;
  loading: boolean;
  error: string;
}

const disabledCatalog: CatalogState = { loading: false, error: "" };
const catalogs = new WeakMap<WorkbenchApi, Map<string, ReturnType<typeof createCatalog>>>();

function createCatalog(api: WorkbenchApi, backend: BackendId, projectId: string | undefined) {
  let state: CatalogState = { loading: true, error: "" };
  let requested = false;
  let generation = 0;
  let pending: Promise<void> | undefined;
  const listeners = new Set<() => void>();
  function publish(next: CatalogState) {
    state = next;
    for (const listener of listeners) listener();
  }
  return {
    getSnapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    load(refresh = false): Promise<void> {
      if (requested && !refresh) return pending ?? Promise.resolve();
      requested = true;
      const current = ++generation;
      publish({ ...state, loading: true, error: "" });
      const request = refresh
        ? api.backendOptions(backend, projectId, true)
        : api.backendOptions(backend, projectId);
      pending = request.then(
        (options) => {
          if (generation === current) publish({ options, loading: false, error: "" });
        },
        (reason) => {
          if (generation === current)
            publish({
              ...state,
              loading: false,
              error: reason instanceof Error ? reason.message : String(reason),
            });
        },
      );
      return pending;
    },
  };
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
  const key = JSON.stringify([backend, projectId, executable]);
  let catalog = cache.get(key);
  if (!catalog) {
    catalog = createCatalog(api, backend, projectId);
    cache.set(key, catalog);
  }
  return catalog;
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
}) {
  const typeaheadKey = useRef<KeyboardEvent | null>(null);
  const items = useMemo(
    () => [
      { id: "", label: defaultLabel || text.nativeDefault, disabled: Boolean(placeholder) },
      ...(showUnavailableChoice && value && !choices.some((choice) => choice.id === value)
        ? [
            {
              id: value,
              label: `${unavailableLabel || value}${loading ? "" : ` (${text.unavailable})`}`,
              disabled: true,
            },
          ]
        : []),
      ...choices.map((choice) => ({ ...choice, disabled: false })),
    ],
    [
      choices,
      value,
      defaultLabel,
      unavailableLabel,
      loading,
      placeholder,
      showUnavailableChoice,
      text.nativeDefault,
      text.unavailable,
    ],
  );
  const selected = items.find((item) => item.id === value) ?? {
    id: value,
    label: unavailableLabel || value || text.nativeDefault,
    disabled: true,
  };
  const triggerClass = cn("wb-choice-trigger", compact && "wb-choice-compact", className);
  const labelContent = (
    <>
      <span className="wb-choice-icon">{icon}</span>
      <span className="wb-choice-value">
        {value || !placeholder ? selected.label : placeholder}
      </span>
    </>
  );
  if (searchable)
    return (
      <Combobox
        items={items}
        value={selected}
        onValueChange={(item) => {
          if (item && !item.disabled && item.id !== value) onChange(item.id);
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
          data-value={value}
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
      value={value}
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
        data-value={value}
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
  return (
    <ChoiceSelect
      {...props}
      value={permissionValue(backend, props.value)}
      showUnavailableChoice={false}
      defaultLabel={
        options?.defaultPermission
          ? `${props.text.defaultOption} (${permissionLabel(backend, options.defaultPermission, props.text)})`
          : props.text.nativeDefault
      }
      unavailableLabel={permissionLabel(backend, props.value, props.text)}
      choices={choices.map(({ id }) => ({
        id,
        label: permissionLabel(backend, id, props.text),
      }))}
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

export function reasoningEffortLabel(value: string, text: UIStrings): string {
  const labels: Record<string, string> = {
    off: text.effortOff,
    none: text.effortOff,
    minimal: text.effortMinimal,
    low: text.effortLow,
    medium: text.effortMedium,
    high: text.effortHigh,
    xhigh: text.effortXhigh,
    max: text.effortMax,
    ultra: text.effortUltra,
  };
  return labels[value] ?? value;
}
