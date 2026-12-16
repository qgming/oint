import { expect, test } from "nsh/test";
import { createProjectAndSession, openApp } from "./workbench";

const changed = { path: "src/a.ts", oldPath: "", index: "M", worktree: "M", conflicted: false,
  changes: { added: 2, removed: 1, binary: false }, staged: { added: 4, removed: 0, binary: false } };

test("Git and Diff load on demand and keep index, working tree and combined previews separate", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  expect(model.gitRequests).toBe(0);
  model.git.files = [changed];
  await app.press("id:inspector-choose-git");
  await app.waitFor("id:git-file-staged-src/a.ts");
  expect(model.gitRequests).toBe(1);
  expect(model.patches).toHaveLength(0);
  await app.press("id:git-file-staged-src/a.ts");
  await app.waitFor("id:git-patch");
  await app.press("id:git-layout");
  expect(app.accessibility("id:git-layout")?.selected).toBe(true);
  await app.press("id:git-back");
  await app.press("id:git-file-changes-src/a.ts");
  await app.waitFor("id:git-patch");
  await app.press("id:inspector-add-surface");
  await app.press("id:inspector-add-diff");
  await app.press("id:git-file-combined-src/a.ts");
  await app.waitFor("id:git-patch");
  await app.press("id:git-refresh");
  await app.waitUntil(() => model.patches.length === 4);
  expect(model.patches).toEqual(["staged", "changes", "combined", "combined"]);
});

test("Git reloads after error and stages only the explicitly selected path", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  model.gitError = "Git unavailable";
  await app.press("id:inspector-choose-git");
  await app.waitFor("text:Git unavailable");
  model.gitError = "";
  model.git.files = [{ ...changed, index: " " }];
  await app.press("id:git-refresh");
  await app.press("id:git-toggle-changes-src/a.ts");
  await app.waitFor("id:git-toggle-staged-src/a.ts");
  await app.press("id:git-toggle-staged-src/a.ts");
  await app.waitFor("id:git-toggle-changes-src/a.ts");
  expect(model.stages).toEqual([["project-1", "src/a.ts", true], ["project-1", "src/a.ts", false]]);
});
