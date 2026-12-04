import { Search } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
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

export function useBackendOptions(
  api: WorkbenchApi,
  backend: BackendId,
  projectId: string | undefined,
  executable: string,
  enabled = true,
) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{ options?: BackendOptions; loading: boolean; error: string }>(
    { loading: enabled, error: "" },
  );
  // A path change or explicit refresh requires a new native query even for the same backend.
  // biome-ignore lint/correctness/useExhaustiveDependencies: executable/revision invalidate the current CLI catalog.
  useEffect(() => {
    let active = true;
    setState({ loading: enabled, error: "" });
    if (enabled)
      void api.backendOptions(backend, projectId).then(
        (options) => {
          if (active) setState({ options, loading: false, error: "" });
        },
        (reason) => {
          if (active)
            setState({
              loading: false,
              error: reason instanceof Error ? reason.message : String(reason),
            });
        },
      );
    return () => {
      active = false;
    };
  }, [api, backend, projectId, executable, enabled, revision]);
  return { ...state, refresh: () => setRevision((value) => value + 1) };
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
