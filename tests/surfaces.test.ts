import { expect, open, test } from "nsh/test";
import { projectFileLink } from "../src/conversation/timeline/markdown-view";
import { panelSizes } from "../src/design/layout";
import { STYLES, themeTokens, type ThemeMode } from "../src/design/theme";
import { createProjectAndSession, fakeWorkbench, openApp } from "./workbench";

test("theme selection persists independent light and dark styles", async () => {
  const { app, model } = await openApp();
  await app.press("id:navigation-settings");
  await app.press("id:settings-appearance-light");
  await app.waitUntil(() => model.uiPreferences.get("appearance") === "light");
  const defaults = themeTokens("light", "classic");
  expect(app.viewStyle("id:theme-classic")?.borderWidths).toBeFalsy();
  expect(app.viewStyle("id:theme-classic")?.backgroundColor).toBe(defaults.accent + "ff");
  expect(app.viewStyle("id:theme-blue")?.backgroundColor).toBe(defaults["muted-surface"] + "ff");
  expect(app.accessibility("id:theme-classic")?.selected).toBe(true);
  for (const label of ["默认", "陶土", "蓝墨", "黑胶"]) expect(app.texts()).toContain(label);
  await app.press("id:theme-blue");
  await app.waitUntil(() => model.uiPreferences.get("lightStyle") === "blue");
  await app.press("id:settings-appearance-dark");
  await app.waitUntil(() => model.uiPreferences.get("appearance") === "dark");
  await app.press("id:theme-green");
  await app.waitUntil(() => model.uiPreferences.get("darkStyle") === "green");
  await app.press("id:theme-sand");
  await app.window("settings").pressClose();
  await app.press("id:navigation-settings");
  await app.waitUntil(() => app.accessibility("id:theme-sand")?.selected === true);
  await app.press("id:settings-appearance-light");
  await app.waitUntil(() => app.accessibility("id:theme-blue")?.selected === true);
  expect(model.uiPreferences.get("darkStyle")).toBe("sand");
  expect(model.uiPreferences.get("lightStyle")).toBe("blue");
  expect(model.preferenceWrites).toHaveLength(0);
});

test("each theme has its own canvas, sidebar and controls in light and dark mode", () => {
  for (const mode of ["light", "dark"] as const) {
    const palettes = STYLES.map((style) => themeTokens(mode, style));
    for (const token of ["sidebar", "accent", "primary-fill", "link"] as const) {
      expect(new Set(palettes.map((palette) => palette[token])).size).toBe(STYLES.length);
    }
    for (const [index, palette] of palettes.entries()) {
      expect(palette["settings-surface"]).not.toBe(palette.card);
      expect(palette["composer-status"]).not.toBe(palette.background);
      expect(palette["composer-status"]).not.toBe(palette.composer);
      if (STYLES[index] === "classic") expect(palette.hover).toBe(palette.accent);
      else expect(palette.hover).not.toBe(palette.accent);
    }
  }
  expect(themeTokens("light", "classic")).toMatchObject({
    background: "#ffffff",
    sidebar: "#fafafa",
    hover: "#e6e6e6",
    accent: "#e6e6e6",
    composer: "#ffffff",
    "composer-status": "#e6e6e6",
  });
  expect(themeTokens("dark", "classic")).toMatchObject({
    background: "#161616",
    sidebar: "#080808",
    hover: "#212121",
    accent: "#212121",
    composer: "#242424",
    "composer-status": "#212121",
  });
  expect(themeTokens("dark", "green").sidebar).toBe("#000000");
  expect(themeTokens("light", "sand").background).toBe("#faf9f5");
  expect(themeTokens("dark", "blue")).toMatchObject({
    background: "#0d1117",
    sidebar: "#010409",
    link: "#4493f8",
    "primary-fill": "#238636",
  });
});

test("session deletion can be cancelled and project removal clears the remaining selection", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  const removeSession = async () => {
    await app.rightClick("id:navigation-history-session-session-2");
    await app.press("id:navigation-history-session-session-2-delete");
    await app.waitFor("id:confirmation-target-name");
  };
  await removeSession();
  await app.press("id:confirmation-dialog-cancel");
  expect(model.overview.sessions).toHaveLength(1);
  await removeSession();
  await app.press("id:confirmation-dialog-confirm");
  await app.waitUntil(() => model.overview.sessions.length === 0);
  expect(model.overview.projects).toHaveLength(1);
  await app.press("id:navigation-new-session-project-1");
  await app.waitFor("id:message-input");
  await app.rightClick("id:navigation-project-project-1");
  await app.press("id:project-remove");
  await app.press("id:confirmation-dialog-confirm");
  await app.waitFor("id:empty-state");
  expect(model.overview.sessions).toHaveLength(0);
  expect(model.overview.projects).toHaveLength(0);
  expect(model.uiPreferences.get("selectedSession")).toBe("");
});

test("archive settings require confirmation before deleting the selected record", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  await app.rightClick("id:navigation-history-session-session-2");
  await app.press("id:navigation-history-session-session-2-archive");
  await app.press("id:navigation-settings");
  await app.press("id:settings-tab-about");
  const settingsCardBackground = app.viewStyle("id:settings-update-card")?.backgroundColor;
  await app.press("id:settings-tab-archive");
  const archiveCard = "id:settings-archived-session-2";
  expect(app.viewStyle(archiveCard)?.borderWidths).toEqual([1, 1, 1, 1]);
  expect(app.viewStyle(archiveCard)?.backgroundColor).toBe(themeTokens("light", "classic")["panel-surface"] + "ff");
  expect(settingsCardBackground).toBe(themeTokens("light", "classic")["panel-surface"] + "ff");
  await app.press("id:settings-delete-session-2");
  expect(model.overview.sessions).toHaveLength(1);
  await app.press("id:confirmation-dialog-confirm");
  await app.waitUntil(() => !app.shows("id:settings-delete-session-2"));
  expect(model.overview.sessions).toHaveLength(0);
  expect(app.shows("id:settings-dialog")).toBe(true);
});

test("default settings use distinct surfaces for navigation, hover, selection and cards in both modes", async () => {
  const { model, modules } = fakeWorkbench();
  const app = await open("../App.tsx", { platform: "windows", width: 1180, height: 780, modules });
  const background = (id: string) => app.viewStyle("id:" + id)?.backgroundColor;
  await app.press("id:navigation-settings");
  for (const mode of ["light", "dark"] as const) {
    const palette = themeTokens(mode, "classic");
    await app.press("id:settings-tab-general");
    await app.press("id:settings-appearance-" + mode);
    await app.waitUntil(() => model.uiPreferences.get("appearance") === mode);
    expect(background("settings-sidebar")).toBe(palette.sidebar + "ff");
    expect(background("settings-content-surface")).toBe(palette["settings-surface"] + "ff");
    expect(app.layout("id:settings-page-heading")!.x - app.layout("id:settings-content-surface")!.x).toBe(12);
    expect(app.viewStyle("id:settings-content-surface")?.borderWidths).toEqual([1, 1, 1, 1]);
    expect(app.viewStyle("id:settings-content-surface")?.cornerRadii?.every((radius) => radius > 0)).toBe(true);
    expect(app.viewStyle("id:settings-appearance-" + mode)?.backgroundColor).toBe(palette["primary-fill"] + "ff");
    expect(background("settings-content")).toBe(palette.sidebar + "ff");
    expect(background("settings-content-surface")).toBe(palette["settings-surface"] + "ff");
    expect(background("settings-appearance-card")).toBe(palette["panel-surface"] + "ff");
    expect(background("settings-theme-style-card")).toBe(palette["panel-surface"] + "ff");
    expect(new Set([palette.sidebar, palette["settings-surface"], palette.card]).size).toBe(3);
    expect(palette.hover).toBe(palette.accent);
    await app.hover("id:settings-tab-general");
    await app.hover("id:settings-tab-cli");
    await app.waitUntil(() => background("settings-tab-cli") === palette.hover + "ff");
    expect(background("settings-tab-general")).toBe(palette.accent + "ff");
    await app.press("id:settings-tab-cli");
    await app.waitFor("id:backend-row-claude");
    expect(background("settings-tab-cli")).toBe(palette.accent + "ff");
    for (const id of ["settings-defaults-card", "settings-default-permission-card", "backend-row-claude"]) {
      expect(background(id)).toBe(palette["panel-surface"] + "ff");
    }
    await app.press("id:settings-tab-archive");
    await app.waitFor("id:settings-archive-search");
    expect(background("settings-archive-search")).toBe(palette.composer + "ff");
    await app.press("id:settings-tab-tools");
    expect(background("builtin-tool-oint_delegate")).toBe(palette["panel-surface"] + "ff");
    expect(background("builtin-tool-oint_swarm")).toBe(palette["panel-surface"] + "ff");
    await app.press("id:settings-tab-about");
    for (const id of ["settings-update-card", "settings-author-link", "settings-repository-link"]) {
      expect(background(id)).toBe(palette["panel-surface"] + "ff");
    }
  }
});

test("conversation surfaces, previews and input focus use the active palette in every mode", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-files");
  await app.waitFor("id:inspector-tab-files");
  const modes: ThemeMode[] = ["light", "dark"];
  for (const mode of modes) {
    for (const style of STYLES) {
      await app.press("id:navigation-settings");
      await app.press("id:settings-tab-general");
      await app.press(`id:settings-appearance-${mode}`);
      await app.press(`id:theme-${style}`);
      await app.waitUntil(() => model.uiPreferences.get("appearance") === mode && app.accessibility(`id:theme-${style}`)?.selected === true);
      const palette = themeTokens(mode, style);
      expect(app.viewStyle(`id:settings-appearance-${mode}`)?.backgroundColor).toBe(palette["primary-fill"] + "ff");
      expect(app.viewStyle(`id:theme-preview-${style}`)?.backgroundColor).toBe(palette.background + "ff");
      expect(app.viewStyle("id:settings-content")?.backgroundColor).toBe(palette.sidebar + "ff");
      expect(app.viewStyle("id:settings-content-surface")?.backgroundColor).toBe(palette["settings-surface"] + "ff");
      expect(app.layout("id:settings-page-heading")!.x - app.layout("id:settings-content-surface")!.x).toBe(12);
      expect(app.viewStyle("id:settings-appearance-card")?.backgroundColor).toBe(palette["panel-surface"] + "ff");
      await app.window("settings").pressClose();
      expect(app.viewStyle("id:navigation-sidebar")?.backgroundColor).toBe(palette.sidebar + "ff");
      expect(app.viewStyle("id:workspace-tab-strip")?.backgroundColor).toBeFalsy();
      expect(app.viewStyle("id:inspector-tab-strip")?.backgroundColor).toBe(palette.sidebar + "ff");
      for (const id of ["workspace-surface", "conversation-canvas"]) {
        expect(app.viewStyle("id:" + id)?.backgroundColor).toBe(palette.background + "ff");
      }
      expect(app.viewStyle("id:inspector-panel")?.backgroundColor).toBe(palette.sidebar + "ff");
      expect(app.viewStyle("id:right-panel-frame")?.backgroundColor).toBe(palette.sidebar + "ff");
      expect(app.viewStyle("id:inspector-surface")?.backgroundColor).toBe(palette.background + "ff");
      expect(app.viewStyle("id:composer-input-surface")?.backgroundColor).toBe(palette.composer + "ff");
      expect(app.viewStyle("id:composer-workspace-status")?.backgroundColor).toBe(palette["composer-status"] + "ff");
      const inputBorders = Array(4).fill(palette.input + "ff");
      const modalBorders = Array(4).fill(palette.border + "ff");
      await app.type("id:message-input", "draft");
      expect(app.viewStyle("id:send-message")?.backgroundColor).toBe(palette["primary-fill"] + "ff");
      expect(app.viewStyle("id:composer-input-surface")?.borderColors).toEqual(inputBorders);
      await app.press("id:navigation-search-toggle");
      await app.waitFor("id:session-search-surface");
      expect(app.viewStyle("id:session-search-surface")?.borderColors).toEqual(modalBorders);
      await app.press("id:session-search-backdrop");
      await app.waitUntil(() => !app.shows("id:session-search-surface"));
      await app.rightClick("id:navigation-project-project-1");
      await app.press("id:project-edit");
      expect(app.viewStyle("id:project-edit-name")?.borderColors).toEqual(inputBorders);
      expect(app.viewStyle("id:project-edit-name")?.backgroundColor).toBe(palette.composer + "ff");
      await app.press("id:project-edit-dialog-cancel");
    }
  }
});

test("right inspector opens surfaces from independent theme-colored cards", async () => {
  const { app } = await openApp();
  await app.waitFor("id:inspector-choose-files");
  const panel = app.viewStyle("id:inspector-panel");
  const content = app.viewStyle("id:inspector-surface");
  const frame = app.viewStyle("id:right-panel-frame");
  const panelLayout = app.layout("id:inspector-panel")!;
  expect(panel?.backgroundColor).toBe(themeTokens("light", "classic").sidebar + "ff");
  expect(frame?.backgroundColor).toBe(themeTokens("light", "classic").sidebar + "ff");
  expect(frame?.cornerRadii).toBeFalsy();
  expect(frame?.borderWidths).toBeFalsy();
  expect(content?.borderWidths).toEqual([1, 1, 1, 1]);
  expect(content?.cornerRadii?.every((radius) => radius > 0)).toBe(true);
  expect(app.layout("id:inspector-surface")!.height).toBeLessThan(panelLayout.height);
  const chooser = app.layout("id:inspector-chooser")!;
  const firstCard = app.layout("id:inspector-choose-files")!;
  expect(Math.abs(firstCard.x - chooser.x - 24)).toBeLessThanOrEqual(1);
  for (const mode of ["light", "dark"] as const) {
    for (const style of STYLES) {
      await app.press("id:navigation-settings");
      await app.press("id:settings-tab-general");
      await app.press(`id:settings-appearance-${mode}`);
      await app.press(`id:theme-${style}`);
      await app.window("settings").pressClose();
      const palette = themeTokens(mode, style);
      for (const id of [
        "inspector-choose-files", "inspector-choose-git", "inspector-choose-index",
        "inspector-choose-side-session", "inspector-choose-agents", "inspector-choose-team", "inspector-choose-terminal",
      ]) {
        const card = app.viewStyle(`id:${id}`);
        expect(card?.backgroundColor).toBe(palette["panel-surface"] + "ff");
        expect(card?.borderColors).toEqual(Array(4).fill(palette.border + "ff"));
        expect(card?.cornerRadii?.every((radius) => radius > 0)).toBe(true);
        expect(app.layout(`id:${id}`)!.height).toBeLessThanOrEqual(42);
      }
    }
  }
});

test("project links resolve source locations and stay within the session project", () => {
  const root = "C:\\fixture\\project";
  expect(projectFileLink(root, "C:\\fixture\\project\\src\\main.rs:21:4")).toEqual({ path: "src/main.rs", line: 21 });
  expect(projectFileLink(root, "file:///c:/fixture/project/a%20b.md#L9-L12")).toEqual({ path: "a b.md", line: 9 });
  expect(projectFileLink(root, "./src/main.rs:7")?.line).toBe(7);
  expect(projectFileLink("/repo", "/repo/src/main.rs#L4")?.path).toBe("src/main.rs");
  for (const url of ["https://example.org", "file://server/share/a", "C:/fixture/project-other/src", "../secret", "%2e%2e/secret", "#heading", "%xx", "javascript:alert(1)"]) {
    expect(projectFileLink(root, url)).toBeNull();
  }
});

test("assistant Markdown links open project files in a closed inspector and keep web links external", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  model.files.set("project-1:src/main.rs", Array.from({ length: 100 }, (_, index) => `source line number ${index + 1}`).join("\n"));
  await app.press("id:inspector-choose-terminal");
  await app.waitFor("id:inspector-tab-terminal-t-1");
  await app.press("id:toggle-inspector");
  await app.type("id:message-input", "Links\n\n[Source file](/C:/fixture/project/src/main.rs:50)\n\n[Picture](screenshot.png)\n\n[Website](https://example.org/docs)");
  await app.press("id:send-message");
  await app.waitFor("text:Source file");
  const position = { x: 12, y: 10 };
  await app.press("text:Source file", { position });
  await app.waitFor("text:source line number 50");
  const preview = app.layout("id:inspector-file-preview")!;
  const targetLine = app.layout("text:source line number 50")!;
  expect(targetLine.y).toBeGreaterThanOrEqual(preview.y);
  expect(targetLine.y).toBeLessThan(preview.y + 48);
  expect(app.shows("id:inspector-tab-files")).toBe(true);
  await app.press("id:inspector-tab-terminal-t-1");
  await app.press("text:Picture", { position });
  await app.waitFor("id:inspector-file-image");
  expect(model.fileReads).toBe(1);
  await app.press("id:inspector-preview-back");
  await app.waitFor("id:inspector-file-README.md");
  await app.press("id:inspector-file-src");
  await app.waitFor("id:inspector-file-src/main.rs");
  await app.press("id:inspector-file-src");
  await app.waitFor("id:inspector-file-src/main.rs", { state: "gone" });
  await app.press("text:Source file", { position });
  await app.waitFor("text:source line number 50");
  await app.press("id:inspector-preview-back");
  await app.waitFor("id:inspector-file-src");
  expect(app.accessibility("role:treeitem[src]")?.expanded).toBe(false);
  expect(app.shows("id:inspector-file-src/main.rs")).toBe(false);
  await app.press("text:Website", { position });
  expect(app.openedUrls()).toEqual(["https://example.org/docs"]);
});

test("Markdown switches without I/O and refreshes in place in the active inspector surface", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  expect(app.enabled("id:inspector-choose-team")).toBe(true);
  model.files.set("project-1:README.md", "# First title");
  await app.press("id:inspector-choose-files");
  await app.waitFor("id:inspector-files-open-explorer");
  await app.press("id:inspector-files-open-explorer");
  expect(model.openedFolders).toEqual(["project-1"]);
  await app.press("id:inspector-file-README.md");
  await app.waitFor("text:# First title");
  await app.press("id:file-rendered");
  await app.waitFor("id:markdown-preview");
  expect(model.fileReads).toBe(1);
  model.files.set("project-1:README.md", "# New title");
  await app.press("id:inspector-files-refresh");
  await app.waitFor("text:New title");
  expect(model.fileReads).toBe(2);
  await app.press("id:file-raw");
  await app.waitFor("text:# New title");
  await app.press("id:inspector-tab-files");
  await app.waitFor("text:# New title");
  expect(model.fileReads).toBe(2);
  await app.press("id:inspector-close-files");
  expect(app.shows("id:inspector-session-details")).toBe(false);
  expect(app.shows("id:inspector-terminal")).toBe(false);
});

test("inspector terminal tabs persist when the right sidebar is collapsed", async () => {
  const { app } = await openApp();
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-terminal");
  await app.waitFor("id:inspector-tab-terminal-t-1");
  await app.press("id:toggle-inspector");
  await app.wait(250);
  expect(app.shows("id:inspector-tab-terminal-t-1")).toBe(false);
  await app.press("id:toggle-inspector");
  await app.waitFor("id:inspector-tab-terminal-t-1");
});

test("inspector surfaces expose terminal tab and closing the last tab closes the right sidebar", async () => {
  const { app } = await openApp();
  await createProjectAndSession(app);
  expect(app.shows("id:inspector-choose-terminal")).toBe(true);
  expect(app.texts()).toContain("终端");
  await app.press("id:inspector-choose-terminal");
  await app.waitFor("id:inspector-tab-terminal-t-1");
  await app.press("id:inspector-close-terminal-t-1");
  expect(app.shows("id:inspector-panel")).toBe(false);
  await app.press("id:toggle-inspector");
  await app.press("id:inspector-add-surface");
  expect(app.shows("id:inspector-add-terminal")).toBe(true);
});

test("panel widths respect desktop bounds and leave room for the conversation", () => {
  const sizes = panelSizes(1024, true, true, 700, 1000);
  expect(sizes.sidebar + sizes.inspector).toBe(664);
  expect(panelSizes(1920, true, true).sidebar).toBe(240);
  expect(panelSizes(1920, true, true).inspector).toBe(480);
  expect(panelSizes(780, false, true, 300, 700).inspector).toBe(420);
});

test("inspector code index surface renders single-page overview without tabs or agent hint", async () => {
  const { app, model, changed } = await openApp();
  await createProjectAndSession(app);
  expect(app.shows("id:inspector-choose-index")).toBe(true);
  await app.press("id:inspector-choose-index");
  await app.waitFor("id:inspector-code-index");
  expect(app.shows("id:code-index-project-select")).toBe(false);
  expect(app.shows("id:code-index-project-title")).toBe(true);
  expect(app.shows("id:code-index-tabs")).toBe(false);
  expect(app.shows("id:code-index-tab-explore")).toBe(false);
  expect(app.shows("id:code-index-tab-settings")).toBe(false);
  await app.waitFor("id:code-index-build");
  await app.press("id:code-index-build");
  await app.waitFor("text:已就绪");
  expect(app.shows("id:code-index-stat-files")).toBe(true);
  expect(app.shows("id:code-index-stat-symbols")).toBe(true);
  expect(app.texts().some((line) => line.includes("已接入"))).toBe(false);
  const ready = model.codeIndexes.get("project-1")!;
  model.codeIndexes.set(ready.projectId, { ...ready, staleFiles: 2 });
  changed("index");
  await app.waitFor("id:code-index-update-now");
  const button = app.layout("id:code-index-update-now")!;
  const label = app.layout("id:code-index-update-label")!;
  expect(Math.abs(button.y + button.height / 2 - label.y - label.height / 2)).toBeLessThan(1);
  await app.press("id:code-index-update-now");
  await app.waitFor("text:已就绪");
  expect(app.shows("id:code-index-update-now")).toBe(false);
});

test("global session search modal opens centered near the top, reveals matches only after typing, and opens the chosen session", async () => {
  const { app, model, changed } = await openApp();
  await createProjectAndSession(app);
  // Create a second session and give both distinct titles via workspace refresh.
  await app.press("id:navigation-new-session-project-1");
  await app.waitUntil(() => model.overview.sessions.length === 2);
  const firstSession = model.overview.sessions[0]!;
  const secondSession = model.overview.sessions[1]!;
  model.overview = {
    ...model.overview,
    sessions: model.overview.sessions.map((session) =>
      session.id === firstSession.id
        ? { ...session, title: "修复搜索弹窗样式" }
        : session.id === secondSession.id
          ? { ...session, title: "排查代码索引性能" }
          : session),
  };
  changed("workspace");
  await app.waitUntil(() => app.texts().includes("修复搜索弹窗样式") && app.texts().includes("排查代码索引性能"));

  await app.press("id:navigation-search-toggle");
  await app.waitFor("id:session-search-surface");

  // Modal is horizontally centered and positioned in the upper portion of the viewport.
  const modalBox = app.layout("id:session-search-surface")!;
  expect(modalBox.width).toBeGreaterThan(300);
  expect(modalBox.y).toBeGreaterThanOrEqual(40);
  expect(modalBox.y).toBeLessThan(260);

  // Before typing, only the input is visible — no results list or empty notice.
  expect(app.shows("id:session-search-input")).toBe(true);
  expect(app.shows("id:session-search-results-container")).toBe(false);
  expect(app.shows("id:session-search-empty")).toBe(false);

  // Typing a non-matching query shows the empty state.
  await app.type("id:session-search-input", "不存在的关键词xyz");
  await app.waitFor("id:session-search-empty");
  expect(app.shows("id:session-search-results")).toBe(false);

  // Clearing hides results again; typing a matching query reveals the matching session.
  await app.press("id:session-search-clear");
  await app.waitUntil(() => !app.shows("id:session-search-results-container"));
  await app.type("id:session-search-input", "搜索弹窗");
  await app.waitFor(`id:session-search-item-${firstSession.id}`);
  expect(app.shows(`id:session-search-item-${secondSession.id}`)).toBe(false);

  // Clicking the matching session switches to it and closes the modal.
  await app.press(`id:session-search-item-${firstSession.id}`);
  await app.waitUntil(() => !app.shows("id:session-search-surface"));
  expect(model.uiPreferences.get("selectedSession")).toBe(firstSession.id);
});
