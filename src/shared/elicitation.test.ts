import { describe, expect, it } from "vitest";
import {
  elicitationContent,
  elicitationForm,
  initialElicitationAnswers,
  validateElicitationAnswers,
} from "./elicitation";

const schema = {
  type: "object",
  required: ["name", "count", "enabled", "flavor", "flags"],
  properties: {
    name: {
      type: "string",
      title: "Display name",
      description: "Keep capitalization and surrounding spaces",
      default: "Oint",
      minLength: 2,
      maxLength: 12,
    },
    count: { type: "integer", default: 2, minimum: 1, maximum: 5 },
    ratio: { type: "number", minimum: -1, maximum: 1 },
    enabled: { type: "boolean", default: false },
    flavor: {
      type: "string",
      oneOf: [
        { const: "dark", title: "Dark roast" },
        { const: "light", title: "Light roast" },
      ],
      default: "dark",
    },
    flags: {
      type: "array",
      items: {
        anyOf: [
          { const: "a", title: "Alpha" },
          { const: "b", title: "Beta" },
        ],
      },
      minItems: 1,
      maxItems: 2,
      default: ["b"],
    },
    optional: { type: "string" },
  },
};

describe("native MCP elicitation schemas", () => {
  it("preserves native titles, descriptions, choices, constraints, defaults and real result types", () => {
    const form = elicitationForm(schema);
    expect(form.form).toEqual({});
    expect(form.questions.find((question) => question.id === "name")).toEqual({
      id: "name",
      label: "Display name",
      description: "Keep capitalization and surrounding spaces",
      field: { type: "string", required: true, default: "Oint", minLength: 2, maxLength: 12 },
    });
    expect(form.questions.find((question) => question.id === "flavor")?.options).toEqual([
      { id: "dark", label: "Dark roast" },
      { id: "light", label: "Light roast" },
    ]);
    const answers = initialElicitationAnswers(form.questions);
    expect(answers).toEqual({
      name: ["Oint"],
      count: ["2"],
      enabled: ["false"],
      flavor: ["dark"],
      flags: ["b"],
    });
    expect(elicitationContent(schema, { ...answers, ratio: ["0.5"], name: [" Oint "] })).toEqual({
      name: " Oint ",
      count: 2,
      ratio: 0.5,
      enabled: false,
      flavor: "dark",
      flags: ["b"],
    });
    expect(elicitationContent(schema, answers)).not.toHaveProperty("optional");
    expect(elicitationContent(schema, { ...answers, optional: [""] })).toHaveProperty(
      "optional",
      "",
    );
  });

  it("handles legacy enum titles, plain multi-enums, nullable Codex metadata and empty enum ids", () => {
    const native = {
      type: "object",
      $schema: null,
      required: null,
      properties: {
        choice: { type: "string", enum: ["", "id"], enumNames: ["Empty", "Named"], default: null },
        tags: { type: "array", items: { type: "string", enum: ["a", "b"] }, default: [] },
        note: { type: "string", title: null, description: null, minLength: null, format: null },
      },
    };
    const form = elicitationForm(native);
    expect(form.form).toEqual({});
    expect(form.questions[0]?.options).toEqual([
      { id: "", label: "Empty" },
      { id: "id", label: "Named" },
    ]);
    expect(initialElicitationAnswers(form.questions)).toEqual({ tags: [] });
    expect(elicitationContent(native, { choice: [""], tags: ["b"] })).toEqual({
      choice: "",
      tags: ["b"],
    });
  });

  it.each([
    { type: "object", properties: { nested: { type: "object", properties: {} } } },
    { type: "object", properties: { text: { type: "string", pattern: "^[a-z]+$" } } },
    { type: "object", properties: { text: { type: "string", enum: [1, 2] } } },
    { type: "object", properties: { text: { type: "string", oneOf: [{ const: "id" }] } } },
    { type: "object", properties: { list: { type: "array", items: { type: "number" } } } },
    { type: "object", properties: {}, required: ["missing"] },
    { type: "object", properties: { n: { type: "integer", minimum: 5, maximum: 1 } } },
    { type: "object", properties: { s: { type: "string", enum: ["a", "b"], enumNames: ["A"] } } },
    { type: "object", properties: { s: { type: "string", enum: ["a", "a"] } } },
    { type: "object", properties: { n: { type: "number", multipleOf: 2 } } },
    { type: "object", properties: { b: { type: "boolean", default: "false" } } },
    { type: "object", properties: { s: { type: "string", minLength: -1 } } },
    { type: "object", properties: {}, additionalProperties: false },
    { type: "object", properties: {}, $defs: { Unknown: {} } },
    {},
  ])("explicitly blocks unsupported or invalid form schemas: %j", (invalid) => {
    const form = elicitationForm(invalid);
    expect(form.form.errors?.length).toBeGreaterThan(0);
    expect(form.form.errors?.every((error) => error.startsWith("requestedSchema"))).toBe(true);
    expect(() => elicitationContent(invalid)).toThrow();
  });

  it("does not synthesize missing optional booleans/numbers or required values from schema defaults", () => {
    const native = {
      type: "object",
      properties: {
        enabled: { type: "boolean", default: false },
        number: { type: "number", default: 10 },
      },
    };
    expect(elicitationContent(native, {})).toEqual({});
    expect(elicitationContent(native, { number: [""] })).toEqual({});
    expect(elicitationContent(native, { enabled: ["false"], number: ["0"] })).toEqual({
      enabled: false,
      number: 0,
    });
    expect(() => elicitationContent(schema, {})).toThrow("count: required");
  });

  it.each([
    ["count", ["1.2"], "integer"],
    ["count", ["9007199254740993"], "integer"],
    ["count", ["0"], "minimum"],
    ["count", ["6"], "maximum"],
    ["count", ["NaN"], "number"],
    ["count", ["Infinity"], "number"],
    ["count", ["0xff"], "number"],
    ["count", ["1", "2"], "invalid"],
    ["count", [""], "required"],
    ["enabled", ["no"], "option"],
    ["enabled", [""], "option"],
    ["flavor", ["Dark roast"], "option"],
    ["flags", ["not-an-id"], "option"],
    ["flags", [], "minItems"],
    ["flags", ["a", "b", "a"], "maxItems"],
    ["name", ["a"], "minLength"],
    ["name", ["0123456789012"], "maxLength"],
    ["unexpected", ["x"], "invalid"],
  ])("validates %s %j without lossy conversion", (id, value, code) => {
    const form = elicitationForm(schema);
    const answers = { ...initialElicitationAnswers(form.questions), [id as string]: value };
    const result = validateElicitationAnswers(form.questions, answers as Record<string, string[]>);
    expect(result.issues).toContainEqual(expect.objectContaining({ field: id, code }));
    expect(() => elicitationContent(schema, answers as Record<string, string[]>)).toThrow(
      `${id}: ${code}`,
    );
  });

  it("rejects malformed answer structures rather than coercing them", () => {
    const form = elicitationForm(schema);
    const answers = initialElicitationAnswers(form.questions);
    for (const value of [false, "false", [false], null, {}, [1]]) {
      expect(
        validateElicitationAnswers(form.questions, { ...answers, enabled: value } as never).issues,
      ).toContainEqual({ field: "enabled", code: "invalid" });
    }
  });

  it.each([
    ["email", "reader@example.com", "missing-at"],
    ["uri", "urn:example:animal:ferret", "relative/path"],
    ["date", "2024-02-29", "2023-02-29"],
    ["date-time", "2024-02-29T12:30:00+08:00", "2023-02-29T12:30:00Z"],
  ])("enforces the native %s string format", (format, valid, invalid) => {
    const native = { type: "object", properties: { value: { type: "string", format } } };
    expect(elicitationContent(native, { value: [valid] })).toEqual({ value: valid });
    expect(() => elicitationContent(native, { value: [invalid] })).toThrow(
      `value: format ${format}`,
    );
  });

  it("uses JSON Schema string length in Unicode code points, not UTF-16 units", () => {
    const native = {
      type: "object",
      properties: { value: { type: "string", minLength: 1, maxLength: 1 } },
    };
    expect(elicitationContent(native, { value: ["🦊"] })).toEqual({ value: "🦊" });
  });

  it("preserves arbitrary native property ids, including object prototype names", () => {
    const native = JSON.parse(
      '{"type":"object","required":["__proto__","constructor"],"properties":{"__proto__":{"type":"string"},"constructor":{"type":"boolean","default":false}}}',
    );
    const form = elicitationForm(native);
    expect(form.form).toEqual({});
    expect(form.questions.map((question) => question.id)).toEqual(["__proto__", "constructor"]);
    const answer = Object.fromEntries([
      ["__proto__", ["preserved"]],
      ["constructor", ["false"]],
    ]);
    const content = elicitationContent(native, answer);
    expect(Object.keys(content)).toEqual(["__proto__", "constructor"]);
    expect(Object.getOwnPropertyDescriptor(content, "__proto__")?.value).toBe("preserved");
    expect(Object.getOwnPropertyDescriptor(content, "constructor")?.value).toBe(false);
    expect(Object.getPrototypeOf(content)).toBe(Object.prototype);
  });
});
