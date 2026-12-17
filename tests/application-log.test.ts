import { expect, test } from "nsh/test";
import { applicationLogTail } from "../src/settings/application-log";

const MAX_LOG_BYTES = 512 * 1024;
const encoder = new TextEncoder();

test("short and empty logs are preserved without truncation", () => {
  const text = "2026-12-17 INFO app: 应用已启动\n";
  expect(applicationLogTail(encoder.encode(text))).toEqual({ content: text, truncated: false });
  expect(applicationLogTail(new Uint8Array())).toEqual({ content: "", truncated: false });
});

test("large logs drop partial leading lines and preserve the latest complete entry", () => {
  const latest = "2026-12-17 INFO app: 这是最后一条完整的应用日志记录\n";
  const bytes = encoder.encode("earlier log ".repeat(MAX_LOG_BYTES / 8) + "\r\n" + latest);
  expect(applicationLogTail(bytes)).toEqual({ content: latest, truncated: true });
});

test("a truncation boundary at the start of a line retains that entire line", () => {
  const latest = "x".repeat(MAX_LOG_BYTES - 1) + "\n";
  const bytes = encoder.encode("earlier log\n" + latest);
  expect(applicationLogTail(bytes)).toEqual({ content: latest, truncated: true });
});

for (const ending of ["", "\n"]) {
  test("long single-line UTF-8 logs remain readable with ending " + JSON.stringify(ending), () => {
    const bytes = encoder.encode("😀中文".repeat(Math.ceil(MAX_LOG_BYTES / 10) + 100) + ending);
    const tail = applicationLogTail(bytes);
    expect(tail.truncated).toBe(true);
    expect(tail.content.length).toBeGreaterThan(0);
    expect(tail.content).not.toContain("\ufffd");
    expect(tail.content.endsWith("😀中文" + ending)).toBe(true);
    expect(encoder.encode(tail.content).byteLength).toBeLessThanOrEqual(MAX_LOG_BYTES);
  });
}
