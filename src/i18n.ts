import { locale, localeSettings } from "nsh";
import { setLocale } from "nsh/i18n";

export { addTranslations, availableLocales, setLocale, t } from "nsh/i18n";
export { locale, localeSettings } from "nsh";
export type { LocaleTag, TranslationKey } from "nsh/i18n";

export type Language = "zh" | "en";
export type LanguagePreference = "system" | "zh-CN" | "en";

/** Workbench preference key holding the user's language choice. */
export const LANGUAGE_PREFERENCE = "language";
export const LANGUAGE_PREFERENCES: readonly LanguagePreference[] = ["system", "zh-CN", "en"];

let forcedLanguage: Language | null = null;
let languagePreferenceRevision = 0;

/**
 * The language the app's text actually shows in: an explicit in-app choice,
 * else the first preferred language with translations (nsh's `t` fallback),
 * else the display locale.
 */
export function currentLanguage(): Language {
  // Read the reactive locale before any early return so text that calls this
  // updates when the user changes the system language or the in-app choice.
  const display = locale().toLowerCase();
  if (forcedLanguage) return forcedLanguage;
  for (const language of localeSettings().languages) {
    const tag = language.toLowerCase();
    if (tag === "zh" || tag.startsWith("zh-")) return "zh";
    if (tag === "en" || tag.startsWith("en-")) return "en";
  }
  return display.startsWith("zh") ? "zh" : "en";
}

/** Applies a saved language preference; `system` follows the device again. */
export function applyLanguage(preference: string | null | undefined): LanguagePreference {
  languagePreferenceRevision += 1;
  if (preference === "zh-CN" || preference === "en") {
    forcedLanguage = preference === "zh-CN" ? "zh" : "en";
    setLocale(preference);
    return preference;
  }
  forcedLanguage = null;
  setLocale(null);
  return "system";
}

export function languageRevision(): number {
  return languagePreferenceRevision;
}

export function shouldApplyStartupLanguage(revision: number, touched: boolean): boolean {
  return !touched && revision === languagePreferenceRevision;
}
