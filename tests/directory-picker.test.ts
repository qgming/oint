import { afterEach, expect, test } from "nsh/test";
import { applyLanguage } from "../src/i18n";
import { openApp } from "./workbench";

afterEach(() => { applyLanguage("zh-CN"); });

test("project picker registers the selected directory through the workbench", async () => {
  const { app, model } = await openApp();
  await app.press("id:navigation-add-project");
  await app.waitFor("label:新建会话：project");
  expect(model.pickerRequests).toEqual([{ title: "打开项目", buttonLabel: "打开" }]);
  expect(model.overview.projects).toHaveLength(1);
  expect(model.overview.projects[0]?.path).toBe("C:/fixture/project");
  expect(model.overview.sessions).toHaveLength(0);
});

test("project picker cancellation leaves projects and sessions unchanged", async () => {
  const { app, model } = await openApp((model) => { model.pickerPath = null; });
  await app.press("id:navigation-add-project");
  await app.waitUntil(() => model.pickerRequests.length === 1);
  expect(model.overview.projects).toHaveLength(0);
  expect(model.overview.sessions).toHaveLength(0);
  expect(app.texts()).toContain("我们要构建什么？");
});

test("project picker errors stay retryable and use the selected UI language", async () => {
  const { app, model } = await openApp((model) => {
    model.storage.set("oint:ui-preference:v1:language", "en");
    model.storage.set("oint:ui-preferences-migrated:v1", "1");
    model.pickerError = "fixture picker failed";
  });
  await app.press("id:navigation-add-project");
  await app.waitFor("text:fixture picker failed");
  expect(model.pickerRequests).toEqual([{ title: "Open project", buttonLabel: "Open" }]);
  expect(model.overview.projects).toHaveLength(0);
  model.pickerError = "";
  await app.press("id:navigation-add-project");
  await app.waitFor("label:New conversation: project");
  expect(model.overview.projects).toHaveLength(1);
});
