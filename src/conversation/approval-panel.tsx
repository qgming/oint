import { Scroll, signal, Text, View, windowSize } from "nsh";
import { Button, TextView } from "nsh/base";
import { backendLabel } from "../configuration";
import { OUTLINE_BUTTON, PRIMARY_BUTTON } from "../design/controls";
import { Icon } from "../design/icons";
import { ApprovalFields, initialAnswers, type FormAnswers } from "./approval/fields";
import { formIssues } from "./approval/validation";
import { ApprovalLink } from "./approval/link";
import type { Approval, ApprovalAnswer } from "../workbench";
import { t } from "../i18n";

interface ApprovalPanelProps {
  backend: string;
  approvals: Approval[];
  disabled: boolean;
  onAnswer(request: Approval, answer: ApprovalAnswer): void;
}

function ApprovalCard(props: Omit<ApprovalPanelProps, "approvals"> & { request: Approval }) {
  const answers = signal<FormAnswers>(initialAnswers(props.request.questions));
  const issues = signal<string[]>([]);
  const submit = (choice: string) => {
    if (choice === "accept" || choice === "submit") {
      const errors = formIssues(props.request.questions, answers(), props.request.form);
      issues.set(errors);
      if (errors.some(Boolean) || props.request.formErrors.length) return;
    }
    props.onAnswer(props.request, {
      choice, answers: [], formAnswers: choice === "submit" || choice === "accept" ? answers() : [],
    });
  };

  return (
    <View testID={`approval-${props.request.id}`} class="shrink-0 gap-3 rounded-lg border border-primary bg-card p-[18px]">
      <View class="flex-row items-start gap-2.5">
        <Icon name="shieldQuestion" size={19} class="mt-0.5 text-foreground" />
        <View class="min-w-0 flex-1 gap-0.5">
          <Text class="text-[13px] font-semibold" accessibilityLiveRegion="polite">
            {props.request.questions.length ? t("conversation.approval.needsAnswer") : t("conversation.approval.needsConfirm")}
          </Text>
          <Text class="text-[11px] text-muted-foreground">
            {t("conversation.approval.from", { name: props.request.sourceName || backendLabel(props.backend) })}
          </Text>
        </View>
      </View>
      <Scroll class="max-h-[300px]">
        <TextView
          classes={{ root: "gap-0 text-xs leading-5 text-foreground" }}
          selectable
          document={{
            blocks: [{ type: "paragraph", content: [{ type: "text", text: props.request.summary }] }],
          }}
        />
      </Scroll>
      {!!props.request.url && <ApprovalLink url={props.request.url} disabled={props.disabled} id={props.request.id} />}
      {!!props.request.formErrors.length && (
        <View class="gap-1">
          <Text class="text-xs text-destructive">{t("conversation.approval.unsupportedForm")}</Text>
          {props.request.formErrors.map((error) => <Text class="text-xs text-destructive">{error}</Text>)}
        </View>
      )}
      <ApprovalFields
        request={props.request}
        disabled={props.disabled}
        answers={answers()}
        issues={issues()}
        onChange={(index, value) => {
          answers.update((current) => current.map((entry, position) => position === index ? value : entry));
          issues.update((current) => current.map((entry, position) => position === index ? "" : entry));
        }}
      />
      <View class="flex-row flex-wrap gap-2 pt-1">
        {props.request.choices.map((choice, index) => (
          <Button
            testID={`choice-${props.request.id}-${choice.id}`}
            class={index === 0 ? PRIMARY_BUTTON : OUTLINE_BUTTON}
            disabled={props.disabled || (choice.id === "accept" && props.request.formErrors.length > 0)}
            onPress={() => submit(choice.id)}
          >
            {choice.label}
          </Button>
        ))}
      </View>
    </View>
  );
}

export function ApprovalPanel(props: ApprovalPanelProps) {
  return (
    <Scroll
      testID="composer-approvals"
      class="mx-auto mb-3 w-full max-w-3xl shrink-0 px-8"
      style={{ maxHeight: Math.min(420, windowSize().height * 0.42) }}
      contentClass="gap-2.5"
    >
      <Each of={props.approvals} key={(request) => request.id}>
        {(request) => <ApprovalCard request={request()} backend={props.backend} disabled={props.disabled} onAnswer={props.onAnswer} />}
      </Each>
    </Scroll>
  );
}
