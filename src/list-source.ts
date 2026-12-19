import type { ReadonlyListSource } from "nsh";

export interface ListSnapshot<Item> extends ReadonlyListSource<Item> {
  readonly items: readonly Item[];
}

export function listSnapshot<Item>(items: readonly Item[], previous?: ListSnapshot<Item>): ListSnapshot<Item> {
  if (previous?.items === items) return previous;
  const saved = previous?.items ?? [];
  let start = 0;
  while (start < saved.length && start < items.length && saved[start] === items[start]) start += 1;
  if (previous && start === saved.length && start === items.length) return previous;
  let savedEnd = saved.length;
  let incomingEnd = items.length;
  while (savedEnd > start && incomingEnd > start && saved[savedEnd - 1] === items[incomingEnd - 1]) { savedEnd -= 1; incomingEnd -= 1; }
  const splice = [start, savedEnd - start, incomingEnd - start] as const;
  const source: ListSnapshot<Item> = {
    items,
    length: items.length,
    at: (index) => items[index]!,
    spliceFrom: (snapshot) => snapshot === saved || (snapshot as Partial<ListSnapshot<Item>>).items === saved ? splice : undefined,
  };
  return source;
}
