import { expect, open, test, type App } from "nsh/test";

type WorkCounts = ReturnType<App["workCounts"]>;
const repetitions = 3;
// Native <List> over plain arrays (no JS KeyedListItem signal wrappers or
// ReadonlyListSource adapters). Budgets are exact repeatable headless work counts.
const appendCeiling = { ops: 5, commits: 2, mountItems: 9, layouts: 0, textMeasures: 1 };
const prependCeiling = { ops: 49, commits: 1, mountItems: 49, layouts: 0, textMeasures: 0 };
const visibleUpdateCeiling = { ops: 2, commits: 1, mountItems: 1, layouts: 0, textMeasures: 1 };
const firstObservation: Record<string, ReturnType<typeof delta>> = {};

function delta(before: WorkCounts, after: WorkCounts) {
  return {
    ops: after.ops - before.ops,
    commits: after.commits - before.commits,
    mountItems: after.mountItems - before.mountItems,
    layouts: after.layouts - before.layouts,
    textMeasures: after.textMeasures - before.textMeasures,
  };
}

function expectWithin(actual: ReturnType<typeof delta>, ceiling: typeof appendCeiling) {
  expect(Object.values(actual).every((value) => Number.isInteger(value) && value >= 0)).toBe(true);
  expect(actual.ops > 0 && actual.commits > 0).toBe(true);
  for (const field of Object.keys(ceiling) as (keyof typeof ceiling)[]) {
    expect(actual[field] <= ceiling[field]).toBe(true);
  }
}

function record(scenario: string, repetition: number, workCounts: ReturnType<typeof delta>, ceiling: typeof appendCeiling) {
  console.log("[NSH_PERF] " + JSON.stringify({ schemaVersion: 1, scenario, mode: "headless-work-counts", repetition, sampleCount: 1, sampleRows: 10_000, ceiling, workCounts }));
  if (firstObservation[scenario]) expect(workCounts).toEqual(firstObservation[scenario]);
  else firstObservation[scenario] = workCounts;
}

for (let repetition = 1; repetition <= repetitions; repetition += 1) {
  // A fresh fixture per repetition prevents accumulated rows/scroll state from
  // changing the measured operation; waitFor establishes the same starting UI.
  test(`NSH virtualized append over plain arrays stays within the 5/2/9/0/1 work budget (${repetition}/${repetitions})`, async () => {
    const app = await open("./fixtures/list-source.tsx", { width: 420, height: 600, platform: "windows" });
    await app.waitFor("id:snapshot-row-9999");
    const before = app.workCounts();
    await app.press("id:list-append");
    await app.waitFor("id:snapshot-row-appended");
    const actual = delta(before, app.workCounts());
    record("append-10000-row-list", repetition, actual, appendCeiling);
    expectWithin(actual, appendCeiling);
  });

  test(`NSH virtualized prepend preserves visible tail and bounded work (${repetition}/${repetitions})`, async () => {
    const app = await open("./fixtures/keyed-list-source.tsx", { width: 420, height: 600, platform: "windows" });
    await app.waitFor("id:keyed-row-9999");
    const before = app.workCounts();
    await app.press("id:keyed-prepend");
    await app.waitFor("id:keyed-row-9999");
    const actual = delta(before, app.workCounts());
    record("prepend-10000-row-list", repetition, actual, prependCeiling);
    expectWithin(actual, prependCeiling);
    expect(app.texts("id:keyed-row-9999")).toContain("Item 9999");
    // A giant synthetic scroll is intentionally excluded: scroll() simulates
    // the gesture frame-by-frame and is unrelated to this prepend interval.
  });

  test(`NSH visible-row content update does not remount cells (${repetition}/${repetitions})`, async () => {
    const app = await open("./fixtures/keyed-list-source.tsx", { width: 420, height: 600, platform: "windows" });
    await app.waitFor("id:keyed-row-9999");
    const inspect = async () => {
      await app.press("id:keyed-stats");
      return JSON.parse(app.texts().find((text) => text.startsWith("Stats: "))!.slice(7)) as { reads: number; mounts: number; disposals: number };
    };
    const rowsBefore = await inspect();
    const before = app.workCounts();
    await app.press("id:keyed-stream");
    await app.waitFor("text:Stream 1");
    const actual = delta(before, app.workCounts());
    record("visible-row-update-10000-row-list", repetition, actual, visibleUpdateCeiling);
    expectWithin(actual, visibleUpdateCeiling);
    // The diagnostics button is outside the measured work-count interval. Text
    // refreshes in place: cell mounts and disposals must be untouched.
    const rowsAfter = await inspect();
    expect({ mounts: rowsAfter.mounts, disposals: rowsAfter.disposals }).toEqual({ mounts: rowsBefore.mounts, disposals: rowsBefore.disposals });
    expect(app.texts("id:keyed-row-9999")).toContain("Stream 1");
  });
}
