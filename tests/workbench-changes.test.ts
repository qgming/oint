import { expect, test } from "nsh/test";
import { createWorkbenchWatcher, hasWorkbenchChange } from "../src/workbench-changes";
import type { ChangeStamp } from "../src/workbench";
import { fakeWorkbench } from "./workbench";

test("change scopes preserve workspace updates across coalesced catalog and preference notifications", () => {
  const initial: ChangeStamp = { runtimeId: "runtime", sequence: 1, workspaceSequence: 1, catalogSequence: 1, indexSequence: 1, globalSequence: 1, sessionSequences: [] };
  const index = { ...initial, sequence: 2, indexSequence: 2 };
  expect(hasWorkbenchChange(index, initial, "index")).toBe(true);
  expect(hasWorkbenchChange(index, initial, "workspace")).toBe(false);
  expect(hasWorkbenchChange(index, initial, { sessionId: "first" })).toBe(false);
  const preferences = { ...initial, sequence: 2 };
  const catalog = { ...preferences, sequence: 3, catalogSequence: 2 };
  const workspace = { ...catalog, sequence: 4, workspaceSequence: 2 };
  expect(hasWorkbenchChange(preferences, initial)).toBe(false);
  expect(hasWorkbenchChange(catalog, initial)).toBe(false);
  expect(hasWorkbenchChange(catalog, initial, "catalog")).toBe(true);
  expect(hasWorkbenchChange(workspace, initial)).toBe(true);
  expect(hasWorkbenchChange({ ...initial, runtimeId: "restarted" }, initial)).toBe(true);
});

test("native watchers share one subscription and filter unrelated changes", async () => {
  const fake = fakeWorkbench();
  const bridge = fake.modules["oint-workbench"];
  const watch = createWorkbenchWatcher({
    changeStamp: bridge["Workbench.changeStamp"],
    watch: (listener) => {
      const stop = bridge["Workbench.watch"](listener);
      listener(bridge["Workbench.changeStamp"]());
      return stop;
    },
  });
  const workspace: number[] = [];
  const catalog: number[] = [];
  const stopWorkspace = watch((stamp) => workspace.push(stamp.sequence));
  const stopCatalog = watch((stamp) => catalog.push(stamp.sequence), "catalog");
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(fake.model.watchRequests).toBe(1);
  fake.changed("preferences");
  fake.changed("catalog");
  fake.changed();
  expect(workspace).toEqual([1, 4]);
  expect(catalog).toEqual([1, 3]);
  const reads = fake.model.stampRequests;
  await new Promise<void>((resolve) => setTimeout(resolve, 140));
  expect(fake.model.stampRequests).toBe(reads);
  stopWorkspace();
  fake.changed();
  expect(workspace).toEqual([1, 4]);
  stopCatalog();
});

test("session scopes retain coalesced changes and respect global fallback and runtime restarts", () => {
  const initial: ChangeStamp = { runtimeId: "runtime", sequence: 1, workspaceSequence: 1, catalogSequence: 1, indexSequence: 1, globalSequence: 1, sessionSequences: [] };
  const first: ChangeStamp = { ...initial, sequence: 2, workspaceSequence: 2, sessionSequences: [{ sessionId: "first", sequence: 2 }] };
  const coalesced: ChangeStamp = { ...first, sequence: 4, workspaceSequence: 3, catalogSequence: 2, sessionSequences: [...first.sessionSequences, { sessionId: "second", sequence: 3 }] };
  expect(hasWorkbenchChange(first, initial, { sessionId: "first" })).toBe(true);
  expect(hasWorkbenchChange(first, initial, { sessionId: "second" })).toBe(false);
  expect(hasWorkbenchChange(coalesced, initial, { sessionId: "first" })).toBe(true);
  expect(hasWorkbenchChange(coalesced, first, { sessionId: "first" })).toBe(false);
  expect(hasWorkbenchChange(coalesced, first, { sessionId: "second" })).toBe(true);
  expect(hasWorkbenchChange(coalesced, first, { sessionId: () => "second" })).toBe(true);
  expect(hasWorkbenchChange({ ...coalesced, workspaceSequence: 4, globalSequence: 2, sessionSequences: [] }, first, { sessionId: "first" })).toBe(true);
  expect(hasWorkbenchChange({ ...coalesced, runtimeId: "restarted" }, coalesced, { sessionId: "first" })).toBe(true);
  expect(hasWorkbenchChange({ ...coalesced, workspaceSequence: coalesced.workspaceSequence + 1, sessionSequences: [...coalesced.sessionSequences, { sessionId: "third", sequence: 4 }] }, coalesced, { sessionId: "first" })).toBe(false);
});

test("session watchers share the native subscription without waking for background sessions", async () => {
  const fake = fakeWorkbench();
  const bridge = fake.modules["oint-workbench"];
  const watch = createWorkbenchWatcher({ changeStamp: bridge["Workbench.changeStamp"], watch: bridge["Workbench.watch"] });
  const first: number[] = [];
  const second: number[] = [];
  const stopFirst = watch((stamp) => first.push(stamp.workspaceSequence), { sessionId: "first" }, false);
  const stopSecond = watch((stamp) => second.push(stamp.workspaceSequence), { sessionId: "second" }, false);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  fake.changed("workspace", "first");
  fake.changed("catalog");
  fake.changed("workspace", "second");
  expect(first).toEqual([2]);
  expect(second).toEqual([3]);
  expect(fake.model.watchRequests).toBe(1);
  fake.changed();
  expect(first).toEqual([2, 4]);
  expect(second).toEqual([3, 4]);
  stopFirst();
  stopSecond();
});

test("one fallback poll serves multiple watchers and stops after disposal", async () => {
  const fake = fakeWorkbench();
  const bridge = fake.modules["oint-workbench"];
  const watch = createWorkbenchWatcher({ changeStamp: bridge["Workbench.changeStamp"], watch: () => () => {} });
  const updates: number[] = [];
  const stopFirst = watch((stamp) => updates.push(stamp.sequence));
  const stopSecond = watch(() => {});
  await new Promise<void>((resolve) => setTimeout(resolve, 10));
  fake.changed();
  fake.changed("preferences");
  fake.changed("catalog");
  await new Promise<void>((resolve) => setTimeout(resolve, 85));
  expect(updates).toEqual([1, 4]);
  stopFirst();
  stopSecond();
  const reads = fake.model.stampRequests;
  await new Promise<void>((resolve) => setTimeout(resolve, 85));
  expect(fake.model.stampRequests).toBe(reads);
});
