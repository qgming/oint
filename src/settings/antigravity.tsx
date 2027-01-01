import { Text, View } from "nsh";
import { Input, Select } from "nsh/base";
import { FIELD, INPUT_FIELD, MENU, MENU_ITEM } from "../design/controls";
import { Icon } from "../design/icons";
import { t } from "../i18n";
import { SettingRow } from "./fields";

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
    <SettingRow label={t("settings.antigravity.launchMode")}>
      <Select testID="antigravity-launch-mode" accessibilityLabel={t("settings.antigravity.launchMode")} value={props.mode} items={[{ value: "direct", title: t("settings.antigravity.direct") }, { value: "magpie", title: t("settings.antigravity.magpie") }]} disabled={props.disabled}
        onChange={({ value }) => { if (value && value !== props.mode) props.onMode(value); }}
        trigger={<View class={FIELD + " w-[224px] flex-row items-center gap-2"}><Text class="flex-1 text-[13px]">{magpie() ? t("settings.antigravity.magpie") : t("settings.antigravity.direct")}</Text><Icon name="chevronDown" size={13} /></View>}
        popupClass={MENU} itemClass={MENU_ITEM} />
    </SettingRow>
    {magpie() && <View class="gap-2">
      <Text class="text-xs">{t("settings.antigravity.magpiePath")}</Text>
      <Input testID="magpie-path" accessibilityLabel={t("settings.antigravity.magpiePath")} autoCorrect={false} class={INPUT_FIELD} placeholder={t("settings.antigravity.magpiePlaceholder")} value={props.path} disabled={props.disabled} onChange={({ value }) => props.onPath(value)} onSubmit={props.onSave} />
    </View>}
  </View>;
}
