import { Check, TerminalSquare } from "lucide-react";
import { useState } from "react";
import {
  BACKEND_IDS,
  BACKEND_LABELS,
  type BackendId,
  type WorkbenchApi,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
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
  const [backend, setBackend] = useState<BackendId>(initialBackend);
  const [projectId, setProjectId] = useState(initialProjectId ?? snapshot.projects[0]?.id ?? "");
  const [model, setModel] = useState(snapshot.settings.backends[initialBackend].model);
  const [permission, setPermission] = useState(
    snapshot.settings.backends[initialBackend].permissionMode,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const info = snapshot.backends.find((item) => item.id === backend);

  async function create() {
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
                  <TerminalSquare size={20} />
                  <span>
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
            <label className="wb-field">
              <span>{text.model}</span>
              <input
                value={model}
                onChange={(event) => setModel(event.target.value)}
                placeholder={text.defaultModel}
                list="wb-new-models"
              />
              <datalist id="wb-new-models">
                {info?.models.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </datalist>
            </label>
            <label className="wb-field">
              <span>{text.permission}</span>
              <select value={permission} onChange={(event) => setPermission(event.target.value)}>
                <option value="">{text.defaultPermission}</option>
                {info?.permissionModes.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
                {permission && !info?.permissionModes.some((item) => item.id === permission) && (
                  <option value={permission}>{permission}</option>
                )}
              </select>
            </label>
          </div>
          {((backend === "claude" && permission === "plan") ||
            (backend === "codex" && permission === "read-only")) && (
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
            disabled={busy || !projectId || !info?.available}
          >
            {busy ? text.loading : text.create}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
