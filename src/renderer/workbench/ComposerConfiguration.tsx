import { useEffect, useRef, useState } from "react";
import {
  backendCatalogIdentity,
  type SessionConfiguration,
  type WorkbenchApi,
  type WorkbenchSession,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import { AgentModelPicker } from "./AgentModelPicker";
import { useBackendOptions } from "./BackendOptions";
import type { UIStrings } from "./strings";

function configurationOf(session: WorkbenchSession): SessionConfiguration {
  const pending = session.pendingConfiguration;
  const backend = pending?.backend ?? session.backend;
  const source = pending ?? session;
  return {
    ...(pending?.backend ? { backend: pending.backend } : {}),
    model: source.model,
    permissionMode: source.permissionMode,
    reasoningEffort: source.reasoningEffort ?? "",
    ...(backend === "opencode" ? { agent: source.agent ?? "" } : {}),
  };
}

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
  const [configuration, setConfiguration] = useState(() => configurationOf(session));
  const backend = snapshot.backends.find(
    (item) => item.id === (configuration.backend ?? session.backend),
  );
  const effectiveBackend = configuration.backend ?? session.backend;
  const project = snapshot.projects.find((item) => item.id === session.projectId);
  const ownDirectory = Boolean(session.cwd && session.cwd !== project?.path);
  const catalog = useBackendOptions(
    api,
    effectiveBackend,
    ownDirectory ? session.id : session.projectId,
    `${backendCatalogIdentity(backend)}${ownDirectory ? `:${session.cwd}` : ""}`,
    Boolean(backend?.available) && snapshot.settings.backends[effectiveBackend].enabled !== false,
  );
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  useEffect(() => {
    if (!busy.current) setConfiguration(configurationOf(session));
  }, [session]);
  async function change(next: SessionConfiguration) {
    if (busy.current || disabled) return;
    const previous = configuration;
    busy.current = true;
    setSaving(true);
    onBusy(true);
    setConfiguration(next);
    try {
      setConfiguration(configurationOf(await api.configureSession(session.id, next)));
    } catch (error) {
      setConfiguration(previous);
      reportError(error);
    } finally {
      busy.current = false;
      setSaving(false);
      onBusy(false);
    }
  }
  return (
    <fieldset className="wb-composer-configuration" aria-label={text.sessionConfiguration}>
      <AgentModelPicker
        session={session}
        activeBackend={effectiveBackend}
        snapshot={snapshot}
        api={api}
        configuration={configuration}
        options={catalog.options}
        text={text}
        disabled={disabled}
        saving={saving}
        onChange={(next) => void change(next)}
      />
    </fieldset>
  );
}
