import { batch, cleanup, List, mount, signal, Text, View, type ListRef } from "nsh";
import { Button } from "nsh/base";

type Item = { id: string; text: string };

const initialItems = () => Array.from({ length: 10_000 }, (_, index) => ({ id: String(index), text: "Item " + index }));

mount(() => {
  const items = signal<Item[]>(initialItems());
  const stats = { reads: 0, mounts: 0, disposals: 0 };
  const inspected = signal("");
  let prepended = 0, appended = 0, streamed = 0, middleUpdated = 0;
  let list: ListRef | undefined;
  const label = (item: Item) => { stats.reads += 1; return item.text; };
  return <View class="h-full w-full">
    <View class="flex-row flex-wrap gap-2">
      <Button testID="list-stats" onPress={() => inspected.set("Stats: " + JSON.stringify(stats))}>Inspect reads</Button>
      <Button testID="list-append" onPress={() => items.update((previous) => [...previous, { id: "appended", text: "Appended" }])}>Append</Button>
      <Button testID="list-append-many" onPress={() => items.update((previous) => [...previous, { id: "extra-" + (++appended), text: "Extra " + appended }])}>Append extra</Button>
      <Button testID="list-prepend" onPress={() => items.update((previous) => [{ id: "pre-" + (++prepended), text: "Prepended " + prepended }, ...previous])}>Prepend</Button>
      <Button testID="list-replace-first" onPress={() => items.update((previous) => [{ id: "changed", text: "Changed first" }, ...previous.slice(1)])}>Replace first</Button>
      <Button testID="list-update-first" onPress={() => items.update((previous) => [{ ...previous[0]!, text: "Updated first" }, ...previous.slice(1)])}>Update first</Button>
      <Button testID="list-update-middle" onPress={() => items.update((previous) => previous.map((item, index) => index === 5000 ? { ...item, text: "Middle updated " + (++middleUpdated) } : item))}>Update middle</Button>
      <Button testID="list-stream" onPress={() => items.update((previous) => [...previous.slice(0, -1), { ...previous.at(-1)!, text: "Tail " + (++streamed) }])}>Stream tail</Button>
      <Button testID="list-remove-last" onPress={() => items.update((previous) => previous.slice(0, -1))}>Remove last</Button>
      <Button testID="list-remove-middle" onPress={() => items.update((previous) => previous.filter((_, index) => index !== 5000))}>Remove middle</Button>
      <Button testID="list-move" onPress={() => items.update((previous) => {
        if (!previous.length) return previous;
        const next = [...previous], [moved] = next.splice(Math.floor(next.length / 2), 1);
        next.splice(Math.min(2, next.length), 0, moved!);
        return next;
      })}>Move middle</Button>
      <Button testID="list-rebuild" onPress={() => items.update((previous) => previous.map((item) => ({ ...item })))}>Rebuild fresh DTOs</Button>
      <Button testID="list-jump" onPress={() => batch(() => {
        items.update((previous) => [{ id: "jump-pre", text: "Jump prepended" }, ...previous]);
        items.update((previous) => previous.filter((item) => item.id !== "0"));
        items.update((previous) => [...previous.slice(0, -1), { ...previous.at(-1)!, text: "Jumped tail" }]);
      })}>Jump snapshots</Button>
      <Button testID="list-small" onPress={() => items.set([{ id: "one", text: "first" }, { id: "two", text: "second" }, { id: "three", text: "third" }])}>Small</Button>
      <Button testID="list-small-append" onPress={() => items.update((previous) => [...previous, { id: "four-" + (++appended), text: "four" }])}>Small append</Button>
      <Button testID="list-remove-second" onPress={() => items.update((previous) => previous.filter((_, index) => index !== 1))}>Remove second</Button>
      <Button testID="list-reverse" onPress={() => items.update((previous) => [...previous].reverse())}>Reverse</Button>
      <Button testID="list-clear" onPress={() => items.set([])}>Clear</Button>
      <Button testID="list-reset" onPress={() => items.set(initialItems())}>Reset</Button>
      <Button testID="list-first" onPress={() => list?.scrollToIndex({ index: 0, animated: false })}>First</Button>
      <Button testID="list-middle" onPress={() => list?.scrollToIndex({ index: 5000, animated: false })}>Middle</Button>
      <Button testID="list-last" onPress={() => list?.scrollToEnd({ animated: false })}>Last</Button>
    </View>
    <Text>{inspected()}</Text>
    <List testID="snapshot-list" class="min-h-0 flex-1" each={items()} estimatedItemSize={32} initialScrollAtEnd
      maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 48 }} ref={(value) => { list = value; }}
      keyExtractor={(item) => item.id}>
      {(item) => {
        stats.mounts += 1;
        cleanup(() => { stats.disposals += 1; });
        return <Text testID={"snapshot-row-" + item().id} class="h-8 leading-8">{label(item())}</Text>;
      }}
    </List>
  </View>;
});
