import { isThemeStyle } from "@/shared/themes";
import type { WorkbenchSettings } from "@/shared/workbench";
import { selectedThemeStyle } from "./themes";
import { applyWorkbenchTheme } from "./useWorkbenchTheme";

export type WorkbenchAppearance = Pick<WorkbenchSettings, "theme" | "themeStyles" | "language">;

const appearanceKey = "oint.workbench.appearance";

export function readWorkbenchAppearance(): WorkbenchAppearance {
  const fallback: WorkbenchAppearance = { theme: "system", language: "zh-CN" };
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(appearanceKey) ?? "null");
    if (typeof saved !== "object" || saved === null || Array.isArray(saved)) return fallback;
    const value = saved as Record<string, unknown>;
    const styles = value.themeStyles;
    const palette =
      typeof styles === "object" && styles !== null && !Array.isArray(styles)
        ? (styles as Record<string, unknown>)
        : {};
    return {
      theme: value.theme === "light" || value.theme === "dark" ? value.theme : "system",
      language: value.language === "en-US" ? "en-US" : "zh-CN",
      themeStyles: {
        ...(isThemeStyle(palette.light) ? { light: palette.light } : {}),
        ...(isThemeStyle(palette.dark) ? { dark: palette.dark } : {}),
      },
    };
  } catch {
    return fallback;
  }
}

export function rememberWorkbenchAppearance(settings: WorkbenchAppearance): void {
  try {
    localStorage.setItem(
      appearanceKey,
      JSON.stringify({
        theme: settings.theme,
        language: settings.language,
        themeStyles: settings.themeStyles,
      }),
    );
  } catch {
    // Appearance remains usable when optional browser storage is unavailable.
  }
}

/** Apply cached appearance before React's first paint; the host remains authoritative. */
export function initializeWorkbenchAppearance(): void {
  const settings = readWorkbenchAppearance();
  const mode =
    settings.theme === "system"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"
      : settings.theme;
  applyWorkbenchTheme(mode, selectedThemeStyle(settings, mode));
  document.documentElement.lang = settings.language;
}
