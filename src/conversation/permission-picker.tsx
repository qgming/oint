import { Text, View } from "nsh";
import { Select } from "nsh/base";
import { PERMISSION_MODES, permissionDescription, permissionIcon, permissionLabel } from "../configuration";
import { Hint } from "../design/hint";
import { Icon } from "../design/icons";
import { interactionMotion } from "../design/motion";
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
      ? "shrink-0"
      : "min-w-0 w-full gap-1.5";
  const triggerClass = () => props.iconOnly
    ? "h-8 w-8 shrink-0 flex-row items-center justify-center rounded-full border border-border hover:bg-hover focus-visible:ring-1 focus-visible:ring-ring/60"
    : props.compact
      ? "h-7 shrink-0 flex-row items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground " + interactionMotion() + " hover:bg-hover hover:text-foreground focus-visible:bg-hover"
      : "h-8 min-w-0 w-full shrink flex-row items-center gap-1.5 rounded-md border border-input px-2";
  return <View class={containerClass} tooltip={props.compact ? <Hint text={`${t("conversation.permission.label")} · ${permissionLabel(props.value)}`} /> : undefined}>
    {!props.compact && !props.iconOnly && <Text class="text-xs font-medium">{t("conversation.permission.label")}</Text>}
    <Select testID="session-permission" accessibilityLabel={t("conversation.permission.label")} value={props.value} items={choices()}
      placement="top" align="start" offset={props.compact ? 6 : 0} margin={8}
      disabled={props.disabled} onChange={({ value }) => { if (value && value !== props.value) props.onChange(value); }}
      class={props.compact ? "shrink-0" : "min-w-0 w-full"}
      trigger={<View class={triggerClass()}>
        <Icon name={permissionIcon(props.value)} size={14} />{!props.iconOnly && <Text class={props.compact ? "shrink-0 text-xs text-foreground" : "min-w-0 flex-1 text-xs"}>{permissionLabel(props.value)}</Text>}{!props.compact && !props.iconOnly && <Icon name="chevronDown" size={12} />}
      </View>}
      popupClass={props.compact ? "min-w-[224px] rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg" : "min-w-full rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"}
      itemClass="min-h-9 rounded-md px-2 py-1.5 text-left text-xs hover:bg-hover focus-visible:bg-hover selected:bg-accent"
      renderItem={(item) => (
        <View class="flex-row items-start gap-2">
          <Icon name={permissionIcon(item.value)} size={15} class="mt-0.5 text-muted-foreground" />
          <View class="min-w-0 flex-1 gap-0.5">
            <Text class="text-xs font-medium text-foreground">{item.title}</Text>
            <Text class="text-[11px] leading-4 text-muted-foreground">{permissionDescription(item.value)}</Text>
          </View>
        </View>
      )} />
  </View>;
}
