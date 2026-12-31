import { batch, cleanup, effect, resource, Scroll, setColorScheme, signal, Text, untracked, View, type ScrollRef } from "nsh";
import { Window } from "nsh/desktop";
import { Button, Input, Select, Tab, Tabs } from "nsh/base";
import { backendChoices, backendLabel, permissionIcon, permissionLabel, PERMISSION_MODES } from "../configuration";
import { AgentIcon, Icon, type IconName } from "../design/icons";
import { isActive, visibleSessions } from "../navigation/navigation";
import type { AgentCatalog, Backend, Preferences, Project, Session } from "../workbench";

import { FOCUS, QUIET_BUTTON, OUTLINE_BUTTON, FIELD } from "../design/controls";
import { applyTheme, readTheme, type ThemeMode, type ThemeSelection, type ThemeStyle } from "../design/theme";
import { message, SettingRow } from "./fields";
import { BackendEditor } from "./backend-editor";
import { ThemePicker } from "./theme-picker";
import { BuiltinTools, type BuiltinToolId } from "./builtin-tools";
import { WindowChromeControls } from "../design/modal-dialog";
import { AboutSection } from "./about-section";
import { SkillsLibrary } from "./skills-library";
import type { SkillView } from "../workbench";
import type { UpdateController } from "./update-controller";
import { applyLanguage, LANGUAGE_PREFERENCE, t, type LanguagePreference, type TranslationKey } from "../i18n";

export type SettingsPage = "general" | "cli" | "skills" | "tools" | "archive" | "about";
export type SettingsAppearance = "system" | "light" | "dark";

export interface SettingsDialogActions {
  agentCatalog: () => Promise<AgentCatalog>;
  backendVersion: (backend: string) => Promise<string>;
  refreshAgents: () => Promise<AgentCatalog>;
  configureBackend: (backend: string, enabled: boolean, path: string, model: string, launchMode: string, magpieExecutable: string) => Promise<AgentCatalog>;
  setDefaults: (backend: string, permissionMode: string) => Promise<AgentCatalog>;
  preferences: (fresh?: boolean) => Promise<Preferences>;
  setPreference: (key: string, value: string) => Promise<boolean>;
  searchCredentialConfigured: (provider: string) => Promise<boolean>;
  setSearchCredential: (provider: string, value: string) => Promise<boolean>;
  removeSearchCredential: (provider: string) => Promise<boolean>;
  builtinToolDefinition: (name: string) => Promise<Record<string, unknown>>;
  listSkills: () => Promise<SkillView[]>;
  readSkill: (id: string, path?: string) => Promise<{ skill: SkillView; path: string; content: string }>;
  importSkill: (sourcePath: string) => Promise<SkillView>;
  createSkill: (name: string, description: string, content: string) => Promise<SkillView>;
  copySkill: (id: string, name: string, description: string, content: string) => Promise<SkillView>;
  updateSkill: (id: string, name: string, description: string, content: string) => Promise<SkillView>;
  deleteSkill: (id: string) => Promise<boolean>;
  setSkillEnabled: (id: string, enabled: boolean) => Promise<SkillView>;
}

export interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  actions: SettingsDialogActions;
  /** Optional reactive catalog seed/snapshot. Openings still read agentCatalog. */
  catalog?: AgentCatalog;
  onCatalogChange?: (catalog: AgentCatalog) => void;
  /** Default page for each opening. */
  initialPage?: SettingsPage;
  /** Omit sessions to show an explicit archive-unavailable state, not a fake list. */
  sessions?: readonly Session[];
  projects?: readonly Project[];
  /** Restore through archiveSession(id, false), then refresh the host's sessions. */
  onDeleteSession?: (session: Session) => void;
  onRestoreSession?: (sessionId: string) => Promise<unknown>;
  /** Optional host navigation; the host decides whether to close the dialog. */
  onOpenSession?: (sessionId: string) => void;
  onOpenSkillDetails?: (skillId: string) => void;
  onOpenToolDetails?: (toolId: BuiltinToolId) => void;
  /** Host's actual NSH build version. */
  version?: string;
  updater?: UpdateController;
}

const EMPTY_CATALOG: AgentCatalog = {
  backends: [], defaultBackend: "claude", defaultPermissionMode: "ask-for-approval", executionMode: "native",
};
const PAGES = [
  { id: "general", label: "settings.page.general", icon: "settings" },
  { id: "cli", label: "settings.page.cli", icon: "terminal" },
  { id: "skills", label: "settings.page.skills", icon: "bookOpen" },
  { id: "tools", label: "settings.page.tools", icon: "code" },
  { id: "archive", label: "settings.page.archive", icon: "archive" },
  { id: "about", label: "settings.page.about", icon: "file" },
] as const satisfies readonly { id: SettingsPage; label: TranslationKey; icon: IconName }[];
const APPEARANCES = [
  { id: "light", label: "settings.appearance.light", icon: "sun" },
  { id: "dark", label: "settings.appearance.dark", icon: "moon" },
  { id: "system", label: "settings.appearance.system", icon: "monitor" },
] as const satisfies readonly { id: SettingsAppearance; label: TranslationKey; icon: IconName }[];
const POPUP = "rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg";
const OPTION = `h-9 flex-row items-center rounded-md px-3 text-left text-sm hover:bg-hover disabled:opacity-40 ${FOCUS}`;
export function SettingsDialog(props: SettingsDialogProps) {
  const page = signal<SettingsPage>(props.initialPage ?? "general");
  const catalogRequest = signal<{ revision: number; refresh: boolean }>({ revision: 0, refresh: false });
  const catalogFetch = resource(() => props.open ? catalogRequest() : undefined,
    async (request) => ({ request, value: await (request.refresh ? props.actions.refreshAgents() : props.actions.agentCatalog()) }));
  const catalogValue = signal<AgentCatalog>(props.catalog ?? EMPTY_CATALOG);
  const catalog = catalogValue;
  const catalogLoading = catalogFetch.loading;
  const catalogError = () => {
    const reason = catalogFetch.error();
    return reason == null ? "" : message(reason);
  };
  const catalogReady = signal(!!props.catalog);
  const preferencesRequest = signal(0);
  const preferencesFetch = resource(() => props.open ? preferencesRequest() : undefined,
    async (request) => ({ request, items: await props.actions.preferences() }));
  const preferencesLoading = preferencesFetch.loading;
  const preferenceActionError = signal("");
  const preferenceError = () => {
    const reason = preferencesFetch.error();
    return preferenceActionError() || (reason == null ? "" : message(reason));
  };
  const preferencesReady = signal(false);
  const saving = signal("");
  const backendDraft = signal((props.catalog ?? EMPTY_CATALOG).defaultBackend);
  const permissionDraft = signal((props.catalog ?? EMPTY_CATALOG).defaultPermissionMode);
  const defaultsError = signal("");
  const backendDirty = signal<readonly string[]>([]);
  const resetKey = signal(0);
  const visitedCli = signal(false);
  const discardPrompt = signal(false);
  const styles = signal<ThemeSelection>({ light: "classic", dark: "classic" });
  const appearance = signal<SettingsAppearance>("system");
  const language = signal<LanguagePreference>("system");
  const preferenceSaving = signal(false);
  const archiveSearch = signal("");
  const archiveLimit = signal(40);
  const restoring = signal("");
  const archiveError = signal("");
  const archiveSaved = signal("");
  let disposed = false;
  let body: ScrollRef | undefined;

  cleanup(() => { disposed = true; });

  const dirty = () => backendDirty().length > 0;
  const working = () => !!saving() || preferenceSaving() || !!restoring();
  const catalogBusy = () => catalogLoading() || !!saving();
  const preferenceDisabled = () => !preferencesReady() || preferencesLoading() || preferenceSaving();
  const acceptCatalog = (next: AgentCatalog, resetDefaults = false) => {
    const previous = catalogValue();
    const keepBackend = !resetDefaults && backendDraft() !== previous.defaultBackend;
    const keepPermission = !resetDefaults && permissionDraft() !== previous.defaultPermissionMode;
    catalogValue.set(next);
    catalogReady.set(true);
    if (!keepBackend) backendDraft.set(next.defaultBackend);
    if (!keepPermission) permissionDraft.set(next.defaultPermissionMode);
  };
  let syncedCatalog: AgentCatalog | undefined = props.catalog;
  effect(() => {
    const next = props.catalog;
    if (!next || next === syncedCatalog) return;
    syncedCatalog = next;
    queueMicrotask(() => { if (!disposed) acceptCatalog(next); });
  });

  effect(() => {
    const result = catalogFetch();
    if (!result || result.request.revision !== catalogRequest().revision || !props.open) return;
    queueMicrotask(() => {
      if (!props.open || catalogFetch() !== result || result.request.revision !== catalogRequest().revision) return;
      batch(() => { acceptCatalog(result.value); props.onCatalogChange?.(result.value); });
    });
  });
  effect(() => {
    const result = preferencesFetch();
    if (!result || result.request !== preferencesRequest() || !props.open) return;
    queueMicrotask(() => {
      if (!props.open || preferencesFetch() !== result || result.request !== preferencesRequest()) return;
      const values = new Map(result.items.map(({ key, value }) => [key, value]));
      const storedAppearance = values.get("appearance");
      const mode = storedAppearance === "light" || storedAppearance === "dark" ? storedAppearance : "system";
      batch(() => {
        styles.set(readTheme(values));
        appearance.set(mode);
        setColorScheme(mode);
        const storedLanguage = values.get(LANGUAGE_PREFERENCE);
        const preference = storedLanguage === "zh-CN" || storedLanguage === "en" ? storedLanguage : "system";
        language.set(preference);
        applyLanguage(preference);
        preferencesReady.set(true);
      });
    });
  });
  const loadCatalog = (refresh = false) => {
    if (!saving()) catalogRequest.update((current) => ({ revision: current.revision + 1, refresh }));
  };
  const loadPreferences = () => {
    preferencesReady.set(false);
    preferenceActionError.set("");
    preferencesRequest.update((revision) => revision + 1);
  };

  let wasOpen = false;
  effect(() => {
    const open = props.open;
    if (open === wasOpen) return;
    wasOpen = open;
    if (!open) return;
    const initialPage = props.initialPage ?? "general";
    queueMicrotask(() => {
      if (disposed || !props.open) return;
      batch(() => {
        page.set(initialPage);
        backendDraft.set(catalog().defaultBackend);
        permissionDraft.set(catalog().defaultPermissionMode);
        backendDirty.set([]);
        resetKey.update((value) => value + 1);
        visitedCli.set(initialPage === "cli");
        defaultsError.set("");
        discardPrompt.set(false);
        preferencesReady.set(false);
        archiveSearch.set("");
        archiveLimit.set(40);
        archiveError.set("");
        archiveSaved.set("");
      });
      body?.scrollTo({ y: 0, animated: false });
    });
  });

  const selectPage = (next: SettingsPage) => {
    if (page() === next) return;
    page.set(next);
    if (next === "cli") visitedCli.set(true);
    discardPrompt.set(false);
    body?.scrollTo({ y: 0, animated: false });
  };
  const saveDefaults = async (backend = backendDraft(), permission = permissionDraft()) => {
    if (catalogBusy() || !catalogReady()) return;
    saving.set("defaults");
    defaultsError.set("");
    try {
      const next = await props.actions.setDefaults(backend, permission);
      if (disposed) return;
      acceptCatalog(next, true);
      props.onCatalogChange?.(next);
    } catch (reason) {
      if (!disposed) {
        backendDraft.set(catalog().defaultBackend);
        permissionDraft.set(catalog().defaultPermissionMode);
        defaultsError.set(message(reason));
      }
    } finally {
      if (!disposed) saving.set("");
    }
  };
  const saveBackend: SettingsDialogActions["configureBackend"] = async (...configuration) => {
    if (catalogBusy() || !catalogReady()) throw new Error(t("settings.retryAfterCli"));
    saving.set(configuration[0]);
    try {
      const next = await props.actions.configureBackend(...configuration);
      if (!disposed) {
        acceptCatalog(next);
        props.onCatalogChange?.(next);
      }
      return next;
    } finally {
      if (!disposed) saving.set("");
    }
  };
  const writePreference = async (key: string, value: string, apply: () => void) => {
    if (preferenceDisabled()) return;
    preferenceSaving.set(true);
    preferenceActionError.set("");
    try {
      if (!await props.actions.setPreference(key, value)) throw new Error(t("settings.preferenceFailed"));
      if (disposed) return;
      apply();
    } catch (reason) {
      if (!disposed) preferenceActionError.set(message(reason));
    } finally {
      if (!disposed) preferenceSaving.set(false);
    }
  };
  const chooseLanguage = (next: LanguagePreference) => {
    if (language() === next) return;
    void writePreference(LANGUAGE_PREFERENCE, next, () => {
      language.set(next);
      applyLanguage(next);
    });
  };
  const languageLabel = (value: LanguagePreference) => value === "zh-CN" ? t("settings.language.zh") : value === "en" ? t("settings.language.en") : t("settings.language.system");
  const chooseAppearance = (mode: SettingsAppearance) => {
    if (appearance() === mode) return;
    void writePreference("appearance", mode, () => {
      appearance.set(mode);
      setColorScheme(mode);
    });
  };
  const chooseStyle = (mode: ThemeMode, style: ThemeStyle) => {
    if (styles()[mode] === style) return;
    const next = { ...styles(), [mode]: style };
    void writePreference(mode + "Style", style, () => {
      applyTheme(next);
      styles.set(next);
    });
  };
  const markBackendDirty = (id: string, value: boolean) => untracked(() => {
    const ids = backendDirty();
    if (ids.includes(id) === value) return;
    backendDirty.set(value ? [...ids, id] : ids.filter((item) => item !== id));
  });
  const enabledCli = () => catalog().backends.filter((backend) => backend.enabled && backend.available);
  const disabledCli = () => catalog().backends.filter((backend) => !backend.enabled && backend.available);
  const supportedCli = () => catalog().backends.filter((backend) => !backend.available);
  const archived = () => visibleSessions(props.sessions ?? [], archiveSearch(), true, props.projects ?? []);
  const close = () => {
    if (working()) return;
    if (dirty()) { discardPrompt.set(true); return; }
    Window.get("settings")?.close();
  };
  const restore = async (id: string) => {
    if (!props.onRestoreSession || restoring()) return;
    restoring.set(id);
    archiveError.set("");
    archiveSaved.set("");
    try {
      await props.onRestoreSession(id);
      if (!disposed) archiveSaved.set(t("settings.archive.restored"));
    } catch (reason) {
      if (!disposed) archiveError.set(message(reason));
    } finally {
      if (!disposed) restoring.set("");
    }
  };

  return <Window id="settings" title={t("settings.title")} kind="normal" open={props.open}
    defaultSize={{ width: 1040, height: 720 }} minSize={{ width: 760, height: 540 }} defaultPosition="parentCenter" restoreBounds
    closeOnPress={false} closeOnEscape={false}
    onClosePress={close}
    onOpenChange={({ open }) => props.onOpenChange(open)}
    titleBar={{ style: "hidden", height: 44, controls: "app" }}>
    <View testID="settings-dialog" accessibilityLabel={t("settings.title")} class="h-full min-h-0 min-w-0 w-full flex-1 flex-row overflow-hidden bg-settings-surface text-foreground">
      <View testID="settings-sidebar" class="min-h-0 w-[184px] shrink-0 flex-col border-r border-border bg-sidebar text-sidebar-foreground max-md:w-[156px]">
        <View desktop={{ windowDrag: true }} class="h-11 shrink-0 justify-center px-4"><Text role="header" class="text-[15px] font-semibold">{t("settings.title")}</Text></View>
        <Scroll class="min-h-0 flex-1" contentClass="px-2 pb-3">
          <Tabs orientation="vertical" accessibilityLabel={t("settings.tabsLabel")} class="gap-0.5">
            {PAGES.map((item) => <Tab testID={`settings-tab-${item.id}`} accessibilityLabel={t(item.label)} selected={page() === item.id}
              class={`min-h-8 flex-row items-center gap-2 rounded-lg px-3 py-2 ${page() === item.id ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-hover hover:text-foreground"} ${FOCUS}`}
              onPress={() => selectPage(item.id)}><Icon name={item.icon} size={16} /><Text class="text-[13px]">{t(item.label)}</Text></Tab>)}
          </Tabs>
        </Scroll>
        <Text class="px-5 pb-4 text-[11px] text-muted-foreground">Oint</Text>
      </View>
      <View testID="settings-content" class="min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-settings-surface">
        <View desktop={{ windowDrag: true }} class="h-11 shrink-0 flex-row items-center pl-5 pr-2">
          <Text role="header" class="min-w-0 flex-1 text-[15px] font-semibold">{t(PAGES.find((item) => item.id === page())!.label)}</Text>
          <WindowChromeControls testIDPrefix="settings-window" />
        </View>
        <Scroll ref={body} testID="settings-body" class="min-h-0 flex-1" contentClass="px-5 pb-6">
          <View class="flex-col" role="tabpanel" accessibilityLabel={t("settings.page.general")} testID="settings-page-general" style={{ display: page() === "general" ? "flex" : "none" }}>
            <Text testID="settings-general-appearance" class="mb-1 text-xs text-muted-foreground">{t("settings.general.appearance")}</Text>
            <View class="gap-3">
              <View testID="settings-appearance-card" class="rounded-xl bg-card px-4 py-1">
                <SettingRow label={t("settings.general.theme")} description={t("settings.general.themeHint")}>
                  <Tabs orientation="horizontal" accessibilityLabel={t("settings.appearance.label")} class="shrink-0 flex-row gap-0.5 rounded-full bg-muted-surface p-1">
                    {APPEARANCES.map((item) => <Tab testID={`settings-appearance-${item.id}`} accessibilityLabel={t(item.label)} selected={appearance() === item.id} disabled={preferenceDisabled()}
                      class={`min-h-8 flex-row items-center gap-1.5 rounded-full px-3 ${appearance() === item.id ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-hover hover:text-foreground"} disabled:opacity-40 ${FOCUS}`} onPress={() => chooseAppearance(item.id)}>
                      <Icon name={item.icon} size={13} /><Text class="text-xs">{t(item.label)}</Text>
                    </Tab>)}
                  </Tabs>
                </SettingRow>
              </View>
              <View testID="settings-theme-style-card" class="rounded-xl bg-card px-4 py-3">
                <ThemePicker value={styles()} disabled={preferenceDisabled()} onChange={chooseStyle} />
              </View>
            </View>
            <Text testID="settings-general-language" class="mb-1 mt-5 text-xs text-muted-foreground">{t("settings.general.language")}</Text>
            <View testID="settings-language-card" class="rounded-xl bg-card px-4 py-1">
              <SettingRow label={t("settings.general.languageDisplay")} description={t("settings.general.languageHint")}>
                <Select testID="settings-language" accessibilityLabel={t("settings.general.language")} class="w-[180px]" value={language()} items={(["system", "zh-CN", "en"] as const).map((value) => ({ value, title: languageLabel(value) }))} disabled={preferenceDisabled()}
                  onChange={({ value }) => { if (value === "system" || value === "zh-CN" || value === "en") chooseLanguage(value); }}
                  trigger={<View class={FIELD + " h-9 w-[180px] flex-row items-center gap-2"}><Icon name="globe" size={15} /><Text class="min-w-0 flex-1 text-left text-[13px] leading-5">{languageLabel(language())}</Text><Icon name="chevronDown" size={13} /></View>}
                  popupClass={POPUP} itemClass={OPTION} renderItem={(item) => <View class="h-9 flex-row items-center gap-2"><Text class="text-[13px] leading-5">{item.title}</Text></View>} />
              </SettingRow>
            </View>
            <View class="mt-2"><PreferenceFeedback error={preferenceError()} onRetry={() => { void loadPreferences(); }} /></View>
          </View>
          <View class="flex-col" role="tabpanel" accessibilityLabel={t("settings.page.cli")} testID="settings-page-cli" style={{ display: page() === "cli" ? "flex" : "none" }}>
            <View class="gap-3">
              <View testID="settings-defaults-card" class="rounded-xl bg-card px-4 py-1">
                <SettingRow label={t("settings.cli.defaultCli")} description={t("settings.cli.defaultCliHint")}>
                  <Select testID="default-backend" accessibilityLabel={t("settings.cli.defaultCli")} class="w-[224px]" value={backendDraft()} items={backendChoices(catalog())} disabled={catalogBusy() || !catalogReady()}
                    onChange={({ value }) => { if (value) { backendDraft.set(value); void saveDefaults(value, permissionDraft()); } }}
                    trigger={<View class={FIELD + " h-9 w-[224px] flex-row items-center gap-2"}><AgentIcon backend={backendDraft()} size={16} /><Text class="min-w-0 flex-1 text-left text-[13px] leading-5">{backendLabel(backendDraft())}</Text><Icon name="chevronDown" size={13} /></View>}
                    popupClass={POPUP} itemClass={OPTION} renderItem={(item) => <View testID={"default-backend-option-" + item.value} class="h-9 flex-row items-center gap-2"><AgentIcon backend={item.value} size={16} /><Text class="text-[13px] leading-5">{item.title}</Text></View>} />
                </SettingRow>
                {catalogReady() && !catalog().backends.some((backend) => backend.id === backendDraft() && backend.enabled && backend.available) && <Text role="alert" class="pb-3 text-xs leading-5 text-destructive">{t("settings.cli.unavailable")}</Text>}
              </View>
              <View testID="settings-default-permission-card" class="rounded-xl bg-card px-4 py-1">
                <SettingRow label={t("settings.cli.defaultPermission")} description={t("settings.cli.defaultPermissionHint")}>
                  <Select testID="default-permission" accessibilityLabel={t("settings.cli.defaultPermissionLabel")} class="w-[224px]" value={permissionDraft()} items={PERMISSION_MODES.map((mode) => ({ value: mode.id, title: permissionLabel(mode.id) }))} disabled={catalogBusy() || !catalogReady()}
                    onChange={({ value }) => { if (value) { permissionDraft.set(value); void saveDefaults(backendDraft(), value); } }}
                    trigger={<View class={FIELD + " h-9 w-[224px] flex-row items-center gap-2"}><Icon name={permissionIcon(permissionDraft())} size={15} /><Text class="min-w-0 flex-1 text-left text-[13px] leading-5">{permissionLabel(permissionDraft())}</Text><Icon name="chevronDown" size={13} /></View>}
                    popupClass={POPUP} itemClass={OPTION} renderItem={(item) => <View class="h-9 flex-row items-center gap-2"><Icon name={permissionIcon(item.value)} size={15} /><Text class="text-[13px] leading-5">{item.title}</Text></View>} />
                </SettingRow>
                {!!defaultsError() && <Text role="alert" class="pb-3 text-xs leading-5 text-destructive">{defaultsError()}</Text>}
              </View>
            </View>
            <View testID="cli-group-enabled" class="mb-1 mt-5 flex-row items-center gap-2">
              <Text testID="cli-group-enabled-title" class="flex-1 text-xs text-muted-foreground">{t("settings.cli.enabled")}</Text>
              <Button testID="refresh-agents" class={QUIET_BUTTON} disabled={catalogBusy()} onPress={() => { void loadCatalog(true); }}><Icon name="refresh" size={14} /><Text>{catalogLoading() ? t("settings.cli.detecting") : t("settings.cli.redetect")}</Text></Button>
            </View>
            {!!catalogError() && <Text role="alert" class="py-2 text-xs leading-5 text-destructive">{catalogError()}</Text>}
            {catalogLoading() && !catalogReady() && <Text class="py-4 text-xs text-muted-foreground">{t("settings.cli.detectingMachine")}</Text>}
            {catalogReady() && catalog().backends.length === 0 && <Text class="py-4 text-xs text-muted-foreground">{t("settings.cli.notFound")}</Text>}
            {visitedCli() && <>
              <CliBackendList
                testID="cli-list-enabled"
                backends={enabledCli}
                emptyText={catalogReady() ? t("settings.cli.noEnabled") : ""}
                resetKey={resetKey()}
                disabled={catalogBusy() || !catalogReady()}
                onSave={saveBackend}
                getVersion={props.actions.backendVersion}
                onDirtyChanged={markBackendDirty}
              />
              <View testID="cli-group-disabled" class="mb-1 mt-5">
                <Text testID="cli-group-disabled-title" class="text-xs text-muted-foreground">{t("settings.cli.disabled")}</Text>
              </View>
              <CliBackendList
                testID="cli-list-disabled"
                backends={disabledCli}
                emptyText={catalogReady() ? t("settings.cli.noDisabled") : ""}
                resetKey={resetKey()}
                disabled={catalogBusy() || !catalogReady()}
                onSave={saveBackend}
                getVersion={props.actions.backendVersion}
                onDirtyChanged={markBackendDirty}
              />
              <View testID="cli-group-supported" class="mb-1 mt-5">
                <Text testID="cli-group-supported-title" class="text-xs text-muted-foreground">{t("settings.cli.supported")}</Text>
              </View>
              <CliBackendList
                testID="cli-list-supported"
                backends={supportedCli}
                emptyText={catalogReady() ? t("settings.cli.allDetected") : ""}
                resetKey={resetKey()}
                disabled={catalogBusy() || !catalogReady()}
                onSave={saveBackend}
                getVersion={props.actions.backendVersion}
                onDirtyChanged={markBackendDirty}
              />
            </>}
          </View>
          <View class="flex-col" role="tabpanel" accessibilityLabel={t("settings.page.skills")} testID="settings-page-skills" style={{ display: page() === "skills" ? "flex" : "none" }}>
            <SkillsLibrary actions={props.actions} active={props.open && page() === "skills"} onOpenSkillDetails={props.onOpenSkillDetails} />
          </View>
          <View class="flex-col" role="tabpanel" accessibilityLabel={t("settings.page.tools")} testID="settings-page-tools" style={{ display: page() === "tools" ? "flex" : "none" }}>
            <BuiltinTools actions={props.actions} onOpenToolDetails={props.onOpenToolDetails} />
          </View>
          <View class="flex-col" role="tabpanel" accessibilityLabel={t("settings.page.archive")} testID="settings-page-archive" style={{ display: page() === "archive" ? "flex" : "none" }}>
            {props.sessions === undefined ? <EmptyState icon="archive" title={t("settings.archive.unavailable")} /> : <>
              <Input testID="settings-archive-search" accessibilityLabel={t("settings.archive.searchLabel")} autoCorrect={false} class={`${FIELD} mb-3`} placeholder={t("settings.archive.searchPlaceholder")} value={archiveSearch()} onChange={({ value }) => { archiveSearch.set(value); archiveLimit.set(40); }} />
              {!!archiveError() && <Text role="alert" class="mb-3 text-xs text-destructive">{archiveError()}</Text>}
              {!!archiveSaved() && <Text accessibilityLiveRegion="polite" class="mb-3 text-xs text-muted-foreground">{archiveSaved()}</Text>}
              <Each of={archived().slice(0, archiveLimit())} key={(session) => session.id}>
                {(session) => <View testID={`settings-archived-${session().id}`} class="mb-2 flex-row items-center gap-3 rounded-xl bg-card p-3">
                  <AgentIcon backend={session().backend} size={18} />
                  <View class="min-w-0 flex-1 gap-1"><Text class="text-[13px] font-medium line-clamp-1">{session().title}</Text><Text class="text-[11px] text-muted-foreground line-clamp-1">{props.projects?.find((project) => project.id === session().projectId)?.name ?? t("settings.archive.noProject")} · {archiveDate(session().updatedAt)}</Text></View>
                  <View class="flex-row flex-wrap justify-end gap-1">
                    {props.onOpenSession && <Button testID={`settings-open-archive-${session().id}`} class={QUIET_BUTTON} disabled={!!restoring()} onPress={() => props.onOpenSession?.(session().id)}>{t("settings.archive.view")}</Button>}
                    {props.onDeleteSession && <Button testID={"settings-delete-" + session().id} class={QUIET_BUTTON + " text-destructive"} disabled={!!restoring() || isActive(session().status)} onPress={() => props.onDeleteSession?.(session())}>{t("settings.archive.delete")}</Button>}
                    {props.onRestoreSession && <Button testID={`settings-restore-${session().id}`} class={OUTLINE_BUTTON} disabled={!!restoring() || isActive(session().status)} onPress={() => { void restore(session().id); }}>{restoring() === session().id ? t("settings.archive.restoring") : t("settings.archive.restore")}</Button>}
                  </View>
                </View>}
              </Each>
              {archived().length === 0 && <EmptyState icon="archive" title={archiveSearch().trim() ? t("settings.archive.noMatches") : t("settings.archive.empty")} description={archiveSearch().trim() ? t("settings.archive.noMatchesHint") : t("settings.archive.emptyHint")} />}
              {archived().length > archiveLimit() && <Button class={`${QUIET_BUTTON} mt-3 self-start`} onPress={() => archiveLimit.update((value) => value + 40)}>{t("settings.archive.showMore")}</Button>}
            </>}
          </View>
          <View class="flex-col" role="tabpanel" accessibilityLabel={t("settings.page.about")} testID="settings-page-about" style={{ display: page() === "about" ? "flex" : "none" }}>
            <AboutSection version={props.version} updater={props.updater} />
          </View>
        </Scroll>
        {(discardPrompt() || working() || dirty()) && <View class="min-h-11 shrink-0 justify-center px-5 py-2">
          {discardPrompt() ? <View class="flex-row flex-wrap items-center justify-end gap-2">
            <Text class="min-w-0 flex-1 text-xs">{t("settings.discardPrompt")}</Text>
            <Button testID="settings-keep-editing" class={QUIET_BUTTON} onPress={() => discardPrompt.set(false)}>{t("settings.keepEditing")}</Button>
            <Button testID="settings-discard" class={OUTLINE_BUTTON} onPress={() => props.onOpenChange(false)}>{t("settings.discardClose")}</Button>
          </View> : <Text accessibilityLiveRegion="polite" class="text-[11px] text-muted-foreground">{working() ? t("settings.saving") : t("settings.unsaved")}</Text>}
        </View>}
      </View>
    </View>
  </Window>;
}

function PreferenceFeedback(props: { error: string; onRetry: () => void }) {
  return <View accessibilityLiveRegion="polite">
    {!!props.error && <View class="flex-row items-center gap-2"><Text role="alert" class="min-w-0 flex-1 text-xs leading-5 text-destructive">{props.error}</Text><Button class={QUIET_BUTTON} onPress={props.onRetry}>{t("settings.reload")}</Button></View>}
  </View>;
}

function CliBackendList(props: {
  testID: string;
  backends: () => Backend[];
  emptyText: string;
  resetKey: number;
  disabled: boolean;
  onSave: SettingsDialogActions["configureBackend"];
  getVersion: SettingsDialogActions["backendVersion"];
  onDirtyChanged: (id: string, dirty: boolean) => void;
}) {
  return <View testID={props.testID} class="gap-3">
    {props.backends().length === 0 && !!props.emptyText && <Text class="py-1 text-xs text-muted-foreground">{props.emptyText}</Text>}
    <Each of={props.backends()} key={(backend) => backend.id}>
      {(backend) => <BackendEditor
        backend={backend}
        resetKey={props.resetKey}
        disabled={props.disabled}
        onSave={props.onSave}
        getVersion={props.getVersion}
        onDirtyChanged={(value) => props.onDirtyChanged(backend().id, value)}
      />}
    </Each>
  </View>;
}

function EmptyState(props: { icon: IconName; title: string; description?: string }) {
  return <View class="items-center gap-3 px-4 py-12"><Icon name={props.icon} size={24} class="text-muted-foreground" /><Text class="text-[13px]">{props.title}</Text>{props.description && <Text class="max-w-80 text-center text-xs leading-5 text-muted-foreground">{props.description}</Text>}</View>;
}

function archiveDate(value: number): string {
  const date = new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
