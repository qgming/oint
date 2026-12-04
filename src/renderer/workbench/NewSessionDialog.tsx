import { Check } from "lucide-react";
import { useId, useState } from "react";
import {
  BACKEND_IDS,
  BACKEND_LABELS,
  type BackendId,
  type WorkbenchApi,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import { AgentIcon } from "./AgentIcon";
import { NativeSelect, PermissionSelect, useBackendOptions } from "./BackendOptions";
import { Modal } from "./Modal";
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
  onCreated: (id: string) => void;
  onClose: () => void;
  onSettings: () => void;
}) {
  const initialBackend = snapshot.backends.find((item) => item.available)?.id ?? "claude";
  const id = useId();
  const [backend, setBackend] = useState<BackendId>(initialBackend);
  const [projectId, setProjectId] = useState(initialProjectId ?? snapshot.projects[0]?.id ?? "");
  const [model, setModel] = useState(snapshot.settings.backends[initialBackend].model);
  const [permission, setPermission] = useState(
    snapshot.settings.backends[initialBackend].permissionMode,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const info = snapshot.backends.find((item) => item.id === backend);
  const catalog = useBackendOptions(
    api,
    backend,
    projectId || undefined,
    info?.path ?? "",
    info?.available === true,
  );
  const unavailableSelection =
    !catalog.loading &&
    ((model !== "" && !catalog.options?.models.some((choice) => choice.id === model)) ||
      (permission !== "" &&
        !catalog.options?.permissionModes.some((choice) => choice.id === permission)));

  async function create() {
    if (busy || catalog.loading || unavailableSelection || !projectId || !info?.available) return;
    setBusy(true);
    setError("");
    try {
      const session = await api.createSession({
        projectId,
        backend,
        model: model.trim(),
        permissionMode: permission,
      });
      onCreated(session.id);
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
          <label className="wb-field">
            <span>{text.project}</span>
            <select
              value={projectId}
              disabled={busy}
              onChange={(event) => setProjectId(event.target.value)}
              required
            >
              <option value="" disabled>
                {text.chooseProject}
              </option>
              {snapshot.projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
          <fieldset className="wb-agent-picker">
            <legend>{text.chooseAgent}</legend>
            {BACKEND_IDS.map((id) => {
              const candidate = snapshot.backends.find((item) => item.id === id);
              return (
                <label
                  className={`wb-agent-choice ${backend === id ? "is-selected" : ""} ${!candidate?.available ? "is-unavailable" : ""}`}
                  key={id}
                >
                  <input
                    type="radio"
                    name="backend"
                    value={id}
                    checked={backend === id}
                    disabled={!candidate?.available || busy}
                    onChange={() => {
                      setBackend(id);
                      setModel(snapshot.settings.backends[id].model);
                      setPermission(snapshot.settings.backends[id].permissionMode);
                    }}
                  />
                  <AgentIcon backend={id} size={24} />
                  <span className="wb-agent-choice-label">
                    <strong>{BACKEND_LABELS[id]}</strong>
                    <small>
                      {candidate?.available
                        ? candidate.version || text.installed
                        : text.unavailable}
                    </small>
                  </span>
                  {backend === id && candidate?.available && <Check size={16} />}
                </label>
              );
            })}
          </fieldset>
          <p className="wb-muted">{text.chooseAgentDescription}</p>
          {!snapshot.backends.some((item) => item.available) && (
            <div className="wb-inline-notice">
              <p>{text.noAgents}</p>
              <button type="button" className="wb-text-button" onClick={onSettings}>
                {text.backendSettings}
              </button>
            </div>
          )}
          <div className="wb-fields-row">
            <label className="wb-field" htmlFor={`${id}-model`}>
              <span>{text.model}</span>
              <NativeSelect
                id={`${id}-model`}
                value={model}
                onChange={setModel}
                choices={catalog.options?.models ?? []}
                disabled={busy || catalog.loading}
                text={text}
              />
            </label>
            <label className="wb-field" htmlFor={`${id}-permission`}>
              <span>{text.permission}</span>
              <PermissionSelect
                id={`${id}-permission`}
                value={permission}
                onChange={setPermission}
                backend={backend}
                options={catalog.options}
                disabled={busy || catalog.loading}
                text={text}
              />
            </label>
          </div>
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
              <button type="button" className="wb-text-button" onClick={catalog.refresh}>
                {text.retry}
              </button>
            </div>
          )}
          {unavailableSelection && (
            <p className="wb-error-text" role="alert">
              {text.selectAvailableOptions}
            </p>
          )}
          {((backend === "claude" && permission === "plan") ||
            (backend === "codex" && ["read-only", ":read-only"].includes(permission))) && (
            <p className="wb-permission-note">{text.delegationRestricted}</p>
          )}
          {error && (
            <p role="alert" className="wb-error-text">
              {error}
            </p>
          )}
        </div>
        <footer className="wb-modal-footer">
          <button type="button" className="wb-button" onClick={onClose}>
            {text.cancel}
          </button>
          <button
            type="submit"
            className="wb-button wb-button-primary"
            disabled={
              busy || catalog.loading || unavailableSelection || !projectId || !info?.available
            }
          >
            {busy ? text.loading : text.create}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
