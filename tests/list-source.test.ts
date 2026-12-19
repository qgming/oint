import { expect, open, test } from "nsh/test";
import { listSnapshot } from "../src/list-source";

test("list snapshots reuse unchanged rows and expose only indexed reads", () => {
  const items = Array.from({ length: 10_000 }, (_, index) => ({ id: String(index) }));
  const source = listSnapshot(items);
  expect(source.length).toBe(items.length);
  expect(source.at(499)).toBe(items[499]);
  expect(listSnapshot(items, source)).toBe(source);
  expect(listSnapshot([...items], source)).toBe(source);
});

test("list snapshots report append prepend replacement and removal spans", () => {
  const items = [{ id: "one" }, { id: "two" }, { id: "three" }];
  const source = listSnapshot(items);
  const appended = listSnapshot([...items, { id: "four" }], source);
  const prepended = listSnapshot([{ id: "zero" }, ...items], source);
  const replaced = listSnapshot([items[0]!, { id: "changed" }, items[2]!], source);
  const removed = listSnapshot([items[0]!, items[2]!], source);
  expect(appended.spliceFrom!(source)).toEqual([3, 0, 1]);
  expect(prepended.spliceFrom!(source)).toEqual([0, 0, 1]);
  expect(replaced.spliceFrom!(source)).toEqual([1, 1, 1]);
  expect(removed.spliceFrom!(source)).toEqual([1, 1, 0]);
  expect(listSnapshot([], source).spliceFrom!(source)).toEqual([0, 3, 0]);
  expect(prepended.spliceFrom!(items)).toEqual([0, 0, 1]);
});

test("list snapshots replace safely when native commits skip a snapshot", () => {
  const first = listSnapshot([{ id: "one" }]);
  const second = listSnapshot([...first.items, { id: "two" }], first);
  const third = listSnapshot([...second.items, { id: "three" }], second);
  expect(third.spliceFrom!(second)).toEqual([2, 0, 1]);
  expect(third.spliceFrom!(first)).toBeUndefined();
  expect(third.spliceFrom!({ length: 1, at: () => ({ id: "other" }) })).toBeUndefined();
});

test("list snapshot spans reconstruct all changed arrays", () => {
  const items = Array.from({ length: 100 }, (_, index) => ({ id: String(index) }));
  const source = listSnapshot(items);
  for (let position = 0; position < items.length; position += 1) {
    const incoming = [...items];
    incoming.splice(position, position % 4, { id: "inserted" }, { id: "another" });
    const next = listSnapshot(incoming, source);
    const [start, removed, inserted] = next.spliceFrom!(source)!;
    const reconstructed = [...items];
    reconstructed.splice(start, removed, ...incoming.slice(start, start + inserted));
    expect(reconstructed).toEqual(incoming);
  }
});

test("native snapshot lists read visible items and preserve append replace and removal behavior", async () => {
  const app = await open("./fixtures/list-source.tsx", { width: 420, height: 600 });
  const inspectedReads = async () => {
    await app.press("id:list-stats");
    return Number(app.texts().find((text) => text.startsWith("Item reads: "))!.slice(12));
  };
  await app.waitFor("id:snapshot-row-9999");
  const initial = await inspectedReads();
  expect(initial > 0 && initial < 500).toBe(true);
  await app.press("id:list-append");
  await app.waitFor("id:snapshot-row-appended");
  expect(await inspectedReads() < 1_000).toBe(true);
  await app.press("id:list-replace-first");
  await app.press("id:list-first");
  await app.waitFor("id:snapshot-row-changed");
  expect(app.texts()).toContain("Changed first");
  await app.press("id:list-remove-last");
  await app.press("id:list-last");
  await app.waitFor("id:snapshot-row-9999");
  expect(app.shows("id:snapshot-row-appended")).toBe(false);
});
