import { Bot, Brain, RefreshCw, Shield } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/renderer/components/ui/button";
import {
  backendCatalogIdentity,
  type SessionConfiguration,
  type WorkbenchApi,
  type WorkbenchSession,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import { AgentIcon } from "./AgentIcon";
import {
  AgentSelect,
  ChoiceSelect,
  PermissionSelect,
  reasoningEffortLabel,
  useBackendOptions,
} from "./BackendOptions";
import { permissionAfterModelChange, permissionChoices } from "./permissions";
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
  const project = snapshot.projects.find((item) => item.id === session.projectId);
  const ownDirectory = Boolean(session.cwd && session.cwd !== project?.path);
  const catalog = useBackendOptions(
    api,
    session.backend,
    ownDirectory ? session.id : session.projectId,
    `${backendCatalogIdentity(backend)}${ownDirectory ? `:${session.cwd}` : ""}`,
    Boolean(backend?.available),
  );
  const [configuration, setConfiguration] = useState<SessionConfiguration>({
    model: session.model,
    permissionMode: session.permissionMode,
    reasoningEffort: session.reasoningEffort ?? "",
    ...(session.backend === "opencode" ? { agent: session.agent ?? "" } : {}),
  });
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
  const selectedModel = configuration.model || catalog.options?.defaultModel;
  const model = catalog.options?.models.find(
    (item) => item.id === selectedModel || item.aliases?.includes(selectedModel ?? ""),
  );
  const efforts = model?.reasoningEfforts ?? [];
  const permissions = permissionChoices(session.backend, catalog.options, configuration.model);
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
        ...(session.backend === "opencode" ? { agent: saved.agent ?? "" } : {}),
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
  const blocked = disabled || saving || !catalog.options;
  return (
    <fieldset className="wb-composer-configuration" aria-label={text.sessionConfiguration}>
      <div className="wb-composer-options flex min-w-0 items-center gap-1">
        {Boolean(catalog.options?.agentModes?.length) && (
          <div className="wb-config-select wb-agent-select">
            <AgentSelect
              id={`${id}-agent`}
              label={text.agentMode}
              options={catalog.options}
              value={configuration.agent ?? ""}
              text={text}
              disabled={blocked}
              loading={catalog.loading}
              compact
              icon={<Bot size={13} />}
              onChange={(agent) => void change({ agent })}
            />
          </div>
        )}
        {permissions.length > 0 && (
          <div className="wb-config-select wb-permission-select">
            <PermissionSelect
              id={`${id}-permission`}
              label={text.permission}
              backend={session.backend}
              options={catalog.options}
              model={configuration.model}
              value={configuration.permissionMode}
              text={text}
              disabled={blocked}
              loading={catalog.loading}
              compact
              icon={<Shield size={13} />}
              onChange={(permissionMode) => void change({ permissionMode })}
            />
          </div>
        )}
      </div>
      <div className="wb-composer-right ml-auto flex min-w-0 items-center gap-1">
        <div className="wb-config-select wb-model-select">
          <ChoiceSelect
            id={`${id}-model`}
            label={text.model}
            value={configuration.model}
            choices={catalog.options?.models ?? []}
            text={text}
            defaultLabel={text.defaultOption}
            disabled={blocked}
            loading={catalog.loading}
            searchable
            compact
            icon={<AgentIcon backend={session.backend} size={16} />}
            onChange={(model) =>
              void change({
                model,
                reasoningEffort: "",
                permissionMode: permissionAfterModelChange(
                  session.backend,
                  catalog.options,
                  model,
                  configuration.permissionMode,
                ),
              })
            }
          />
        </div>
        {(efforts.length > 0 || configuration.reasoningEffort !== "") && (
          <div className="wb-config-select wb-effort-select">
            <ChoiceSelect
              id={`${id}-effort`}
              label={text.reasoningEffort}
              value={configuration.reasoningEffort}
              choices={efforts.map((id) => ({ id, label: reasoningEffortLabel(id, text) }))}
              text={text}
              defaultLabel={text.defaultOption}
              disabled={blocked}
              loading={catalog.loading}
              compact
              icon={<Brain size={13} />}
              unavailableLabel={reasoningEffortLabel(configuration.reasoningEffort, text)}
              onChange={(reasoningEffort) => void change({ reasoningEffort })}
            />
          </div>
        )}
        {(catalog.loading || catalog.error || saving) && (
          <span className="wb-config-state" role="status">
            {catalog.error ? (
              <Button
                variant="ghost"
                size="icon-sm"
                title={`${text.cliOptionsFailed} ${text.retry}`}
                aria-label={text.retry}
                onClick={catalog.refresh}
              >
                <RefreshCw className="size-4" />
              </Button>
            ) : (
              <RefreshCw
                size={12}
                className="wb-spin"
                aria-label={saving ? text.saving : text.readingCliOptions}
              />
            )}
          </span>
        )}
      </div>
    </fieldset>
  );
}
