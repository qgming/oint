import { List, Text, View } from "nsh";
import { ConversationMessageRow } from "../../conversation/message-row";
import { conversationRows } from "../../conversation/conversation-rows";
import { activeDelegation } from "../types";
import type { CollaborationCopy } from "../copy";
import { nativeMessages, type NativeAgent } from "./types";

export function NativeTranscript(props: { agent: NativeAgent; text: CollaborationCopy; english: boolean }) {
  const rows = () => conversationRows(nativeMessages(props.agent), activeDelegation(props.agent.status) ? nativeMessages(props.agent)[0]?.turnId : null);
  return <View testID="native-agent-transcript" class="min-h-0 min-w-0 flex-1">
    {props.agent.truncated && <Text role="alert" class="px-3 py-2 text-xs leading-5 text-muted-foreground">{props.english ? "Some older or oversized native output is not included in this view." : "部分较早或过大的原生输出未包含在此记录中。"}</Text>}
    <List testID="native-agent-messages" class="min-h-0 flex-1" contentClass="gap-5 py-4" each={rows()} keyExtractor={(row) => row.key} initialScrollAtEnd
      empty={() => <Text class="px-4 py-3 text-xs text-muted-foreground">{props.text.noHistory}</Text>}>
      {(row) => <ConversationMessageRow row={row()} embedded />}
    </List>
  </View>;
}
