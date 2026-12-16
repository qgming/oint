import { expect, open, test } from "nsh/test";
import { createProjectAndSession, fakeWorkbench } from "./workbench";

for (const width of [860, 1180, 1600]) {
  test(`Windows title bar keeps sidebar controls inside the visible header at ${width} points`, async () => {
    const workbench = fakeWorkbench();
    const app = await open("../App.tsx", { platform: "windows", width, height: 780, modules: workbench.modules });
    await app.waitFor("id:empty-state");
    await createProjectAndSession(app);
    const checkInspector = (viewportWidth = width) => {
      const toggle = app.layout("id:toggle-inspector");
      expect(toggle !== null && toggle.width > 0 && !toggle.hidden && !toggle.clipped).toBe(true);
      expect(toggle !== null && toggle.x >= 0 && toggle.x + toggle.width <= viewportWidth).toBe(true);
    };
    checkInspector();
    await app.press("id:toggle-inspector");
    checkInspector();
    await app.press("id:toggle-inspector");
    checkInspector();
    if (!app.shows("id:inspector-header")) await app.press("id:toggle-inspector");
    for (const surface of ["files", "diff", "git", "agents", "team"]) {
      await app.press("id:inspector-add-surface");
      await app.press(`id:inspector-add-${surface}`);
      checkInspector();
    }
    await app.setViewport(width + 100, 780);
    checkInspector(width + 100);
  });
}
