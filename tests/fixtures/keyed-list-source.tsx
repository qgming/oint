import { cleanup, computed, List, mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { createKeyedListSource, type KeyedListItem, type ListSnapshot } from "../../src/list-source";

type Item = { id: string; text: string };

mount(() => {
  const items = signal<Item[]>(Array.from({ length: 10_000 }, (_, index) => ({ id: String(index), text: "Item " + index })));
  const snapshotRows = createKeyedListSource<Item>((item) => item.id);
  const stats = { reads: 0, mounts: 0, disposals: 0 };
  const inspected = signal("");
  let streamed = 0;
  const source = computed((previous: ListSnapshot<KeyedListItem<Item>> | undefined) => {
    const snapshot = snapshotRows(items());
    return previous && snapshot.items === previous.items ? previous : { ...snapshot, at: (index: number) => { stats.reads += 1; return snapshot.at(index); } };
  });
  return <View class="h-full w-full">
    <View class="flex-row gap-2">
      <Button testID="keyed-stats" onPress={() => inspected.set("Stats: " + JSON.stringify(stats))}>Inspect</Button>
      <Button testID="keyed-stream" onPress={() => items.update((previous) => [...previous.slice(0, -1), { ...previous.at(-1)!, text: "Stream " + ++streamed }])}>Stream</Button>
      <Button testID="keyed-prepend" onPress={() => items.update((previous) => [{ id: "older", text: "Older" }, ...previous])}>Prepend</Button>
    </View>
    <Text>{inspected()}</Text>
    <List testID="keyed-list" class="min-h-0 flex-1" each={source()} estimatedItemSize={32} initialScrollAtEnd
      maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 48 }} keyExtractor={(row) => row.key}>
      {(row) => {
        stats.mounts += 1;
        cleanup(() => { stats.disposals += 1; });
        return <Text testID={"keyed-row-" + row().key} class="h-8 leading-8">{row().value().text}</Text>;
      }}
    </List>
  </View>;
});
