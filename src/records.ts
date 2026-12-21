const hasOwn = Object.prototype.hasOwnProperty;

export function sameRecord<Row extends object>(previous: Row, incoming: Row): boolean {
  if (previous === incoming) return true;
  let previousFields = 0;
  for (const field in previous) if (hasOwn.call(previous, field)) previousFields += 1;
  let incomingFields = 0;
  for (const field in incoming) {
    if (!hasOwn.call(incoming, field)) continue;
    incomingFields += 1;
    if (!Object.is(previous[field as keyof Row], incoming[field as keyof Row])) return false;
  }
  return previousFields === incomingFields;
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
  if (sameItems(previous, incoming)) return previous;
  if (previous.length === 0 || incoming.length === 0) return incoming;
  const length = previous.length;
  let index: Map<string, Row> | undefined;
  const rows: Row[] = new Array(incoming.length);
  let changed = length !== incoming.length;
  for (let position = 0; position < incoming.length; position += 1) {
    const row = incoming[position]!;
    let saved = position < length ? previous[position]! : undefined;
    if (!saved || key(saved) !== key(row)) {
      if (!index) {
        index = new Map<string, Row>();
        for (const item of previous) index.set(key(item), item);
      }
      saved = index.get(key(row));
    }
    const retained = saved && (saved === row || same(saved, row)) ? saved : row;
    rows[position] = retained;
    if (!changed && retained !== previous[position]) changed = true;
  }
  return changed ? rows : previous;
}
