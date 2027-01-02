import { expect, test } from "nsh/test";
import { createProjectAndSession, openApp } from "./workbench";

const changed = { path: "src/a.ts", oldPath: "", index: "M", worktree: "M", conflicted: false,
  changes: { added: 2, removed: 1, binary: false }, staged: { added: 4, removed: 0, binary: false } };

test("Unified Git surface loads on demand and toggles between grouped and flat diff without refetching", async () => {
  const { app, model } = await openApp();
  model.git.files = [changed];
  await createProjectAndSession(app);
  expect(model.gitRequests).toBe(1);
  await app.press("id:inspector-choose-git");
  await app.waitFor("id:git-file-staged-src/a.ts");
  expect(model.gitRequests).toBe(2);
  expect(model.patches).toHaveLength(0);
  expect(app.shows("id:git-totals")).toBe(true);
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
  await app.press("id:git-back");
  await app.press("id:git-view-mode");
  await app.waitFor("id:git-file-combined-src/a.ts");
  expect(model.gitRequests).toBe(2);
  expect(app.shows("id:git-commit-message")).toBe(false);
  await app.press("id:git-file-combined-src/a.ts");
  await app.waitFor("id:git-patch");
  await app.press("id:git-refresh");
  await app.waitUntil(() => model.patches.length === 4);
  expect(model.patches).toEqual(["staged", "changes", "combined", "combined"]);
});

test("Git preview return restores the saved virtual-list viewport for its project and view mode", async () => {
  const { app, model } = await openApp();
  model.git.files = Array.from({ length: 80 }, (_, index) => ({
    ...changed, path: `src/file-${index}.ts`, index: " ", worktree: "M",
    changes: { added: 2, removed: 1, binary: false }, staged: { added: 0, removed: 0, binary: false },
  }));
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-git");
  await app.waitFor("id:git-files");
  await app.scroll("id:git-files", 1_200);
  await app.waitFor("id:git-file-changes-src/file-30.ts");
  const changesPosition = app.layout("id:git-file-changes-src/file-30.ts")!.y;
  await app.press("id:git-file-changes-src/file-30.ts");
  await app.waitFor("id:git-patch");
  await app.press("id:git-back");
  await app.waitFor("id:git-files");
  await app.waitFor("id:git-file-changes-src/file-30.ts");
  expect(Math.abs(app.layout("id:git-file-changes-src/file-30.ts")!.y - changesPosition) < 2).toBe(true);
  await app.press("id:git-view-mode");
  await app.waitFor("id:git-files");
  await app.waitFor("id:git-file-combined-src/file-0.ts");
  await app.scroll("id:git-files", 1_200);
  await app.waitFor("id:git-file-combined-src/file-30.ts");
  const combinedPosition = app.layout("id:git-file-combined-src/file-30.ts")!.y;
  await app.press("id:git-file-combined-src/file-30.ts");
  await app.waitFor("id:git-patch");
  await app.press("id:git-back");
  await app.waitFor("id:git-files");
  await app.waitFor("id:git-file-combined-src/file-30.ts");
  expect(Math.abs(app.layout("id:git-file-combined-src/file-30.ts")!.y - combinedPosition) < 2).toBe(true);
  expect(model.patches).toEqual(["changes", "combined"]);
});

test("Git offers one-click repository initialization when the project is not a Git repository", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  model.gitError = "无法打开 Git 仓库，请检查项目目录和访问权限。";
  await app.press("id:inspector-choose-git");
  await app.waitFor("id:git-init-repo");
  await app.press("id:git-init-repo");
  await app.waitUntil(() => !app.shows("id:git-init-repo"));
  await app.waitFor("id:git-branch-trigger");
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
