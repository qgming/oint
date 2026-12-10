import {
  Archive,
  ArrowUpRight,
  Blocks,
  Info,
  RefreshCw,
  Settings2,
  TerminalSquare,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/renderer/components/ui/button";
import { Input } from "@/renderer/components/ui/input";
import { Switch } from "@/renderer/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/renderer/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/renderer/components/ui/toggle-group";
import { DEFAULT_PERMISSION_MODE, isPermissionMode } from "@/shared/permissions";
import type { ThemeMode } from "@/shared/themes";
import type { UpdateState } from "@/shared/updates";
import {
  BACKEND_IDS,
  BACKEND_LABELS,
  type BackendId,
  type BackendInfo,
  backendOptionsCatalogIdentity,
  builtinToolEnabled,
  type WorkbenchApi,
  type WorkbenchProject,
  type WorkbenchSession,
  type WorkbenchSettings,
} from "@/shared/workbench";
import { author, productName, repository, version } from "../../../package.json";
import { AgentIcon } from "./AgentIcon";
import { UpdatePanel } from "./AppUpdates";
import { ArchivedSessions } from "./ArchivedSessions";
import { refreshBackendCommands } from "./BackendCommands";
import {
  AgentSelect,
  ChoiceSelect,
  ModelSelect,
  PermissionSelect,
  refreshBackendOptions,
  useBackendOptions,
} from "./BackendOptions";
import { Modal } from "./Modal";
import { strings, type UIStrings } from "./strings";
import { ThemeStylePicker } from "./ThemeStylePicker";
import { selectedThemeStyle } from "./themes";

const SETTINGS_PAGES = ["general", "cli", "tools", "archive", "about"] as const;
const sourceUrl = repository.url.replace(/\.git$/, "");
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
    <ToggleGroup
      className="wb-settings-segmented"
      aria-label={label}
      disabled={disabled}
      value={[value]}
      onValueChange={(next) => {
        if (next[0]) onChange(next[0] as T);
      }}
    >
      {options.map((option) => (
        <ToggleGroupItem key={option.value} type="button" value={option.value}>
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

function CliSettings({
  backend,
  info,
  settings,
  api,
  projectId,
  projectDirectory,
  text,
  save,
  busy,
}: {
  backend: BackendId;
  info?: BackendInfo;
  settings: WorkbenchSettings;
  api: WorkbenchApi;
  projectId?: string;
  projectDirectory?: string;
  text: UIStrings;
  save: (patch: SettingsPatch) => Promise<boolean>;
  busy: boolean;
}) {
  const preference = settings.backends[backend];
  const enabled = preference.enabled !== false;
  const [pathDraft, setPathDraft] = useState(preference.executable);
  const [magpiePathDraft, setMagpiePathDraft] = useState(preference.magpieExecutable ?? "");
  const [detecting, setDetecting] = useState(false);
  const [detectError, setDetectError] = useState("");
  const catalog = useBackendOptions(
    api,
    backend,
    projectId,
    backendOptionsCatalogIdentity(info, projectDirectory),
    enabled && Boolean(info?.path),
  );
  const id = useId();
  const magpieMode = backend === "antigravity" && preference.launchMode === "magpie";
  const dirty =
    pathDraft !== preference.executable ||
    (magpieMode && magpiePathDraft !== (preference.magpieExecutable ?? ""));
  useEffect(() => setPathDraft(preference.executable), [preference.executable]);
  useEffect(
    () => setMagpiePathDraft(preference.magpieExecutable ?? ""),
    [preference.magpieExecutable],
  );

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
              [backend]: {
                ...current.backends[backend],
                executable: pathDraft,
                ...(magpieMode ? { magpieExecutable: magpiePathDraft } : {}),
              },
            },
          })))
        )
          return;
      }
      await api.detectBackends(backend);
      // Detection may resolve a new path before the batched host notification
      // reaches this component. Refresh the catalog for the acknowledged path.
      const snapshot = await api.snapshot();
      const current = snapshot.backends.find((item) => item.id === backend);
      if (current?.available && current.path)
        await Promise.all([
          refreshBackendOptions(
            api,
            backend,
            projectId,
            backendOptionsCatalogIdentity(
              current,
              snapshot.projects.find((item) => item.id === projectId)?.path,
            ),
          ),
          refreshBackendCommands(api, backend, snapshot),
        ]);
    } catch (reason) {
      setDetectError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setDetecting(false);
    }
  }
  async function changeLaunchMode(launchMode: "direct" | "magpie") {
    if ((preference.launchMode ?? "direct") === launchMode) return;
    setDetecting(true);
    setDetectError("");
    try {
      await save((current) => ({
        ...current,
        backends: {
          ...current.backends,
          [backend]: { ...current.backends[backend], launchMode },
        },
      }));
    } catch (reason) {
      setDetectError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setDetecting(false);
    }
  }
  function choose(key: "model" | "agent", value: string) {
    void save((current) => {
      const previous = current.backends[backend];
      return {
        ...current,
        backends: {
          ...current.backends,
          [backend]: {
            ...previous,
            [key]: value,
          },
        },
      };
    });
  }
  const disabled = busy || detecting || !enabled;
  return (
    <section className="wb-settings-card wb-settings-cli" aria-label={BACKEND_LABELS[backend]}>
      <div className="wb-settings-cli-heading">
        <AgentIcon backend={backend} size={22} />
        <h4>{BACKEND_LABELS[backend]}</h4>
        <span className="wb-settings-health">
          <span
            className={`wb-settings-status-dot${enabled && info?.available ? " is-available" : ""}`}
            aria-hidden="true"
          />
          {!enabled
            ? text.agentDisabled
            : info?.detecting
              ? text.detecting
              : info?.available
                ? text.installed
                : text.unavailable}
        </span>
        {info?.version && <span className="wb-settings-version">{info.version}</span>}
        <Button
          variant="unstyled"
          size="unstyled"
          type="button"
          className="wb-button wb-button-small"
          disabled={disabled || info?.detecting}
          onClick={() => void detect()}
        >
          <RefreshCw
            size={14}
            aria-hidden="true"
            className={detecting || info?.detecting ? "wb-spinning" : undefined}
          />
          {detecting || info?.detecting ? text.detecting : dirty ? text.saveAndDetect : text.detect}
        </Button>
        <Switch
          aria-label={`${text.enableAgent} ${BACKEND_LABELS[backend]}`}
          checked={enabled}
          disabled={busy || detecting}
          onCheckedChange={(next) =>
            void save((current) => ({
              ...current,
              backends: {
                ...current.backends,
                [backend]: { ...current.backends[backend], enabled: next },
              },
            }))
          }
        />
      </div>
      {!enabled && <p className="wb-settings-description">{text.agentDisabledDescription}</p>}
      {backend === "antigravity" && (
        <SettingsRow
          label={text.cliLaunchMode}
          description={magpieMode ? text.magpieLaunchDescription : text.directLaunchDescription}
          htmlFor={`${id}-launch-mode`}
        >
          <ChoiceSelect
            id={`${id}-launch-mode`}
            label={text.cliLaunchMode}
            className="wb-settings-input wb-settings-row-control"
            value={magpieMode ? "magpie" : "direct"}
            choices={[
              { id: "direct", label: text.directLaunch },
              { id: "magpie", label: text.magpieLaunch },
            ]}
            disabled={disabled}
            includeDefault={false}
            showUnavailableChoice={false}
            onChange={(mode) => {
              if (mode === "direct" || mode === "magpie") void changeLaunchMode(mode);
            }}
            text={text}
          />
        </SettingsRow>
      )}
      <label className="wb-settings-path-field" htmlFor={`${id}-executable`}>
        <span>{text.executable}</span>
        <Input
          id={`${id}-executable`}
          className="wb-settings-input"
          value={pathDraft}
          placeholder={
            backend === "opencode" ? `${text.automaticPath} (opencode)` : text.automaticPath
          }
          onChange={(event) => setPathDraft(event.target.value)}
          spellCheck={false}
          autoComplete="off"
          disabled={disabled}
        />
      </label>
      {backend === "opencode" && (
        <p className="wb-settings-description">
          <a
            href="https://opencode.ai/docs/"
            target="_blank"
            rel="noreferrer"
            className="wb-text-button"
          >
            {text.installationGuide}
            <ArrowUpRight size={13} aria-hidden="true" />
          </a>
        </p>
      )}
      {info?.path && (
        <p className="wb-settings-detected-path">
          {text.detectedPath}: {info.path}
        </p>
      )}
      {magpieMode && (
        <>
          <label className="wb-settings-path-field" htmlFor={`${id}-magpie-executable`}>
            <span>{text.magpieExecutable}</span>
            <Input
              id={`${id}-magpie-executable`}
              className="wb-settings-input"
              value={magpiePathDraft}
              placeholder={text.magpieAutomaticPath}
              onChange={(event) => setMagpiePathDraft(event.target.value)}
              spellCheck={false}
              autoComplete="off"
              disabled={disabled}
            />
          </label>
          {info?.magpieExecutable && (
            <p className="wb-settings-detected-path">
              {text.detectedPath}: {info.magpieExecutable}
            </p>
          )}
        </>
      )}
      {dirty && <p className="wb-settings-description">{text.preferencesUnsaved}</p>}
      {enabled && (detectError || info?.error) && (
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
        <ModelSelect
          id={`${id}-model`}
          className="wb-settings-input wb-settings-row-control"
          value={preference.model}
          options={catalog.options}
          disabled={disabled || (catalog.loading && !catalog.options)}
          onChange={(value) => choose("model", value)}
          text={text}
          searchable
          loading={catalog.loading}
        />
      </SettingsRow>
      {Boolean(catalog.options?.agentModes?.length) && (
        <SettingsRow label={text.agentMode} htmlFor={`${id}-agent`}>
          <AgentSelect
            id={`${id}-agent`}
            className="wb-settings-input wb-settings-row-control"
            value={preference.agent ?? ""}
            options={catalog.options}
            disabled={disabled || (catalog.loading && !catalog.options)}
            onChange={(value) => choose("agent", value)}
            text={text}
            loading={catalog.loading}
          />
        </SettingsRow>
      )}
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
    </section>
  );
}

export function SettingsDialog({
  settings,
  themeMode,
  update,
  backends,
  sessions,
  projects,
  onDeleteSession,
  api,
  projectId,
  onClose,
}: {
  settings: WorkbenchSettings;
  themeMode: ThemeMode;
  update: UpdateState;
  backends: BackendInfo[];
  sessions: WorkbenchSession[];
  projects: WorkbenchProject[];
  onDeleteSession: (session: WorkbenchSession) => void;
  api: WorkbenchApi;
  projectId?: string;
  onClose: () => void;
}) {
  const [page, setPage] = useState<SettingsPage>("general");
  const [visitedCli, setVisitedCli] = useState(false);
  const [busy, setBusy] = useState(false);
  const committed = useRef(settings);
  const awaitingSnapshot = useRef<WorkbenchSettings | undefined>(undefined);
  const saving = useRef(false);
  const scroll = useRef<HTMLDivElement>(null);
  const text = strings(settings.language);
  const defaultAgentId = useId();
  const defaultPermissionId = useId();
  const defaultAgentChoices = BACKEND_IDS.filter(
    (backend) =>
      settings.backends[backend].enabled !== false &&
      backends.find((item) => item.id === backend)?.available === true,
  ).map((backend) => ({ id: backend, label: BACKEND_LABELS[backend] }));
  const defaultAgent =
    (settings.defaultBackend &&
    defaultAgentChoices.some((choice) => choice.id === settings.defaultBackend)
      ? settings.defaultBackend
      : defaultAgentChoices[0]?.id) ?? "";
  const delegationEnabled = builtinToolEnabled(settings.tools, "delegation");
  const teamsEnabled = builtinToolEnabled(settings.tools, "teams");
  const pageEntries: Record<SettingsPage, { label: string; icon: typeof Settings2 }> = {
    general: { label: text.general, icon: Settings2 },
    cli: { label: text.agentCli, icon: TerminalSquare },
    tools: { label: text.builtinTools, icon: Blocks },
    archive: { label: text.archives, icon: Archive },
    about: { label: text.about, icon: Info },
  };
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
  async function save(patch: SettingsPatch, silent = false): Promise<boolean> {
    if (saving.current) return false;
    saving.current = true;
    setBusy(true);
    const notification = silent
      ? undefined
      : toast.loading(text.saving, { id: "workbench-settings" });
    try {
      const next =
        typeof patch === "function" ? patch(committed.current) : { ...committed.current, ...patch };
      await api.saveSettings(next);
      committed.current = next;
      awaitingSnapshot.current = next;
      if (!silent)
        toast.success(strings(next.language).preferencesSaved, {
          id: notification,
          duration: 2000,
        });
      return true;
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason), {
        id: notification ?? "workbench-settings",
        duration: 6000,
      });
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
      <Tabs
        value={page}
        onValueChange={(next) => selectPage(next as SettingsPage)}
        orientation="vertical"
        className="wb-settings-tabs"
      >
        <aside className="wb-settings-sidebar">
          <TabsList aria-label={text.settings} className="wb-settings-nav" activateOnFocus>
            {SETTINGS_PAGES.map((item) => {
              const { label, icon: Icon } = pageEntries[item];
              return (
                <TabsTrigger key={item} type="button" value={item} className="wb-settings-nav-item">
                  <Icon size={16} aria-hidden="true" />
                  <span>{label}</span>
                </TabsTrigger>
              );
            })}
          </TabsList>
        </aside>
        <div className="wb-settings-main">
          <div className="wb-settings-body" ref={scroll}>
            <TabsContent value="general" keepMounted className="wb-settings-page">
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
                <ThemeStylePicker
                  mode={themeMode}
                  value={selectedThemeStyle(settings, themeMode)}
                  disabled={busy}
                  text={text}
                  onChange={(style) => {
                    if (style !== selectedThemeStyle(committed.current, themeMode))
                      void save(
                        (current) => ({
                          ...current,
                          themeStyles: { ...current.themeStyles, [themeMode]: style },
                        }),
                        true,
                      );
                  }}
                />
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
            </TabsContent>
            <TabsContent value="cli" keepMounted className="wb-settings-page wb-settings-page-cli">
              <h3 className="wb-settings-page-title">{text.agentCli}</h3>
              <section className="wb-settings-card wb-settings-defaults">
                <SettingsRow
                  label={text.defaultAgent}
                  description={text.defaultAgentDescription}
                  htmlFor={defaultAgentId}
                >
                  <ChoiceSelect
                    id={defaultAgentId}
                    label={text.defaultAgent}
                    className="wb-settings-input wb-settings-row-control"
                    value={defaultAgent}
                    choices={defaultAgentChoices}
                    disabled={busy || defaultAgentChoices.length === 0}
                    includeDefault={false}
                    showUnavailableChoice={false}
                    onChange={(value) => {
                      if (value !== defaultAgent) void save({ defaultBackend: value as BackendId });
                    }}
                    text={text}
                  />
                </SettingsRow>
                <SettingsRow
                  label={text.defaultPermission}
                  description={text.defaultPermissionDescription}
                  htmlFor={defaultPermissionId}
                >
                  <PermissionSelect
                    id={defaultPermissionId}
                    label={text.defaultPermission}
                    className="wb-settings-input wb-settings-row-control"
                    backend="claude"
                    value={settings.defaultPermissionMode ?? DEFAULT_PERMISSION_MODE}
                    disabled={busy}
                    onChange={(value) => {
                      if (isPermissionMode(value)) void save({ defaultPermissionMode: value });
                    }}
                    text={text}
                  />
                </SettingsRow>
              </section>
              {visitedCli &&
                BACKEND_IDS.map((backend) => (
                  <CliSettings
                    key={backend}
                    backend={backend}
                    info={backends.find((item) => item.id === backend)}
                    settings={settings}
                    api={api}
                    projectId={projectId}
                    projectDirectory={projects.find((item) => item.id === projectId)?.path}
                    text={text}
                    save={save}
                    busy={busy}
                  />
                ))}
            </TabsContent>
            <TabsContent value="tools" keepMounted className="wb-settings-page">
              <h3 className="wb-settings-page-title">{text.builtinTools}</h3>
              <section aria-label={text.agentCollaboration}>
                <h4 className="wb-settings-section-title">{text.agentCollaboration}</h4>
                <ul className="wb-settings-card wb-settings-tool-list">
                  <li className="wb-settings-tool-item" data-disabled={!delegationEnabled}>
                    <div className="wb-settings-tool-copy">
                      <span className="wb-settings-tool-name">
                        {text.delegationTool}
                        <code className="wb-settings-tool-id">oint_delegate</code>
                      </span>
                      <p>{text.delegationToolDescription}</p>
                    </div>
                    <Switch
                      aria-label={`${text.enableAgent} ${text.delegationTool}`}
                      checked={delegationEnabled}
                      disabled={busy}
                      onCheckedChange={(next) =>
                        void save((current) => ({
                          ...current,
                          tools: { ...current.tools, delegation: next },
                        }))
                      }
                    />
                  </li>
                  <li className="wb-settings-tool-item" data-disabled={!teamsEnabled}>
                    <div className="wb-settings-tool-copy">
                      <span className="wb-settings-tool-name">
                        {text.teamTool}
                        <code className="wb-settings-tool-id">oint_team</code>
                      </span>
                      <p>{text.teamToolDescription}</p>
                    </div>
                    <Switch
                      aria-label={`${text.enableAgent} ${text.teamTool}`}
                      checked={teamsEnabled}
                      disabled={busy}
                      onCheckedChange={(next) =>
                        void save((current) => ({
                          ...current,
                          tools: { ...current.tools, teams: next },
                        }))
                      }
                    />
                  </li>
                </ul>
              </section>
            </TabsContent>
            <TabsContent value="archive" className="wb-settings-page">
              <ArchivedSessions
                sessions={sessions}
                projects={projects}
                api={api}
                text={text}
                language={settings.language}
                onDelete={onDeleteSession}
              />
            </TabsContent>
            <TabsContent value="about" className="wb-settings-page">
              <h3 className="wb-settings-page-title">{text.about}</h3>
              <section className="wb-about" aria-label={productName}>
                <div className="wb-settings-card wb-about-brand">
                  <img
                    className="wb-about-logo"
                    src="./oint-logo.png"
                    alt={productName}
                    draggable={false}
                  />
                  <div>
                    <h4>{productName}</h4>
                    <p>
                      {text.appVersion} {version}
                    </p>
                  </div>
                </div>
                <div>
                  <h4 className="wb-settings-section-title">{text.updatesSection}</h4>
                  <UpdatePanel api={api} state={update} text={text} language={settings.language} />
                </div>
                <div>
                  <h4 className="wb-settings-section-title">{text.aboutLinks}</h4>
                  <dl className="wb-settings-card wb-about-links">
                    <div>
                      <dt>{text.sourceCode}</dt>
                      <dd>
                        <a href={sourceUrl} target="_blank" rel="noreferrer">
                          <span>{sourceUrl.replace(/^https:\/\//, "")}</span>
                          <ArrowUpRight size={14} aria-hidden="true" />
                        </a>
                      </dd>
                    </div>
                    <div>
                      <dt>{text.authorGithub}</dt>
                      <dd>
                        <a href={author.url} target="_blank" rel="noreferrer">
                          <span>{author.name}</span>
                          <ArrowUpRight size={14} aria-hidden="true" />
                        </a>
                      </dd>
                    </div>
                  </dl>
                </div>
              </section>
            </TabsContent>
          </div>
        </div>
      </Tabs>
    </Modal>
  );
}
