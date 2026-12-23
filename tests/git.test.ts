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
  await app.waitFor("id:git-prev-hunk");
  await app.waitFor("id:git-next-hunk");
  await app.press("id:git-next-hunk");
  await app.press("id:git-prev-hunk");
  await app.press("id:git-layout");
  expect(app.accessibility("id:git-layout")?.selected).toBe(true);
  await app.press("id:git-back");
  expect(app.shows("id:git-next-hunk")).toBe(false);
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

test("Git supports branch switching/creation, per-file staging, and bottom commit form", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  model.git.files = [{ ...changed, index: " " }];
  await app.press("id:inspector-choose-git");
  await app.waitFor("id:git-toggle-changes-src/a.ts");
  expect(app.shows("id:git-stage-all")).toBe(false);
  await app.press("id:git-toggle-changes-src/a.ts");
  await app.waitFor("id:git-toggle-staged-src/a.ts");
  expect(app.enabled("id:git-commit-submit")).toBe(false);
  await app.type("id:git-commit-message", "feat: polish git inspector");
  await app.waitUntil(() => app.enabled("id:git-commit-submit"));
  await app.press("id:git-commit-submit");
  await app.waitUntil(() => model.git.files.length === 0);
  // Open branch menu and create a new branch
  await app.press("id:git-branch-trigger");
  await app.waitFor("id:git-branch-search");
  await app.type("id:git-branch-search", "feat/nsh-polish");
  await app.waitFor("id:git-branch-create");
  await app.press("id:git-branch-create");
  await app.waitUntil(() => model.git.branch === "feat/nsh-polish");
});
