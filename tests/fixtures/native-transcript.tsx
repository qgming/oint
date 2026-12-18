import { mount, Text, View } from "nsh";
import { Button } from "nsh/base";
import { createNativeTimeline } from "../../src/collaboration/native/timeline";
import { useMessageBody } from "../../src/conversation/timeline/message-body";
import type { Message } from "../../src/workbench";

function BodySummary(props: { message: Message }) {
  const body = useMessageBody(() => props.message);
  const input = useMessageBody(() => props.message, true);
  return <View>
    <Text testID={"body-size-" + props.message.sequence}>{new TextEncoder().encode(body.text()).length}</Text>
    <Text testID={"body-tail-" + props.message.sequence}>{body.text().slice(-20)}</Text>
    <Text testID={"input-size-" + props.message.sequence}>{new TextEncoder().encode(input.text()).length}</Text>
    <Text testID={"input-tail-" + props.message.sequence}>{input.text().slice(-20)}</Text>
    {!!body.error() && <Text role="alert">{body.error()}</Text>}
    {!!input.error() && <Text role="alert">{input.error()}</Text>}
  </View>;
}

mount(() => {
  const timeline = createNativeTimeline(() => ({
    id: "native-worker", owner: "session-2", backend: "claude", model: "", parentId: "", parentToolId: "",
    name: "native reviewer", instruction: "", status: "running", startedAt: 100, updatedAt: 200, truncated: false,
  }));
  return <View class="h-full w-full">
    <Text testID="native-count">{timeline.messages().length}</Text>
    <Text testID="native-sequences">{timeline.messages().map((message) => message.sequence).join(",")}</Text>
    <Text testID="native-cursor">{timeline.nextBefore() ?? "complete"}</Text>
    <Button testID="native-refresh" onPress={() => { void timeline.refresh(); }}>Refresh</Button>
    <Button testID="native-older" disabled={timeline.loading() || timeline.nextBefore() == null} onPress={() => { void timeline.loadOlder(); }}>Older</Button>
    {!!timeline.error() && <Text role="alert">{timeline.error()}</Text>}
    {timeline.messages().slice(0, 1).map((message) => <BodySummary message={message} />)}
  </View>;
});
