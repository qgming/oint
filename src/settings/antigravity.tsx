import { Text, View } from "nsh";
import { Input, Select } from "nsh/base";
import { FIELD, MENU, MENU_ITEM } from "../design/controls";
import { Icon } from "../design/icons";
import { SettingRow } from "./fields";

const MODES = [{ value: "direct", title: "直接启动" }, { value: "magpie", title: "通过 Magpie" }];

export function AntigravitySettings(props: {
  mode: string;
  path: string;
  disabled: boolean;
  onMode(mode: string): void;
  onPath(path: string): void;
  onSave(): void;
}) {
  const magpie = () => props.mode === "magpie";
  return <View class="mt-1">
    <SettingRow label="启动方式">
      <Select testID="antigravity-launch-mode" accessibilityLabel="Antigravity 启动方式" value={props.mode} items={MODES} disabled={props.disabled}
        onChange={({ value }) => { if (value && value !== props.mode) props.onMode(value); }}
        trigger={<View class={FIELD + " w-[224px] flex-row items-center gap-2"}><Text class="flex-1 text-[13px]">{magpie() ? "通过 Magpie" : "直接启动"}</Text><Icon name="chevronDown" size={13} /></View>}
        popupClass={MENU} itemClass={MENU_ITEM} />
    </SettingRow>
    {magpie() && <View class="gap-2">
      <Text class="text-xs">Magpie 可执行路径</Text>
      <Input testID="magpie-path" accessibilityLabel="Magpie 可执行路径" class={FIELD} placeholder="留空自动查找 magpie.exe" value={props.path} disabled={props.disabled} onChange={({ value }) => props.onPath(value)} onSubmit={props.onSave} />
    </View>}
  </View>;
}
