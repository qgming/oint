const hasOwn = Object.prototype.hasOwnProperty;

export function sameRecord<Row extends object>(previous: Row, incoming: Row): boolean {
  if (previous === incoming) return true;
  const keys = Object.keys(previous);
  if (keys.length !== Object.keys(incoming).length) return false;
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index]!;
    // Own key-set and value equality (explicit undefined differs from missing).
    if (!hasOwn.call(incoming, key) || !Object.is(previous[key as keyof Row], incoming[key as keyof Row])) return false;
  }
  return true;
}

export function sameItems<Item>(previous: readonly Item[], incoming: readonly Item[]): boolean {
  if (previous === incoming) return true;
  if (previous.length !== incoming.length) return false;
  for (let index = 0; index < previous.length; index += 1) {
    if (previous[index] !== incoming[index]) return false;
  }
  return true;
}

export function reuseRows<Row extends object>(
  previous: Row[],
  incoming: Row[],
  key: (row: Row) => string,
  same: (saved: Row, row: Row) => boolean = sameRecord,
): Row[] {
  if (previous === incoming || previous.length === 0 && incoming.length === 0) return previous;
  if (previous.length === 0 || incoming.length === 0) return incoming;
  let index: Map<string, Row> | undefined;
  let rows: Row[] | undefined;
  for (let position = 0; position < incoming.length; position += 1) {
    const row = incoming[position]!;
    let saved = position < previous.length ? previous[position] : undefined;
    if (saved !== row && (!saved || key(saved) !== key(row))) {
      if (!index) {
        index = new Map<string, Row>();
        for (const item of previous) index.set(key(item), item);
      }
      saved = index.get(key(row));
    }
    const retained = saved && (saved === row || same(saved, row)) ? saved : row;
    if (retained !== previous[position]) {
      rows ??= previous.slice(0, position);
      rows.push(retained);
    } else {
      rows?.push(retained);
    }
  }
  return rows ?? (previous.length === incoming.length ? previous : previous.slice(0, incoming.length));
}
