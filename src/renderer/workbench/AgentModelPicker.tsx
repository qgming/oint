import { Check, RefreshCw, Search, Shield } from "lucide-react";
import { useEffect, useId, useState } from "react";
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
import { DEFAULT_PERMISSION_MODE, isPermissionMode } from "@/shared/permissions";
import {
  BACKEND_IDS,
  BACKEND_LABELS,
  type BackendId,
  type BackendOptions,
  backendCatalogIdentity,
  type SessionConfiguration,
  type WorkbenchApi,
  type WorkbenchSession,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import { AgentIcon } from "./AgentIcon";
import {
  AgentSelect,
  PermissionSelect,
  reasoningEffortLabel,
  useBackendOptions,
} from "./BackendOptions";
import { permissionAfterModelChange, permissionChoices } from "./permissions";
import type { UIStrings } from "./strings";

export function AgentModelPicker({
  session,
  activeBackend,
  snapshot,
  api,
  configuration,
  options,
  text,
  disabled,
  saving,
  onChange,
}: {
  session: WorkbenchSession;
  activeBackend: BackendId;
  snapshot: WorkbenchSnapshot;
  api: WorkbenchApi;
  configuration: SessionConfiguration;
  options?: BackendOptions;
  text: UIStrings;
  disabled: boolean;
  saving: boolean;
  onChange(configuration: SessionConfiguration): void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [browsing, setBrowsing] = useState<BackendId>(activeBackend);
  const [query, setQuery] = useState("");
  useEffect(() => {
    setBrowsing(activeBackend);
  }, [activeBackend]);
  const backend = snapshot.backends.find((item) => item.id === browsing);
  const project = snapshot.projects.find((item) => item.id === session.projectId);
  const ownDirectory = Boolean(session.cwd && session.cwd !== project?.path);
  const catalog = useBackendOptions(
    api,
    browsing,
    ownDirectory ? session.id : session.projectId,
    `${backendCatalogIdentity(backend)}${ownDirectory ? `:${session.cwd}` : ""}`,
    open && Boolean(backend?.available) && snapshot.settings.backends[browsing].enabled !== false,
  );
  const same = browsing === activeBackend;
  const selectedOptions = same ? options : catalog.options;
  const preference = snapshot.settings.backends[browsing];
  const current: SessionConfiguration = same
    ? configuration
    : {
        model: preference.model,
        reasoningEffort: "",
        permissionMode: isPermissionMode(configuration.permissionMode)
          ? configuration.permissionMode
          : DEFAULT_PERMISSION_MODE,
        ...(browsing === "opencode" ? { agent: preference.agent ?? "" } : {}),
      };
  const currentId = current.model || selectedOptions?.defaultModel;
  const currentModel = selectedOptions?.models.find(
    (item) => item.id === currentId || item.aliases?.includes(currentId ?? ""),
  );
  const triggerModel = options?.models.find(
    (item) =>
      item.id === (configuration.model || options.defaultModel) ||
      item.aliases?.includes(configuration.model || options.defaultModel),
  );
  const effort = configuration.reasoningEffort;
  const pending = Boolean(session.pendingConfiguration);
  const label = triggerModel?.label || configuration.model || options?.defaultModel || text.model;
  const items = [
    ...(currentId &&
    !selectedOptions?.models.some(
      (item) => item.id === currentId || item.aliases?.includes(currentId),
    )
      ? [{ id: currentId, label: `${currentId} (${text.unavailable})`, disabled: true }]
      : []),
    ...(selectedOptions?.models ?? []).map((item) => ({ ...item, disabled: false })),
  ];
  const selected = items.find((item) => item.id === currentId || item.id === currentModel?.id) ?? {
    id: "",
    label: text.model,
    disabled: true,
  };
  const efforts = currentModel?.reasoningEfforts ?? [];
  const blocked = disabled || saving || !selectedOptions || preference.enabled === false;
  function choose(patch: Partial<SessionConfiguration>) {
    if (!blocked) onChange({ ...current, ...patch, ...(!same ? { backend: browsing } : {}) });
  }
  return (
    <Combobox
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setBrowsing(activeBackend);
          setQuery("");
        }
      }}
      inputValue={query}
      onInputValueChange={setQuery}
      items={items}
      value={same ? selected : null}
      disabled={disabled || saving}
      itemToStringLabel={(item) => item.label}
      itemToStringValue={(item) => item.id}
      isItemEqualToValue={(a, b) => a.id === b.id}
      filter={(item, search) =>
        `${item.label} ${item.id}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())
      }
      autoHighlight
      onValueChange={(item, details) => {
        if (
          !item ||
          item.disabled ||
          blocked ||
          (same && item.id === configuration.model) ||
          details.reason === "none"
        )
          return;
        choose({
          model: item.id,
          reasoningEffort: "",
          permissionMode: permissionAfterModelChange(
            browsing,
            selectedOptions,
            item.id,
            current.permissionMode,
          ),
        });
      }}
    >
      <ComboboxTrigger
        showChevron={false}
        aria-label={text.model}
        data-value={configuration.model}
        data-pending={pending || undefined}
        title={`${BACKEND_LABELS[activeBackend]} · ${label}${effort ? ` · ${reasoningEffortLabel(effort)}` : ""}${pending ? ` · ${text.pendingConfiguration}` : ""}`}
        className="wb-agent-model-trigger"
        render={<Button variant="ghost" size="sm" />}
      >
        <ComboboxValue>
          <AgentIcon backend={activeBackend} size={16} />
          <span className="wb-agent-model-label">{label}</span>
          {effort && (
            <span className="wb-agent-model-effort">
              {reasoningEffortLabel(effort)}
              {triggerModel?.reasoningEfforts?.includes(effort) ? "" : ` (${text.unavailable})`}
            </span>
          )}
        </ComboboxValue>
        {saving && <RefreshCw className="wb-spin" size={12} />}
      </ComboboxTrigger>
      <ComboboxContent side="top" align="end" className="wb-agent-model-popup wb-choice-popup">
        <div className="wb-agent-model-columns">
          <nav className="wb-agent-model-backends" aria-label={text.agentCli}>
            {BACKEND_IDS.map((backendId) => {
              const enabled = snapshot.settings.backends[backendId].enabled !== false;
              const available =
                enabled &&
                snapshot.backends.some((item) => item.id === backendId && item.available);
              return (
                <button
                  type="button"
                  key={backendId}
                  aria-label={BACKEND_LABELS[backendId]}
                  title={`${BACKEND_LABELS[backendId]}${available ? "" : ` · ${enabled ? text.unavailable : text.agentDisabled}`}`}
                  aria-pressed={browsing === backendId}
                  disabled={!available || disabled || saving}
                  onClick={() => {
                    setBrowsing(backendId);
                    setQuery("");
                  }}
                >
                  <AgentIcon backend={backendId} size={20} />
                </button>
              );
            })}
          </nav>
          <div className="wb-agent-model-models">
            <ComboboxInput
              showTrigger={false}
              placeholder={text.searchOptions}
              aria-label={text.searchOptions}
            >
              <InputGroupAddon>
                <Search size={14} />
              </InputGroupAddon>
            </ComboboxInput>
            {catalog.loading && (
              <p className="wb-agent-model-notice" role="status">
                {text.readingCliOptions}
              </p>
            )}
            {catalog.error && (
              <Button size="sm" variant="ghost" onClick={catalog.refresh}>
                <RefreshCw size={12} />
                {text.retry}
              </Button>
            )}
            <ComboboxEmpty>{text.noMatchingOptions}</ComboboxEmpty>
            <ComboboxList>
              {(item: typeof selected) => (
                <ComboboxItem
                  key={`${browsing}:${item.id}`}
                  value={item}
                  disabled={item.disabled || blocked}
                  data-value={item.id}
                  className="wb-agent-model-item"
                >
                  <AgentIcon backend={browsing} size={14} />
                  <span title={item.label}>{item.label}</span>
                </ComboboxItem>
              )}
            </ComboboxList>
          </div>
          <fieldset className="wb-agent-model-reasoning" aria-label={text.reasoningEffort}>
            <div className="wb-agent-model-reasoning-heading">{text.reasoningEffort}</div>
            <div className="wb-agent-model-efforts">
              {[
                "",
                ...efforts,
                ...(current.reasoningEffort && !efforts.includes(current.reasoningEffort)
                  ? [current.reasoningEffort]
                  : []),
              ].map((value) => {
                const unavailable = Boolean(value && !efforts.includes(value));
                return (
                  <label
                    key={value}
                    className="wb-agent-model-reasoning-option"
                    data-disabled={unavailable || blocked}
                  >
                    <input
                      type="radio"
                      name={`${id}-reasoning`}
                      value={value}
                      checked={current.reasoningEffort === value}
                      disabled={blocked || unavailable}
                      onChange={() => {
                        choose({ reasoningEffort: value });
                        setOpen(false);
                      }}
                    />
                    <span>
                      {value ? reasoningEffortLabel(value) : "Default"}
                      {unavailable ? ` (${text.unavailable})` : ""}
                    </span>
                    {current.reasoningEffort === value && <Check size={14} />}
                  </label>
                );
              })}
            </div>
          </fieldset>
        </div>
        <footer className="wb-agent-model-footer">
          {Boolean(selectedOptions?.agentModes?.length) && (
            <AgentSelect
              label={text.agentMode}
              options={selectedOptions}
              value={current.agent ?? ""}
              text={text}
              compact
              disabled={blocked}
              onChange={(agent) => choose({ agent })}
            />
          )}
          {permissionChoices(browsing, selectedOptions, current.model).length > 0 && (
            <PermissionSelect
              label={text.permission}
              backend={browsing}
              options={selectedOptions}
              model={current.model}
              value={current.permissionMode}
              text={text}
              compact
              icon={<Shield size={13} />}
              disabled={blocked}
              onChange={(permissionMode) => choose({ permissionMode })}
            />
          )}
        </footer>
      </ComboboxContent>
    </Combobox>
  );
}
