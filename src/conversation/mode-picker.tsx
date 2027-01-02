import { Text, View } from "nsh";
import { Select } from "nsh/base";
import { SESSION_MODES, sessionModeDescription, sessionModeIcon, sessionModeLabel } from "../configuration";
import { Hint } from "../design/hint";
import { interactionMotion } from "../design/motion";
import { Icon } from "../design/icons";
import { t } from "../i18n";

interface ModePickerProps {
  value: string;
  disabled: boolean;
  onChange(value: string): void;
}

const choices = () => SESSION_MODES.map((mode) => ({ value: mode.id, title: sessionModeLabel(mode.id) }));

export function ModePicker(props: ModePickerProps) {
  const current = () => (props.value === "persistent" ? "persistent" : "default");
  const persistent = () => current() === "persistent";
  return (
    <View class="shrink-0" tooltip={<Hint text={`${t("conversation.mode.label")} · ${sessionModeLabel(current())}`} />}>
      <Select
        testID="session-mode"
        accessibilityLabel={t("conversation.mode.label")}
        value={current()}
        items={choices()}
        placement="top"
        align="start"
        offset={6}
        margin={8}
        disabled={props.disabled}
        onChange={({ value }) => { if (value && value !== current()) props.onChange(value); }}
        trigger={
          <View
            class={
              "h-7 shrink-0 flex-row items-center gap-1.5 rounded-md px-2 text-xs " + interactionMotion() + " hover:bg-hover focus-visible:bg-hover " +
              (persistent() ? "bg-primary/10 text-primary hover:bg-primary/15" : "text-muted-foreground hover:text-foreground")
            }
          >
            <Icon name={sessionModeIcon(current())} size={14} class={persistent() ? "text-primary" : ""} />
            <Text class={"shrink-0 text-xs " + (persistent() ? "font-medium text-primary" : "text-foreground")}>{sessionModeLabel(current())}</Text>
          </View>
        }
        popupClass="min-w-[224px] rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
        itemClass="min-h-9 rounded-md px-2 py-1.5 text-left text-xs hover:bg-hover focus-visible:bg-hover selected:bg-accent"
        renderItem={(item) => (
          <View class="flex-row items-start gap-2">
            <Icon name={sessionModeIcon(item.value)} size={15} class="mt-0.5 text-muted-foreground" />
            <View class="min-w-0 flex-1 gap-0.5">
              <Text class="text-xs font-medium text-foreground">{item.title}</Text>
              <Text class="text-[11px] leading-4 text-muted-foreground">{sessionModeDescription(item.value)}</Text>
            </View>
          </View>
        )}
      />
    </View>
  );
}
