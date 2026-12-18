export function sameRecord<Row extends object>(previous: Row, incoming: Row): boolean {
  return previous === incoming || Object.keys(previous).length === Object.keys(incoming).length
    && Object.entries(incoming).every(([field, value]) => Object.is(previous[field as keyof Row], value));
}

export function sameItems<Item>(previous: readonly Item[], incoming: readonly Item[]): boolean {
  return previous === incoming || previous.length === incoming.length && incoming.every((item, position) => item === previous[position]);
}
