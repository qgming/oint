import { Text, View } from "nsh";
import { Select } from "nsh/base";
import { PERMISSION_MODES, permissionIcon, permissionLabel } from "../configuration";
import { Icon } from "../design/icons";
import { t } from "../i18n";

interface PermissionPickerProps {
  value: string;
  disabled: boolean;
  compact?: boolean;
  iconOnly?: boolean;
  onChange(value: string): void;
}

const choices = () => PERMISSION_MODES.map((mode) => ({ value: mode.id, title: permissionLabel(mode.id) }));

export function PermissionPicker(props: PermissionPickerProps) {
  const containerClass = props.iconOnly
    ? "h-8 w-8 shrink-0"
    : props.compact
      ? "min-w-0 w-full max-w-[220px] shrink"
      : "min-w-0 w-full gap-1.5";
  const triggerClass = props.iconOnly
    ? "h-8 w-8 shrink-0 flex-row items-center justify-center rounded-full border border-border hover:bg-accent focus-visible:ring-1 focus-visible:ring-ring/60"
    : "h-8 min-w-0 w-full shrink flex-row items-center gap-1.5 rounded-md border border-input px-2";
  return <View class={containerClass}>
    {!props.compact && !props.iconOnly && <Text class="text-xs font-medium">{t("conversation.permission.label")}</Text>}
    <Select testID="session-permission" accessibilityLabel={t("conversation.permission.label")} value={props.value} items={choices()}
      placement="top" align="start" offset={0} margin={8}
      disabled={props.disabled} onChange={({ value }) => { if (value && value !== props.value) props.onChange(value); }}
      class="min-w-0 w-full"
      trigger={<View class={triggerClass}>
        <Icon name={permissionIcon(props.value)} size={14} />{!props.iconOnly && <><Text class="min-w-0 flex-1 text-xs">{permissionLabel(props.value)}</Text><Icon name="chevronDown" size={12} /></>}
      </View>}
      popupClass="min-w-full rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
      itemClass="min-h-8 rounded-md px-2 text-left text-xs hover:bg-accent focus-visible:bg-accent selected:bg-accent"
      renderItem={(item) => <View class="flex-row items-center gap-2"><Icon name={permissionIcon(item.value)} size={15} /><Text class="text-xs">{item.title}</Text></View>} />
  </View>;
}
