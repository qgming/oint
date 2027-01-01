import { Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { INPUT_FIELD, OUTLINE_BUTTON, QUIET_BUTTON } from "../../design/controls";
import { Icon } from "../../design/icons";
import type { Approval } from "../../workbench";
import { t } from "../../i18n";

export type FormAnswers = (string[] | null)[];

export function initialAnswers(questions: Approval["questions"]): FormAnswers {
  return questions.map((question) => question.initialValues ?? (question.initial ? [question.initial] : null));
}

interface ApprovalFieldsProps {
  request: Approval;
  disabled: boolean;
  answers: FormAnswers;
  issues: string[];
  onChange(index: number, value: string[] | null): void;
}

export function ApprovalFields(props: ApprovalFieldsProps) {
  const selected = (index: number, id: string) => !!props.answers[index]?.includes(id);
  const select = (index: number, id: string) => {
    const { multiple } = props.request.questions[index];
    const items = props.answers[index] ?? [];
    if (!multiple) props.onChange(index, [id]);
    else props.onChange(index, selected(index, id) ? items.filter((item) => item !== id) : [...items, id]);
  };
  return <>
    {props.request.questions.map((question, index) => <View class="gap-2">
      <Text class="text-xs font-medium">{question.label}{question.required ? t("conversation.field.required") : ""}{question.multiple ? t("conversation.field.multiple") : ""}</Text>
      {!!question.description && <Text class="text-xs text-muted-foreground">{question.description}</Text>}
      {question.options.map((option, position) => <Button testID={`option-${props.request.id}-${index}-${position}`}
        class={OUTLINE_BUTTON + " justify-start selected:bg-accent"} selected={selected(index, option.id)}
        disabled={props.disabled} onPress={() => select(index, option.id)}>
        {selected(index, option.id) && <Icon name="check" size={14} />}
        <Text class="min-w-0 flex-1">{option.label}</Text>
      </Button>)}
      {!question.field?.hasOptions && <Input testID={`answer-${props.request.id}-${index}`} autoCorrect={false} class={INPUT_FIELD}
        value={question.options.length && question.options.some((option) => selected(index, option.id)) ? "" : props.answers[index]?.[0] ?? ""}
        accessibilityLabel={question.label} placeholder={question.options.length ? t("conversation.field.other") : t("conversation.field.placeholder")}
        masked={question.secret} disabled={props.disabled} onChange={({ value }) => props.onChange(index, [value])} />}
      {!question.required && props.answers[index] != null && <Button class={QUIET_BUTTON + " self-start"}
        testID={`clear-${props.request.id}-${index}`} accessibilityLabel={t("conversation.field.clearLabel", { label: question.label })}
        disabled={props.disabled} onPress={() => props.onChange(index, null)}>{t("conversation.field.clear")}</Button>}
      {!!props.issues[index] && <Text accessibilityLiveRegion="polite" class="text-xs text-destructive">{props.issues[index]}</Text>}
    </View>)}
  </>;
}
