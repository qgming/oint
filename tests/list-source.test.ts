import { expect, open, test } from "nsh/test";
import { createKeyedListSource, listSnapshot } from "../src/list-source";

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
  const updated = listSnapshot([items[0]!, { id: "two", text: "updated" }, items[2]!], source);
  expect(updated.spliceFrom!(source)).toEqual([1, 1, 1]);
  expect(removed.spliceFrom!(source)).toEqual([1, 1, 0]);
  expect(listSnapshot([], source).spliceFrom!(source)).toEqual([0, 3, 0]);
  expect(prepended.spliceFrom!(items)).toEqual([0, 0, 1]);
});

test("list snapshots replace safely when native commits skip a snapshot", () => {
  const first = listSnapshot([{ id: "one" }]);
  const second = listSnapshot([...first.items, { id: "two" }], first);
  const third = listSnapshot([...second.items, { id: "three" }], second);
  expect(third.spliceFrom!(second)).toEqual([2, 0, 1]);
  expect(third.spliceFrom!(first)).toEqual([1, 0, 2]);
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

test("keyed list content updates notify the existing row without changing the snapshot", () => {
  let keyReads = 0;
  const build = createKeyedListSource<{ id: string; text: string }>((item) => { keyReads += 1; return item.id; });
  const items = Array.from({ length: 10_000 }, (_, index) => ({ id: String(index), text: "original" }));
  const first = build(items);
  const tail = first.at(items.length - 1);
  keyReads = 0;
  const updated = { ...items.at(-1)!, text: "streamed" };
  const next = build([...items.slice(0, -1), updated]);
  expect(next).toBe(first);
  expect(tail.value()).toBe(updated);
  expect(first.at(0).value()).toBe(items[0]);
  expect(keyReads).toBe(1);
});

test("keyed list structure changes preserve row signals across prepend reorder and removal", () => {
  const build = createKeyedListSource<{ id: string; text: string }>((item) => item.id);
  const items = [{ id: "one", text: "first" }, { id: "two", text: "second" }];
  const first = build(items);
  const prepended = build([{ id: "zero", text: "new" }, ...items]);
  expect(prepended.spliceFrom!(first)).toEqual([0, 0, 1]);
  expect(prepended.at(1)).toBe(first.at(0));
  const updated = { ...items[1]!, text: "updated" };
  const reordered = build([updated, items[0]!]);
  expect(reordered.at(0)).toBe(first.at(1));
  expect(reordered.at(0).value()).toBe(updated);
  expect(reordered.at(1)).toBe(first.at(0));
  expect(build([]).spliceFrom!(reordered)).toEqual([0, 2, 0]);
  expect(build(items).at(0)).not.toBe(first.at(0));
});

test("keyed list middle removal retains surviving rows on later updates", () => {
  const build = createKeyedListSource<{ id: string; text: string }>((item) => item.id);
  const first = build([
    { id: "one", text: "first" },
    { id: "two", text: "second" },
    { id: "three", text: "third" },
  ]);
  const retained = first.at(2);
  const removed = build([first.at(0).value(), first.at(2).value()]);
  expect(removed.at(1)).toBe(retained);
  const updated = { id: "three", text: "updated" };
  expect(build([first.at(0).value(), updated]).at(1)).toBe(retained);
  expect(retained.value()).toBe(updated);
});

test("native keyed lists update visible content without rereading or remounting their cells", async () => {
  const app = await open("./fixtures/keyed-list-source.tsx", { width: 420, height: 600 });
  await app.waitFor("id:keyed-row-9999");
  const inspect = async () => {
    await app.press("id:keyed-stats");
    return JSON.parse(app.texts().find((text) => text.startsWith("Stats: "))!.slice(7)) as { reads: number; mounts: number; disposals: number };
  };
  const before = await inspect();
  for (let index = 1; index <= 10; index += 1) {
    await app.press("id:keyed-stream");
    await app.waitFor("text:Stream " + index);
  }
  expect(await inspect()).toEqual(before);
  await app.press("id:keyed-prepend");
  await app.waitFor("text:Stream 10");
  expect(app.shows("id:keyed-row-9999")).toBe(true);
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
  await app.press("id:list-update-first");
  await app.waitFor("text:Updated first");
  await app.press("id:list-remove-last");
  await app.press("id:list-last");
  await app.waitFor("id:snapshot-row-9999");
  expect(app.shows("id:snapshot-row-appended")).toBe(false);
});
