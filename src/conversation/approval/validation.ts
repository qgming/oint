import type { Approval } from "../../workbench";
import type { FormAnswers } from "./fields";

export function formIssues(questions: Approval["questions"], answers: FormAnswers, form: boolean): string[] {
  return questions.map((question, index) => {
    const values = answers[index];
    const field = question.field;
    if (values == null) return question.required ? "必填" : "";
    const present = values.length > 0 && values.some((value) => value.trim() || question.options.some((option) => option.id === value));
    if (!form || !field) return question.required && !present ? "必填" : "";
    if (field.hasOptions && values.some((value) => !question.options.some((option) => option.id === value))) {
      return "请选择列表中的选项。";
    }
    if (question.multiple) {
      if (field.minItems != null && values.length < field.minItems) return "最少选项数: " + field.minItems;
      if (field.maxItems != null && values.length > field.maxItems) return "最多选项数: " + field.maxItems;
      return "";
    }
    if (values.length !== 1) return "请选择列表中的选项。";
    const raw = values[0];
    if (field.kind === "integer" || field.kind === "number") {
      if (!raw.trim()) return question.required ? "必填" : "";
      const number = Number(raw);
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw.trim()) || !Number.isFinite(number)) return "请输入有效数字。";
      if (field.kind === "integer" && !Number.isSafeInteger(number)) return "请输入整数。";
      if (field.minimum != null && number < field.minimum) return "最小值: " + field.minimum;
      if (field.maximum != null && number > field.maximum) return "最大值: " + field.maximum;
    }
    if (field.minLength != null && Array.from(raw).length < field.minLength) return "最少字符数: " + field.minLength;
    if (field.maxLength != null && Array.from(raw).length > field.maxLength) return "最多字符数: " + field.maxLength;
    return "";
  });
}
