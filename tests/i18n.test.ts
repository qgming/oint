import { afterEach, expect, test } from "nsh/test";
import { applyLanguage, languageRevision, shouldApplyStartupLanguage } from "../src/i18n";

afterEach(() => { applyLanguage("zh-CN"); });

test("a language selected after the startup read wins over stale saved preferences", () => {
  const revision = languageRevision();
  expect(shouldApplyStartupLanguage(revision, false)).toBe(true);
  applyLanguage("en");
  expect(shouldApplyStartupLanguage(revision, false)).toBe(false);
  expect(shouldApplyStartupLanguage(languageRevision(), true)).toBe(false);
});
