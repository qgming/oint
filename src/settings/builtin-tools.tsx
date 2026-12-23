import { cleanup, locale, signal, Text, View } from "nsh";
import { Button, Input, Select, Switch } from "nsh/base";
import { Icon, type IconName } from "../design/icons";
import { FIELD, ICON_BUTTON, MENU, MENU_ITEM, OUTLINE_BUTTON, PRIMARY_BUTTON } from "../design/controls";
import { ModalDialog } from "../design/modal-dialog";
import { t, type TranslationKey } from "../i18n";
import type { Preferences } from "../workbench";
import { message, TOGGLE, TOGGLE_THUMB, TOGGLE_TRACK } from "./fields";
import type { SettingsDialogActions } from "./settings-dialog";

type ToolGroupId = "swarm" | "search" | "persistent" | "other";

const TOOLS = [
  {
    id: "oint_swarm", group: "swarm" as const, label: "settings.tools.swarm.label", icon: "inspectorTeam" as const,
    summary: "settings.tools.swarm.summary",
    capabilities: ["settings.tools.swarm.capability1", "settings.tools.swarm.capability2", "settings.tools.swarm.capability3", "settings.tools.swarm.capability4"],
  },
  {
    id: "oint_board_post", group: "swarm" as const, label: "settings.tools.boardPost.label", icon: "messageSquare" as const,
    summary: "settings.tools.boardPost.summary",
    capabilities: ["settings.tools.boardPost.capability1", "settings.tools.boardPost.capability2", "settings.tools.boardPost.capability3"],
  },
  {
    id: "oint_board_read", group: "swarm" as const, label: "settings.tools.boardRead.label", icon: "fileText" as const,
    summary: "settings.tools.boardRead.summary",
    capabilities: ["settings.tools.boardRead.capability1", "settings.tools.boardRead.capability2", "settings.tools.boardRead.capability3"],
  },
  {
    id: "oint_search", group: "search" as const, label: "settings.tools.search.label", icon: "webSearch" as const,
    summary: "settings.tools.search.summary",
    capabilities: ["settings.tools.search.capability1", "settings.tools.search.capability2", "settings.tools.search.capability3", "settings.tools.search.capability4", "settings.tools.search.capability5"],
  },
  {
    id: "oint_fetch", group: "search" as const, label: "settings.tools.fetch.label", icon: "webFetch" as const,
    summary: "settings.tools.fetch.summary",
    capabilities: ["settings.tools.fetch.capability1", "settings.tools.fetch.capability2", "settings.tools.fetch.capability3", "settings.tools.fetch.capability4"],
  },
  {
    id: "oint_clock", group: "persistent" as const, label: "settings.tools.clock.label", icon: "clock" as const,
    summary: "settings.tools.clock.summary",
    capabilities: ["settings.tools.clock.capability1", "settings.tools.clock.capability2", "settings.tools.clock.capability3"],
  },
  {
    id: "oint_sleep", group: "persistent" as const, label: "settings.tools.sleep.label", icon: "clock3" as const,
    summary: "settings.tools.sleep.summary",
    capabilities: ["settings.tools.sleep.capability1", "settings.tools.sleep.capability2", "settings.tools.sleep.capability3"],
  },
  {
    id: "oint_checkpoint", group: "persistent" as const, label: "settings.tools.checkpoint.label", icon: "notebook" as const,
    summary: "settings.tools.checkpoint.summary",
    capabilities: ["settings.tools.checkpoint.capability1", "settings.tools.checkpoint.capability2", "settings.tools.checkpoint.capability3"],
  },
  {
    id: "oint_delegate", group: "other" as const, label: "settings.tools.delegate.label", icon: "inspectorAgents" as const,
    summary: "settings.tools.delegate.summary",
    capabilities: ["settings.tools.delegate.capability1", "settings.tools.delegate.capability2", "settings.tools.delegate.capability3", "settings.tools.delegate.capability4"],
  },
  {
    id: "oint_todo", group: "other" as const, label: "settings.tools.todo.label", icon: "plan" as const,
    summary: "settings.tools.todo.summary",
    capabilities: ["settings.tools.todo.capability1", "settings.tools.todo.capability2", "settings.tools.todo.capability3"],
  },
  {
    id: "oint_kanban", group: "other" as const, label: "settings.tools.kanban.label", icon: "kanban" as const,
    summary: "settings.tools.kanban.summary",
    capabilities: ["settings.tools.kanban.capability1", "settings.tools.kanban.capability2", "settings.tools.kanban.capability3"],
  },
  {
    id: "oint_code_index", group: "other" as const, label: "settings.tools.codeIndex.label", icon: "inspectorIndex" as const,
    summary: "settings.tools.codeIndex.summary",
    capabilities: ["settings.tools.codeIndex.capability1", "settings.tools.codeIndex.capability2", "settings.tools.codeIndex.capability3", "settings.tools.codeIndex.capability4"],
  },
] as const satisfies readonly { id: string; group: ToolGroupId; label: TranslationKey; icon: IconName; summary: TranslationKey; capabilities: readonly TranslationKey[] }[];

const TOOL_GROUPS: readonly { id: ToolGroupId; label: TranslationKey }[] = [
  { id: "swarm", label: "settings.tools.group.swarm" },
  { id: "search", label: "settings.tools.group.search" },
  { id: "persistent", label: "settings.tools.group.persistent" },
  { id: "other", label: "settings.tools.group.other" },
];

type ToolId = typeof TOOLS[number]["id"];
type States = Record<ToolId, boolean>;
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
  oint_checkpoint: true,
  oint_delegate: true,
  oint_todo: true,
  oint_kanban: true,
  oint_code_index: true,
};
const preferenceKey = (tool: ToolId) => `builtinTool.${tool}`;
const searchPreferenceKey = (setting: keyof SearchSettings) => `builtinTool.oint_search.${setting === "timeoutSeconds" ? "timeoutSeconds" : setting}`;
const fetchPreferenceKey = (setting: keyof FetchSettings) => `builtinTool.oint_fetch.${setting}`;
const codeIndexPreferenceKey = (setting: keyof CodeIndexSettings) => `builtinTool.oint_code_index.${setting}`;

export function BuiltinTools(props: { actions: Pick<SettingsDialogActions, "preferences" | "setPreference" | "searchCredentialConfigured" | "setSearchCredential" | "removeSearchCredential"> }) {
  const states = signal<States>({ ...defaults });
  const loading = signal(true);
  const ready = signal(false);
  const saving = signal<ToolId | "">("");
  const error = signal("");
  const editing = signal<ToolId | "">("");
  const searchSettings = signal<SearchSettings>({ ...DEFAULT_SEARCH_SETTINGS });
  const credentials = signal<CredentialState>({ ...DEFAULT_CREDENTIALS });
  const credentialWarning = signal("");
  const credentialDrafts = signal<Record<PaidSourceId, string>>({ anysearch: "", tavily: "" });
  const fetchSettings = signal<FetchSettings>({ ...DEFAULT_FETCH_SETTINGS });
  const codeIndexSettings = signal<CodeIndexSettings>({ ...DEFAULT_CODE_INDEX_SETTINGS });
  let request = 0;
  let disposed = false;
  cleanup(() => { disposed = true; request++; });

  const load = async () => {
    const current = ++request;
    loading.set(true);
    error.set("");
    try {
      const credentialFailures: string[] = [];
      const [saved, configured] = await Promise.all([
        props.actions.preferences(),
        Promise.all(PAID_SEARCH_SOURCES.map(async ({ id }) => {
          try {
            return [id, await props.actions.searchCredentialConfigured(id)] as const;
          } catch {
            credentialFailures.push(id);
            return [id, false] as const;
          }
        })),
      ]);
      if (disposed || current !== request) return;
      states.set(readStates(saved));
      searchSettings.set(readSearchSettings(saved));
      credentials.set(Object.fromEntries(configured) as CredentialState);
      credentialWarning.set(credentialFailures.length ? t("settings.tools.credentialWarning", { names: credentialFailures.join(t("settings.tools.listSeparator")) }) : "");
      fetchSettings.set(readFetchSettings(saved));
      codeIndexSettings.set(readCodeIndexSettings(saved));
      ready.set(true);
    } catch (reason) {
      if (!disposed && current === request) {
        states.set({
          oint_swarm: false,
          oint_board_post: false,
          oint_board_read: false,
          oint_search: false,
          oint_fetch: false,
          oint_clock: false,
          oint_sleep: false,
          oint_checkpoint: false,
          oint_delegate: false,
          oint_todo: false,
          oint_kanban: false,
          oint_code_index: false,
        });
        ready.set(false);
        error.set(message(reason));
      }
    } finally {
      if (!disposed && current === request) loading.set(false);
    }
  };
  void load();

  const toggle = async (tool: ToolId, enabled: boolean) => {
    if (!ready() || loading() || saving()) return;
    const previous = states()[tool];
    states.update((current) => ({ ...current, [tool]: enabled }));
    saving.set(tool);
    error.set("");
    try {
      if (!await props.actions.setPreference(preferenceKey(tool), String(enabled))) throw new Error(t("settings.tools.saveFailed"));
    } catch (reason) {
      if (!disposed) {
        states.update((current) => ({ ...current, [tool]: previous }));
        error.set(message(reason));
      }
    } finally {
      if (!disposed) saving.set("");
    }
  };

  const updateSearchSetting = async <K extends keyof SearchSettings,>(setting: K, value: SearchSettings[K]) => {
    if (!ready() || loading() || saving()) return;
    const previous = searchSettings()[setting];
    const next = { ...searchSettings(), [setting]: value };
    const encoded = setting === "sources"
      ? [...SEARCH_SOURCES.map(({ id }) => id), ...PAID_SEARCH_SOURCES.map(({ id }) => id)].filter((source) => (value as SearchSourceId[]).includes(source)).join(",")
      : String(value);
    searchSettings.set(next);
    saving.set("oint_search");
    error.set("");
    try {
      if (!await props.actions.setPreference(searchPreferenceKey(setting), encoded)) throw new Error(t("settings.tools.searchSaveFailed"));
    } catch (reason) {
      if (!disposed) {
        searchSettings.update((current) => ({ ...current, [setting]: previous }));
        error.set(message(reason));
      }
    } finally {
      if (!disposed) saving.set("");
    }
  };

  const updateFetchSetting = async <K extends keyof FetchSettings,>(setting: K, value: FetchSettings[K]) => {
    if (!ready() || loading() || saving()) return;
    const previous = fetchSettings()[setting];
    fetchSettings.update((current) => ({ ...current, [setting]: value }));
    saving.set("oint_fetch");
    error.set("");
    try {
      if (!await props.actions.setPreference(fetchPreferenceKey(setting), String(value))) throw new Error(t("settings.tools.fetchSaveFailed"));
    } catch (reason) {
      if (!disposed) {
        fetchSettings.update((current) => ({ ...current, [setting]: previous }));
        error.set(message(reason));
      }
    } finally {
      if (!disposed) saving.set("");
    }
  };

  const updateCodeIndexSetting = async <K extends keyof CodeIndexSettings,>(setting: K, value: CodeIndexSettings[K]) => {
    if (!ready() || loading() || saving()) return;
    const previous = codeIndexSettings()[setting];
    codeIndexSettings.update((current) => ({ ...current, [setting]: value }));
    saving.set("oint_code_index");
    error.set("");
    try {
      if (!await props.actions.setPreference(codeIndexPreferenceKey(setting), String(value))) throw new Error(t("settings.tools.codeIndexSaveFailed"));
    } catch (reason) {
      if (!disposed) {
        codeIndexSettings.update((current) => ({ ...current, [setting]: previous }));
        error.set(message(reason));
      }
    } finally {
      if (!disposed) saving.set("");
    }
  };

  const saveCredential = async (provider: PaidSourceId) => {
    const value = credentialDrafts()[provider];
    if (!ready() || saving() || !value) return;
    saving.set("oint_search");
    error.set("");
    try {
      if (!await props.actions.setSearchCredential(provider, value)) throw new Error(t("settings.tools.credentialSaveFailed"));
      credentials.update((current) => ({ ...current, [provider]: true }));
      credentialDrafts.update((current) => ({ ...current, [provider]: "" }));
    } catch (reason) {
      if (!disposed) error.set(message(reason));
    } finally {
      if (!disposed) saving.set("");
    }
  };

  const removeCredential = async (provider: PaidSourceId) => {
    if (!ready() || saving()) return;
    saving.set("oint_search");
    error.set("");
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
      if (!disposed) error.set(message(reason));
    } finally {
      if (!disposed) saving.set("");
    }
  };

  return <View class="flex-col">
    {TOOL_GROUPS.map((group, groupIndex) => {
      const groupTools = TOOLS.filter((tool) => tool.group === group.id);
      return <View testID={`builtin-tool-group-${group.id}`} class="flex-col">
        <Text testID={`settings-tools-group-${group.id}`} class={groupIndex === 0 ? "mb-1.5 text-xs text-muted-foreground" : "mb-1.5 mt-5 text-xs text-muted-foreground"}>{t(group.label)}</Text>
        <View class="gap-2.5">
          {groupTools.map((tool) => <View testID={`builtin-tool-${tool.id}`} class="flex-row items-center gap-3 rounded-xl bg-muted-surface px-4 py-4">
            <Icon name={tool.icon} size={19} class="text-muted-foreground" />
            <View class="min-w-0 flex-1"><Text class="text-[13px] font-medium">{t(tool.label)}</Text></View>
            <Button testID={`settings-builtin-tool-${tool.id}`} class={ICON_BUTTON} accessibilityLabel={t("settings.tools.configure", { name: t(tool.label) })} disabled={!ready() || loading()} onPress={() => { error.set(""); editing.set(tool.id); }}>
              <Icon name="settings" size={16} />
            </Button>
            <Switch testID={`toggle-builtin-tool-${tool.id}`} accessibilityLabel={t("settings.tools.toggleLabel", { name: t(tool.label) })} accessibilityHint={t("settings.tools.toggleHint")} checked={states()[tool.id]} disabled={!ready() || loading() || !!saving()} class={TOGGLE} trackClass={TOGGLE_TRACK} thumbClass={TOGGLE_THUMB} onChange={({ checked }) => { void toggle(tool.id, checked); }} />
            <ModalDialog open={() => editing() === tool.id} title={() => t("settings.tools.configure", { name: t(tool.label) })} description={() => t(tool.summary)}
              testID={`builtin-tool-settings-${tool.id}`} state={{ saving: () => saving() === tool.id, error }} onClose={() => { editing.set(""); error.set(""); }}
              confirmLabel={() => t("settings.tools.done")} onConfirm={() => { editing.set(""); error.set(""); }}>
              <Text class="text-xs leading-5 text-muted-foreground">{t(tool.summary)}</Text>
              <View class="gap-2 rounded-lg border border-border bg-muted-surface p-3">
                <Text class="text-xs font-medium">{t("settings.tools.capabilities")}</Text>
                {tool.capabilities.map((capability) => <View class="flex-row items-start gap-2"><Text class="text-xs text-primary">•</Text><Text class="min-w-0 flex-1 text-xs leading-5 text-muted-foreground">{t(capability)}</Text></View>)}
              </View>
              {tool.id === "oint_search" && <View testID="builtin-tool-search-options" class="gap-3 rounded-lg border border-border p-3">
                {!!credentialWarning() && <Text role="alert" class="text-xs leading-5 text-destructive">{credentialWarning()}</Text>}
                <View class="gap-1">
                  <Text class="text-xs font-medium">{t("settings.tools.searchSources")}</Text>
                  <Text class="text-xs leading-5 text-muted-foreground">{t("settings.tools.searchSourcesHint")}</Text>
                </View>
                {SEARCH_SOURCES.map((source) => <View class="flex-row items-center gap-3">
                  <View class="min-w-0 flex-1 gap-1"><Text class="text-xs font-medium">{t(source.label)}</Text><Text class="text-[11px] text-muted-foreground">{t(source.description)}</Text></View>
                  <Switch testID={`toggle-search-source-${source.id}`} accessibilityLabel={t("settings.tools.useSource", { name: t(source.label) })} checked={searchSettings().sources.includes(source.id)} disabled={!ready() || loading() || !!saving() || (searchSettings().sources.length === 1 && searchSettings().sources.includes(source.id))} class={TOGGLE} trackClass={TOGGLE_TRACK} thumbClass={TOGGLE_THUMB} onChange={({ checked }) => {
                    const sources = checked ? [...searchSettings().sources, source.id] : searchSettings().sources.filter((id) => id !== source.id);
                    if (sources.length) void updateSearchSetting("sources", sources);
                  }} />
                </View>)}
                <Text class="pt-1 text-xs font-medium">{t("settings.tools.paidSources")}</Text>
                {PAID_SEARCH_SOURCES.map((source) => <View class="gap-2 rounded-md border border-border p-2.5">
                  <View class="flex-row items-center gap-3">
                    <View class="min-w-0 flex-1 gap-1"><Text class="text-xs font-medium">{source.label}</Text><Text class="text-[11px] leading-4 text-muted-foreground">{t(source.description)}</Text></View>
                    <Switch testID={`toggle-search-source-${source.id}`} accessibilityLabel={t("settings.tools.useSource", { name: source.label })} checked={searchSettings().sources.includes(source.id)} disabled={!credentials()[source.id] || !ready() || loading() || !!saving() || (searchSettings().sources.length === 1 && searchSettings().sources.includes(source.id))} class={TOGGLE} trackClass={TOGGLE_TRACK} thumbClass={TOGGLE_THUMB} onChange={({ checked }) => {
                      const sources = checked ? [...searchSettings().sources, source.id] : searchSettings().sources.filter((id) => id !== source.id);
                      if (sources.length) void updateSearchSetting("sources", sources);
                    }} />
                  </View>
                  <View class="flex-row items-center gap-2">
                    <Input testID={`search-key-${source.id}`} accessibilityLabel={t("settings.tools.apiKeyLabel", { name: source.label })} autoCorrect={false} class={`${FIELD} min-w-0 flex-1`} placeholder={credentials()[source.id] ? t("settings.tools.apiKeySavedPlaceholder") : t("settings.tools.apiKeyPlaceholder")} value={credentialDrafts()[source.id]} masked onChange={({ value }) => credentialDrafts.update((current) => ({ ...current, [source.id]: value }))} disabled={!ready() || loading() || !!saving()} />
                    <Button testID={`save-search-key-${source.id}`} class={PRIMARY_BUTTON} disabled={!credentialDrafts()[source.id].trim() || !ready() || !!saving()} onPress={() => { void saveCredential(source.id); }}>{t("settings.tools.save")}</Button>
                    {credentials()[source.id] && <Button testID={`remove-search-key-${source.id}`} class={OUTLINE_BUTTON} disabled={!ready() || !!saving()} onPress={() => { void removeCredential(source.id); }}>{t("settings.tools.delete")}</Button>}
                  </View>
                  <Text class="text-[10px] text-muted-foreground">{credentials()[source.id] ? t("settings.tools.keyStored") : t("settings.tools.keyMissing")}</Text>
                </View>)}
                <View class="flex-row flex-wrap gap-3">
                  <View class="min-w-40 flex-1 gap-1">
                    <Text class="text-xs font-medium">{t("settings.tools.searchLanguage")}</Text>
                    <Select accessibilityLabel={t("settings.tools.searchLanguageLabel")} value={searchSettings().language} items={[{ value: "en", title: t("settings.tools.english") }, { value: "zh", title: t("settings.tools.chinese") }]} disabled={!ready() || loading() || !!saving()}
                      onChange={({ value }) => { if (value === "en" || value === "zh") void updateSearchSetting("language", value); }}
                      trigger={<View testID="search-language" class={FIELD + " flex-row items-center gap-2"}><Text class="flex-1 text-[13px]">{searchSettings().language === "zh" ? t("settings.tools.chinese") : t("settings.tools.english")}</Text><Icon name="chevronDown" size={13} /></View>} popupClass={MENU} itemClass={MENU_ITEM} />
                  </View>
                  <View class="min-w-40 flex-1 gap-1">
                    <Text class="text-xs font-medium">{t("settings.tools.searchTimeout")}</Text>
                    <Select testID="search-timeout" accessibilityLabel={t("settings.tools.searchTimeoutLabel")} value={searchSettings().timeoutSeconds} items={["5", "10", "15", "20"].map((value) => ({ value, title: t("settings.tools.seconds", { value }) }))} disabled={!ready() || loading() || !!saving()}
                      onChange={({ value }) => { if (value === "5" || value === "10" || value === "15" || value === "20") void updateSearchSetting("timeoutSeconds", value); }}
                      trigger={<View testID="search-timeout" class={FIELD + " flex-row items-center gap-2"}><Text class="flex-1 text-[13px]">{t("settings.tools.seconds", { value: searchSettings().timeoutSeconds })}</Text><Icon name="chevronDown" size={13} /></View>} popupClass={MENU} itemClass={MENU_ITEM} />
                  </View>
                </View>
              </View>}
              {tool.id === "oint_fetch" && <View testID="builtin-tool-fetch-options" class="gap-3 rounded-lg border border-border p-3">
                  <Text class="text-xs leading-5 text-muted-foreground">{t("settings.tools.fetchHint")}</Text>
                <View class="flex-row flex-wrap gap-3">
                  <View class="min-w-40 flex-1 gap-1">
                    <Text class="text-xs font-medium">{t("settings.tools.fetchTimeout")}</Text>
                    <Select testID="fetch-timeout" accessibilityLabel={t("settings.tools.fetchTimeoutLabel")} value={fetchSettings().timeoutSeconds} items={["5", "10", "15", "20"].map((value) => ({ value, title: t("settings.tools.seconds", { value }) }))} disabled={!ready() || loading() || !!saving()}
                      onChange={({ value }) => { if (value === "5" || value === "10" || value === "15" || value === "20") void updateFetchSetting("timeoutSeconds", value); }}
                      trigger={<View testID="fetch-timeout" class={FIELD + " flex-row items-center gap-2"}><Text class="flex-1 text-[13px]">{t("settings.tools.seconds", { value: fetchSettings().timeoutSeconds })}</Text><Icon name="chevronDown" size={13} /></View>} popupClass={MENU} itemClass={MENU_ITEM} />
                  </View>
                  <View class="min-w-40 flex-1 gap-1">
                    <Text class="text-xs font-medium">{t("settings.tools.maxChars")}</Text>
                    <Select testID="fetch-max-chars" accessibilityLabel={t("settings.tools.maxCharsLabel")} value={fetchSettings().maxChars} items={["4000", "8000", "12000", "20000"].map((value) => ({ value, title: t("settings.tools.characters", { value: Number(value).toLocaleString(locale()) }) }))} disabled={!ready() || loading() || !!saving()}
                      onChange={({ value }) => { if (value === "4000" || value === "8000" || value === "12000" || value === "20000") void updateFetchSetting("maxChars", value); }}
                      trigger={<View testID="fetch-max-chars" class={FIELD + " flex-row items-center gap-2"}><Text class="flex-1 text-[13px]">{t("settings.tools.characters", { value: Number(fetchSettings().maxChars).toLocaleString(locale()) })}</Text><Icon name="chevronDown" size={13} /></View>} popupClass={MENU} itemClass={MENU_ITEM} />
                  </View>
                </View>
              </View>}
              {tool.id === "oint_code_index" && <View testID="builtin-tool-code-index-options" class="gap-3 rounded-lg border border-border p-3">
                <Text class="text-xs leading-5 text-muted-foreground">{t("settings.tools.codeIndexHint")}</Text>
                <View class="min-w-40 gap-1">
                  <Text class="text-xs font-medium">{t("settings.tools.codeIndexMaxChars")}</Text>
                  <Select testID="code-index-max-chars" accessibilityLabel={t("settings.tools.codeIndexMaxCharsLabel")} value={codeIndexSettings().maxChars} items={["4000", "6000", "10000", "16000", "24000", "30000"].map((value) => ({ value, title: t("settings.tools.characters", { value: Number(value).toLocaleString(locale()) }) }))} disabled={!ready() || loading() || !!saving()}
                    onChange={({ value }) => { if (value === "4000" || value === "6000" || value === "10000" || value === "16000" || value === "24000" || value === "30000") void updateCodeIndexSetting("maxChars", value); }}
                    trigger={<View testID="code-index-max-chars" class={FIELD + " flex-row items-center gap-2"}><Text class="flex-1 text-[13px]">{t("settings.tools.characters", { value: Number(codeIndexSettings().maxChars).toLocaleString(locale()) })}</Text><Icon name="chevronDown" size={13} /></View>} popupClass={MENU} itemClass={MENU_ITEM} />
                </View>
              </View>}
              <View class="gap-1 rounded-lg border border-border p-3">
                <View class="flex-row items-center gap-3">
                  <View class="min-w-0 flex-1 gap-1"><Text class="text-xs font-medium">{t("settings.tools.autoCall")}</Text><Text class="text-xs leading-5 text-muted-foreground">{t("settings.tools.autoCallHint")}</Text></View>
                  <Switch testID={`toggle-builtin-tool-settings-${tool.id}`} accessibilityLabel={t("settings.tools.autoCallLabel", { name: t(tool.label) })} checked={states()[tool.id]} disabled={!ready() || loading() || !!saving()} class={TOGGLE} trackClass={TOGGLE_TRACK} thumbClass={TOGGLE_THUMB} onChange={({ checked }) => { void toggle(tool.id, checked); }} />
                </View>
              </View>
            </ModalDialog>
          </View>)}
        </View>
      </View>;
    })}
    {!!error() && <View class="mt-3 flex-row items-center gap-2"><Text role="alert" class="min-w-0 flex-1 text-xs text-destructive">{error()}</Text><Button class={OUTLINE_BUTTON} disabled={loading() || !!saving()} onPress={() => { void load(); }}>{t("settings.tools.retry")}</Button></View>}
  </View>;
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
