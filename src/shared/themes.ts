export const THEME_STYLES = ["classic", "blue", "green", "sand"] as const;

export type ThemeStyle = (typeof THEME_STYLES)[number];
export type ThemeMode = "light" | "dark";

export function isThemeStyle(value: unknown): value is ThemeStyle {
  return typeof value === "string" && THEME_STYLES.some((style) => style === value);
}
