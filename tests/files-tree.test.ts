import { expect, open, test } from "nsh/test";
import type { DirectoryPage, FileEntryView } from "../src/workbench";
import { createProjectAndSession, fakeWorkbench } from "./workbench";

function entry(path: string, directory = false, link = false): FileEntryView {
  return { name: path.split("/").at(-1)!, path, directory, link, bytes: 0 };
}

async function openTree(list: (path: string) => Promise<DirectoryPage>) {
  const { model, modules } = fakeWorkbench();
  const reads: string[] = [];
  modules["oint-workbench"]["Workbench.listDirectory"] = async (project, path) => {
    reads.push(`${project}:${path}`);
    return list(path);
  };
  const app = await open("../App.tsx", { width: 1180, height: 780, platform: "windows", modules });
  await app.waitFor("id:empty-state");
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-files");
  await app.waitFor("id:inspector-file-src");
  return { app, model, reads };
}

test("file tree lazily reads nested folders and keeps their children across collapse and single-click preview", async () => {
  const { app, model, reads } = await openTree(async (path) => ({
    path, truncated: false,
    entries: !path ? [entry("src", true)] : path === "src" ? [entry("src/lib", true)] : [entry("src/lib/main.rs")],
  }));
  expect(reads).toEqual(["project-1:"]);
  await app.press("id:inspector-file-src");
  await app.waitFor("id:inspector-file-src/lib");
  expect(reads).toEqual(["project-1:", "project-1:src"]);
  await app.press("id:inspector-file-src/lib");
  const file = "id:inspector-file-src/lib/main.rs";
  await app.waitFor(file);
  await app.press("id:inspector-file-src/lib");
  await app.waitFor(file, { state: "gone" });
  await app.press("id:inspector-file-src/lib");
  await app.waitFor(file);
  expect(model.fileReads).toBe(0);
  await app.press(file);
  await app.waitFor("text:fixture file: src/lib/main.rs");
  expect(model.fileReads).toBe(1);
  await app.press("id:inspector-preview-back");
  await app.waitFor(file);
  expect(reads).toEqual(["project-1:", "project-1:src", "project-1:src/lib"]);
});

test("file tree virtualizes distant rows and opens only the keyboard-activated leaf", async () => {
  const { app, model, reads } = await openTree(async (path) => ({
    path, truncated: false,
    entries: !path ? [entry("src", true)] : [
      entry("src/link", true, true), entry("../outside.ts"),
      ...Array.from({ length: 498 }, (_, index) => entry(`src/file-${index}.ts`)),
    ],
  }));
  await app.press("id:inspector-file-src");
  await app.waitFor("id:inspector-file-src/file-0.ts");
  expect(app.shows("id:inspector-file-src/link")).toBe(true);
  expect(app.enabled("id:inspector-file-src/link")).toBe(false);
  expect(app.shows("id:inspector-file-../outside.ts")).toBe(false);
  expect(app.shows("id:inspector-file-src/file-497.ts")).toBe(false);
  await app.keyboard.press("end");
  await app.waitFor("id:inspector-file-src/file-497.ts");
  await app.keyboard.press("home");
  await app.waitFor("id:inspector-file-src");
  await app.keyboard.press("right");
  expect(model.fileReads).toBe(0);
  await app.press("id:inspector-file-src/file-0.ts");
  await app.waitFor("text:fixture file: src/file-0.ts");
  expect(model.fileReads).toBe(1);
  expect(reads).toEqual(["project-1:", "project-1:src"]);
});

test("returning from a deep file preview restores its selected tree row and scroll position", async () => {
  const lastFile = "src/lib/nested/file-149.ts";
  const { app, reads } = await openTree(async (path) => ({
    path, truncated: false,
    entries: !path ? [entry("src", true)]
      : path === "src" ? [entry("src/lib", true)]
        : path === "src/lib" ? [entry("src/lib/nested", true)]
          : Array.from({ length: 150 }, (_, index) => entry(`src/lib/nested/file-${index}.ts`)),
  }));
  await app.press("id:inspector-file-src");
  await app.press("id:inspector-file-src/lib");
  await app.press("id:inspector-file-src/lib/nested");
  await app.waitFor("id:inspector-file-src/lib/nested/file-0.ts");
  await app.keyboard.press("end");
  await app.waitFor(`id:inspector-file-${lastFile}`);
  await app.waitUntil(() => app.accessibility("role:treeitem[file-149.ts]")?.selected === true);
  await app.keyboard.press("enter");
  await app.waitFor(`text:fixture file: ${lastFile}`);
  await app.press("id:inspector-preview-back");
  await app.waitFor(`id:inspector-file-${lastFile}`);
  await app.waitUntil(() => app.accessibility("role:treeitem[file-149.ts]")?.selected === true);
  expect(reads).toEqual(["project-1:", "project-1:src", "project-1:src/lib", "project-1:src/lib/nested"]);
});

test("right during a lazy folder read can enter its children as soon as they arrive", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const { app, model, reads } = await openTree(async (path) => {
    if (!path) return { path, entries: [entry("src", true)], truncated: false };
    await gate;
    return { path, entries: [entry("src/main.rs")], truncated: false };
  });
  const folder = "id:inspector-file-src";
  const file = "id:inspector-file-src/main.rs";
  await app.press(folder);
  await app.waitUntil(() => reads.includes("project-1:src"));
  await app.keyboard.press("right");
  release();
  await app.waitFor(file);
  await app.keyboard.press("right");
  expect(app.accessibility("role:treeitem[main.rs]")?.selected).toBe(true);
  await app.keyboard.press("enter");
  await app.waitFor("text:fixture file: src/main.rs");
  expect(reads).toEqual(["project-1:", "project-1:src"]);
  expect(model.fileReads).toBe(1);
});

test("failed folder reads retry on re-expansion and show an empty directory without opening a file", async () => {
  let failed = false;
  const { app, model } = await openTree(async (path) => {
    if (path && !failed) {
      failed = true;
      throw new Error("folder unavailable");
    }
    return { path, entries: path ? [] : [entry("src", true)], truncated: false };
  });
  await app.press("id:inspector-file-src");
  await app.waitUntil(() => app.texts().some((text) => text.includes("folder unavailable")));
  await app.keyboard.press("left");
  await app.keyboard.press("right");
  await app.waitFor("text:空文件夹");
  expect(model.fileReads).toBe(0);
});
