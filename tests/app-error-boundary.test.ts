import { expect, open, test } from "nsh/test";

test("workbench rendering errors can be reset from the boundary", async () => {
  const app = await open("fixtures/error-boundary.tsx", { platform: "windows", width: 640, height: 420 });
  await app.press("id:error-boundary-trigger");
  await app.waitFor("id:app-error-boundary");
  expect(app.texts().some((text) => text.includes("test rendering error"))).toBe(true);
  await app.press("id:error-boundary-recover");
  await app.press("id:app-error-boundary-reset");
  await app.waitFor("id:error-boundary-child");
  expect(app.shows("id:app-error-boundary")).toBe(false);
});
