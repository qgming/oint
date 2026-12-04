import { Check, RefreshCw, Settings2, TerminalSquare } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import {
  BACKEND_IDS,
  BACKEND_LABELS,
  type BackendId,
  type BackendInfo,
  type WorkbenchApi,
  type WorkbenchSettings,
} from "@/shared/workbench";
import { AgentIcon } from "./AgentIcon";
import { NativeSelect, PermissionSelect, useBackendOptions } from "./BackendOptions";
import { Modal } from "./Modal";
import { strings, type UIStrings } from "./strings";

const SETTINGS_PAGES = ["general", "cli"] as const;
type SettingsPage = (typeof SETTINGS_PAGES)[number];
type SettingsPatch =
  | Partial<WorkbenchSettings>
  | ((current: WorkbenchSettings) => WorkbenchSettings);

function SettingsRow({
  label,
  description,
  htmlFor,
  children,
}: {
  label: string;
  description?: string;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="wb-settings-row">
      <div className="wb-settings-row-label">
        {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span>{label}</span>}
        {description && <p>{description}</p>}
      </div>
      {children}
    </div>
  );
}

function Segmented<T extends string>({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  disabled: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="wb-settings-segmented" aria-label={label} disabled={disabled}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </fieldset>
  );
}

function CliSettings({
  backend,
  info,
  settings,
  api,
  projectId,
  text,
  save,
  busy,
}: {
  backend: BackendId;
  info?: BackendInfo;
  settings: WorkbenchSettings;
  api: WorkbenchApi;
  projectId?: string;
  text: UIStrings;
  save: (patch: SettingsPatch) => Promise<boolean>;
  busy: boolean;
}) {
  const preference = settings.backends[backend];
  const [pathDraft, setPathDraft] = useState(preference.executable);
  const [detecting, setDetecting] = useState(false);
  const [detectError, setDetectError] = useState("");
  const catalog = useBackendOptions(
    api,
    backend,
    projectId,
    info?.path ?? "",
    info?.available === true,
  );
  const id = useId();
  const dirty = pathDraft !== preference.executable;
  useEffect(() => setPathDraft(preference.executable), [preference.executable]);

  async function detect() {
    setDetecting(true);
    setDetectError("");
    try {
      if (dirty) {
        if (
          !(await save((current) => ({
            ...current,
            backends: {
              ...current.backends,
              [backend]: { ...current.backends[backend], executable: pathDraft },
            },
          })))
        )
          return;
      } else await api.detectBackends();
      catalog.refresh();
    } catch (reason) {
      setDetectError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setDetecting(false);
    }
  }
  function choose(key: "model" | "permissionMode", value: string) {
    void save((current) => ({
      ...current,
      backends: { ...current.backends, [backend]: { ...current.backends[backend], [key]: value } },
    }));
  }
  const disabled = busy || detecting;
  return (
    <section className="wb-settings-cli" aria-label={BACKEND_LABELS[backend]}>
      <div className="wb-settings-cli-heading">
        <AgentIcon backend={backend} size={22} />
        <h4>{BACKEND_LABELS[backend]}</h4>
        <span className="wb-settings-health">
          <span
            className={`wb-settings-status-dot${info?.available ? " is-available" : ""}`}
            aria-hidden="true"
          />
          {info?.available ? text.installed : text.unavailable}
        </span>
        {info?.version && <span className="wb-settings-version">{info.version}</span>}
        <button
          type="button"
          className="wb-button wb-button-small"
          disabled={disabled}
          onClick={() => void detect()}
        >
          <RefreshCw
            size={14}
            aria-hidden="true"
            className={detecting ? "wb-spinning" : undefined}
          />
          {detecting ? text.detecting : dirty ? text.saveAndDetect : text.detect}
        </button>
      </div>
      <label className="wb-settings-path-field">
        <span>{text.executable}</span>
        <input
          className="wb-settings-input"
          value={pathDraft}
          placeholder={text.automaticPath}
          onChange={(event) => setPathDraft(event.target.value)}
          spellCheck={false}
          autoComplete="off"
          disabled={disabled}
        />
      </label>
      {info?.path && (
        <p className="wb-settings-detected-path">
          {text.detectedPath}: {info.path}
        </p>
      )}
      {dirty && <p className="wb-settings-description">{text.preferencesUnsaved}</p>}
      {(detectError || info?.error) && (
        <p className="wb-error-text" role="alert">
          {detectError || info?.error}
        </p>
      )}
      <SettingsRow
        label={text.model}
        description={
          catalog.options?.defaultModel
            ? `${text.cliDefault}: ${catalog.options.defaultModel}`
            : text.defaultModel
        }
        htmlFor={`${id}-model`}
      >
        <NativeSelect
          id={`${id}-model`}
          className="wb-settings-input wb-settings-row-control"
          value={preference.model}
          choices={catalog.options?.models ?? []}
          disabled={disabled || catalog.loading}
          onChange={(value) => choose("model", value)}
          text={text}
        />
      </SettingsRow>
      <SettingsRow label={text.permission} htmlFor={`${id}-permission`}>
        <PermissionSelect
          id={`${id}-permission`}
          className="wb-settings-input wb-settings-row-control"
          value={preference.permissionMode}
          backend={backend}
          options={catalog.options}
          disabled={disabled || catalog.loading}
          onChange={(value) => choose("permissionMode", value)}
          text={text}
        />
      </SettingsRow>
      {catalog.loading && (
        <p className="wb-settings-description" role="status">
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
    </section>
  );
}

export function SettingsDialog({
  settings,
  backends,
  api,
  projectId,
  onClose,
}: {
  settings: WorkbenchSettings;
  backends: BackendInfo[];
  api: WorkbenchApi;
  projectId?: string;
  onClose: () => void;
}) {
  const [page, setPage] = useState<SettingsPage>("general");
  const [visitedCli, setVisitedCli] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const committed = useRef(settings);
  const awaitingSnapshot = useRef<WorkbenchSettings | undefined>(undefined);
  const saving = useRef(false);
  const tablist = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const id = useId();
  const text = strings(settings.language);
  useEffect(() => {
    // Host snapshots are batched. An earlier save's notification must not undo
    // a later acknowledged selection while we wait for its snapshot.
    if (
      awaitingSnapshot.current &&
      JSON.stringify(settings) !== JSON.stringify(awaitingSnapshot.current)
    )
      return;
    committed.current = settings;
    awaitingSnapshot.current = undefined;
  }, [settings]);

  function selectPage(next: SettingsPage) {
    setPage(next);
    if (next === "cli") setVisitedCli(true);
    if (scroll.current) scroll.current.scrollTop = 0;
  }
  function navigateTabs(event: KeyboardEvent<HTMLDivElement>) {
    const current = SETTINGS_PAGES.indexOf(page);
    let next = current;
    if (event.key === "ArrowDown") next = (current + 1) % SETTINGS_PAGES.length;
    else if (event.key === "ArrowUp")
      next = (current + SETTINGS_PAGES.length - 1) % SETTINGS_PAGES.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = SETTINGS_PAGES.length - 1;
    else return;
    event.preventDefault();
    selectPage(SETTINGS_PAGES[next] ?? "general");
    tablist.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  }
  async function save(patch: SettingsPatch): Promise<boolean> {
    if (saving.current) return false;
    saving.current = true;
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      const next =
        typeof patch === "function" ? patch(committed.current) : { ...committed.current, ...patch };
      await api.saveSettings(next);
      committed.current = next;
      awaitingSnapshot.current = next;
      setSaved(true);
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return false;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <Modal
      title={text.settings}
      closeLabel={text.close}
      onClose={onClose}
      className="wb-settings-modal"
    >
      <aside className="wb-settings-sidebar">
        <div
          ref={tablist}
          role="tablist"
          aria-label={text.settings}
          aria-orientation="vertical"
          className="wb-settings-nav"
          onKeyDown={navigateTabs}
        >
          {SETTINGS_PAGES.map((item) => {
            const Icon = item === "general" ? Settings2 : TerminalSquare;
            return (
              <button
                key={item}
                type="button"
                role="tab"
                id={`${id}-tab-${item}`}
                aria-selected={page === item}
                aria-controls={`${id}-panel-${item}`}
                tabIndex={page === item ? 0 : -1}
                className="wb-settings-nav-item"
                onClick={() => selectPage(item)}
              >
                <Icon size={16} aria-hidden="true" />
                <span>{item === "general" ? text.general : text.agentCli}</span>
              </button>
            );
          })}
        </div>
      </aside>
      <div className="wb-settings-main">
        <div className="wb-settings-body" ref={scroll}>
          <section
            role="tabpanel"
            id={`${id}-panel-general`}
            aria-labelledby={`${id}-tab-general`}
            className="wb-settings-page"
            hidden={page !== "general"}
          >
            <h3 className="wb-settings-page-title">{text.general}</h3>
            <section className="wb-settings-group">
              <SettingsRow label={text.theme} description={text.themeDescription}>
                <Segmented
                  label={text.theme}
                  value={settings.theme}
                  disabled={busy}
                  onChange={(theme) => {
                    if (theme !== settings.theme) void save({ theme });
                  }}
                  options={[
                    { value: "light", label: text.themeLight },
                    { value: "dark", label: text.themeDark },
                    { value: "system", label: text.themeSystem },
                  ]}
                />
              </SettingsRow>
              <SettingsRow label={text.language} description={text.languageDescription}>
                <Segmented
                  label={text.language}
                  value={settings.language}
                  disabled={busy}
                  onChange={(language) => {
                    if (language !== settings.language) void save({ language });
                  }}
                  options={[
                    { value: "zh-CN", label: "简体中文" },
                    { value: "en-US", label: "English" },
                  ]}
                />
              </SettingsRow>
            </section>
          </section>
          <section
            role="tabpanel"
            id={`${id}-panel-cli`}
            aria-labelledby={`${id}-tab-cli`}
            className="wb-settings-page"
            hidden={page !== "cli"}
          >
            <h3 className="wb-settings-page-title">{text.agentCli}</h3>
            <p className="wb-settings-description">
              {text.cliDescription} {text.newSessionDefaultsDescription}
            </p>
            {visitedCli &&
              BACKEND_IDS.map((backend) => (
                <CliSettings
                  key={backend}
                  backend={backend}
                  info={backends.find((item) => item.id === backend)}
                  settings={settings}
                  api={api}
                  projectId={projectId}
                  text={text}
                  save={save}
                  busy={busy}
                />
              ))}
          </section>
        </div>
        {(error || busy || saved) && (
          <div
            className="wb-settings-feedback wb-settings-feedback-bar"
            role="status"
            aria-live="polite"
          >
            {error ? (
              <span role="alert" className="wb-error-text">
                {error}
              </span>
            ) : busy ? (
              text.saving
            ) : (
              <span className="wb-success-text">
                <Check size={14} aria-hidden="true" />
                {text.preferencesSaved}
              </span>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
