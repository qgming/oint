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
  return {
    model: session.model,
    permissionMode: session.permissionMode,
    reasoningEffort: session.reasoningEffort ?? "",
    ...(session.backend === "opencode" ? { agent: session.agent ?? "" } : {}),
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
  const backend = snapshot.backends.find((item) => item.id === session.backend);
  const project = snapshot.projects.find((item) => item.id === session.projectId);
  const ownDirectory = Boolean(session.cwd && session.cwd !== project?.path);
  const catalog = useBackendOptions(
    api,
    session.backend,
    ownDirectory ? session.id : session.projectId,
    `${backendCatalogIdentity(backend)}${ownDirectory ? `:${session.cwd}` : ""}`,
    Boolean(backend?.available) && snapshot.settings.backends[session.backend].enabled !== false,
  );
  const [configuration, setConfiguration] = useState(() => configurationOf(session));
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  useEffect(() => {
    if (!busy.current)
      setConfiguration({
        model: session.model,
        permissionMode: session.permissionMode,
        reasoningEffort: session.reasoningEffort ?? "",
        ...(session.backend === "opencode" ? { agent: session.agent ?? "" } : {}),
      });
  }, [
    session.model,
    session.permissionMode,
    session.reasoningEffort,
    session.agent,
    session.backend,
  ]);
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
