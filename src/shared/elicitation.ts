import { z } from "zod";
import type { ApprovalQuestion, ApprovalRequest, Choice } from "./workbench";

// MCP 2025-11-25 primitive form schemas, as exposed by the installed Claude SDK
// and Codex app-server. Keep these strict: an unknown constraint must not be lost.
const metadata = {
  title: z.string().nullish(),
  description: z.string().nullish(),
};
const count = z.number().int().nonnegative().nullish();
const stringSchema = z.strictObject({
  ...metadata,
  type: z.literal("string"),
  default: z.string().nullish(),
  minLength: count,
  maxLength: count,
  format: z.enum(["email", "uri", "date", "date-time"]).nullish(),
});
const enumSchema = z.strictObject({
  ...metadata,
  type: z.literal("string"),
  default: z.string().nullish(),
  enum: z.array(z.string()),
  enumNames: z.array(z.string()).nullish(),
});
const constOption = z.strictObject({ const: z.string(), title: z.string() });
const titledEnumSchema = z.strictObject({
  ...metadata,
  type: z.literal("string"),
  default: z.string().nullish(),
  oneOf: z.array(constOption),
});
const numberSchema = z.strictObject({
  ...metadata,
  type: z.enum(["number", "integer"]),
  default: z.number().nullish(),
  minimum: z.number().nullish(),
  maximum: z.number().nullish(),
});
const booleanSchema = z.strictObject({
  ...metadata,
  type: z.literal("boolean"),
  default: z.boolean().nullish(),
});
const arrayMetadata = {
  ...metadata,
  type: z.literal("array"),
  default: z.array(z.string()).nullish(),
  minItems: count,
  maxItems: count,
};
const arraySchema = z.strictObject({
  ...arrayMetadata,
  items: z.strictObject({ type: z.literal("string"), enum: z.array(z.string()) }),
});
const titledArraySchema = z.strictObject({
  ...arrayMetadata,
  items: z.strictObject({ anyOf: z.array(constOption) }),
});
const formSchema = z.strictObject({
  type: z.literal("object"),
  properties: z.custom<Record<string, unknown>>(
    (value) => typeof value === "object" && value !== null && !Array.isArray(value),
    "Expected an object of field schemas",
  ),
  required: z.array(z.string()).nullish(),
  $schema: z.string().nullish(),
});

type Field = NonNullable<ApprovalQuestion["field"]>;
export type ElicitationValue = string | number | boolean | string[];
export type ElicitationContent = Record<string, ElicitationValue>;
type Answers = Record<string, string[]>;
export interface ElicitationIssue {
  field: string;
  code:
    | "required"
    | "invalid"
    | "number"
    | "integer"
    | "option"
    | "minimum"
    | "maximum"
    | "minLength"
    | "maxLength"
    | "minItems"
    | "maxItems"
    | "format";
  limit?: number;
  format?: Field["format"];
}

function object(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function schemaFor(value: unknown) {
  const node = object(value);
  switch (node.type) {
    case "boolean":
      return booleanSchema;
    case "number":
    case "integer":
      return numberSchema;
    case "array":
      return Object.hasOwn(object(node.items), "anyOf") ? titledArraySchema : arraySchema;
    case "string":
      return Object.hasOwn(node, "oneOf")
        ? titledEnumSchema
        : Object.hasOwn(node, "enum") || Object.hasOwn(node, "enumNames")
          ? enumSchema
          : stringSchema;
    default:
      return undefined;
  }
}

function schemaErrors(error: z.ZodError, prefix: string): string[] {
  return error.issues.map((issue) => `${[prefix, ...issue.path].join(".")}: ${issue.message}`);
}

/** Build serializable questions without dropping unsupported schema fields. */
export function elicitationForm(schema: unknown): {
  questions: ApprovalQuestion[];
  form: NonNullable<ApprovalRequest["form"]>;
} {
  const root = formSchema.safeParse(schema);
  if (!root.success) {
    return { questions: [], form: { errors: schemaErrors(root.error, "requestedSchema") } };
  }
  const questions: ApprovalQuestion[] = [];
  const errors: string[] = [];
  const required = new Set(root.data.required ?? []);
  for (const id of required) {
    if (!Object.hasOwn(root.data.properties, id)) {
      errors.push(`requestedSchema.required: unknown property ${JSON.stringify(id)}`);
    }
  }
  for (const [id, value] of Object.entries(root.data.properties)) {
    const path = `requestedSchema.properties[${JSON.stringify(id)}]`;
    const parser = schemaFor(value);
    if (!parser) {
      errors.push(`${path}.type: unsupported field type ${JSON.stringify(object(value).type)}`);
      continue;
    }
    const parsed = parser.safeParse(value);
    if (!parsed.success) {
      errors.push(...schemaErrors(parsed.error, path));
      continue;
    }
    const node = parsed.data;
    const field: Field = {
      type: node.type === "array" ? "string-array" : node.type,
      required: required.has(id),
    };
    if (node.default != null) field.default = node.default;
    const question: ApprovalQuestion = {
      id,
      label: node.title ?? id,
      ...(node.description != null ? { description: node.description } : {}),
      field,
    };
    if (node.type === "number" || node.type === "integer") {
      if (node.minimum != null) field.minimum = node.minimum;
      if (node.maximum != null) field.maximum = node.maximum;
    } else if (node.type === "array") {
      question.multiple = true;
      question.options =
        "anyOf" in node.items
          ? node.items.anyOf.map((option) => ({ id: option.const, label: option.title }))
          : node.items.enum.map((option) => ({ id: option, label: option }));
      if (node.minItems != null) field.minItems = node.minItems;
      if (node.maxItems != null) field.maxItems = node.maxItems;
    } else if (node.type === "string") {
      if ("enum" in node) {
        if (node.enumNames != null && node.enumNames.length !== node.enum.length) {
          errors.push(`${path}.enumNames: display titles must match enum values`);
        }
        question.options = node.enum.map((option, index) => ({
          id: option,
          label: node.enumNames?.[index] ?? option,
        }));
      } else if ("oneOf" in node) {
        question.options = node.oneOf.map((option) => ({ id: option.const, label: option.title }));
      } else {
        if (node.minLength != null) field.minLength = node.minLength;
        if (node.maxLength != null) field.maxLength = node.maxLength;
        if (node.format != null) field.format = node.format;
      }
    }
    if (question.options && duplicateOptions(question.options)) {
      errors.push(`${path}: duplicate enum values cannot be represented`);
    }
    for (const [minimum, maximum] of [
      [field.minimum, field.maximum],
      [field.minLength, field.maxLength],
      [field.minItems, field.maxItems],
    ]) {
      if (minimum !== undefined && maximum !== undefined && minimum > maximum) {
        errors.push(`${path}: minimum exceeds maximum`);
      }
    }
    questions.push(question);
  }
  return { questions, form: errors.length ? { errors } : {} };
}

function duplicateOptions(options: Choice[]): boolean {
  return new Set(options.map((option) => option.id)).size !== options.length;
}

/** Defaults are real typed defaults; untouched optional fields stay absent. */
export function initialElicitationAnswers(questions: ApprovalQuestion[]): Answers {
  return Object.fromEntries(
    questions.flatMap((question) => {
      const field = question.field;
      if (!field) return [];
      if (field.default !== undefined) {
        return [
          [
            question.id,
            Array.isArray(field.default) ? [...field.default] : [String(field.default)],
          ],
        ];
      }
      // An empty multi-selection is a valid array unless minItems says otherwise.
      return field.type === "string-array" && field.required ? [[question.id, []]] : [];
    }),
  );
}

function validDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const days = [
    31,
    year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  return month >= 1 && month <= 12 && day >= 1 && day <= (days[month - 1] ?? 0);
}

function validFormat(value: string, format: NonNullable<Field["format"]>): boolean {
  switch (format) {
    case "email":
      return /^[^\s@]+@[^\s@]+$/.test(value);
    case "uri":
      try {
        return (
          !Array.from(value).some((character) => {
            const code = character.charCodeAt(0);
            return code <= 32 || code === 127;
          }) && !!new URL(value).protocol
        );
      } catch {
        return false;
      }
    case "date":
      return validDate(value);
    case "date-time": {
      const match =
        /^(\d{4}-\d{2}-\d{2})[Tt]([01]\d|2[0-3]):[0-5]\d:(?:[0-5]\d|60)(?:\.\d+)?(?:[Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(
          value,
        );
      return !!match && validDate(match[1] ?? "");
    }
  }
}

/** Validate the wire answers without coercing missing values to 0/false/"". */
export function validateElicitationAnswers(
  questions: ApprovalQuestion[],
  answers: Answers = {},
): { content: ElicitationContent; issues: ElicitationIssue[] } {
  const values: [string, ElicitationValue][] = [];
  const issues: ElicitationIssue[] = [];
  for (const question of questions) {
    const field = question.field;
    const issue = (code: ElicitationIssue["code"], limit?: number) =>
      issues.push({ field: question.id, code, ...(limit !== undefined ? { limit } : {}) });
    if (!field) {
      issue("invalid");
      continue;
    }
    const answer: unknown = Object.hasOwn(answers, question.id) ? answers[question.id] : undefined;
    if (answer === undefined) {
      if (field.required) issue("required");
      continue;
    }
    if (!Array.isArray(answer) || answer.some((value) => typeof value !== "string")) {
      issue("invalid");
      continue;
    }
    if (field.type === "string-array") {
      if (answer.some((value) => !question.options?.some((option) => option.id === value))) {
        issue("option");
      } else if (field.minItems !== undefined && answer.length < field.minItems) {
        issue("minItems", field.minItems);
      } else if (field.maxItems !== undefined && answer.length > field.maxItems) {
        issue("maxItems", field.maxItems);
      } else {
        values.push([question.id, [...answer]]);
      }
      continue;
    }
    if (answer.length !== 1) {
      issue("invalid");
      continue;
    }
    const raw = answer[0] as string;
    if (field.type === "boolean") {
      if (raw === "true" || raw === "false") values.push([question.id, raw === "true"]);
      else issue("option");
    } else if (field.type === "number" || field.type === "integer") {
      if (!raw.trim()) {
        if (field.required) issue("required");
      } else if (
        !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw.trim()) ||
        !Number.isFinite(Number(raw))
      ) {
        issue("number");
      } else if (field.type === "integer" && !Number.isSafeInteger(Number(raw))) {
        issue("integer");
      } else if (field.minimum !== undefined && Number(raw) < field.minimum) {
        issue("minimum", field.minimum);
      } else if (field.maximum !== undefined && Number(raw) > field.maximum) {
        issue("maximum", field.maximum);
      } else {
        values.push([question.id, Number(raw)]);
      }
    } else if (question.options) {
      if (question.options.some((option) => option.id === raw)) values.push([question.id, raw]);
      else issue("option");
    } else if (field.minLength !== undefined && Array.from(raw).length < field.minLength) {
      issue("minLength", field.minLength);
    } else if (field.maxLength !== undefined && Array.from(raw).length > field.maxLength) {
      issue("maxLength", field.maxLength);
    } else if (field.format && !validFormat(raw, field.format)) {
      issues.push({ field: question.id, code: "format", format: field.format });
    } else {
      values.push([question.id, raw]);
    }
  }
  for (const id of Object.keys(answers)) {
    if (!questions.some((question) => question.id === id))
      issues.push({ field: id, code: "invalid" });
  }
  return { content: Object.fromEntries(values), issues };
}

/** Re-validate at the adapter boundary before returning an MCP accept result. */
export function elicitationContent(schema: unknown, answers: Answers = {}): ElicitationContent {
  const parsed = elicitationForm(schema);
  if (parsed.form.errors?.length) throw new Error(parsed.form.errors.join("\n"));
  const result = validateElicitationAnswers(parsed.questions, answers);
  if (result.issues.length) {
    throw new Error(
      result.issues
        .map(
          (issue) =>
            `${issue.field}: ${issue.code}${issue.limit !== undefined ? ` ${issue.limit}` : ""}${issue.format ? ` ${issue.format}` : ""}`,
        )
        .join("\n"),
    );
  }
  return result.content;
}
