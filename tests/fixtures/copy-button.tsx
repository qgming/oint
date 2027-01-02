import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { CopyButton } from "../../src/conversation/timeline/code-block";

mount(() => {
  const current = signal({ key: "first", value: "first value" });
  return <View class="gap-2 p-4">
    <Text testID="copy-fixture-value">{current().value}</Text>
    <CopyButton testID="copy-feedback" itemKey={current().key} value={current().value} />
    <Button testID="copy-fixture-recycle" onPress={() => current.set({ key: "second", value: "first value" })}>Recycle item</Button>
  </View>;
});
