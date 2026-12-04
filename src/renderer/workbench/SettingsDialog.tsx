import { Check, RefreshCw, TerminalSquare } from "lucide-react";
import { useState } from "react";
import {
  BACKEND_IDS,
  BACKEND_LABELS,
  type BackendId,
  type BackendInfo,
  type WorkbenchApi,
  type WorkbenchSettings,
} from "@/shared/workbench";
import { Modal } from "./Modal";
import { strings } from "./strings";

export function SettingsDialog({
  settings,
  backends,
  api,
  onClose,
}: {
  settings: WorkbenchSettings;
  backends: BackendInfo[];
  api: WorkbenchApi;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<WorkbenchSettings>(() => structuredClone(settings));
  const [detected, setDetected] = useState(backends);
  const [busy, setBusy] = useState<"save" | "detect" | null>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const text = strings(draft.language);

  function setBackend(
    id: BackendId,
    key: "executable" | "model" | "permissionMode",
    value: string,
  ) {
    setSaved(false);
    setDraft((previous) => ({
      ...previous,
      backends: { ...previous.backends, [id]: { ...previous.backends[id], [key]: value } },
    }));
  }

  async function save(detect: boolean) {
    setBusy(detect ? "detect" : "save");
    setError("");
    setSaved(false);
    try {
      await api.saveSettings(draft);
      if (detect) setDetected(await api.detectBackends());
      setSaved(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Modal title={text.settings} closeLabel={text.close} onClose={onClose} wide>
      <div className="wb-settings-body">
        <section className="wb-settings-section">
          <h3>{text.appearance}</h3>
          <div className="wb-fields-row">
            <label className="wb-field">
              <span>{text.theme}</span>
              <select
                value={draft.theme}
                onChange={(event) => {
                  setSaved(false);
                  setDraft((previous) => ({
                    ...previous,
                    theme: event.target.value as WorkbenchSettings["theme"],
                  }));
                }}
              >
                <option value="system">{text.themeSystem}</option>
                <option value="light">{text.themeLight}</option>
                <option value="dark">{text.themeDark}</option>
              </select>
            </label>
            <label className="wb-field">
              <span>{text.language}</span>
              <select
                value={draft.language}
                onChange={(event) => {
                  setSaved(false);
                  setDraft((previous) => ({
                    ...previous,
                    language: event.target.value as WorkbenchSettings["language"],
                  }));
                }}
              >
                <option value="zh-CN">简体中文</option>
                <option value="en-US">English</option>
              </select>
            </label>
          </div>
        </section>
        <section className="wb-settings-section">
          <div className="wb-section-heading">
            <h3>{text.cliConnections}</h3>
            <button
              type="button"
              className="wb-button wb-button-small"
              disabled={busy !== null}
              onClick={() => void save(true)}
            >
              <RefreshCw size={14} className={busy === "detect" ? "wb-spinning" : undefined} />
              {busy === "detect" ? text.detecting : text.detect}
            </button>
          </div>
          <p className="wb-muted">{text.cliDescription}</p>
          {BACKEND_IDS.map((id) => {
            const info = detected.find((item) => item.id === id);
            return (
              <div className="wb-backend-settings" key={id}>
                <div className="wb-section-heading">
                  <h4>
                    <TerminalSquare size={17} />
                    {BACKEND_LABELS[id]}
                  </h4>
                  <span className={`wb-backend-health ${info?.available ? "is-available" : ""}`}>
                    <span />
                    {info?.available ? text.installed : text.unavailable}
                    {info?.version && ` · ${info.version}`}
                  </span>
                </div>
                <label className="wb-field">
                  <span>{text.executable}</span>
                  <input
                    value={draft.backends[id].executable}
                    placeholder={text.automaticPath}
                    onChange={(event) => setBackend(id, "executable", event.target.value)}
                    spellCheck={false}
                    autoComplete="off"
                  />
                </label>
                {info?.path && (
                  <p className="wb-detected-path" title={info.path}>
                    {text.detectedPath}: {info.path}
                  </p>
                )}
                {info?.error && <p className="wb-error-text">{info.error}</p>}
                <div className="wb-fields-row">
                  <label className="wb-field">
                    <span>{text.modelId}</span>
                    <input
                      value={draft.backends[id].model}
                      placeholder={text.defaultModel}
                      list={`wb-models-${id}`}
                      onChange={(event) => setBackend(id, "model", event.target.value)}
                      spellCheck={false}
                    />
                    <datalist id={`wb-models-${id}`}>
                      {info?.models.map((model) => (
                        <option key={model.id} value={model.id}>
                          {model.label}
                        </option>
                      ))}
                    </datalist>
                  </label>
                  <label className="wb-field">
                    <span>{text.permission}</span>
                    <select
                      value={draft.backends[id].permissionMode}
                      onChange={(event) => setBackend(id, "permissionMode", event.target.value)}
                    >
                      <option value="">{text.defaultPermission}</option>
                      {info?.permissionModes.map((mode) => (
                        <option key={mode.id} value={mode.id}>
                          {mode.label}
                        </option>
                      ))}
                      {draft.backends[id].permissionMode &&
                        !info?.permissionModes.some(
                          (mode) => mode.id === draft.backends[id].permissionMode,
                        ) && (
                          <option value={draft.backends[id].permissionMode}>
                            {draft.backends[id].permissionMode}
                          </option>
                        )}
                    </select>
                  </label>
                </div>
                <p className="wb-permission-note">
                  {id === "pi" ? text.piPermissionNote : text.nativePermissionNote}
                </p>
                {id !== "pi" && (
                  <p className="wb-permission-note">{text.delegationPermissionNote}</p>
                )}
              </div>
            );
          })}
        </section>
      </div>
      <footer className="wb-modal-footer">
        <div className="wb-settings-feedback">
          {error && (
            <span role="alert" className="wb-error-text">
              {error}
            </span>
          )}
          {saved && !error && (
            <span className="wb-success-text">
              <Check size={14} />
              {text.preferencesSaved}
            </span>
          )}
        </div>
        <button type="button" className="wb-button" onClick={onClose}>
          {text.close}
        </button>
        <button
          type="button"
          className="wb-button wb-button-primary"
          disabled={busy !== null}
          onClick={() => void save(false)}
        >
          {busy === "save" ? text.saving : text.save}
        </button>
      </footer>
    </Modal>
  );
}
