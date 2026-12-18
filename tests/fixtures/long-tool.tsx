import { mount, signal, View } from "nsh";
import { Button } from "nsh/base";
import { ToolDetails } from "../../src/conversation/timeline/tool-details";
import { longToolMessage, type LongToolSample } from "./long-tool-data";

mount(() => {
  const sample = signal<LongToolSample>("shell");
  return <View class="h-full w-full gap-3 bg-background p-4">
    <View class="flex-row gap-2">
      {(["shell", "plan", "native"] as LongToolSample[]).map((choice) => <Button testID={"long-tool-select-" + choice} onPress={() => sample.set(choice)}>{choice}</Button>)}
    </View>
    <ToolDetails message={longToolMessage(sample())} streaming={false} />
  </View>;
});
