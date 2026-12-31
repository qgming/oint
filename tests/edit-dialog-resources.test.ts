import { expect, open, test } from "nsh/test";
import type { Project, Session } from "../src/workbench";
import { fakeWorkbench } from "./workbench";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

test("session rename keeps its write lock while saving and allows retry after a failed write", async () => {
  const now = Date.now();
  const current: Session = {
    id: "session-1", projectId: "project-1", title: "Original title", backend: "pi", model: "", reasoningEffort: "",
    permissionMode: "ask-for-approval", sessionMode: "default", executionMode: "native", status: "idle",
    createdAt: now, updatedAt: now, archived: false,
  };
  const project: Project = { id: "project-1", name: "Project", path: "C:/fixture/project", icon: "folder" };
  const fake = fakeWorkbench();
  fake.model.overview.projects.push(project);
  fake.model.overview.sessions.push(current);

  let writes = 0;
  const pending = deferred<Session>();
  fake.modules["oint-workbench"]["Workbench.renameSession"] = async (_id: string, title: string) => {
    writes += 1;
    if (writes === 1) throw new Error("rename failed");
    return pending.promise.then(() => ({ ...current, title }));
  };

  const app = await open("../App.tsx", {
    width: 1180,
    height: 780,
    platform: "windows",
    modules: fake.modules,
  });
  await app.waitFor("id:navigation-sidebar");
  await app.press("id:navigation-history-session-session-1-menu");
  await app.press("id:navigation-history-session-session-1-rename");
  await app.waitFor("id:session-rename-dialog");
  await app.clear("id:session-rename-title");
  await app.type("id:session-rename-title", "Updated title");

  await app.press("id:session-rename-dialog-confirm");
  await app.waitFor("id:session-rename-dialog-error");
  expect(app.texts()).toContain("rename failed");
  expect(writes).toBe(1);

  await app.press("id:session-rename-dialog-confirm");
  await app.waitUntil(() => writes === 2);
  expect(app.enabled("id:session-rename-dialog-confirm")).toBe(false);
  expect(app.enabled("id:session-rename-dialog-cancel")).toBe(false);
  await app.keyboard.press("escape");
  expect(app.shows("id:session-rename-dialog")).toBe(true);
  expect(writes).toBe(2);

  pending.resolve({ ...current, title: "Updated title" });
  await app.waitUntil(() => !app.shows("id:session-rename-dialog"));
  expect(writes).toBe(2);
});
