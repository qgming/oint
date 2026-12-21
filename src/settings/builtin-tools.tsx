import { cleanup, signal, Text, View } from "nsh";
import { Button, Input, Select, Switch } from "nsh/base";
import { Icon } from "../design/icons";
import { FIELD, ICON_BUTTON, MENU, MENU_ITEM, OUTLINE_BUTTON, PRIMARY_BUTTON } from "../design/controls";
import { ModalDialog } from "../design/modal-dialog";
import type { Preferences } from "../workbench";
import { message, TOGGLE, TOGGLE_THUMB, TOGGLE_TRACK } from "./fields";
import type { SettingsDialogActions } from "./settings-dialog";

const TOOLS = [
  {
    id: "oint_delegate", label: "子智能体协作", icon: "inspectorAgents" as const,
    summary: "让 Agent 将独立任务派发给其他 CLI 智能体，并跟踪任务进度与结果。",
    capabilities: ["派遣独立子智能体并继续发送任务", "查看、等待或取消派遣任务", "选择共享工作区或隔离 worktree", "复用当前会话的权限策略"],
  },
  {
    id: "oint_team", label: "团队协作", icon: "inspectorTeam" as const,
    summary: "创建由多个 CLI 智能体组成的团队，通过团队消息和任务看板协同工作。",
    capabilities: ["创建并管理团队成员", "收发团队消息", "创建、认领和更新任务", "暂停、恢复或结束团队"],
  },
  {
    id: "oint_search", label: "网络搜索", icon: "webSearch" as const,
    summary: "通过 Oint 内置搜索包查询 Bing、百度、搜狗、360 等免费来源及可选 API 服务，返回带来源链接的摘要。",
    capabilities: ["内置 Bing、百度、搜狗、360 搜索四个免费来源", "可选配置 AnySearch、Tavily API Key 扩展搜索", "并发查询、去重并交替合并多来源结果", "支持语言与请求超时配置", "不抓取结果页面正文"],
  },
  {
    id: "oint_fetch", label: "网页内容读取", icon: "webFetch" as const,
    summary: "读取用户或搜索结果提供的公开网页，提取正文文本供 Agent 分析。",
    capabilities: ["仅访问公网 HTTP/HTTPS 网页", "提取正文并丢弃页面导航等无关内容", "限制请求时间和返回文本长度", "不执行页面脚本或跟随重定向"],
  },
] as const;

type ToolId = typeof TOOLS[number]["id"];
type States = Record<ToolId, boolean>;
type SearchSource = "bing" | "baidu" | "sogou" | "360";
type PaidSourceId = "anysearch" | "tavily";
type SearchSourceId = SearchSource | PaidSourceId;
type SearchSettings = { sources: SearchSourceId[]; timeoutSeconds: "5" | "10" | "15" | "20"; language: "en" | "zh" };
type FetchSettings = { timeoutSeconds: "5" | "10" | "15" | "20"; maxChars: "4000" | "8000" | "12000" | "20000" };
const SEARCH_SOURCES: { id: SearchSource; label: string; description: string }[] = [
  { id: "bing", label: "Bing", description: "Bing 网页搜索" },
  { id: "baidu", label: "百度", description: "百度网页搜索" },
  { id: "sogou", label: "搜狗", description: "搜狗网页搜索" },
  { id: "360", label: "360 搜索", description: "360 网页搜索" },
];
const PAID_SEARCH_SOURCES: { id: PaidSourceId; label: string; description: string }[] = [
  { id: "anysearch", label: "AnySearch", description: "AnySearch 搜索服务；需自行提供 API Key，可能计费。" },
  { id: "tavily", label: "Tavily", description: "AI 优化网页搜索；需自行提供 API Key，可能计费。" },
];
type CredentialState = Record<PaidSourceId, boolean>;
const DEFAULT_SEARCH_SETTINGS: SearchSettings = { sources: ["bing", "baidu", "sogou", "360"], timeoutSeconds: "10", language: "en" };
const DEFAULT_CREDENTIALS: CredentialState = { anysearch: false, tavily: false };
const DEFAULT_FETCH_SETTINGS: FetchSettings = { timeoutSeconds: "10", maxChars: "8000" };
const defaults: States = { oint_delegate: true, oint_team: true, oint_search: true, oint_fetch: true };
const preferenceKey = (tool: ToolId) => `builtinTool.${tool}`;
const searchPreferenceKey = (setting: keyof SearchSettings) => `builtinTool.oint_search.${setting === "timeoutSeconds" ? "timeoutSeconds" : setting}`;
const fetchPreferenceKey = (setting: keyof FetchSettings) => `builtinTool.oint_fetch.${setting}`;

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
      credentialWarning.set(credentialFailures.length ? `无法读取 ${credentialFailures.join("、")} 的 API Key 状态；其他内置工具仍可配置。` : "");
      fetchSettings.set(readFetchSettings(saved));
      ready.set(true);
    } catch (reason) {
      if (!disposed && current === request) {
        states.set({ oint_delegate: false, oint_team: false, oint_search: false, oint_fetch: false });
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
      if (!await props.actions.setPreference(preferenceKey(tool), String(enabled))) throw new Error("设置未保存，请重试。");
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
      if (!await props.actions.setPreference(searchPreferenceKey(setting), encoded)) throw new Error("搜索设置未保存，请重试。");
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
      if (!await props.actions.setPreference(fetchPreferenceKey(setting), String(value))) throw new Error("网页读取设置未保存，请重试。");
    } catch (reason) {
      if (!disposed) {
        fetchSettings.update((current) => ({ ...current, [setting]: previous }));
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
      if (!await props.actions.setSearchCredential(provider, value)) throw new Error("API Key 未能保存。");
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
        if (!await props.actions.setPreference(searchPreferenceKey("sources"), nextSources.join(","))) throw new Error("搜索来源设置未保存。");
        searchSettings.update((current) => ({ ...current, sources: nextSources }));
      }
      if (!await props.actions.removeSearchCredential(provider)) throw new Error("API Key 未能删除。");
      credentials.update((current) => ({ ...current, [provider]: false }));
      credentialDrafts.update((current) => ({ ...current, [provider]: "" }));
    } catch (reason) {
      if (!disposed) error.set(message(reason));
    } finally {
      if (!disposed) saving.set("");
    }
  };

  return <View class="gap-3">
    {TOOLS.map((tool) => <View testID={`builtin-tool-${tool.id}`} class="flex-row items-center gap-3 rounded-xl bg-muted-surface px-4 py-4">
      <Icon name={tool.icon} size={19} class="text-muted-foreground" />
      <View class="min-w-0 flex-1"><Text class="text-[13px] font-medium">{tool.label}</Text></View>
      <Button testID={`settings-builtin-tool-${tool.id}`} class={ICON_BUTTON} accessibilityLabel={`设置 ${tool.label}`} disabled={!ready() || loading()} onPress={() => { error.set(""); editing.set(tool.id); }}>
        <Icon name="settings" size={16} />
      </Button>
      <Switch testID={`toggle-builtin-tool-${tool.id}`} accessibilityLabel={`${tool.label}（控制 Agent 自动调用）`} accessibilityHint="右侧栏的手动管理不受影响" checked={states()[tool.id]} disabled={!ready() || loading() || !!saving()} class={TOGGLE} trackClass={TOGGLE_TRACK} thumbClass={TOGGLE_THUMB} onChange={({ checked }) => { void toggle(tool.id, checked); }} />
      <ModalDialog open={() => editing() === tool.id} title={() => `设置 ${tool.label}`} description={() => tool.summary}
        testID={`builtin-tool-settings-${tool.id}`} state={{ saving: () => saving() === tool.id, error }} onClose={() => { editing.set(""); error.set(""); }}
        confirmLabel={() => "完成"} onConfirm={() => { editing.set(""); error.set(""); }}>
        <Text class="text-xs leading-5 text-muted-foreground">{tool.summary}</Text>
        <View class="gap-2 rounded-lg border border-border bg-muted-surface p-3">
          <Text class="text-xs font-medium">工具能力</Text>
          {tool.capabilities.map((capability) => <View class="flex-row items-start gap-2"><Text class="text-xs text-primary">•</Text><Text class="min-w-0 flex-1 text-xs leading-5 text-muted-foreground">{capability}</Text></View>)}
        </View>
        {tool.id === "oint_search" && <View testID="builtin-tool-search-options" class="gap-3 rounded-lg border border-border p-3">
          {!!credentialWarning() && <Text role="alert" class="text-xs leading-5 text-destructive">{credentialWarning()}</Text>}
          <View class="gap-1">
            <Text class="text-xs font-medium">搜索来源</Text>
            <Text class="text-xs leading-5 text-muted-foreground">免费来源无需 API Key。API 来源默认不启用，保存 Key 后可手动启用；其服务费用与条款由上游决定。</Text>
          </View>
          {SEARCH_SOURCES.map((source) => <View class="flex-row items-center gap-3">
            <View class="min-w-0 flex-1 gap-1"><Text class="text-xs font-medium">{source.label}</Text><Text class="text-[11px] text-muted-foreground">{source.description}</Text></View>
            <Switch testID={`toggle-search-source-${source.id}`} accessibilityLabel={`使用 ${source.label} 搜索`} checked={searchSettings().sources.includes(source.id)} disabled={!ready() || loading() || !!saving() || (searchSettings().sources.length === 1 && searchSettings().sources.includes(source.id))} class={TOGGLE} trackClass={TOGGLE_TRACK} thumbClass={TOGGLE_THUMB} onChange={({ checked }) => {
              const sources = checked ? [...searchSettings().sources, source.id] : searchSettings().sources.filter((id) => id !== source.id);
              if (sources.length) void updateSearchSetting("sources", sources);
            }} />
          </View>)}
          <Text class="pt-1 text-xs font-medium">API 搜索来源</Text>
          {PAID_SEARCH_SOURCES.map((source) => <View class="gap-2 rounded-md border border-border p-2.5">
            <View class="flex-row items-center gap-3">
              <View class="min-w-0 flex-1 gap-1"><Text class="text-xs font-medium">{source.label}</Text><Text class="text-[11px] leading-4 text-muted-foreground">{source.description}</Text></View>
              <Switch testID={`toggle-search-source-${source.id}`} accessibilityLabel={`使用 ${source.label} 搜索`} checked={searchSettings().sources.includes(source.id)} disabled={!credentials()[source.id] || !ready() || loading() || !!saving() || (searchSettings().sources.length === 1 && searchSettings().sources.includes(source.id))} class={TOGGLE} trackClass={TOGGLE_TRACK} thumbClass={TOGGLE_THUMB} onChange={({ checked }) => {
                const sources = checked ? [...searchSettings().sources, source.id] : searchSettings().sources.filter((id) => id !== source.id);
                if (sources.length) void updateSearchSetting("sources", sources);
              }} />
            </View>
            <View class="flex-row items-center gap-2">
              <Input testID={`search-key-${source.id}`} accessibilityLabel={`${source.label} API Key`} class={`${FIELD} min-w-0 flex-1`} placeholder={credentials()[source.id] ? "已保存；输入新 Key 可替换" : "输入 API Key"} value={credentialDrafts()[source.id]} masked onChange={({ value }) => credentialDrafts.update((current) => ({ ...current, [source.id]: value }))} disabled={!ready() || loading() || !!saving()} />
              <Button testID={`save-search-key-${source.id}`} class={PRIMARY_BUTTON} disabled={!credentialDrafts()[source.id].trim() || !ready() || !!saving()} onPress={() => { void saveCredential(source.id); }}>保存</Button>
              {credentials()[source.id] && <Button testID={`remove-search-key-${source.id}`} class={OUTLINE_BUTTON} disabled={!ready() || !!saving()} onPress={() => { void removeCredential(source.id); }}>删除</Button>}
            </View>
            <Text class="text-[10px] text-muted-foreground">{credentials()[source.id] ? "API Key 已保存在 Windows 凭据管理器，不会显示或写入普通偏好设置。" : "未配置 API Key；此来源默认关闭。"}</Text>
          </View>)}
          <View class="flex-row flex-wrap gap-3">
            <View class="min-w-40 flex-1 gap-1">
              <Text class="text-xs font-medium">搜索语言</Text>
              <Select accessibilityLabel="网络搜索语言" value={searchSettings().language} items={[{ value: "en", title: "英语" }, { value: "zh", title: "中文" }]} disabled={!ready() || loading() || !!saving()}
                onChange={({ value }) => { if (value === "en" || value === "zh") void updateSearchSetting("language", value); }}
                trigger={<View testID="search-language" class={FIELD + " flex-row items-center gap-2"}><Text class="flex-1 text-[13px]">{searchSettings().language === "zh" ? "中文" : "英语"}</Text><Icon name="chevronDown" size={13} /></View>} popupClass={MENU} itemClass={MENU_ITEM} />
            </View>
            <View class="min-w-40 flex-1 gap-1">
              <Text class="text-xs font-medium">单次搜索超时</Text>
              <Select testID="search-timeout" accessibilityLabel="网络搜索超时" value={searchSettings().timeoutSeconds} items={["5", "10", "15", "20"].map((value) => ({ value, title: `${value} 秒` }))} disabled={!ready() || loading() || !!saving()}
                onChange={({ value }) => { if (value === "5" || value === "10" || value === "15" || value === "20") void updateSearchSetting("timeoutSeconds", value); }}
                trigger={<View testID="search-timeout" class={FIELD + " flex-row items-center gap-2"}><Text class="flex-1 text-[13px]">{searchSettings().timeoutSeconds} 秒</Text><Icon name="chevronDown" size={13} /></View>} popupClass={MENU} itemClass={MENU_ITEM} />
            </View>
          </View>
        </View>}
        {tool.id === "oint_fetch" && <View testID="builtin-tool-fetch-options" class="gap-3 rounded-lg border border-border p-3">
            <Text class="text-xs leading-5 text-muted-foreground">仅提取可公开访问的网页正文；为防止内网请求，不跟随跳转或使用 HTTP 代理。需要代理网络时，请使用 VPN TUN/全局模式。页面文本会截断到设定上限。</Text>
          <View class="flex-row flex-wrap gap-3">
            <View class="min-w-40 flex-1 gap-1">
              <Text class="text-xs font-medium">网页请求超时</Text>
              <Select testID="fetch-timeout" accessibilityLabel="网页读取超时" value={fetchSettings().timeoutSeconds} items={["5", "10", "15", "20"].map((value) => ({ value, title: `${value} 秒` }))} disabled={!ready() || loading() || !!saving()}
                onChange={({ value }) => { if (value === "5" || value === "10" || value === "15" || value === "20") void updateFetchSetting("timeoutSeconds", value); }}
                trigger={<View testID="fetch-timeout" class={FIELD + " flex-row items-center gap-2"}><Text class="flex-1 text-[13px]">{fetchSettings().timeoutSeconds} 秒</Text><Icon name="chevronDown" size={13} /></View>} popupClass={MENU} itemClass={MENU_ITEM} />
            </View>
            <View class="min-w-40 flex-1 gap-1">
              <Text class="text-xs font-medium">正文最大长度</Text>
              <Select testID="fetch-max-chars" accessibilityLabel="网页正文最大字符数" value={fetchSettings().maxChars} items={["4000", "8000", "12000", "20000"].map((value) => ({ value, title: `${Number(value).toLocaleString()} 字符` }))} disabled={!ready() || loading() || !!saving()}
                onChange={({ value }) => { if (value === "4000" || value === "8000" || value === "12000" || value === "20000") void updateFetchSetting("maxChars", value); }}
                trigger={<View testID="fetch-max-chars" class={FIELD + " flex-row items-center gap-2"}><Text class="flex-1 text-[13px]">{Number(fetchSettings().maxChars).toLocaleString()} 字符</Text><Icon name="chevronDown" size={13} /></View>} popupClass={MENU} itemClass={MENU_ITEM} />
            </View>
          </View>
        </View>}
        <View class="gap-1 rounded-lg border border-border p-3">
          <View class="flex-row items-center gap-3">
            <View class="min-w-0 flex-1 gap-1"><Text class="text-xs font-medium">允许 Agent 自动调用</Text><Text class="text-xs leading-5 text-muted-foreground">关闭后，Agent 不能主动调用此工具；右侧栏中的手动操作仍可使用。</Text></View>
            <Switch testID={`toggle-builtin-tool-settings-${tool.id}`} accessibilityLabel={`允许 Agent 自动调用${tool.label}`} checked={states()[tool.id]} disabled={!ready() || loading() || !!saving()} class={TOGGLE} trackClass={TOGGLE_TRACK} thumbClass={TOGGLE_THUMB} onChange={({ checked }) => { void toggle(tool.id, checked); }} />
          </View>
        </View>
      </ModalDialog>
    </View>)}
    {!!error() && <View class="flex-row items-center gap-2"><Text role="alert" class="min-w-0 flex-1 text-xs text-destructive">{error()}</Text><Button class={OUTLINE_BUTTON} disabled={loading() || !!saving()} onPress={() => { void load(); }}>重试</Button></View>}
  </View>;
}

function readStates(preferences: Preferences): States {
  const values = new Map(preferences.map(({ key, value }) => [key, value]));
  return {
    oint_delegate: values.get(preferenceKey("oint_delegate")) !== "false",
    oint_team: values.get(preferenceKey("oint_team")) !== "false",
    oint_search: values.get(preferenceKey("oint_search")) !== "false",
    oint_fetch: values.get(preferenceKey("oint_fetch")) !== "false",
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
