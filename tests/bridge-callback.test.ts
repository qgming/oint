import { expect, open, test } from "nsh/test";
import { fakeWorkbench } from "./workbench";

test("native test bridge ignores serialized callbacks without breaking project creation", async () => {
  const fake = fakeWorkbench();
  const app = await open("../App.tsx", { width: 1180, height: 780, modules: fake.modules });
  await app.waitFor("id:empty-state");
  await app.press("id:navigation-add-project");
  await app.waitFor("label:新建会话：project");
  expect(app.texts()).not.toContain("not a function");
  expect(fake.model.overview.projects).toHaveLength(1);
});

test("workbench test helpers notify independent listeners until unsubscribed", () => {
  const fake = fakeWorkbench();
  const first: number[] = [];
  const second: number[] = [];
  const subscribe = fake.modules["oint-workbench"]["Workbench.watch"];
  const unsubscribe = subscribe((stamp) => first.push(stamp.sequence));
  subscribe((stamp) => second.push(stamp.sequence));
  subscribe(null);
  fake.changed();
  unsubscribe();
  fake.changed();
  expect(first).toEqual([2]);
  expect(second).toEqual([2, 3]);
});
