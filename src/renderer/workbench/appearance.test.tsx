import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  initializeWorkbenchAppearance,
  readWorkbenchAppearance,
  rememberWorkbenchAppearance,
} from "./appearance";

const appearanceKey = "oint.workbench.appearance";

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.restoreAllMocks();
  document.documentElement.classList.remove("dark");
  document.documentElement.removeAttribute("style");
  document.documentElement.removeAttribute("lang");
  delete document.documentElement.dataset.themeStyle;
});

describe("startup appearance", () => {
  it.each([null, "invalid JSON", "null", "[]", "42"])(
    "starts with the system theme and Chinese when the cache is unusable: %j",
    (cache) => {
      if (cache !== null) localStorage.setItem(appearanceKey, cache);
      expect(readWorkbenchAppearance()).toEqual({ theme: "system", language: "zh-CN" });
    },
  );

  it("restores valid palettes while discarding unknown appearance values and other settings", () => {
    localStorage.setItem(
      appearanceKey,
      JSON.stringify({
        theme: "sepia",
        language: "fr-FR",
        themeStyles: { light: "unknown", dark: "blue" },
        backends: { claude: { executable: "D:\\private\\claude.cmd" } },
      }),
    );
    expect(readWorkbenchAppearance()).toEqual({
      theme: "system",
      language: "zh-CN",
      themeStyles: { dark: "blue" },
    });
  });

  it("stores only theme, palettes and language when given a larger settings object", () => {
    const settings = {
      theme: "dark" as const,
      language: "en-US" as const,
      themeStyles: { light: "sand" as const, dark: "blue" as const },
      backends: { claude: { executable: "D:\\private\\claude.cmd", model: "private-model" } },
      tools: { delegation: false },
      token: "fixture-secret",
    };
    rememberWorkbenchAppearance(settings);
    expect(JSON.parse(localStorage.getItem(appearanceKey)!)).toEqual({
      theme: "dark",
      language: "en-US",
      themeStyles: { light: "sand", dark: "blue" },
    });
    expect(readWorkbenchAppearance()).toEqual({
      theme: "dark",
      language: "en-US",
      themeStyles: { light: "sand", dark: "blue" },
    });
  });

  it("applies the cached dark palette and language before React mounts", () => {
    localStorage.setItem(
      appearanceKey,
      JSON.stringify({
        theme: "dark",
        language: "en-US",
        themeStyles: { light: "sand", dark: "blue" },
      }),
    );
    initializeWorkbenchAppearance();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.dataset.themeStyle).toBe("blue");
    expect(document.documentElement.style.getPropertyValue("--wb-bg")).toBe("#151c28");
    expect(document.documentElement.lang).toBe("en-US");
  });

  it("uses the OS dark theme before React mounts when no cache exists", () => {
    const originalMatchMedia = window.matchMedia;
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...originalMatchMedia(query),
      matches: query === "(prefers-color-scheme: dark)",
    }));
    initializeWorkbenchAppearance();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.dataset.themeStyle).toBe("classic");
    expect(document.documentElement.style.getPropertyValue("--wb-bg")).toBe("#171717");
    expect(document.documentElement.lang).toBe("zh-CN");
    expect(localStorage.getItem(appearanceKey)).toBeNull();
  });

  it("keeps startup usable when browser storage is unavailable", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("Storage unavailable");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Storage unavailable");
    });
    expect(readWorkbenchAppearance()).toEqual({ theme: "system", language: "zh-CN" });
    expect(() => rememberWorkbenchAppearance({ theme: "dark", language: "en-US" })).not.toThrow();
    expect(() => initializeWorkbenchAppearance()).not.toThrow();
    expect(document.documentElement.lang).toBe("zh-CN");
  });
});
