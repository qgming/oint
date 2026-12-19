import { expect, test } from "nsh/test";
import { panelSizes } from "../src/design/layout";
import { createProjectAndSession, openApp } from "./workbench";

test("theme selection persists independent light and dark styles", async () => {
  const { app, model } = await openApp();
  await app.press("id:navigation-settings");
  await app.press("id:settings-appearance-light");
  await app.waitUntil(() => model.preferences.get("appearance") === "light");
  expect(app.viewStyle("id:theme-classic")?.borderWidths).toBeFalsy();
  expect(app.viewStyle("id:theme-classic")?.backgroundColor).toBe(app.viewStyle("id:theme-blue")?.backgroundColor);
  expect(app.accessibility("id:theme-classic")?.selected).toBe(true);
  await app.press("id:theme-blue");
  await app.waitUntil(() => model.preferences.get("lightStyle") === "blue");
  await app.press("id:settings-appearance-dark");
  await app.waitUntil(() => model.preferences.get("appearance") === "dark");
  await app.press("id:theme-green");
  await app.waitUntil(() => model.preferences.get("darkStyle") === "green");
  await app.press("id:theme-sand");
  await app.press("id:settings-close");
  await app.press("id:navigation-settings");
  await app.waitUntil(() => app.accessibility("id:theme-sand")?.selected === true);
  await app.press("id:settings-appearance-light");
  await app.waitUntil(() => app.accessibility("id:theme-blue")?.selected === true);
  expect(model.preferences.get("darkStyle")).toBe("sand");
  expect(model.preferences.get("lightStyle")).toBe("blue");
});

test("session deletion can be cancelled and project removal clears the remaining selection", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  const removeSession = async () => {
    await app.press("id:navigation-history-session-session-2-menu");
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
  await app.press("id:navigation-project-menu-project-1");
  await app.press("id:project-remove");
  await app.press("id:confirmation-dialog-confirm");
  await app.waitFor("id:empty-state");
  expect(model.overview.sessions).toHaveLength(0);
  expect(model.overview.projects).toHaveLength(0);
  expect(model.preferences.get("selectedSession")).toBe("");
});

test("archive settings require confirmation before deleting the selected record", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  await app.press("id:navigation-history-session-session-2-menu");
  await app.press("id:navigation-history-session-session-2-archive");
  await app.press("id:navigation-settings");
  await app.press("id:settings-tab-about");
  const settingsCardBackground = app.viewStyle("id:settings-update-card")?.backgroundColor;
  await app.press("id:settings-tab-archive");
  const archiveCard = "id:settings-archived-session-2";
  expect(app.viewStyle(archiveCard)?.borderWidths).toBeFalsy();
  expect(app.viewStyle(archiveCard)?.backgroundColor).toBe(settingsCardBackground);
  await app.press("id:settings-delete-session-2");
  expect(model.overview.sessions).toHaveLength(1);
  await app.press("id:confirmation-dialog-confirm");
  await app.waitUntil(() => !app.shows("id:settings-delete-session-2"));
  expect(model.overview.sessions).toHaveLength(0);
  expect(app.shows("id:settings-dialog")).toBe(true);
});

test("Markdown switches without I/O and refreshes in place in the active inspector surface", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  expect(app.enabled("id:inspector-choose-team")).toBe(true);
  model.files.set("project-1:README.md", "# First title");
  await app.press("id:inspector-choose-files");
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
