import { Brain, ChevronDown, RefreshCw, Shield } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type {
  SessionConfiguration,
  WorkbenchApi,
  WorkbenchSession,
  WorkbenchSnapshot,
} from "@/shared/workbench";
import { NativeSelect, PermissionSelect, useBackendOptions } from "./BackendOptions";
import type { UIStrings } from "./strings";

export function ComposerConfiguration({
  session,
  snapshot,
  api,
  text,
  disabled,
  onBusy,
  reportError,
}: {
  session: WorkbenchSession;
  snapshot: WorkbenchSnapshot;
  api: WorkbenchApi;
  text: UIStrings;
  disabled: boolean;
  onBusy(value: boolean): void;
  reportError(error: unknown): void;
}) {
  const id = useId();
  const backend = snapshot.backends.find((item) => item.id === session.backend);
  const catalog = useBackendOptions(
    api,
    session.backend,
    session.projectId,
    snapshot.settings.backends[session.backend].executable,
    Boolean(backend?.available),
  );
  const [configuration, setConfiguration] = useState<SessionConfiguration>({
    model: session.model,
    permissionMode: session.permissionMode,
    reasoningEffort: session.reasoningEffort ?? "",
  });
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  useEffect(() => {
    if (!busy.current)
      setConfiguration({
        model: session.model,
        permissionMode: session.permissionMode,
        reasoningEffort: session.reasoningEffort ?? "",
      });
  }, [session.model, session.permissionMode, session.reasoningEffort]);
  const selectedModel = configuration.model || catalog.options?.defaultModel;
  const model = catalog.options?.models.find(
    (item) => item.id === selectedModel || item.aliases?.includes(selectedModel ?? ""),
  );
  const efforts = model?.reasoningEfforts ?? [];
  async function change(patch: Partial<SessionConfiguration>) {
    if (busy.current || disabled) return;
    const previous = configuration;
    const next = { ...configuration, ...patch };
    busy.current = true;
    setSaving(true);
    onBusy(true);
    setConfiguration(next);
    try {
      const saved = await api.configureSession(session.id, next);
      setConfiguration({
        model: saved.model,
        permissionMode: saved.permissionMode,
        reasoningEffort: saved.reasoningEffort ?? "",
      });
    } catch (error) {
      setConfiguration(previous);
      reportError(error);
    } finally {
      busy.current = false;
      setSaving(false);
      onBusy(false);
    }
  }
  const blocked = disabled || saving || catalog.loading || !catalog.options;
  const effortLabels: Record<string, string> = {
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
  return (
    <fieldset className="wb-composer-configuration" aria-label={text.sessionConfiguration}>
      <label
        className="wb-config-select wb-model-select"
        title={text.model}
        htmlFor={`${id}-model`}
      >
        <NativeSelect
          id={`${id}-model`}
          label={text.model}
          value={configuration.model}
          choices={catalog.options?.models ?? []}
          text={text}
          defaultLabel={text.defaultOption}
          disabled={blocked}
          loading={catalog.loading}
          onChange={(model) => void change({ model, reasoningEffort: "" })}
        />
        <ChevronDown size={12} />
      </label>
      <label className="wb-config-select" title={text.reasoningEffort} htmlFor={`${id}-effort`}>
        <Brain size={13} />
        <NativeSelect
          id={`${id}-effort`}
          label={text.reasoningEffort}
          value={configuration.reasoningEffort}
          choices={efforts.map((id) => ({ id, label: effortLabels[id] ?? id }))}
          text={text}
          defaultLabel={text.defaultOption}
          disabled={blocked || !efforts.length}
          loading={catalog.loading}
          unavailableLabel={effortLabels[configuration.reasoningEffort]}
          onChange={(reasoningEffort) => void change({ reasoningEffort })}
        />
        <ChevronDown size={12} />
      </label>
      <label
        className="wb-config-select wb-permission-select"
        title={text.permission}
        htmlFor={`${id}-permission`}
      >
        <Shield size={13} />
        <PermissionSelect
          id={`${id}-permission`}
          label={text.permission}
          backend={session.backend}
          options={catalog.options}
          value={configuration.permissionMode}
          text={text}
          disabled={blocked || !catalog.options?.permissionModes.length}
          loading={catalog.loading}
          onChange={(permissionMode) => void change({ permissionMode })}
        />
        <ChevronDown size={12} />
      </label>
      {(catalog.loading || catalog.error || saving) && (
        <span className="wb-config-state" role="status">
          {catalog.error ? (
            <button
              type="button"
              className="wb-icon-button"
              title={`${text.cliOptionsFailed} ${text.retry}`}
              aria-label={text.retry}
              onClick={catalog.refresh}
            >
              <RefreshCw size={13} />
            </button>
          ) : (
            <RefreshCw
              size={12}
              className="wb-spin"
              aria-label={saving ? text.saving : text.readingCliOptions}
            />
          )}
        </span>
      )}
    </fieldset>
  );
}
