import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Hint } from "../../src/design/hint";

mount(() => {
  const presses = signal(0);
  return <View class="flex-1 items-center justify-center gap-4 bg-background">
    <Button testID="hint-trigger" class="rounded-md border border-border px-3 py-2"
      tooltip={<Hint text="原生操作提示" />} onPress={() => presses.update((value) => value + 1)}>
      <Text>带提示的操作</Text>
    </Button>
    <Button testID="empty-hint-trigger" class="rounded-md border border-border px-3 py-2" tooltip={<Hint />}>
      <Text>无提示的操作</Text>
    </Button>
    <Text testID="hint-presses">{"按下次数：" + presses()}</Text>
  </View>;
});
