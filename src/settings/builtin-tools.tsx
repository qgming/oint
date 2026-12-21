import { cleanup, signal, Text, View } from "nsh";
import { Button, Switch } from "nsh/base";
import { Icon } from "../design/icons";
import { OUTLINE_BUTTON } from "../design/controls";
import type { Preferences } from "../workbench";
import { message, TOGGLE, TOGGLE_THUMB, TOGGLE_TRACK } from "./fields";
import type { SettingsDialogActions } from "./settings-dialog";

const TOOLS = [
  { id: "oint_delegate", label: "子智能体协作", icon: "inspectorAgents" as const },
  { id: "oint_team", label: "团队协作", icon: "inspectorTeam" as const },
] as const;

type ToolId = typeof TOOLS[number]["id"];
type States = Record<ToolId, boolean>;
const defaults: States = { oint_delegate: true, oint_team: true };
const preferenceKey = (tool: ToolId) => `builtinTool.${tool}`;

export function BuiltinTools(props: { actions: Pick<SettingsDialogActions, "preferences" | "setPreference"> }) {
  const states = signal<States>({ ...defaults });
  const loading = signal(true);
  const ready = signal(false);
  const saving = signal<ToolId | "">("");
  const error = signal("");
  let request = 0;
  let disposed = false;
  cleanup(() => { disposed = true; request++; });

  const load = async () => {
    const current = ++request;
    loading.set(true);
    error.set("");
    try {
      const saved = await props.actions.preferences();
      if (disposed || current !== request) return;
      states.set(readStates(saved));
      ready.set(true);
    } catch (reason) {
      if (!disposed && current === request) {
        states.set({ oint_delegate: false, oint_team: false });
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

  return <View class="gap-3">
    {TOOLS.map((tool) => <View testID={`builtin-tool-${tool.id}`} class="flex-row items-center gap-3 rounded-xl bg-muted-surface px-4 py-4">
      <Icon name={tool.icon} size={19} class="text-muted-foreground" />
      <View class="min-w-0 flex-1"><Text class="text-[13px] font-medium">{tool.label}</Text></View>
      <Switch testID={`toggle-builtin-tool-${tool.id}`} accessibilityLabel={`${tool.label}（控制 Agent 自动调用）`} accessibilityHint="右侧栏的手动管理不受影响" checked={states()[tool.id]} disabled={!ready() || loading() || !!saving()} class={TOGGLE} trackClass={TOGGLE_TRACK} thumbClass={TOGGLE_THUMB} onChange={({ checked }) => { void toggle(tool.id, checked); }} />
    </View>)}
    {!!error() && <View class="flex-row items-center gap-2"><Text role="alert" class="min-w-0 flex-1 text-xs text-destructive">{error()}</Text><Button class={OUTLINE_BUTTON} disabled={loading() || !!saving()} onPress={() => { void load(); }}>重试</Button></View>}
  </View>;
}

function readStates(preferences: Preferences): States {
  const values = new Map(preferences.map(({ key, value }) => [key, value]));
  return {
    oint_delegate: values.get(preferenceKey("oint_delegate")) !== "false",
    oint_team: values.get(preferenceKey("oint_team")) !== "false",
  };
}
