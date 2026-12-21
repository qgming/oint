import { cleanup, effect, Scroll, setColorScheme, signal, Text, untracked, View, type ScrollRef } from "nsh";
import { Button, Dialog, Input, Select, Tab, Tabs } from "nsh/base";
import { backendChoices, backendLabel, permissionIcon, permissionLabel, PERMISSION_MODES } from "../configuration";
import { AgentIcon, Icon, type IconName } from "../design/icons";
import { isActive, visibleSessions } from "../navigation/navigation";
import type { AgentCatalog, Backend, Preferences, Project, Session } from "../workbench";

import { FOCUS, QUIET_BUTTON, OUTLINE_BUTTON, FIELD } from "../design/controls";
import { applyTheme, readTheme, type ThemeMode, type ThemeSelection, type ThemeStyle } from "../design/theme";
import { message, SettingRow } from "./fields";
import { BackendEditor } from "./backend-editor";
import { ThemePicker } from "./theme-picker";
import { BuiltinTools } from "./builtin-tools";
import { AboutSection } from "./about-section";
import type { UpdateController } from "./update-controller";

export type SettingsPage = "general" | "cli" | "tools" | "archive" | "about";
export type SettingsAppearance = "system" | "light" | "dark";

export interface SettingsDialogActions {
  agentCatalog: () => Promise<AgentCatalog>;
  backendVersion: (backend: string) => Promise<string>;
  refreshAgents: () => Promise<AgentCatalog>;
  configureBackend: (backend: string, enabled: boolean, path: string, model: string, launchMode: string, magpieExecutable: string) => Promise<AgentCatalog>;
  setDefaults: (backend: string, permissionMode: string) => Promise<AgentCatalog>;
  preferences: () => Promise<Preferences>;
  setPreference: (key: string, value: string) => Promise<boolean>;
  searchCredentialConfigured: (provider: string) => Promise<boolean>;
  setSearchCredential: (provider: string, value: string) => Promise<boolean>;
  removeSearchCredential: (provider: string) => Promise<boolean>;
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
  /** Host's actual NSH build version. */
  version?: string;
  updater?: UpdateController;
}

const EMPTY_CATALOG: AgentCatalog = {
  backends: [], defaultBackend: "claude", defaultPermissionMode: "ask-for-approval", executionMode: "native",
};
const PAGES: readonly { id: SettingsPage; label: string; icon: IconName }[] = [
  { id: "general", label: "通用", icon: "settings" },
  { id: "cli", label: "Agent CLI", icon: "terminal" },
  { id: "tools", label: "内置工具", icon: "code" },
  { id: "archive", label: "归档", icon: "archive" },
  { id: "about", label: "关于", icon: "file" },
];
const APPEARANCES: readonly { id: SettingsAppearance; label: string; icon: IconName }[] = [
  { id: "light", label: "浅色", icon: "sun" },
  { id: "dark", label: "深色", icon: "moon" },
  { id: "system", label: "跟随系统", icon: "monitor" },
];
const POPUP = "rounded-lg border border-border bg-background p-1 text-foreground shadow-lg";
const OPTION = `h-9 flex-row items-center rounded-md px-3 text-left text-sm hover:bg-accent disabled:opacity-40 ${FOCUS}`;
export function SettingsDialog(props: SettingsDialogProps) {
  const page = signal<SettingsPage>(props.initialPage ?? "general");
  const catalog = signal<AgentCatalog>(props.catalog ?? EMPTY_CATALOG);
  const catalogLoading = signal(false);
  const catalogError = signal("");
  const catalogReady = signal(false);
  const saving = signal("");
  const backendDraft = signal(catalog().defaultBackend);
  const permissionDraft = signal(catalog().defaultPermissionMode);
  const defaultsError = signal("");
  const backendDirty = signal<readonly string[]>([]);
  const resetKey = signal(0);
  const visitedCli = signal(false);
  const discardPrompt = signal(false);
  const styles = signal<ThemeSelection>({ light: "classic", dark: "classic" });
  const appearance = signal<SettingsAppearance>("system");
  const preferencesReady = signal(false);
  const preferencesLoading = signal(false);
  const preferenceSaving = signal(false);
  const preferenceError = signal("");
  const archiveSearch = signal("");
  const archiveLimit = signal(40);
  const restoring = signal("");
  const archiveError = signal("");
  const archiveSaved = signal("");
  let disposed = false;
  let catalogRequest = 0;
  let preferenceRequest = 0;
  let body: ScrollRef | undefined;

  cleanup(() => { disposed = true; catalogRequest += 1; preferenceRequest += 1; });

  const dirty = () => backendDirty().length > 0;
  const working = () => !!saving() || preferenceSaving() || !!restoring();
  const catalogBusy = () => catalogLoading() || !!saving();
  const preferenceDisabled = () => !preferencesReady() || preferencesLoading() || preferenceSaving();
  const acceptCatalog = (next: AgentCatalog, resetDefaults = false) => {
    // A refresh or a different backend's save must not overwrite either draft.
    const keepBackend = !resetDefaults && backendDraft() !== catalog().defaultBackend;
    const keepPermission = !resetDefaults && permissionDraft() !== catalog().defaultPermissionMode;
    catalog.set(next);
    if (!keepBackend) backendDraft.set(next.defaultBackend);
    if (!keepPermission) permissionDraft.set(next.defaultPermissionMode);
  };
  effect(() => {
    const next = props.catalog;
    if (next) untracked(() => acceptCatalog(next));
  });

  const loadCatalog = async (refresh = false) => {
    if (saving()) return;
    const request = ++catalogRequest;
    catalogLoading.set(true);
    catalogError.set("");
    try {
      const next = await (refresh ? props.actions.refreshAgents() : props.actions.agentCatalog());
      if (disposed || request !== catalogRequest || !props.open) return;
      acceptCatalog(next);
      catalogReady.set(true);
      props.onCatalogChange?.(next);
    } catch (reason) {
      if (!disposed && request === catalogRequest) catalogError.set(message(reason));
    } finally {
      if (!disposed && request === catalogRequest) catalogLoading.set(false);
    }
  };
  const loadPreferences = async () => {
    const request = ++preferenceRequest;
    preferencesLoading.set(true);
    preferenceError.set("");
    try {
      const saved = await props.actions.preferences();
      if (disposed || request !== preferenceRequest || !props.open) return;
      const values = new Map(saved.map(({ key, value }) => [key, value]));
      const storedAppearance = values.get("appearance");
      const mode = storedAppearance === "light" || storedAppearance === "dark" ? storedAppearance : "system";
      styles.set(readTheme(values));
      appearance.set(mode);
      setColorScheme(mode);
      preferencesReady.set(true);
    } catch (reason) {
      if (!disposed && request === preferenceRequest) preferenceError.set(message(reason));
    } finally {
      if (!disposed && request === preferenceRequest) preferencesLoading.set(false);
    }
  };

  effect(() => {
    const open = props.open;
    untracked(() => {
      if (!open) {
        catalogRequest += 1;
        preferenceRequest += 1;
        catalogLoading.set(false);
        preferencesLoading.set(false);
        return;
      }
      page.set(props.initialPage ?? "general");
      backendDraft.set(catalog().defaultBackend);
      permissionDraft.set(catalog().defaultPermissionMode);
      backendDirty.set([]);
      resetKey.update((value) => value + 1);
      visitedCli.set(page() === "cli");
      defaultsError.set("");
      discardPrompt.set(false);
      preferencesReady.set(false);
      archiveSearch.set("");
      archiveLimit.set(40);
      archiveError.set("");
      archiveSaved.set("");
      body?.scrollTo({ y: 0, animated: false });
      void loadCatalog();
      void loadPreferences();
    });
  });

  const selectPage = (next: SettingsPage) => {
    if (page() === next) return;
    page.set(next);
    if (next === "cli") visitedCli.set(true);
    discardPrompt.set(false);
    body?.scrollTo({ y: 0, animated: false });
  };
  const close = () => {
    if (working()) return;
    if (dirty()) discardPrompt.set(true);
    else props.onOpenChange(false);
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
    if (catalogBusy() || !catalogReady()) throw new Error("请等待当前 CLI 操作完成后重试。");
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
    preferenceError.set("");
    try {
      if (!await props.actions.setPreference(key, value)) throw new Error("偏好设置未保存，请重试。");
      if (disposed) return;
      apply();
    } catch (reason) {
      if (!disposed) preferenceError.set(message(reason));
    } finally {
      if (!disposed) preferenceSaving.set(false);
    }
  };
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
  const restore = async (id: string) => {
    if (!props.onRestoreSession || restoring()) return;
    restoring.set(id);
    archiveError.set("");
    archiveSaved.set("");
    try {
      await props.onRestoreSession(id);
      if (!disposed) archiveSaved.set("会话已恢复，可在最近会话中继续查看。");
    } catch (reason) {
      if (!disposed) archiveError.set(message(reason));
    } finally {
      if (!disposed) restoring.set("");
    }
  };

  return <Dialog testID="settings-dialog" open={props.open} animation="fade" accessibilityLabel="设置"
    accessibilityDescription="通用、Agent CLI、内置工具、归档与关于。"
    closeOnEscape={!dirty() && !working()} closeOnBackdropPress={!dirty() && !working()}
    closeOnSwipe={!dirty() && !working()} onCancel={() => { if (dirty() && !working()) discardPrompt.set(true); }}
    onOpenChange={({ open }) => props.onOpenChange(open)} backdropClass="bg-black/30"
    class="m-auto h-[86%] max-h-[640px] w-[92%] max-w-[880px] overflow-hidden rounded-2xl border border-border bg-background text-foreground shadow-xl">
    <View class="min-h-0 flex-1 flex-row">
      <View class="w-[200px] shrink-0 bg-sidebar max-md:w-[156px]">
        <View class="h-[60px] justify-center px-5"><Text role="header" class="text-[17px] font-semibold">设置</Text></View>
        <Scroll class="min-h-0 flex-1" contentClass="px-2 pb-3">
          <Tabs orientation="vertical" accessibilityLabel="设置页面" class="gap-0.5">
            {PAGES.map((item) => <Tab testID={`settings-tab-${item.id}`} accessibilityLabel={item.label} selected={page() === item.id}
              class={`group min-h-8 flex-row items-center gap-2 rounded-lg px-3 py-2 text-muted-foreground hover:bg-accent hover:text-foreground selected:bg-accent selected:text-foreground ${FOCUS}`}
              onPress={() => selectPage(item.id)}><Icon name={item.icon} size={16} /><Text class="text-[13px]">{item.label}</Text></Tab>)}
          </Tabs>
        </Scroll>
        <Text class="px-5 pb-4 text-[11px] text-muted-foreground">Oint</Text>
      </View>
      <View class="min-h-0 min-w-0 flex-1">
        <View class="h-[60px] shrink-0 flex-row items-center gap-3 px-5">
          <Text role="header" class="flex-1 text-[17px] font-semibold">{PAGES.find((item) => item.id === page())?.label}</Text>
          <Button testID="settings-close" accessibilityLabel="关闭设置" disabled={working()} class={`h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40 ${FOCUS}`} onPress={close}><Icon name="close" size={16} /></Button>
        </View>
        <Scroll ref={body} testID="settings-body" class="min-h-0 flex-1" contentClass="px-5 pb-6">
          <View class="flex-col" role="tabpanel" accessibilityLabel="通用" testID="settings-page-general" style={{ display: page() === "general" ? "flex" : "none" }}>
            <SettingRow label="主题">
              <Tabs orientation="horizontal" accessibilityLabel="主题" class="shrink-0 flex-row gap-0.5 rounded-full bg-muted p-1">
                {APPEARANCES.map((item) => <Tab testID={`settings-appearance-${item.id}`} accessibilityLabel={item.label} selected={appearance() === item.id} disabled={preferenceDisabled()}
                  class={`group min-h-8 flex-row items-center gap-1.5 rounded-full px-3 text-muted-foreground selected:bg-background selected:text-foreground disabled:opacity-40 ${FOCUS}`} onPress={() => chooseAppearance(item.id)}>
                  <Icon name={item.icon} size={13} /><Text class="text-xs">{item.label}</Text>
                </Tab>)}
              </Tabs>
            </SettingRow>
            <PreferenceFeedback error={preferenceError()} onRetry={() => { void loadPreferences(); }} />
            <ThemePicker value={styles()} disabled={preferenceDisabled()} onChange={chooseStyle} />
          </View>
          <View class="flex-col" role="tabpanel" accessibilityLabel="Agent CLI" testID="settings-page-cli" style={{ display: page() === "cli" ? "flex" : "none" }}>
            <View testID="settings-defaults-card" class="rounded-xl bg-muted-surface px-4 py-1">
              <SettingRow label="默认 CLI">
                <Select testID="default-backend" accessibilityLabel="默认 CLI" class="w-[224px]" value={backendDraft()} items={backendChoices(catalog())} disabled={catalogBusy() || !catalogReady()}
                  onChange={({ value }) => { if (value) { backendDraft.set(value); void saveDefaults(value, permissionDraft()); } }}
                  trigger={<View class={FIELD + " h-9 w-[224px] flex-row items-center gap-2"}><AgentIcon backend={backendDraft()} size={16} /><Text class="min-w-0 flex-1 text-left text-[13px] leading-5">{backendLabel(backendDraft())}</Text><Icon name="chevronDown" size={13} /></View>}
                  popupClass={POPUP} itemClass={OPTION} renderItem={(item) => <View testID={"default-backend-option-" + item.value} class="h-9 flex-row items-center gap-2"><AgentIcon backend={item.value} size={16} /><Text class="text-[13px] leading-5">{item.title}</Text></View>} />
              </SettingRow>
              <SettingRow label="默认权限">
                <Select testID="default-permission" accessibilityLabel="默认权限模式" class="w-[224px]" value={permissionDraft()} items={PERMISSION_MODES.map((mode) => ({ value: mode.id, title: mode.label }))} disabled={catalogBusy() || !catalogReady()}
                  onChange={({ value }) => { if (value) { permissionDraft.set(value); void saveDefaults(backendDraft(), value); } }}
                  trigger={<View class={FIELD + " h-9 w-[224px] flex-row items-center gap-2"}><Icon name={permissionIcon(permissionDraft())} size={15} /><Text class="min-w-0 flex-1 text-left text-[13px] leading-5">{permissionLabel(permissionDraft())}</Text><Icon name="chevronDown" size={13} /></View>}
                  popupClass={POPUP} itemClass={OPTION} renderItem={(item) => <View class="h-9 flex-row items-center gap-2"><Icon name={permissionIcon(item.value)} size={15} /><Text class="text-[13px] leading-5">{item.title}</Text></View>} />
              </SettingRow>
              {catalogReady() && !catalog().backends.some((backend) => backend.id === backendDraft() && backend.enabled && backend.available) && <Text role="alert" class="pb-3 text-xs leading-5 text-destructive">所选 CLI 不可用，请启用并检测。</Text>}
              {!!defaultsError() && <Text role="alert" class="pb-3 text-xs leading-5 text-destructive">{defaultsError()}</Text>}
            </View>
            <View testID="cli-group-enabled" class="mb-1 mt-5 flex-row items-center gap-2">
              <Text testID="cli-group-enabled-title" class="flex-1 text-xs text-muted-foreground">已启用</Text>
              <Button testID="refresh-agents" class={QUIET_BUTTON} disabled={catalogBusy()} onPress={() => { void loadCatalog(true); }}><Icon name="refresh" size={14} /><Text>{catalogLoading() ? "检测中…" : "重新检测"}</Text></Button>
            </View>
            {!!catalogError() && <Text role="alert" class="py-2 text-xs leading-5 text-destructive">{catalogError()}</Text>}
            {catalogLoading() && !catalogReady() && <Text class="py-4 text-xs text-muted-foreground">检测本机 CLI…</Text>}
            {catalogReady() && catalog().backends.length === 0 && <Text class="py-4 text-xs text-muted-foreground">未找到可用 CLI。</Text>}
            {visitedCli() && <>
              <CliBackendList
                testID="cli-list-enabled"
                backends={enabledCli}
                emptyText={catalogReady() ? "暂无已启用的 CLI。" : ""}
                resetKey={resetKey()}
                disabled={catalogBusy() || !catalogReady()}
                onSave={saveBackend}
                getVersion={props.actions.backendVersion}
                onDirtyChanged={markBackendDirty}
              />
              <View testID="cli-group-disabled" class="mb-1 mt-5">
                <Text testID="cli-group-disabled-title" class="text-xs text-muted-foreground">未启用</Text>
              </View>
              <CliBackendList
                testID="cli-list-disabled"
                backends={disabledCli}
                emptyText={catalogReady() ? "没有已识别但未启用的 CLI。" : ""}
                resetKey={resetKey()}
                disabled={catalogBusy() || !catalogReady()}
                onSave={saveBackend}
                getVersion={props.actions.backendVersion}
                onDirtyChanged={markBackendDirty}
              />
              <View testID="cli-group-supported" class="mb-1 mt-5">
                <Text testID="cli-group-supported-title" class="text-xs text-muted-foreground">已支持</Text>
              </View>
              <CliBackendList
                testID="cli-list-supported"
                backends={supportedCli}
                emptyText={catalogReady() ? "所有已支持的 CLI 均已完成检测。" : ""}
                resetKey={resetKey()}
                disabled={catalogBusy() || !catalogReady()}
                onSave={saveBackend}
                getVersion={props.actions.backendVersion}
                onDirtyChanged={markBackendDirty}
              />
            </>}
          </View>
          <View class="flex-col" role="tabpanel" accessibilityLabel="内置工具" testID="settings-page-tools" style={{ display: page() === "tools" ? "flex" : "none" }}>
            <BuiltinTools actions={props.actions} />
          </View>
          <View class="flex-col" role="tabpanel" accessibilityLabel="归档" testID="settings-page-archive" style={{ display: page() === "archive" ? "flex" : "none" }}>
            {props.sessions === undefined ? <EmptyState icon="archive" title="归档尚未接入" /> : <>
              <Input testID="settings-archive-search" accessibilityLabel="搜索归档会话" class={`${FIELD} mb-3`} placeholder="搜索会话或项目" value={archiveSearch()} onChange={({ value }) => { archiveSearch.set(value); archiveLimit.set(40); }} />
              {!!archiveError() && <Text role="alert" class="mb-3 text-xs text-destructive">{archiveError()}</Text>}
              {!!archiveSaved() && <Text accessibilityLiveRegion="polite" class="mb-3 text-xs text-muted-foreground">{archiveSaved()}</Text>}
              <Each of={archived().slice(0, archiveLimit())} key={(session) => session.id}>
                {(session) => <View testID={`settings-archived-${session().id}`} class="mb-2 flex-row items-center gap-3 rounded-xl bg-muted-surface p-3">
                  <AgentIcon backend={session().backend} size={18} />
                  <View class="min-w-0 flex-1 gap-1"><Text class="text-[13px] font-medium line-clamp-1">{session().title}</Text><Text class="text-[11px] text-muted-foreground line-clamp-1">{props.projects?.find((project) => project.id === session().projectId)?.name ?? "未提供项目信息"} · {archiveDate(session().updatedAt)}</Text></View>
                  <View class="flex-row flex-wrap justify-end gap-1">
                    {props.onOpenSession && <Button testID={`settings-open-archive-${session().id}`} class={QUIET_BUTTON} disabled={!!restoring()} onPress={() => props.onOpenSession?.(session().id)}>查看</Button>}
                    {props.onDeleteSession && <Button testID={"settings-delete-" + session().id} class={QUIET_BUTTON + " text-destructive"} disabled={!!restoring() || isActive(session().status)} onPress={() => props.onDeleteSession?.(session())}>删除</Button>}
                    {props.onRestoreSession && <Button testID={`settings-restore-${session().id}`} class={OUTLINE_BUTTON} disabled={!!restoring() || isActive(session().status)} onPress={() => { void restore(session().id); }}>{restoring() === session().id ? "恢复中…" : "恢复"}</Button>}
                  </View>
                </View>}
              </Each>
              {archived().length === 0 && <EmptyState icon="archive" title={archiveSearch().trim() ? "没有匹配的归档会话" : "没有已归档会话"} description={archiveSearch().trim() ? "试试其他会话名称或项目名称。" : "在工作台中归档的会话会显示在这里。"} />}
              {archived().length > archiveLimit() && <Button class={`${QUIET_BUTTON} mt-3 self-start`} onPress={() => archiveLimit.update((value) => value + 40)}>显示更多会话</Button>}
            </>}
          </View>
          <View class="flex-col" role="tabpanel" accessibilityLabel="关于" testID="settings-page-about" style={{ display: page() === "about" ? "flex" : "none" }}>
            <AboutSection version={props.version} updater={props.updater} />
          </View>
        </Scroll>
        {(discardPrompt() || working() || dirty()) && <View class="min-h-11 shrink-0 justify-center px-5 py-2">
          {discardPrompt() ? <View class="flex-row flex-wrap items-center justify-end gap-2">
            <Text class="min-w-0 flex-1 text-xs">放弃未保存的修改？</Text>
            <Button testID="settings-keep-editing" class={QUIET_BUTTON} onPress={() => discardPrompt.set(false)}>继续编辑</Button>
            <Button testID="settings-discard" class={OUTLINE_BUTTON} onPress={() => props.onOpenChange(false)}>放弃并关闭</Button>
          </View> : <Text accessibilityLiveRegion="polite" class="text-[11px] text-muted-foreground">{working() ? "正在保存…" : "有未保存的修改"}</Text>}
        </View>}
      </View>
    </View>
  </Dialog>;
}

function PreferenceFeedback(props: { error: string; onRetry: () => void }) {
  return <View accessibilityLiveRegion="polite">
    {!!props.error && <View class="flex-row items-center gap-2"><Text role="alert" class="min-w-0 flex-1 text-xs leading-5 text-destructive">{props.error}</Text><Button class={QUIET_BUTTON} onPress={props.onRetry}>重新读取</Button></View>}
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
