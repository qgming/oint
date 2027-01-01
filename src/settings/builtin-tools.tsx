import { batch, cleanup, linkedSignal, locale, resource, Scroll, signal, Text, View, type JSX } from "nsh";
import { Button, Input, Select, Switch, Tab, Tabs, TextView } from "nsh/base";
import { Window } from "nsh/desktop";
import { Icon, type IconName } from "../design/icons";
import { FIELD, INPUT_FIELD, MENU, MENU_ITEM, OUTLINE_BUTTON, PRIMARY_BUTTON } from "../design/controls";
import { WindowPage } from "../design/modal-dialog";
import { CopyButton } from "../conversation/timeline/code-block";
import { t, type TranslationKey } from "../i18n";
import { watch, type Preferences } from "../workbench";
import { message, TOGGLE, TOGGLE_THUMB, TOGGLE_TRACK } from "./fields";
import type { SettingsDialogActions } from "./settings-dialog";

type ToolGroupId = "collaboration" | "resources" | "progress" | "runtime";

const TOOLS = [
  {
    id: "oint_swarm", group: "collaboration", label: "settings.tools.swarm.label", icon: "inspectorTeam",
  },
  {
    id: "oint_delegate", group: "collaboration", label: "settings.tools.delegate.label", icon: "inspectorAgents",
  },
  {
    id: "oint_board_post", group: "collaboration", label: "settings.tools.boardPost.label", icon: "messageSquare",
  },
  {
    id: "oint_board_read", group: "collaboration", label: "settings.tools.boardRead.label", icon: "fileText",
  },
  {
    id: "oint_skills", group: "resources", label: "settings.tools.skills.label", icon: "bookOpen",
  },
  {
    id: "oint_code_index", group: "resources", label: "settings.tools.codeIndex.label", icon: "inspectorIndex",
  },
  {
    id: "oint_search", group: "resources", label: "settings.tools.search.label", icon: "webSearch",
  },
  {
    id: "oint_fetch", group: "resources", label: "settings.tools.fetch.label", icon: "webFetch",
  },
  {
    id: "oint_kanban", group: "progress", label: "settings.tools.kanban.label", icon: "kanban",
  },
  {
    id: "oint_todo", group: "progress", label: "settings.tools.todo.label", icon: "plan",
  },
  {
    id: "oint_clock", group: "runtime", label: "settings.tools.clock.label", icon: "clock",
  },
  {
    id: "oint_sleep", group: "runtime", label: "settings.tools.sleep.label", icon: "clock3",
  },
] as const satisfies readonly { id: string; group: ToolGroupId; label: TranslationKey; icon: IconName }[];

const TOOL_GROUPS: readonly { id: ToolGroupId; label: TranslationKey }[] = [
  { id: "collaboration", label: "settings.tools.group.collaboration" },
  { id: "resources", label: "settings.tools.group.resources" },
  { id: "progress", label: "settings.tools.group.progress" },
  { id: "runtime", label: "settings.tools.group.runtime" },
];

export type BuiltinToolId = typeof TOOLS[number]["id"];
type ToolId = BuiltinToolId;
type ToolSettingId = ToolId | "oint_checkpoint";
type States = Record<ToolSettingId, boolean>;
type SearchSource = "bing" | "baidu" | "sogou" | "360";
type PaidSourceId = "anysearch" | "tavily";
type SearchSourceId = SearchSource | PaidSourceId;
type SearchSettings = { sources: SearchSourceId[]; timeoutSeconds: "5" | "10" | "15" | "20"; language: "en" | "zh" };
type FetchSettings = { timeoutSeconds: "5" | "10" | "15" | "20"; maxChars: "4000" | "8000" | "12000" | "20000" };
type CodeIndexSettings = { maxChars: "4000" | "6000" | "10000" | "16000" | "24000" | "30000" };
const SEARCH_SOURCES: { id: SearchSource; label: TranslationKey; description: TranslationKey }[] = [
  { id: "bing", label: "settings.tools.source.bing", description: "settings.tools.source.bingDescription" },
  { id: "baidu", label: "settings.tools.source.baidu", description: "settings.tools.source.baiduDescription" },
  { id: "sogou", label: "settings.tools.source.sogou", description: "settings.tools.source.sogouDescription" },
  { id: "360", label: "settings.tools.source.360", description: "settings.tools.source.360Description" },
];
const PAID_SEARCH_SOURCES: { id: PaidSourceId; label: string; description: TranslationKey }[] = [
  { id: "anysearch", label: "AnySearch", description: "settings.tools.source.anysearchDescription" },
  { id: "tavily", label: "Tavily", description: "settings.tools.source.tavilyDescription" },
];
type CredentialState = Record<PaidSourceId, boolean>;
const DEFAULT_SEARCH_SETTINGS: SearchSettings = { sources: ["bing", "baidu", "sogou", "360"], timeoutSeconds: "10", language: "en" };
const DEFAULT_CREDENTIALS: CredentialState = { anysearch: false, tavily: false };
const DEFAULT_FETCH_SETTINGS: FetchSettings = { timeoutSeconds: "10", maxChars: "8000" };
const DEFAULT_CODE_INDEX_SETTINGS: CodeIndexSettings = { maxChars: "6000" };
const defaults: States = {
  oint_swarm: true,
  oint_board_post: true,
  oint_board_read: true,
  oint_search: true,
  oint_fetch: true,
  oint_clock: true,
  oint_sleep: true,
  oint_skills: true,
  oint_checkpoint: true,
  oint_delegate: true,
  oint_todo: true,
  oint_kanban: true,
  oint_code_index: true,
};
const OFF_STATES = Object.fromEntries(Object.keys(defaults).map((key) => [key, false])) as States;
const preferenceKey = (tool: ToolSettingId) => `builtinTool.${tool}`;
const searchPreferenceKey = (setting: keyof SearchSettings) => `builtinTool.oint_search.${setting === "timeoutSeconds" ? "timeoutSeconds" : setting}`;
const fetchPreferenceKey = (setting: keyof FetchSettings) => `builtinTool.oint_fetch.${setting}`;
const codeIndexPreferenceKey = (setting: keyof CodeIndexSettings) => `builtinTool.oint_code_index.${setting}`;

type BuiltinToolActions = Pick<SettingsDialogActions, "preferences" | "setPreference" | "searchCredentialConfigured" | "setSearchCredential" | "removeSearchCredential" | "builtinToolDefinition">;

export interface BuiltinToolsProps {
  actions: BuiltinToolActions;
  onOpenToolDetails?: (toolId: BuiltinToolId) => void;
  detailToolId?: ToolId;
  onBack?: () => void;
  onClose?: () => void;
}

export function BuiltinTools(props: BuiltinToolsProps) {
  const saving = signal<ToolSettingId | "">("");
  const prefTick = signal(0);
  const actionError = signal("");
  const editing = signal<ToolId | "">("");
  const credentialDrafts = signal<Record<PaidSourceId, string>>({ anysearch: "", tavily: "" });
  let disposed = false;

  // Saving gates the source so in-flight writes keep their optimistic values; queued
  // ticks and external preference changes coalesce into one fresh read once saving ends.
  const prefs = resource(() => (saving() ? null : prefTick()), async (tick) => {
    const credentialFailures: string[] = [];
    const [saved, configured] = await Promise.all([
      props.actions.preferences(tick > 0),
      Promise.all(PAID_SEARCH_SOURCES.map(async ({ id }) => {
        try {
          return [id, await props.actions.searchCredentialConfigured(id)] as const;
        } catch {
          credentialFailures.push(id);
          return [id, false] as const;
        }
      })),
    ]);
    return {
      saved,
      credentials: Object.fromEntries(configured) as CredentialState,
      warning: credentialFailures.length ? t("settings.tools.credentialWarning", { names: credentialFailures.join(t("settings.tools.listSeparator")) }) : "",
    };
  });
  const states = linkedSignal<States>(() => {
    const snapshot = prefs();
    if (snapshot) return readStates(snapshot.saved);
    return prefs.error() !== undefined ? OFF_STATES : { ...defaults };
  });
  const searchSettings = linkedSignal<SearchSettings>(() => { const snapshot = prefs(); return snapshot ? readSearchSettings(snapshot.saved) : { ...DEFAULT_SEARCH_SETTINGS }; });
  const fetchSettings = linkedSignal<FetchSettings>(() => { const snapshot = prefs(); return snapshot ? readFetchSettings(snapshot.saved) : { ...DEFAULT_FETCH_SETTINGS }; });
  const codeIndexSettings = linkedSignal<CodeIndexSettings>(() => { const snapshot = prefs(); return snapshot ? readCodeIndexSettings(snapshot.saved) : { ...DEFAULT_CODE_INDEX_SETTINGS }; });
  const credentials = linkedSignal<CredentialState>(() => { const snapshot = prefs(); return snapshot ? snapshot.credentials : { ...DEFAULT_CREDENTIALS }; });
  const ready = () => prefs() !== undefined;
  const loading = () => prefs.loading() && prefs() === undefined;
  const error = () => actionError() || (prefs.error() === undefined ? "" : message(prefs.error()));
  const credentialWarning = () => prefs()?.warning ?? "";

  const stop = watch(() => { prefTick.update((n) => n + 1); }, "preferences", false);
  cleanup(() => { disposed = true; stop(); });

  const beginSaving = (tool: ToolSettingId) => {
    batch(() => { saving.set(tool); prefTick.update((n) => n + 1); });
  };

  const savePreference = async (tool: ToolSettingId, prefKey: string, encoded: string, failed: TranslationKey, apply: () => void, rollback: () => void) => {
    if (!ready() || loading() || saving()) return;
    apply();
    beginSaving(tool);
    actionError.set("");
    try {
      if (!await props.actions.setPreference(prefKey, encoded)) throw new Error(t(failed));
    } catch (reason) {
      if (!disposed) {
        rollback();
        actionError.set(message(reason));
      }
    } finally {
      if (!disposed) saving.set("");
    }
  };

  const toggle = (tool: ToolSettingId, enabled: boolean) => {
    const previous = states()[tool];
    return savePreference(tool, preferenceKey(tool), String(enabled), "settings.tools.saveFailed",
      () => states.update((current) => ({ ...current, [tool]: enabled })),
      () => states.update((current) => ({ ...current, [tool]: previous })));
  };

  const updateSearchSetting = <K extends keyof SearchSettings,>(setting: K, value: SearchSettings[K]) => {
    const previous = searchSettings()[setting];
    const next = { ...searchSettings(), [setting]: value };
    const encoded = setting === "sources"
      ? [...SEARCH_SOURCES.map(({ id }) => id), ...PAID_SEARCH_SOURCES.map(({ id }) => id)].filter((source) => (value as SearchSourceId[]).includes(source)).join(",")
      : String(value);
    return savePreference("oint_search", searchPreferenceKey(setting), encoded, "settings.tools.searchSaveFailed",
      () => searchSettings.set(next),
      () => searchSettings.update((current) => ({ ...current, [setting]: previous })));
  };

  const updateFetchSetting = <K extends keyof FetchSettings,>(setting: K, value: FetchSettings[K]) => {
    const previous = fetchSettings()[setting];
    return savePreference("oint_fetch", fetchPreferenceKey(setting), String(value), "settings.tools.fetchSaveFailed",
      () => fetchSettings.update((current) => ({ ...current, [setting]: value })),
      () => fetchSettings.update((current) => ({ ...current, [setting]: previous })));
  };

  const updateCodeIndexSetting = <K extends keyof CodeIndexSettings,>(setting: K, value: CodeIndexSettings[K]) => {
    const previous = codeIndexSettings()[setting];
    return savePreference("oint_code_index", codeIndexPreferenceKey(setting), String(value), "settings.tools.codeIndexSaveFailed",
      () => codeIndexSettings.update((current) => ({ ...current, [setting]: value })),
      () => codeIndexSettings.update((current) => ({ ...current, [setting]: previous })));
  };

  const saveCredential = async (provider: PaidSourceId) => {
    const value = credentialDrafts()[provider];
    if (!ready() || saving() || !value) return;
    beginSaving("oint_search");
    actionError.set("");
    try {
      if (!await props.actions.setSearchCredential(provider, value)) throw new Error(t("settings.tools.credentialSaveFailed"));
      credentials.update((current) => ({ ...current, [provider]: true }));
      credentialDrafts.update((current) => ({ ...current, [provider]: "" }));
    } catch (reason) {
      if (!disposed) actionError.set(message(reason));
    } finally {
      if (!disposed) saving.set("");
    }
  };

  const removeCredential = async (provider: PaidSourceId) => {
    if (!ready() || saving()) return;
    beginSaving("oint_search");
    actionError.set("");
    try {
      const remaining = searchSettings().sources.filter((source) => source !== provider);
      const nextSources = remaining.length ? remaining : [...DEFAULT_SEARCH_SETTINGS.sources];
      if (searchSettings().sources.includes(provider)) {
        if (!await props.actions.setPreference(searchPreferenceKey("sources"), nextSources.join(","))) throw new Error(t("settings.tools.sourcesSaveFailed"));
        searchSettings.update((current) => ({ ...current, sources: nextSources }));
      }
      if (!await props.actions.removeSearchCredential(provider)) throw new Error(t("settings.tools.credentialRemoveFailed"));
      credentials.update((current) => ({ ...current, [provider]: false }));
      credentialDrafts.update((current) => ({ ...current, [provider]: "" }));
    } catch (reason) {
      if (!disposed) actionError.set(message(reason));
    } finally {
      if (!disposed) saving.set("");
    }
  };

  if (props.detailToolId) return <ToolDefinitionPage toolId={props.detailToolId} actions={props.actions}>
    <View class="gap-4">
      {(props.detailToolId === "oint_search" || props.detailToolId === "oint_fetch" || props.detailToolId === "oint_code_index") && <View testID="builtin-tool-parameters" class="gap-3">
      {props.detailToolId === "oint_search" && <View testID="builtin-tool-search-options" class="gap-3 rounded-lg border border-border p-3">
        {!!credentialWarning() && <Text role="alert" class="text-xs leading-5 text-destructive">{credentialWarning()}</Text>}
        <View class="gap-1">
          <Text class="text-[13px] font-medium">{t("settings.tools.searchSources")}</Text>
          <Text class="text-xs leading-5 text-muted-foreground">{t("settings.tools.searchSourcesHint")}</Text>
        </View>
        {SEARCH_SOURCES.map((source) => <View class="flex-row items-center gap-3">
          <View class="min-w-0 flex-1 gap-1"><Text class="text-[13px] font-medium">{t(source.label)}</Text><Text class="text-xs text-muted-foreground">{t(source.description)}</Text></View>
          <Switch testID={`toggle-search-source-${source.id}`} accessibilityLabel={t("settings.tools.useSource", { name: t(source.label) })} checked={searchSettings().sources.includes(source.id)} disabled={!ready() || loading() || !!saving() || (searchSettings().sources.length === 1 && searchSettings().sources.includes(source.id))} class={TOGGLE} trackClass={TOGGLE_TRACK} thumbClass={TOGGLE_THUMB} onChange={({ checked }) => {
            const sources = checked ? [...searchSettings().sources, source.id] : searchSettings().sources.filter((id) => id !== source.id);
            if (sources.length) void updateSearchSetting("sources", sources);
          }} />
        </View>)}
        <Text class="pt-1 text-[13px] font-medium">{t("settings.tools.paidSources")}</Text>
        {PAID_SEARCH_SOURCES.map((source) => <View class="gap-2 rounded-md border border-border p-2.5">
          <View class="flex-row items-center gap-3">
            <View class="min-w-0 flex-1 gap-1"><Text class="text-[13px] font-medium">{source.label}</Text><Text class="text-xs leading-4 text-muted-foreground">{t(source.description)}</Text></View>
            <Switch testID={`toggle-search-source-${source.id}`} accessibilityLabel={t("settings.tools.useSource", { name: source.label })} checked={searchSettings().sources.includes(source.id)} disabled={!credentials()[source.id] || !ready() || loading() || !!saving() || (searchSettings().sources.length === 1 && searchSettings().sources.includes(source.id))} class={TOGGLE} trackClass={TOGGLE_TRACK} thumbClass={TOGGLE_THUMB} onChange={({ checked }) => {
              const sources = checked ? [...searchSettings().sources, source.id] : searchSettings().sources.filter((id) => id !== source.id);
              if (sources.length) void updateSearchSetting("sources", sources);
            }} />
          </View>
          <View class="flex-row items-center gap-2">
            <Input testID={`search-key-${source.id}`} accessibilityLabel={t("settings.tools.apiKeyLabel", { name: source.label })} autoCorrect={false} class={`${INPUT_FIELD} min-w-0 flex-1`} placeholder={credentials()[source.id] ? t("settings.tools.apiKeySavedPlaceholder") : t("settings.tools.apiKeyPlaceholder")} value={credentialDrafts()[source.id]} masked onChange={({ value }) => credentialDrafts.update((current) => ({ ...current, [source.id]: value }))} disabled={!ready() || loading() || !!saving()} />
            <Button testID={`save-search-key-${source.id}`} class={PRIMARY_BUTTON} disabled={!credentialDrafts()[source.id].trim() || !ready() || !!saving()} onPress={() => { void saveCredential(source.id); }}>{t("settings.tools.save")}</Button>
            {credentials()[source.id] && <Button testID={`remove-search-key-${source.id}`} class={OUTLINE_BUTTON} disabled={!ready() || !!saving()} onPress={() => { void removeCredential(source.id); }}>{t("settings.tools.delete")}</Button>}
          </View>
          <Text class="text-xs text-muted-foreground">{credentials()[source.id] ? t("settings.tools.keyStored") : t("settings.tools.keyMissing")}</Text>
        </View>)}
        <View class="flex-row flex-wrap gap-3">
          <View class="min-w-40 flex-1 gap-1">
            <Text class="text-[13px] font-medium">{t("settings.tools.searchLanguage")}</Text>
            <Select accessibilityLabel={t("settings.tools.searchLanguageLabel")} value={searchSettings().language} items={[{ value: "en", title: t("settings.tools.english") }, { value: "zh", title: t("settings.tools.chinese") }]} disabled={!ready() || loading() || !!saving()}
              onChange={({ value }) => { if (value === "en" || value === "zh") void updateSearchSetting("language", value); }}
              trigger={<View testID="search-language" class={FIELD + " flex-row items-center gap-2"}><Text class="flex-1 text-[13px]">{searchSettings().language === "zh" ? t("settings.tools.chinese") : t("settings.tools.english")}</Text><Icon name="chevronDown" size={13} /></View>} popupClass={MENU} itemClass={MENU_ITEM} />
          </View>
          <View class="min-w-40 flex-1 gap-1">
            <Text class="text-[13px] font-medium">{t("settings.tools.searchTimeout")}</Text>
            <Select testID="search-timeout" accessibilityLabel={t("settings.tools.searchTimeoutLabel")} value={searchSettings().timeoutSeconds} items={["5", "10", "15", "20"].map((value) => ({ value, title: t("settings.tools.seconds", { value }) }))} disabled={!ready() || loading() || !!saving()}
              onChange={({ value }) => { if (value === "5" || value === "10" || value === "15" || value === "20") void updateSearchSetting("timeoutSeconds", value); }}
              trigger={<View testID="search-timeout" class={FIELD + " flex-row items-center gap-2"}><Text class="flex-1 text-[13px]">{t("settings.tools.seconds", { value: searchSettings().timeoutSeconds })}</Text><Icon name="chevronDown" size={13} /></View>} popupClass={MENU} itemClass={MENU_ITEM} />
          </View>
        </View>
      </View>}
      {props.detailToolId === "oint_fetch" && <View testID="builtin-tool-fetch-options" class="gap-3 rounded-lg border border-border p-3">
          <Text class="text-xs leading-5 text-muted-foreground">{t("settings.tools.fetchHint")}</Text>
        <View class="flex-row flex-wrap gap-3">
          <View class="min-w-40 flex-1 gap-1">
            <Text class="text-[13px] font-medium">{t("settings.tools.fetchTimeout")}</Text>
            <Select testID="fetch-timeout" accessibilityLabel={t("settings.tools.fetchTimeoutLabel")} value={fetchSettings().timeoutSeconds} items={["5", "10", "15", "20"].map((value) => ({ value, title: t("settings.tools.seconds", { value }) }))} disabled={!ready() || loading() || !!saving()}
              onChange={({ value }) => { if (value === "5" || value === "10" || value === "15" || value === "20") void updateFetchSetting("timeoutSeconds", value); }}
              trigger={<View testID="fetch-timeout" class={FIELD + " flex-row items-center gap-2"}><Text class="flex-1 text-[13px]">{t("settings.tools.seconds", { value: fetchSettings().timeoutSeconds })}</Text><Icon name="chevronDown" size={13} /></View>} popupClass={MENU} itemClass={MENU_ITEM} />
          </View>
          <View class="min-w-40 flex-1 gap-1">
            <Text class="text-[13px] font-medium">{t("settings.tools.maxChars")}</Text>
            <Select testID="fetch-max-chars" accessibilityLabel={t("settings.tools.maxCharsLabel")} value={fetchSettings().maxChars} items={["4000", "8000", "12000", "20000"].map((value) => ({ value, title: t("settings.tools.characters", { value: Number(value).toLocaleString(locale()) }) }))} disabled={!ready() || loading() || !!saving()}
              onChange={({ value }) => { if (value === "4000" || value === "8000" || value === "12000" || value === "20000") void updateFetchSetting("maxChars", value); }}
              trigger={<View testID="fetch-max-chars" class={FIELD + " flex-row items-center gap-2"}><Text class="flex-1 text-[13px]">{t("settings.tools.characters", { value: Number(fetchSettings().maxChars).toLocaleString(locale()) })}</Text><Icon name="chevronDown" size={13} /></View>} popupClass={MENU} itemClass={MENU_ITEM} />
          </View>
        </View>
      </View>}
      {props.detailToolId === "oint_code_index" && <View testID="builtin-tool-code-index-options" class="gap-3 rounded-lg border border-border p-3">
        <Text class="text-xs leading-5 text-muted-foreground">{t("settings.tools.codeIndexHint")}</Text>
        <View class="min-w-40 gap-1">
          <Text class="text-[13px] font-medium">{t("settings.tools.codeIndexMaxChars")}</Text>
          <Select testID="code-index-max-chars" accessibilityLabel={t("settings.tools.codeIndexMaxCharsLabel")} value={codeIndexSettings().maxChars} items={["4000", "6000", "10000", "16000", "24000", "30000"].map((value) => ({ value, title: t("settings.tools.characters", { value: Number(value).toLocaleString(locale()) }) }))} disabled={!ready() || loading() || !!saving()}
            onChange={({ value }) => { if (value === "4000" || value === "6000" || value === "10000" || value === "16000" || value === "24000" || value === "30000") void updateCodeIndexSetting("maxChars", value); }}
            trigger={<View testID="code-index-max-chars" class={FIELD + " flex-row items-center gap-2"}><Text class="flex-1 text-[13px]">{t("settings.tools.characters", { value: Number(codeIndexSettings().maxChars).toLocaleString(locale()) })}</Text><Icon name="chevronDown" size={13} /></View>} popupClass={MENU} itemClass={MENU_ITEM} />
        </View>
      </View>}
      </View>}
      {props.detailToolId === "oint_todo" && <View testID="builtin-tool-checkpoint-options" class="flex-row items-center gap-4 rounded-lg border border-border p-4">
        <Text class="min-w-0 flex-1 text-sm font-medium">{t("settings.tools.checkpoint.label")}</Text>
        <Switch testID="toggle-builtin-tool-oint_checkpoint" accessibilityLabel={t("settings.tools.checkpoint.label")}
          checked={states().oint_checkpoint} disabled={!ready() || loading() || !!saving()}
          class={TOGGLE} trackClass={TOGGLE_TRACK} thumbClass={TOGGLE_THUMB}
          onChange={({ checked }) => { void toggle("oint_checkpoint", checked); }} />
      </View>}
      {!!error() && <Text role="alert" class="text-sm leading-6 text-destructive">{error()}</Text>}
    </View>
  </ToolDefinitionPage>;

  return <View class="gap-5">
    {TOOL_GROUPS.map((group) => <View testID={"builtin-tool-group-" + group.id} class="gap-2">
      <Text testID={"settings-tools-group-" + group.id} class="text-xs text-muted-foreground">{t(group.label)}</Text>
      <View class="gap-2.5">
        {TOOLS.filter((tool) => tool.group === group.id).map((tool) => <View
          testID={"builtin-tool-" + tool.id} role="button" focusable
          accessibilityLabel={t(tool.label)}
          class="flex-row items-center gap-3 rounded-xl border border-border bg-panel-surface px-4 py-3 hover:bg-hover focus-visible:ring-1 focus-visible:ring-ring/60"
          onPress={() => {
            if (props.onOpenToolDetails) props.onOpenToolDetails(tool.id);
            else { editing.set(tool.id); Window.get("builtin-tool-details-local")?.show(); Window.get("builtin-tool-details-local")?.focus(); }
          }}>
          <Icon name={tool.icon} size={22} class="text-muted-foreground" />
          <View class="min-w-0 flex-1 gap-1">
            <Text class="text-sm font-medium">{t(tool.label)}</Text>
            <Text testID={"builtin-tool-name-" + tool.id} class="text-xs text-muted-foreground">{tool.id}</Text>
          </View>
          <View onTouchStart={(event) => event.stopPropagation()}>
            <Switch testID={"toggle-builtin-tool-" + tool.id}
              accessibilityLabel={t("settings.tools.toggleLabel", { name: t(tool.label) })}
              accessibilityHint={t("settings.tools.toggleHint")} checked={states()[tool.id]}
              disabled={!ready() || loading() || !!saving()} class={TOGGLE} trackClass={TOGGLE_TRACK} thumbClass={TOGGLE_THUMB}
              onChange={({ checked }) => { void toggle(tool.id, checked); }} />
          </View>
        </View>)}
      </View>
    </View>)}
    {!!error() && <View class="flex-row items-center gap-2"><Text role="alert" class="min-w-0 flex-1 text-sm text-destructive">{error()}</Text><Button class={OUTLINE_BUTTON} disabled={loading() || !!saving()} onPress={() => { actionError.set(""); prefs.refetch(); }}>{t("settings.tools.retry")}</Button></View>}
    {!props.onOpenToolDetails && <Window id="builtin-tool-details-local" title={editing()}
      kind="normal" open={!!editing()} defaultSize={{ width: 960, height: 720 }} minSize={{ width: 680, height: 500 }}
      defaultPosition="parentCenter" restoreBounds titleBar={{ style: "hidden", height: 44, controls: "app" }}
      onClosePress={() => editing.set("")} onOpenChange={({ open }) => { if (!open) editing.set(""); }}>
      {!!editing() && <BuiltinToolDetailsPage toolId={editing() as ToolId} actions={props.actions} />}
    </Window>}
  </View>;
}

export function BuiltinToolDetailsPage(props: {
  toolId: BuiltinToolId;
  actions: BuiltinToolActions;
  onBack?: () => void;
  onClose?: () => void;
}) {
  return <BuiltinTools actions={props.actions} detailToolId={props.toolId} />;
}

function ToolDefinitionPage(props: {
  toolId: BuiltinToolId;
  actions: Pick<BuiltinToolActions, "builtinToolDefinition">;
  children?: JSX.Element;
}) {
  const definition = resource(() => props.toolId, async (toolId) => {
    const value = await props.actions.builtinToolDefinition(toolId);
    if (!value || typeof value !== "object" || value.name !== toolId) throw new Error(t("settings.tools.definitionFailed"));
    return value;
  });
  const tab = linkedSignal<"definition" | "configuration">(() => {
    props.toolId;
    return "definition";
  });
  const current = () => {
    const value = definition();
    return value && value.name === props.toolId ? value : undefined;
  };
  const error = () => (definition.loading() || definition.error() === undefined ? "" : message(definition.error()));

  const label = () => {
    const tool = TOOLS.find(({ id }) => id === props.toolId);
    return tool ? t(tool.label) : props.toolId;
  };
  const hasConfiguration = () => props.toolId === "oint_search" || props.toolId === "oint_fetch" || props.toolId === "oint_code_index" || props.toolId === "oint_todo";
  const raw = () => current() ? JSON.stringify(current(), null, 2) : "";
  const document = () => ({ blocks: [{ type: "codeBlock" as const, language: "json", code: raw(), wrap: true }] });

  return <WindowPage testID="builtin-tool-details-page" title={label()} windowControls>
    <View class="h-10 shrink-0 flex-row items-center gap-3 border-b border-border px-4">
      <Tabs class="min-w-0 flex-1 flex-row gap-1" accessibilityLabel={label()}>
        <Tab testID="builtin-tool-tab-definition" selected={tab() === "definition"} onPress={() => tab.set("definition")}
          class="h-8 items-center justify-center rounded-md px-3 text-[13px] text-muted-foreground hover:bg-hover selected:bg-card selected:text-foreground"><Text class="text-[13px]">{t("settings.tools.definition")}</Text></Tab>
        {hasConfiguration() && <Tab testID="builtin-tool-tab-configuration" selected={tab() === "configuration"} onPress={() => tab.set("configuration")}
          class="h-8 items-center justify-center rounded-md px-3 text-[13px] text-muted-foreground hover:bg-hover selected:bg-card selected:text-foreground"><Text class="text-[13px]">{t("settings.tools.configuration")}</Text></Tab>}
      </Tabs>
      {tab() === "definition" && <CopyButton testID="builtin-tool-copy-definition" value={raw()} size="sm" />}
    </View>
    <If when={tab() === "definition"} else={<Scroll testID="builtin-tool-configuration" class="min-h-0 flex-1" contentClass="p-4">{props.children}</Scroll>}>
      <Scroll testID="builtin-tool-definition" class="min-h-0 flex-1" contentClass="p-4">
        <If when={!current()} else={<TextView testID="builtin-tool-definition-content"
          document={document()} selectable codeBlockLanguageLabel={false}
          classes={{ root: "gap-0", codeBlock: "border-0 bg-transparent p-0", codeBlockCode: "font-mono text-[13px] leading-6 text-foreground" }} />}>
          <If when={!!error()} else={<Text class="text-sm text-muted-foreground">{t("settings.tools.loadingDefinition")}</Text>}>
            <View class="items-start gap-3"><Text role="alert" class="text-sm leading-6 text-destructive">{error()}</Text><Button testID="builtin-tool-definition-retry" class={OUTLINE_BUTTON} onPress={() => { definition.refetch(); }}>{t("settings.tools.retry")}</Button></View>
          </If>
        </If>
      </Scroll>
    </If>
  </WindowPage>;
}

function readStates(preferences: Preferences): States {
  const values = new Map(preferences.map(({ key, value }) => [key, value]));
  return {
    oint_swarm: values.get(preferenceKey("oint_swarm")) !== "false",
    oint_board_post: values.get(preferenceKey("oint_board_post")) !== "false",
    oint_board_read: values.get(preferenceKey("oint_board_read")) !== "false",
    oint_search: values.get(preferenceKey("oint_search")) !== "false",
    oint_fetch: values.get(preferenceKey("oint_fetch")) !== "false",
    oint_clock: values.get(preferenceKey("oint_clock")) !== "false",
    oint_sleep: values.get(preferenceKey("oint_sleep")) !== "false",
    oint_skills: values.get(preferenceKey("oint_skills")) !== "false",
    oint_checkpoint: values.get(preferenceKey("oint_checkpoint")) !== "false",
    oint_delegate: values.get(preferenceKey("oint_delegate")) !== "false",
    oint_todo: values.get(preferenceKey("oint_todo")) !== "false",
    oint_kanban: values.get(preferenceKey("oint_kanban")) !== "false",
    oint_code_index: values.get(preferenceKey("oint_code_index")) !== "false",
  };
}

function readCodeIndexSettings(preferences: Preferences): CodeIndexSettings {
  const values = new Map(preferences.map(({ key, value }) => [key, value]));
  const maxChars = values.get(codeIndexPreferenceKey("maxChars"));
  return {
    maxChars: maxChars === "4000" || maxChars === "6000" || maxChars === "10000" || maxChars === "16000" || maxChars === "24000" || maxChars === "30000"
      ? maxChars
      : DEFAULT_CODE_INDEX_SETTINGS.maxChars,
  };
}

function readFetchSettings(preferences: Preferences): FetchSettings {
  const values = new Map(preferences.map(({ key, value }) => [key, value]));
  const timeout = values.get(fetchPreferenceKey("timeoutSeconds"));
  const maxChars = values.get(fetchPreferenceKey("maxChars"));
  return {
    timeoutSeconds: timeout === "5" || timeout === "10" || timeout === "15" || timeout === "20" ? timeout : DEFAULT_FETCH_SETTINGS.timeoutSeconds,
    maxChars: maxChars === "4000" || maxChars === "8000" || maxChars === "12000" || maxChars === "20000" ? maxChars : DEFAULT_FETCH_SETTINGS.maxChars,
  };
}

function readSearchSettings(preferences: Preferences): SearchSettings {
  const values = new Map(preferences.map(({ key, value }) => [key, value]));
  const allowed = new Set<SearchSourceId>([...SEARCH_SOURCES.map(({ id }) => id), ...PAID_SEARCH_SOURCES.map(({ id }) => id)]);
  const configured = values.get("builtinTool.oint_search.sources")?.split(",").filter((source): source is SearchSourceId => allowed.has(source as SearchSourceId)) ?? [];
  const timeout = values.get("builtinTool.oint_search.timeoutSeconds");
  const language = values.get("builtinTool.oint_search.language");
  return {
    sources: configured.length > 0
      ? [...SEARCH_SOURCES.map(({ id }) => id), ...PAID_SEARCH_SOURCES.map(({ id }) => id)].filter((id) => configured.includes(id))
      : [...DEFAULT_SEARCH_SETTINGS.sources],
    timeoutSeconds: timeout === "5" || timeout === "10" || timeout === "15" || timeout === "20" ? timeout : DEFAULT_SEARCH_SETTINGS.timeoutSeconds,
    language: language === "zh" ? "zh" : "en",
  };
}
