import { setTheme } from "nsh";
import theme from "../../theme.json";

export const STYLES = ["classic", "sand", "blue", "green"] as const;
export type ThemeStyle = typeof STYLES[number];
export type ThemeMode = "light" | "dark";
export type ThemeSelection = Record<ThemeMode, ThemeStyle>;

type ThemeTokens = typeof theme.cssVars.light;
type ThemePalette = Omit<ThemeTokens,
  | "sidebar-foreground" | "card-foreground" | "popover-foreground" | "secondary-foreground"
  | "secondary" | "muted" | "success" | "warning" | "destructive" | "destructive-foreground"
>;

// Style IDs are stored independently for the light and dark modes.
const PALETTES: Record<Exclude<ThemeStyle, "classic">, Record<ThemeMode, ThemePalette>> = {
  sand: {
    // Claude Code's orange on the warm neutrals in Anthropic's palette.
    light: {
      background: "#faf9f5",
      foreground: "#141413",
      sidebar: "#f0eee6",
      "panel-surface": "#f0eee6",
      "settings-surface": "#efede5",
      card: "#ffffff",
      popover: "#fffefa",
      composer: "#ffffff",
      "composer-status": "#e8e6dc",
      "message-user": "#efede5",
      "muted-surface": "#f0ede6",
      "muted-foreground": "#625f56",
      link: "#963b27",
      primary: "#9b422e",
      "primary-fill": "#d97757",
      "primary-foreground": "#201511",
      hover: "#e7e3d9",
      accent: "#f3ded4",
      "accent-foreground": "#7d3928",
      border: "#ddd9ce",
      input: "#c9c4b8",
      ring: "#a94e32",
    },
    dark: {
      background: "#141413",
      foreground: "#faf9f5",
      sidebar: "#10100f",
      "panel-surface": "#262522",
      "settings-surface": "#1c1b18",
      card: "#262522",
      popover: "#2e2c28",
      composer: "#262522",
      "composer-status": "#201f1c",
      "message-user": "#292823",
      "muted-surface": "#302e29",
      "muted-foreground": "#b0aea5",
      link: "#efaa91",
      primary: "#e2987e",
      "primary-fill": "#d97757",
      "primary-foreground": "#201511",
      hover: "#302c27",
      accent: "#4b3228",
      "accent-foreground": "#f2b6a1",
      border: "#383630",
      input: "#4b4840",
      ring: "#d97757",
    },
  },
  blue: {
    // GitHub Primer uses blue links and focus, plus green primary buttons.
    light: {
      background: "#ffffff",
      foreground: "#1f2328",
      sidebar: "#f6f8fa",
      "panel-surface": "#f6f8fa",
      "settings-surface": "#eef2f6",
      card: "#ffffff",
      popover: "#ffffff",
      composer: "#ffffff",
      "composer-status": "#eaeef2",
      "message-user": "#f1f4f7",
      "muted-surface": "#f6f8fa",
      "muted-foreground": "#59636e",
      link: "#0969da",
      primary: "#0550ae",
      "primary-fill": "#1f883d",
      "primary-foreground": "#ffffff",
      hover: "#e6ebf0",
      accent: "#ddf4ff",
      "accent-foreground": "#0550ae",
      border: "#d1d9e0",
      input: "#bec8d2",
      ring: "#0969da",
    },
    dark: {
      background: "#0d1117",
      foreground: "#f0f6fc",
      sidebar: "#010409",
      "panel-surface": "#242424",
      "settings-surface": "#0d1117",
      card: "#151b23",
      popover: "#1c2128",
      composer: "#151b23",
      "composer-status": "#1c2128",
      "message-user": "#1b232d",
      "muted-surface": "#1c2128",
      "muted-foreground": "#9198a1",
      link: "#4493f8",
      primary: "#58a6ff",
      "primary-fill": "#238636",
      "primary-foreground": "#ffffff",
      hover: "#222933",
      accent: "#1b3352",
      "accent-foreground": "#a5d6ff",
      border: "#3d444d",
      input: "#4b5562",
      ring: "#4493f8",
    },
  },
  green: {
    // Spotify's player surfaces and green controls, with a light companion.
    light: {
      background: "#f5f5f5",
      foreground: "#121212",
      sidebar: "#e5e5e5",
      "panel-surface": "#e5e5e5",
      "settings-surface": "#ededed",
      card: "#ffffff",
      popover: "#ffffff",
      composer: "#ffffff",
      "composer-status": "#e2e2e2",
      "message-user": "#e9e9e9",
      "muted-surface": "#eeeeee",
      "muted-foreground": "#535353",
      link: "#0e6734",
      primary: "#116d36",
      "primary-fill": "#1ed760",
      "primary-foreground": "#000000",
      hover: "#d8d8d8",
      accent: "#cdeed8",
      "accent-foreground": "#124426",
      border: "#d5d5d5",
      input: "#b3b3b3",
      ring: "#13783a",
    },
    dark: {
      background: "#121212",
      foreground: "#ffffff",
      sidebar: "#000000",
      "panel-surface": "#242424",
      "settings-surface": "#121212",
      card: "#1f1f1f",
      popover: "#282828",
      composer: "#1f1f1f",
      "composer-status": "#242424",
      "message-user": "#222222",
      "muted-surface": "#262626",
      "muted-foreground": "#b3b3b3",
      link: "#48de7e",
      primary: "#1ed760",
      "primary-fill": "#1ed760",
      "primary-foreground": "#000000",
      hover: "#2a2a2a",
      accent: "#26392d",
      "accent-foreground": "#74e3a0",
      border: "#292929",
      input: "#535353",
      ring: "#1ed760",
    },
  },
};

function readStyle(value?: string): ThemeStyle {
  return STYLES.find((style) => style === value) ?? "classic";
}

export function readTheme(values: ReadonlyMap<string, string>): ThemeSelection {
  return { light: readStyle(values.get("lightStyle")), dark: readStyle(values.get("darkStyle")) };
}

export function themeTokens(mode: ThemeMode, style: ThemeStyle): ThemeTokens {
  const base = theme.cssVars[mode];
  if (style === "classic") return base;
  const palette = PALETTES[style][mode];
  return {
    ...base,
    ...palette,
    "sidebar-foreground": palette.foreground,
    "card-foreground": palette.foreground,
    "popover-foreground": palette.foreground,
    "secondary-foreground": palette.foreground,
    secondary: palette["muted-surface"],
    muted: palette["muted-surface"],
  };
}

export function applyTheme(selection: ThemeSelection) {
  setTheme({ cssVars: {
    theme: theme.cssVars.theme,
    light: themeTokens("light", selection.light),
    dark: themeTokens("dark", selection.dark),
  } });
}
