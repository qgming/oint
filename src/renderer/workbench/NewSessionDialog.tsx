import { Check } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/renderer/components/ui/button";
import { RadioGroup, RadioGroupItem } from "@/renderer/components/ui/radio-group";
import {
  BACKEND_IDS,
  BACKEND_LABELS,
  type BackendId,
  backendCatalogIdentity,
  type WorkbenchApi,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import { AgentIcon } from "./AgentIcon";
import {
  AgentSelect,
  ChoiceSelect,
  ModelSelect,
  PermissionSelect,
  reasoningEffortLabel,
  useBackendOptions,
} from "./BackendOptions";
import { Modal } from "./Modal";
import { permissionAfterModelChange, permissionChoices, permissionValue } from "./permissions";
import type { UIStrings } from "./strings";

export function NewSessionDialog({
  snapshot,
  initialProjectId,
  text,
  api,
  onCreated,
  onClose,
  onSettings,
}: {
  snapshot: WorkbenchSnapshot;
  initialProjectId?: string;
  text: UIStrings;
  api: WorkbenchApi;
  onCreated: (id: string, projectId: string) => void;
  onClose: () => void;
  onSettings: () => void;
}) {
  const initialBackend =
    snapshot.backends.find(
      (item) => item.available && snapshot.settings.backends[item.id].enabled !== false,
    )?.id ?? "claude";
  const id = useId();
  const [backend, setBackend] = useState<BackendId>(initialBackend);
  const [projectId, setProjectId] = useState(initialProjectId ?? snapshot.projects[0]?.id ?? "");
  const [model, setModel] = useState(snapshot.settings.backends[initialBackend].model);
  const [permission, setPermission] = useState(
    snapshot.settings.backends[initialBackend].permissionMode,
  );
  const [agent, setAgent] = useState(snapshot.settings.backends[initialBackend].agent ?? "");
  const [reasoningEffort, setReasoningEffort] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const info = snapshot.backends.find((item) => item.id === backend);
  const available =
    info?.available === true && snapshot.settings.backends[backend].enabled !== false;
  const catalog = useBackendOptions(
    api,
    backend,
    projectId || undefined,
    backendCatalogIdentity(info),
    available,
  );
  const effectivePermission =
    catalog.options && !catalog.options.permissionModes.length
      ? ""
      : permissionValue(backend, permission);
  const availablePermissions = permissionChoices(backend, catalog.options, model);
  const agentDelegationRestricted =
    backend === "opencode" && (agent || catalog.options?.defaultAgent) === "plan";
  const selectedModel = model || catalog.options?.defaultModel;
  const efforts =
    backend === "opencode"
      ? (catalog.options?.models.find(
          (item) => item.id === selectedModel || item.aliases?.includes(selectedModel ?? ""),
        )?.reasoningEfforts ?? [])
      : [];
  const unavailableSelection =
    (!catalog.loading || Boolean(catalog.options)) &&
    ((model !== "" && !catalog.options?.models.some((choice) => choice.id === model)) ||
      (effectivePermission !== "" &&
        !availablePermissions.some((choice) => choice.id === effectivePermission)) ||
      (backend === "opencode" &&
        agent !== "" &&
        !catalog.options?.agentModes?.some((choice) => choice.id === agent)) ||
      (reasoningEffort !== "" && !efforts.includes(reasoningEffort)));

  async function create() {
    if (
      busy ||
      (catalog.loading && !catalog.options) ||
      unavailableSelection ||
      !projectId ||
      !available
    )
      return;
    setBusy(true);
    setError("");
    try {
      const session = await api.createSession({
        projectId,
        backend,
        model: model.trim(),
        permissionMode: effectivePermission,
        ...(backend === "opencode" ? { agent } : {}),
        ...(reasoningEffort ? { reasoningEffort } : {}),
      });
      onCreated(session.id, session.projectId);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setBusy(false);
    }
  }

  return (
    <Modal title={text.newSession} closeLabel={text.close} onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <div className="wb-modal-body">
          <label className="wb-field" htmlFor={`${id}-project`}>
            <span>{text.project}</span>
            <ChoiceSelect
              id={`${id}-project`}
              label={text.project}
              value={projectId}
              disabled={busy}
              onChange={(next) => {
                setProjectId(next);
                setReasoningEffort("");
              }}
              placeholder={text.chooseProject}
              defaultLabel={text.chooseProject}
              choices={snapshot.projects.map((project) => ({
                id: project.id,
                label: project.name,
              }))}
              text={text}
              searchable
            />
          </label>
          <fieldset className="wb-agent-fieldset">
            <legend>{text.chooseAgent}</legend>
            <RadioGroup
              className="wb-agent-picker"
              aria-label={text.chooseAgent}
              value={backend}
              disabled={busy}
              onValueChange={(value) => {
                const next = value as BackendId;
                setBackend(next);
                setModel(snapshot.settings.backends[next].model);
                setPermission(snapshot.settings.backends[next].permissionMode);
                setAgent(snapshot.settings.backends[next].agent ?? "");
                setReasoningEffort("");
              }}
            >
              {BACKEND_IDS.map((id) => {
                const candidate = snapshot.backends.find((item) => item.id === id);
                const enabled = snapshot.settings.backends[id].enabled !== false;
                const selectable = enabled && candidate?.available;
                return (
                  <label
                    className={`wb-agent-choice ${backend === id ? "is-selected" : ""} ${!selectable ? "is-unavailable" : ""}`}
                    key={id}
                    htmlFor={`new-session-agent-${id}`}
                  >
                    <RadioGroupItem
                      id={`new-session-agent-${id}`}
                      className="wb-agent-radio"
                      value={id}
                      disabled={!selectable || busy}
                    />
                    <AgentIcon backend={id} size={24} />
                    <span className="wb-agent-choice-label">
                      <strong>{BACKEND_LABELS[id]}</strong>
                      <small>
                        {!enabled
                          ? text.agentDisabled
                          : candidate?.available
                            ? candidate.version || text.installed
                            : text.unavailable}
                      </small>
                    </span>
                    {backend === id && selectable && <Check size={16} />}
                  </label>
                );
              })}
            </RadioGroup>
          </fieldset>
          <p className="wb-muted">{text.chooseAgentDescription}</p>
          {!snapshot.backends.some(
            (item) => item.available && snapshot.settings.backends[item.id].enabled !== false,
          ) && (
            <div className="wb-inline-notice">
              <p>{text.noAgents}</p>
              <Button
                variant="unstyled"
                size="unstyled"
                type="button"
                className="wb-text-button"
                onClick={onSettings}
              >
                {text.backendSettings}
              </Button>
            </div>
          )}
          <div className="wb-fields-row">
            <label className="wb-field" htmlFor={`${id}-model`}>
              <span>{text.model}</span>
              <ModelSelect
                id={`${id}-model`}
                value={model}
                onChange={(next) => {
                  setModel(next);
                  setReasoningEffort("");
                  setPermission(
                    permissionAfterModelChange(backend, catalog.options, next, permission),
                  );
                }}
                options={catalog.options}
                disabled={busy || (catalog.loading && !catalog.options)}
                text={text}
                searchable
                loading={catalog.loading}
              />
            </label>
            {availablePermissions.length > 0 && (
              <label className="wb-field" htmlFor={`${id}-permission`}>
                <span>{text.permission}</span>
                <PermissionSelect
                  id={`${id}-permission`}
                  value={effectivePermission}
                  onChange={setPermission}
                  backend={backend}
                  options={catalog.options}
                  model={model}
                  disabled={busy || (catalog.loading && !catalog.options)}
                  text={text}
                  loading={catalog.loading}
                />
              </label>
            )}
            {Boolean(catalog.options?.agentModes?.length) && (
              <label className="wb-field" htmlFor={`${id}-agent`}>
                <span>{text.agentMode}</span>
                <AgentSelect
                  id={`${id}-agent`}
                  value={agent}
                  onChange={setAgent}
                  options={catalog.options}
                  disabled={busy || (catalog.loading && !catalog.options)}
                  text={text}
                  loading={catalog.loading}
                />
              </label>
            )}
          </div>
          {(efforts.length > 0 || reasoningEffort !== "") && (
            <label className="wb-field mt-4" htmlFor={`${id}-effort`}>
              <span>{text.reasoningEffort}</span>
              <ChoiceSelect
                id={`${id}-effort`}
                value={reasoningEffort}
                onChange={setReasoningEffort}
                choices={efforts.map((value) => ({
                  id: value,
                  label: reasoningEffortLabel(value),
                }))}
                disabled={busy || (catalog.loading && !catalog.options)}
                text={text}
                loading={catalog.loading}
                defaultLabel="Default"
              />
            </label>
          )}
          {catalog.loading && (
            <p className="wb-muted" role="status">
              {text.readingCliOptions}
            </p>
          )}
          {catalog.error && (
            <div className="wb-settings-catalog-error" role="alert">
              <span>
                {text.cliOptionsFailed} {catalog.error}
              </span>
              <Button
                variant="unstyled"
                size="unstyled"
                type="button"
                className="wb-text-button"
                onClick={catalog.refresh}
              >
                {text.retry}
              </Button>
            </div>
          )}
          {unavailableSelection && (
            <p className="wb-error-text" role="alert">
              {text.selectAvailableOptions}
            </p>
          )}
          {((["claude", "antigravity"].includes(backend) && effectivePermission === "plan") ||
            (backend === "codex" && ["read-only", ":read-only"].includes(effectivePermission)) ||
            agentDelegationRestricted) && (
            <p className="wb-permission-note">
              {agentDelegationRestricted
                ? text.delegationAgentRestricted
                : text.delegationRestricted}
            </p>
          )}
          {error && (
            <p role="alert" className="wb-error-text">
              {error}
            </p>
          )}
        </div>
        <footer className="wb-modal-footer">
          <Button
            variant="unstyled"
            size="unstyled"
            type="button"
            className="wb-button"
            onClick={onClose}
          >
            {text.cancel}
          </Button>
          <Button
            variant="unstyled"
            size="unstyled"
            type="submit"
            className="wb-button wb-button-primary"
            disabled={
              busy ||
              (catalog.loading && !catalog.options) ||
              unavailableSelection ||
              !projectId ||
              !available
            }
          >
            {busy ? text.loading : text.create}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}
