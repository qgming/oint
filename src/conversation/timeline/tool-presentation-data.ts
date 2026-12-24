const MAX_PARSE_TEXT = 30 * 1024 * 1024;

export function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

export function outputRecord(value: unknown): Record<string, unknown> | undefined {
  return record(record(value)?.tool_use_result) ?? record(value);
}

export function field(value: unknown, ...names: string[]): string {
  const fields = record(value);
  for (const name of names) {
    if (typeof fields?.[name] === "string") return fields[name] as string;
  }
  return "";
}

export function nonEmptyField(value: unknown, ...names: string[]): string {
  for (const name of names) {
    const content = field(value, name);
    if (content.trim()) return content;
  }
  return "";
}

export function numberField(value: unknown, ...names: string[]): number | undefined {
  const fields = record(value);
  for (const name of names) {
    if (typeof fields?.[name] === "number" && Number.isFinite(fields[name])) return fields[name] as number;
  }
  return undefined;
}

export function text(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  try { return JSON.stringify(value, null, 2) ?? String(value); } catch { return String(value); }
}

export function parse(value: string): unknown {
  if (value.length > MAX_PARSE_TEXT) return value;
  const trimmed = value.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return value;
  try { return JSON.parse(trimmed); } catch { return value; }
}

export function contentItemText(item: unknown): string {
  const direct = field(item, "text");
  if (direct) return direct;
  const nested = record(item)?.content;
  return field(nested, "text") || field(nested, "content");
}

export function contentTexts(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      const content = contentItemText(item);
      return content ? [content] : [];
    });
  }
  const single = contentItemText(value);
  return single ? [single] : [];
}

/** Unwraps structured tool output across the supported CLI transports. */
export function structuredOutput(value: unknown): Record<string, unknown> | undefined {
  let current = value;
  for (let depth = 0; depth < 6; depth += 1) {
    if (typeof current === "string") {
      if (!current.trim() || current.length > MAX_PARSE_TEXT) return undefined;
      const parsed = parse(current);
      if (parsed === current) return undefined;
      current = parsed;
      continue;
    }
    if (Array.isArray(current)) {
      const blocks = contentTexts(current);
      if (blocks.length) { current = blocks.join("\n"); continue; }
      return undefined;
    }
    const fields = record(current);
    if (!fields) return undefined;
    const wrapped = record(fields.tool_use_result);
    if (wrapped) { current = wrapped; continue; }
    if (Array.isArray(fields.content) && !("results" in fields) && !("warnings" in fields) && !("characters" in fields)) {
      const blocks = contentTexts(fields.content);
      if (blocks.length) { current = blocks.join("\n"); continue; }
    }
    return fields;
  }
  return record(current);
}

export function managedOutput(value: unknown): Record<string, unknown> | undefined {
  const fields = outputRecord(value);
  const content = Array.isArray(value) ? value : fields?.content;
  for (const contentText of contentTexts(content)) {
    const body = record(parse(contentText));
    if (body) return body;
  }
  return fields;
}

export function rawTextContent(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return contentTexts(value).join("\n");
  const fields = record(value);
  if (!fields) return "";
  const wrapped = record(fields.tool_use_result);
  if (wrapped) return rawTextContent(wrapped);
  if (Array.isArray(fields.content)) return contentTexts(fields.content).join("\n");
  if (typeof fields.text === "string") return fields.text;
  if (fields.content !== undefined) return rawTextContent(fields.content);
  return "";
}
