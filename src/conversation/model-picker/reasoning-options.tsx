import { Scroll, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Icon } from "../../design/icons";
import { reasoningEffortLabel } from "./use-model-picker";
import { t } from "../../i18n";

interface ReasoningOptionsProps {
  value: string;
  choices: string[];
  defaultValue: string;
  disabled: boolean;
  onChange(value: string): void;
}

export function ReasoningOptions(props: ReasoningOptionsProps) {
  const choices = () => ["", ...props.choices, ...(props.value && !props.choices.includes(props.value) ? [props.value] : [])]
    .filter((value, index, values) => values.indexOf(value) === index);
  const unavailable = (value: string) => !!value && !props.choices.includes(value);
  return <View testID="model-reasoning" class="w-[174px] min-h-0 shrink-0 border-l border-border">
    <Text class="h-10 shrink-0 border-b border-border px-3.5 py-3 text-xs text-muted-foreground">{t("conversation.reasoning.title")}</Text>
    <Scroll class="min-h-0 flex-1" contentClass="gap-0.5 px-2.5 pt-1.5 pb-2.5">
      {choices().map((value) => <Button testID={`reasoning-choice-${value || "default"}`}
        class="min-h-8 flex-row items-center justify-between gap-1.5 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent focus-visible:bg-accent disabled:opacity-40"
        selected={props.value === value} disabled={props.disabled || unavailable(value)}
        accessibilityLabel={(value ? reasoningEffortLabel(value) : t("conversation.reasoning.default")) + (unavailable(value) ? t("conversation.reasoning.unavailable") : "")}
        onPress={() => props.onChange(value)}>
        <Text class="min-w-0 flex-1">{value ? reasoningEffortLabel(value) : t("conversation.reasoning.default")}{unavailable(value) ? t("conversation.reasoning.unavailable") : ""}</Text>
        {props.value === value && <Icon name="check" size={14} />}
      </Button>)}
      {!props.value && !!props.defaultValue && <Text class="px-2 pt-2 text-[11px] leading-4 text-muted-foreground">{t("conversation.reasoning.cliDefault", { value: reasoningEffortLabel(props.defaultValue) })}</Text>}
    </Scroll>
  </View>;
}
