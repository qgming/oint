import type { CSSProperties } from "react";
import { isThemeStyle, type ThemeMode, type ThemeStyle } from "@/shared/themes";
import type { WorkbenchSettings } from "@/shared/workbench";

type ThemeColor =
  | "bg"
  | "panel"
  | "sidebar"
  | "soft"
  | "text"
  | "muted"
  | "line"
  | "accent"
  | "accent-soft"
  | "accent-text"
  | "on-accent"
  | "accent-hover"
  | "selection"
  | "scrollbar"
  | "scrollbar-hover";

type ThemePalette = Record<ThemeColor, string>;
type ThemeVariables = CSSProperties & Record<`--wb-${string}`, string>;

// Previews, the workspace and the terminal all use these same surface colors.
// Status, diff and syntax colors keep their meanings across palette changes.
export const THEME_PALETTES: Record<ThemeStyle, Record<ThemeMode, ThemePalette>> = {
  classic: {
    light: {
      bg: "#fafafa",
      panel: "#ffffff",
      sidebar: "#f5f5f5",
      soft: "#ededed",
      text: "#262626",
      muted: "#6b6b6b",
      line: "#e3e3e3",
      accent: "#262626",
      "accent-soft": "#e9e9e9",
      "accent-text": "#262626",
      "on-accent": "#fafafa",
      "accent-hover": "#404040",
      selection: "#d8d8d8",
      scrollbar: "#b8b8b8",
      "scrollbar-hover": "#909090",
    },
    dark: {
      bg: "#171717",
      panel: "#222222",
      sidebar: "#1c1c1c",
      soft: "#292929",
      text: "#eeeeee",
      muted: "#aaaaaa",
      line: "#333333",
      accent: "#eeeeee",
      "accent-soft": "#303030",
      "accent-text": "#eeeeee",
      "on-accent": "#171717",
      "accent-hover": "#d4d4d4",
      selection: "#3a3a3a",
      scrollbar: "#555555",
      "scrollbar-hover": "#777777",
    },
  },
  blue: {
    light: {
      bg: "#f5f8fc",
      panel: "#ffffff",
      sidebar: "#eaf0f8",
      soft: "#e4ebf5",
      text: "#25344b",
      muted: "#5c6b82",
      line: "#d3deed",
      accent: "#3765a4",
      "accent-soft": "#e0eafb",
      "accent-text": "#315b96",
      "on-accent": "#ffffff",
      "accent-hover": "#2d558b",
      selection: "#d3e2f7",
      scrollbar: "#a6b7ce",
      "scrollbar-hover": "#8199b8",
    },
    dark: {
      bg: "#151c28",
      panel: "#1d2736",
      sidebar: "#192230",
      soft: "#253246",
      text: "#dfe8f7",
      muted: "#a5b4ca",
      line: "#33445b",
      accent: "#8cb4ee",
      "accent-soft": "#263b59",
      "accent-text": "#b1ccf4",
      "on-accent": "#152034",
      "accent-hover": "#a6c6f3",
      selection: "#354e70",
      scrollbar: "#4b6180",
      "scrollbar-hover": "#657e9e",
    },
  },
  green: {
    light: {
      bg: "#f4f8f5",
      panel: "#ffffff",
      sidebar: "#eaf1ec",
      soft: "#e1ece5",
      text: "#263c31",
      muted: "#586b60",
      line: "#cfded4",
      accent: "#34755a",
      "accent-soft": "#e0eee5",
      "accent-text": "#2d674e",
      "on-accent": "#ffffff",
      "accent-hover": "#2a6049",
      selection: "#cce4d5",
      scrollbar: "#a4bcad",
      "scrollbar-hover": "#7e9e8a",
    },
    dark: {
      bg: "#151e1a",
      panel: "#1d2a23",
      sidebar: "#19251e",
      soft: "#26382d",
      text: "#e2eee6",
      muted: "#a6bcae",
      line: "#334c3d",
      accent: "#8cbaa3",
      "accent-soft": "#294334",
      "accent-text": "#a8ceb9",
      "on-accent": "#17261d",
      "accent-hover": "#a3cbb5",
      selection: "#375b47",
      scrollbar: "#4c6c59",
      "scrollbar-hover": "#668970",
    },
  },
  sand: {
    light: {
      bg: "#faf7f2",
      panel: "#fffdf9",
      sidebar: "#f1eae0",
      soft: "#ebe3d7",
      text: "#45362a",
      muted: "#756352",
      line: "#dfd3c3",
      accent: "#8b6342",
      "accent-soft": "#eee1d1",
      "accent-text": "#7c5739",
      "on-accent": "#ffffff",
      "accent-hover": "#735136",
      selection: "#e6d5bf",
      scrollbar: "#c2ad93",
      "scrollbar-hover": "#a78d70",
    },
    dark: {
      bg: "#211c18",
      panel: "#2c251e",
      sidebar: "#272019",
      soft: "#362c23",
      text: "#efe5d9",
      muted: "#c0ad97",
      line: "#4b3c2e",
      accent: "#d3ad86",
      "accent-soft": "#473626",
      "accent-text": "#e3c4a3",
      "on-accent": "#2a2017",
      "accent-hover": "#e1c2a0",
      selection: "#5a432e",
      scrollbar: "#705a43",
      "scrollbar-hover": "#907455",
    },
  },
};

export function selectedThemeStyle(
  settings: Pick<WorkbenchSettings, "themeStyles">,
  mode: ThemeMode,
): ThemeStyle {
  const style = settings.themeStyles?.[mode];
  return isThemeStyle(style) ? style : "classic";
}

export function themeVariables(mode: ThemeMode, style: ThemeStyle): ThemeVariables {
  return Object.fromEntries(
    Object.entries(THEME_PALETTES[style][mode]).map(([key, value]) => [`--wb-${key}`, value]),
  ) as ThemeVariables;
}
