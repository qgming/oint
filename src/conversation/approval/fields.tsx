import { Text, View } from "nsh";
import { Button, Checkbox, Input, Radio, RadioGroup } from "nsh/base";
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
  const setChecked = (index: number, id: string, checked: boolean) => {
    const items = props.answers[index] ?? [];
    if (checked === items.includes(id)) return;
    props.onChange(index, checked ? [...items, id] : items.filter((item) => item !== id));
  };
  const optionClass = OUTLINE_BUTTON + " justify-start checked:bg-accent";
  return <>
    {props.request.questions.map((question, index) => <View class="gap-2">
      <Text class="text-xs font-medium">{question.label}{question.required ? t("conversation.field.required") : ""}{question.multiple ? t("conversation.field.multiple") : ""}</Text>
      {!!question.description && <Text class="text-xs text-muted-foreground">{question.description}</Text>}
      {question.options.length > 0 && (question.multiple
        ? <View testID={`approval-fields-${index}`} role="group" accessibilityLabel={question.label} class="gap-2">
          {question.options.map((option, position) => <Checkbox testID={`option-${props.request.id}-${index}-${position}`}
            class={optionClass} checked={selected(index, option.id)} disabled={props.disabled} invalid={!!props.issues[index]}
            accessibilityLabel={option.label} indicatorClass="hidden h-3.5 w-3.5 shrink-0 items-center justify-center checked:flex" indicator={<Icon name="check" size={14} />}
            onChange={({ checked }) => setChecked(index, option.id, checked)}>
            <Text class="min-w-0 flex-1">{option.label}</Text>
          </Checkbox>)}
        </View>
        : <RadioGroup axis="vertical" accessibilityLabel={question.label} invalid={!!props.issues[index]} class="gap-2">
          {question.options.map((option, position) => <Radio testID={`option-${props.request.id}-${index}-${position}`}
            class={optionClass} checked={selected(index, option.id)} disabled={props.disabled} accessibilityLabel={option.label}
            onChange={() => props.onChange(index, [option.id])}>
            {selected(index, option.id) && <Icon name="check" size={14} />}
            <Text class="min-w-0 flex-1">{option.label}</Text>
          </Radio>)}
        </RadioGroup>)}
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
