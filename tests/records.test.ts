import { expect, test } from "nsh/test";
import { reuseRows, sameItems, sameRecord } from "../src/records";

test("sameRecord does not reuse a missing own field as an explicit undefined field", () => {
  const previous = { id: "row", removed: undefined };
  const incoming = { id: "row", added: undefined };
  // Both records have two fields, and reading previous.added yields undefined.
  // Comparing values and field counts alone would incorrectly retain previous.
  expect(Object.prototype.hasOwnProperty.call(previous, "added")).toBe(false);
  expect(Object.prototype.hasOwnProperty.call(incoming, "added")).toBe(true);
  expect(sameRecord<object>(previous, incoming)).toBe(false);
  expect(sameRecord<object>(incoming, previous)).toBe(false);
  expect(sameRecord<object>({ id: "row" }, { id: "row", added: undefined })).toBe(false);
  expect(sameRecord(previous, { ...previous })).toBe(true);
  expect(sameRecord({ id: "x", value: undefined }, { id: "x" })).toBe(false);
  const inherited = Object.create({ next: undefined }) as { id: string; old?: undefined; next?: undefined };
  inherited.id = "x";
  inherited.old = undefined;
  expect(sameRecord(inherited, incoming)).toBe(false);
  expect(reuseRows<{ id: string }>([previous], [incoming], (row) => row.id)[0]).toBe(incoming);
});

test("sameItems compares element identity and length without touching contents", () => {
  const a = { id: "a" }, b = { id: "b" };
  const items = [a, b];
  expect(sameItems(items, items)).toBe(true);
  expect(sameItems(items, [a, b])).toBe(true);
  expect(sameItems(items, [a, { ...b }])).toBe(false);
  expect(sameItems(items, [b, a])).toBe(false);
  expect(sameItems(items, [a])).toBe(false);
  expect(sameItems([], [])).toBe(true);
  const proxy = new Proxy([a, b], { get(target, field, receiver) { return field === "length" ? 2 : Reflect.get(target, field, receiver); } });
  expect(sameItems(items, proxy)).toBe(true);
});

test("reuseRows keeps row references across rebuilds moves prepends and removals", () => {
  const items = Array.from({ length: 100 }, (_, index) => ({ id: String(index), text: "original" }));
  // Unchanged fresh DTOs reuse every previous row object and the previous array.
  expect(reuseRows(items, items.map((item) => ({ ...item })), (item) => item.id)).toBe(items);
  expect(reuseRows(items, items, (item) => item.id)).toBe(items);

  // Prepend with fresh DTOs: every surviving row keeps its previous object.
  const prepended = reuseRows(items, [{ id: "zero", text: "new" }, ...items.map((item) => ({ ...item }))], (item) => item.id);
  expect(prepended).toHaveLength(101);
  expect(prepended[0]).toEqual({ id: "zero", text: "new" });
  for (let index = 0; index < items.length; index += 1) expect(prepended[index + 1]).toBe(items[index]);
  expect(items[0]!.text).toBe("original");

  // Middle removal and pure truncation keep surviving rows and exact lengths.
  const removed = reuseRows(items, [...items.slice(0, 3), ...items.slice(4)].map((item) => ({ ...item })), (item) => item.id);
  expect(removed).toHaveLength(99);
  expect(removed[3]).toBe(items[4]);
  expect(reuseRows(items, items.slice(0, -2), (item) => item.id)).toEqual(items.slice(0, -2));
  expect(reuseRows(items, [], (item) => item.id)).toHaveLength(0);

  // Move across positions uses the key index rather than position only.
  const moved = [...items];
  const [row50] = moved.splice(50, 1);
  moved.splice(10, 0, row50!);
  const reusedMoved = reuseRows(items, moved.map((item) => ({ ...item })), (item) => item.id);
  expect(reusedMoved[10]).toBe(items[50]);
  expect(reusedMoved[11]).toBe(items[10]);
  expect(reusedMoved[50]).toBe(items[49]);
  for (let index = 0; index < items.length; index += 1) {
    const expectedKey = moved[index]!.id;
    expect(reusedMoved[index]).toBe(items[Number(expectedKey)]);
  }
});

test("reuseRows honors custom comparators and only allocates when content changes", () => {
  const previous = [{ id: "a", value: 1 }, { id: "b", value: 2 }];
  const sameValue = (saved: { id: string; value: number }, row: { id: string; value: number }) => saved.value === row.value;
  expect(reuseRows(previous, [{ id: "a", value: 1 }, { id: "b", value: 2 }], (row) => row.id, sameValue)).toBe(previous);
  const next = reuseRows(previous, [{ id: "a", value: 1 }, { id: "b", value: 3 }], (row) => row.id, sameValue);
  expect(next[0]).toBe(previous[0]);
  expect(next[1]).not.toBe(previous[1]);
  expect(next[1]!.value).toBe(3);
  // Prefix extension copies once and keeps shared references.
  const grown = reuseRows(previous, [...previous, { id: "c", value: 3 }], (row) => row.id, sameValue);
  expect(grown).toHaveLength(3);
  expect(grown[0]).toBe(previous[0]);
  expect(grown[1]).toBe(previous[1]);
});
