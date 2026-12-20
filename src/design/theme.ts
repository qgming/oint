import { setTheme } from "nsh";
import theme from "../../theme.json";

export const STYLES = ["classic", "blue", "green", "sand"] as const;
export type ThemeStyle = typeof STYLES[number];
export type ThemeMode = "light" | "dark";
export type ThemeSelection = Record<ThemeMode, ThemeStyle>;

export const PALETTES = {
  classic: {
    light: {
      bg: "#fafafa",
      panel: "#ffffff",
      sidebar: "#f5f5f5",
      soft: "#ededed",
      ring: "#a8a8a8",
      text: "#262626",
      muted: "#6b6b6b",
      line: "#e3e3e3",
      accent: "#262626",
      "accent-soft": "#e9e9e9",
      "accent-text": "#262626",
      "on-accent": "#fafafa",
    },
    dark: {
      bg: "#171717",
      panel: "#222222",
      sidebar: "#1c1c1c",
      soft: "#292929",
      ring: "#666666",
      text: "#eeeeee",
      muted: "#aaaaaa",
      line: "#333333",
      accent: "#eeeeee",
      "accent-soft": "#303030",
      "accent-text": "#eeeeee",
      "on-accent": "#171717",
    },
  },
  blue: {
    light: {
      bg: "#f5f8fc",
      panel: "#ffffff",
      sidebar: "#eaf0f8",
      soft: "#e4ebf5",
      ring: "#9aabc3",
      text: "#25344b",
      muted: "#5c6b82",
      line: "#d3deed",
      accent: "#3765a4",
      "accent-soft": "#e0eafb",
      "accent-text": "#315b96",
      "on-accent": "#ffffff",
    },
    dark: {
      bg: "#151c28",
      panel: "#1d2736",
      sidebar: "#192230",
      soft: "#253246",
      ring: "#51647f",
      text: "#dfe8f7",
      muted: "#a5b4ca",
      line: "#33445b",
      accent: "#8cb4ee",
      "accent-soft": "#263b59",
      "accent-text": "#b1ccf4",
      "on-accent": "#152034",
    },
  },
  green: {
    light: {
      bg: "#f4f8f5",
      panel: "#ffffff",
      sidebar: "#eaf1ec",
      soft: "#e1ece5",
      ring: "#9eb5a6",
      text: "#263c31",
      muted: "#586b60",
      line: "#cfded4",
      accent: "#34755a",
      "accent-soft": "#e0eee5",
      "accent-text": "#2d674e",
      "on-accent": "#ffffff",
    },
    dark: {
      bg: "#151e1a",
      panel: "#1d2a23",
      sidebar: "#19251e",
      soft: "#26382d",
      ring: "#52675a",
      text: "#e2eee6",
      muted: "#a6bcae",
      line: "#334c3d",
      accent: "#8cbaa3",
      "accent-soft": "#294334",
      "accent-text": "#a8ceb9",
      "on-accent": "#17261d",
    },
  },
  sand: {
    light: {
      bg: "#faf7f2",
      panel: "#fffdf9",
      sidebar: "#f1eae0",
      soft: "#ebe3d7",
      ring: "#b7a38a",
      text: "#45362a",
      muted: "#756352",
      line: "#dfd3c3",
      accent: "#8b6342",
      "accent-soft": "#eee1d1",
      "accent-text": "#7c5739",
      "on-accent": "#ffffff",
    },
    dark: {
      bg: "#211c18",
      panel: "#2c251e",
      sidebar: "#272019",
      soft: "#362c23",
      ring: "#766352",
      text: "#efe5d9",
      muted: "#c0ad97",
      line: "#4b3c2e",
      accent: "#d3ad86",
      "accent-soft": "#473626",
      "accent-text": "#e3c4a3",
      "on-accent": "#2a2017",
    },
  },
};

function readStyle(value?: string): ThemeStyle {
  return STYLES.find((style) => style === value) ?? "classic";
}

export function readTheme(values: ReadonlyMap<string, string>): ThemeSelection {
  return { light: readStyle(values.get("lightStyle")), dark: readStyle(values.get("darkStyle")) };
}

function tokens(mode: ThemeMode, style: ThemeStyle) {
  const palette = PALETTES[style][mode];
  return {
    ...theme.cssVars[mode],
    background: palette.bg,
    foreground: palette.text,
    sidebar: palette.sidebar,
    "sidebar-foreground": palette.text,
    card: palette.panel,
    "card-foreground": palette.text,
    popover: palette.panel,
    "popover-foreground": palette.text,
    primary: palette.accent,
    "primary-foreground": palette["on-accent"],
    secondary: palette.soft,
    "secondary-foreground": palette.text,
    muted: palette.soft,
    "muted-surface": mode === "light" ? palette.soft : palette.soft + "4d",
    "muted-foreground": palette.muted,
    accent: palette["accent-soft"],
    "accent-foreground": palette["accent-text"],
    border: palette.line,
    input: palette.line,
    ring: palette.ring,
  };
}

export function applyTheme(selection: ThemeSelection) {
  setTheme({ cssVars: {
    theme: theme.cssVars.theme,
    light: tokens("light", selection.light),
    dark: tokens("dark", selection.dark),
  } });
}
