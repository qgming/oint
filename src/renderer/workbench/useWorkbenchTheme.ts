import { useLayoutEffect, useSyncExternalStore } from "react";
import type { ThemeMode, ThemeStyle } from "@/shared/themes";
import type { WorkbenchSettings } from "@/shared/workbench";
import { selectedThemeStyle, themeVariables } from "./themes";

const darkQuery = "(prefers-color-scheme: dark)";

function subscribeSystemTheme(onChange: () => void) {
  const media = window.matchMedia(darkQuery);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function systemIsDark() {
  return window.matchMedia(darkQuery).matches;
}

export function applyWorkbenchTheme(mode: ThemeMode, style: ThemeStyle) {
  const root = document.documentElement;
  root.classList.toggle("dark", mode === "dark");
  for (const [key, value] of Object.entries(themeVariables(mode, style)))
    root.style.setProperty(key, String(value));
  root.dataset.themeStyle = style;
}

export function useWorkbenchTheme(
  settings: Pick<WorkbenchSettings, "theme" | "themeStyles">,
): ThemeMode {
  const systemDark = useSyncExternalStore(subscribeSystemTheme, systemIsDark);
  const mode = settings.theme === "system" ? (systemDark ? "dark" : "light") : settings.theme;
  const style = selectedThemeStyle(settings, mode);
  useLayoutEffect(() => applyWorkbenchTheme(mode, style), [mode, style]);
  return mode;
}
