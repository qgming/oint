import { batch, signal, untracked, type ReadonlyListSource, type Signal } from "nsh";

export interface ListSnapshot<Item> extends ReadonlyListSource<Item> {
  readonly items: readonly Item[];
}

function changedSpan<Item>(saved: readonly Item[], items: readonly Item[]): readonly [number, number, number] {
  let start = 0;
  while (start < saved.length && start < items.length && saved[start] === items[start]) start += 1;
  if (start === saved.length && start === items.length) return [0, 0, 0];
  let savedEnd = saved.length;
  let incomingEnd = items.length;
  while (savedEnd > start && incomingEnd > start && saved[savedEnd - 1] === items[incomingEnd - 1]) { savedEnd -= 1; incomingEnd -= 1; }
  return [start, savedEnd - start, incomingEnd - start];
}

export function listSnapshot<Item>(items: readonly Item[], previous?: ListSnapshot<Item>): ListSnapshot<Item> {
  if (previous?.items === items) return previous;
  const saved = previous?.items ?? [];
  const splice = changedSpan(saved, items);
  if (previous && splice[1] === 0 && splice[2] === 0) return previous;
  const source: ListSnapshot<Item> = {
    items,
    length: items.length,
    at: (index) => items[index]!,
    spliceFrom: (snapshot) => {
      const before = Array.isArray(snapshot) ? snapshot as readonly Item[] : (snapshot as Partial<ListSnapshot<Item>>).items;
      return before === saved ? splice : before ? changedSpan(before, items) : undefined;
    },
  };
  return source;
}

export interface KeyedListItem<Item> {
  readonly key: string;
  readonly value: Signal<Item>;
}

export function createKeyedListSource<Item>(key: (item: Item) => string) {
  let savedItems: readonly Item[] = [];
  let source = listSnapshot<KeyedListItem<Item>>([]);
  let byKey = new Map<string, KeyedListItem<Item>>();
  return (items: readonly Item[]): ListSnapshot<KeyedListItem<Item>> => {
    if (items === savedItems) return source;
    return untracked(() => batch(() => {
      const rows = source.items;
      let incoming: KeyedListItem<Item>[] | undefined;
      for (let index = 0; index < items.length; index += 1) {
        const item = items[index]!;
        if (index < savedItems.length && item === savedItems[index]) continue;
        const identity = key(item);
        const saved = byKey.get(identity);
        const row = saved ?? { key: identity, value: signal(item) };
        if (saved) saved.value.set(item);
        else byKey.set(identity, row);
        if (row !== rows[index]) {
          incoming ??= [...rows];
          incoming[index] = row;
        }
      }
      if (items.length !== rows.length) incoming ??= [...rows];
      if (incoming) {
        incoming.length = items.length;
        source = listSnapshot(incoming, source);
        // Keep byKey incremental on the streaming path; only compact when
        // replaced rows leave enough stale keys behind.
        if (items.length < rows.length || byKey.size > items.length * 2 + 64) {
          byKey = new Map(incoming.map((row) => [row.key, row]));
        }
      }
      savedItems = items;
      return source;
    }));
  };
}
