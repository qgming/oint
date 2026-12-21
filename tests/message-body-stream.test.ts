import { expect, test } from "nsh/test";
import { canRetainLoadedBody } from "../src/conversation/timeline/message-body";

test("stream appends and metadata-only updates retain loaded bodies while replacements reset them", () => {
  const previous = "token".repeat(3_000);
  const appended = previous + "next stream chunk";
  const replacement = "replacement" + "other".repeat(3_000);
  expect(canRetainLoadedBody("message-1", "message-1", 40_000, 40_018, previous, appended)).toBe(true);
  expect(canRetainLoadedBody("message-1", "message-1", 40_000, 40_018, previous, previous)).toBe(true);
  expect(canRetainLoadedBody("message-1", "message-1", 40_000, 40_000, previous, previous)).toBe(true);
  expect(canRetainLoadedBody("message-1", "message-1", 40_000, 40_018, previous, replacement)).toBe(false);
  expect(canRetainLoadedBody("message-1", "message-2", 40_000, 40_018, previous, appended)).toBe(false);
  expect(canRetainLoadedBody("message-1", "message-1", 40_000, 10_000, previous, previous.slice(0, 10_000))).toBe(false);
});
