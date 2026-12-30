import { expect, open, test } from "nsh/test";

test("custom caption glyph follows its own window mode through minimize and restore", async () => {
  const app = await open("./fixtures/window-chrome.tsx", { platform: "windows", width: 800, height: 600 });
  const win = app.window("chrome-fixture");
  const maximize = "id:window-page-maximize";
  await app.waitFor(maximize);
  expect(app.texts(maximize)).toEqual(["\uE922"]);

  // Headless press dispatches JS events, not native windowControl hit tests.
  // Fixture helpers send normal Window API requests to the window model.
  await app.press("id:fixture-maximize");
  await app.waitUntil(() => win.state()?.mode === "maximized");
  await app.waitUntil(() => app.texts(maximize).includes("\uE923"));
  expect(app.window("main").state()?.mode).toBe("normal");

  await app.press("id:fixture-minimize");
  await app.waitUntil(() => win.state()?.minimized === true);
  await app.press("id:fixture-show");
  await app.waitUntil(() => win.state()?.minimized === false);
  expect(win.state()?.mode).toBe("maximized");
  expect(app.texts(maximize)).toEqual(["\uE923"]);

  await app.press("id:fixture-restore");
  await app.waitUntil(() => win.state()?.mode === "normal");
  await app.waitUntil(() => app.texts(maximize).includes("\uE922"));
  await app.press("id:fixture-close");
  await app.waitUntil(() => win.state() === null);
  expect(app.window("main").state()).not.toBe(null);
});
