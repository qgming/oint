import type { Approval } from "../../workbench";
import { t } from "../../i18n";
import type { FormAnswers } from "./fields";

export function formIssues(questions: Approval["questions"], answers: FormAnswers, form: boolean): string[] {
  return questions.map((question, index) => {
    const values = answers[index];
    const field = question.field;
    if (values == null) return question.required ? t("conversation.validation.required") : "";
    const present = values.length > 0 && values.some((value) => value.trim() || question.options.some((option) => option.id === value));
    if (!form || !field) return question.required && !present ? t("conversation.validation.required") : "";
    if (field.hasOptions && values.some((value) => !question.options.some((option) => option.id === value))) {
      return t("conversation.validation.chooseOption");
    }
    if (question.multiple) {
      if (field.minItems != null && values.length < field.minItems) return t("conversation.validation.minItems", { count: field.minItems });
      if (field.maxItems != null && values.length > field.maxItems) return t("conversation.validation.maxItems", { count: field.maxItems });
      return "";
    }
    if (values.length !== 1) return t("conversation.validation.chooseOption");
    const raw = values[0];
    if (field.kind === "integer" || field.kind === "number") {
      if (!raw.trim()) return question.required ? t("conversation.validation.required") : "";
      const number = Number(raw);
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw.trim()) || !Number.isFinite(number)) return t("conversation.validation.validNumber");
      if (field.kind === "integer" && !Number.isSafeInteger(number)) return t("conversation.validation.integer");
      if (field.minimum != null && number < field.minimum) return t("conversation.validation.minimum", { value: field.minimum });
      if (field.maximum != null && number > field.maximum) return t("conversation.validation.maximum", { value: field.maximum });
    }
    if (field.minLength != null && Array.from(raw).length < field.minLength) return t("conversation.validation.minLength", { count: field.minLength });
    if (field.maxLength != null && Array.from(raw).length > field.maxLength) return t("conversation.validation.maxLength", { count: field.maxLength });
    return "";
  });
}
