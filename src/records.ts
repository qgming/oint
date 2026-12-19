export function sameRecord<Row extends object>(previous: Row, incoming: Row): boolean {
  return previous === incoming || Object.keys(previous).length === Object.keys(incoming).length
    && Object.entries(incoming).every(([field, value]) => Object.is(previous[field as keyof Row], value));
}

export function sameItems<Item>(previous: readonly Item[], incoming: readonly Item[]): boolean {
  return previous === incoming || previous.length === incoming.length && incoming.every((item, position) => item === previous[position]);
}

export function reuseRows<Row extends object>(previous: Row[], incoming: Row[], key: (row: Row) => string): Row[] {
  if (sameItems(previous, incoming)) return previous;
  if (previous.length === 0 || incoming.length === 0) return incoming;
  const index = new Map(previous.map((row) => [key(row), row]));
  const rows = incoming.map((row) => {
    const saved = index.get(key(row));
    return saved && sameRecord(saved, row) ? saved : row;
  });
  return sameItems(previous, rows) ? previous : rows;
}
