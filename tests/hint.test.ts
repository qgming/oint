import { expect, open, test } from "nsh/test";

test("native text hints show on hover and do not intercept the trigger action", async () => {
  const app = await open("fixtures/hint.tsx", { platform: "windows", width: 420, height: 260 });
  await app.hover("id:hint-trigger");
  await app.waitFor("text:原生操作提示");
  await app.press("id:hint-trigger");
  await app.waitFor("text:按下次数：1");
  expect(app.shows("text:原生操作提示")).toBe(false);
});

test("missing hint text does not show an empty tooltip", async () => {
  const app = await open("fixtures/hint.tsx", { platform: "windows", width: 420, height: 260 });
  await app.hover("id:empty-hint-trigger");
  await app.wait(600);
  expect(app.texts()).toEqual(["带提示的操作", "无提示的操作", "按下次数：0"]);
});
