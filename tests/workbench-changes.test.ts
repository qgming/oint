import { expect, test } from "nsh/test";
import { createWorkbenchWatcher, hasWorkbenchChange } from "../src/workbench-changes";
import type { ChangeStamp } from "../src/workbench";
import { fakeWorkbench } from "./workbench";

test("change scopes preserve workspace updates across coalesced catalog and preference notifications", () => {
  const initial: ChangeStamp = { runtimeId: "runtime", sequence: 1, workspaceSequence: 1, catalogSequence: 1 };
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
