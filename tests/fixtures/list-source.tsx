import { computed, List, mount, signal, Text, View, type ListRef } from "nsh";
import { Button } from "nsh/base";
import { listSnapshot, type ListSnapshot } from "../../src/list-source";

type Item = { id: string; text: string };

mount(() => {
  const items = signal<Item[]>(Array.from({ length: 10_000 }, (_, index) => ({ id: String(index), text: "Item " + index })));
  let itemReads = 0;
  const source = computed((previous: ListSnapshot<Item> | undefined) => {
    const snapshot = listSnapshot(items(), previous);
    return snapshot === previous ? snapshot : { ...snapshot, at: (index: number) => { itemReads += 1; return snapshot.at(index); } };
  });
  const inspected = signal("");
  let list: ListRef | undefined;
  return <View class="h-full w-full">
    <View class="flex-row flex-wrap gap-2">
      <Button testID="list-stats" onPress={() => inspected.set("Item reads: " + itemReads)}>Inspect reads</Button>
      <Button testID="list-append" onPress={() => items.update((previous) => [...previous, { id: "appended", text: "Appended" }])}>Append</Button>
      <Button testID="list-replace-first" onPress={() => items.update((previous) => [{ id: "changed", text: "Changed first" }, ...previous.slice(1)])}>Replace first</Button>
      <Button testID="list-update-first" onPress={() => items.update((previous) => [{ ...previous[0]!, text: "Updated first" }, ...previous.slice(1)])}>Update first</Button>
      <Button testID="list-remove-last" onPress={() => items.update((previous) => previous.slice(0, -1))}>Remove last</Button>
      <Button testID="list-first" onPress={() => list?.scrollToIndex({ index: 0, animated: false })}>First</Button>
      <Button testID="list-last" onPress={() => list?.scrollToEnd({ animated: false })}>Last</Button>
    </View>
    <Text>{inspected()}</Text>
    <List testID="snapshot-list" class="min-h-0 flex-1" each={source()} estimatedItemSize={32} initialScrollAtEnd
      maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 48 }} ref={(value) => { list = value; }}
      keyExtractor={(item) => item.id}>
      {(item) => <Text testID={"snapshot-row-" + item().id} class="h-8 leading-8">{item().text}</Text>}
    </List>
  </View>;
});
