import { batch, cleanup, List, mount, signal, Text, View, type ListRef } from "nsh";
import { Button } from "nsh/base";

type Item = { id: string; text: string };

const initialItems = () => Array.from({ length: 10_000 }, (_, index) => ({ id: String(index), text: "Item " + index }));

mount(() => {
  const items = signal<Item[]>(initialItems());
  const stats = { reads: 0, mounts: 0, disposals: 0 };
  const inspected = signal("");
  let prepended = 0, appended = 0, streamed = 0, slid = 0;
  let list: ListRef | undefined;
  const label = (item: Item) => { stats.reads += 1; return item.text; };
  return <View class="h-full w-full">
    <View class="flex-row flex-wrap gap-2">
      <Button testID="keyed-stats" onPress={() => inspected.set("Stats: " + JSON.stringify(stats))}>Inspect</Button>
      <Button testID="keyed-stream" onPress={() => items.update((previous) => [...previous.slice(0, -1), { ...previous.at(-1)!, text: "Stream " + ++streamed }])}>Stream</Button>
      <Button testID="keyed-prepend" onPress={() => items.update((previous) => [{ id: "older-" + (++prepended), text: "Older " + prepended }, ...previous])}>Prepend</Button>
      <Button testID="keyed-append" onPress={() => items.update((previous) => [...previous, { id: "extra-" + (++appended), text: "Extra " + appended }])}>Append</Button>
      <Button testID="keyed-move-tail-front" onPress={() => items.update((previous) => [previous.at(-1)!, ...previous.slice(0, -1)])}>Move tail to front</Button>
      <Button testID="keyed-move-front-tail" onPress={() => items.update((previous) => [...previous.slice(1), previous[0]!])}>Move front to tail</Button>
      <Button testID="keyed-remove-first" onPress={() => items.update((previous) => previous.slice(1))}>Remove first</Button>
      <Button testID="keyed-slide" onPress={() => items.update((previous) => { const batchId = ++slid; return [...previous.slice(20), ...Array.from({ length: 20 }, (_, index) => ({ id: `slide-${batchId}-${index}`, text: "Slide " + index }))]; })}>Slide window</Button>
      <Button testID="keyed-rebuild" onPress={() => items.update((previous) => previous.map((item) => ({ ...item })))}>Rebuild fresh DTOs</Button>
      <Button testID="keyed-jump" onPress={() => batch(() => {
        items.update((previous) => [{ id: "jump-key", text: "Intermediate row" }, ...previous]);
        items.update((previous) => previous.filter((item) => item.id !== "9999"));
        items.update((previous) => [{ id: "jump-top", text: "Jumped top" }, ...previous.slice(0, 500), { id: "jump-tail", text: "Jumped tail" }, ...previous.slice(500)]);
      })}>Jump snapshots</Button>
      <Button testID="keyed-small" onPress={() => items.set([{ id: "one", text: "first" }, { id: "two", text: "second" }, { id: "three", text: "third" }])}>Small</Button>
      <Button testID="keyed-remove-second" onPress={() => items.update((previous) => previous.filter((_, index) => index !== 1))}>Remove second</Button>
      <Button testID="keyed-reverse" onPress={() => items.update((previous) => [...previous].reverse())}>Reverse</Button>
      <Button testID="keyed-clear" onPress={() => items.set([])}>Clear</Button>
      <Button testID="keyed-reset" onPress={() => items.set(initialItems())}>Reset</Button>
      <Button testID="keyed-scroll-top" onPress={() => list?.scrollToIndex({ index: 0, animated: false })}>Top</Button>
      <Button testID="keyed-scroll-5000" onPress={() => list?.scrollToIndex({ index: 5000, animated: false })}>Middle</Button>
      <Button testID="keyed-scroll-end" onPress={() => list?.scrollToEnd({ animated: false })}>End</Button>
    </View>
    <Text>{inspected()}</Text>
    <List testID="keyed-list" class="min-h-0 flex-1" each={items()} estimatedItemSize={32} initialScrollAtEnd
      maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 48 }} ref={(value) => { list = value; }} keyExtractor={(row) => row.id}>
      {(row) => {
        stats.mounts += 1;
        cleanup(() => { stats.disposals += 1; });
        return <Text testID={"keyed-row-" + row().id} class="h-8 leading-8">{label(row())}</Text>;
      }}
    </List>
  </View>;
});
