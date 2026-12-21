import { expect, test } from "nsh/test";
import { utf8Bytes } from "../src/utf8";

const encoder = new TextEncoder();

test("UTF-8 byte lengths match TextEncoder for ASCII and Unicode strings", () => {
  for (const value of [
    "",
    "ASCII",
    "x".repeat(8_192),
    "中文",
    "🙂",
    "a\ud800z",
    "a\udc00z",
    "é",
  ]) {
    expect(utf8Bytes(value)).toBe(encoder.encode(value).length);
  }
});
