import { computed, List, Text, View } from "nsh";
import { Button } from "nsh/base";
import { ConversationMessageRow } from "../../conversation/message-row";
import { createConversationRows, type ConversationRow } from "../../conversation/conversation-rows";
import { activeDelegation, type CollaborationState } from "../types";
import type { CollaborationCopy } from "../copy";
import { nativeInstructionMessages, type NativeAgent } from "./types";
import { createNativeTimeline } from "./timeline";
import { QUIET_BUTTON } from "../../design/controls";
import { reuseRows } from "../../records";
import type { Message } from "../../workbench";
import { createKeyedListSource } from "../../list-source";

export function NativeTranscript(props: { agent: NativeAgent; text: CollaborationCopy; english: boolean; collaboration?: CollaborationState | null; onInspectAgent?(id: string): void }) {
  const timeline = createNativeTimeline(() => props.agent);
  const messages = computed((previous: Message[] | undefined) => {
    const loaded = timeline.messages();
    const legacy = nativeInstructionMessages(props.agent, loaded, !timeline.loading() && timeline.nextBefore() == null);
    const latest = loaded.at(-1)?.turnId;
    const failed = new Set(loaded.filter((message) => message.role === "error").map((message) => message.turnId));
    const incoming = [...legacy, ...loaded.map((message) => {
      const turnStatus = message.turnId === latest ? props.agent.status : failed.has(message.turnId) ? "failed" : activeDelegation(message.turnStatus) ? "completed" : message.turnStatus;
      return message.turnStatus === turnStatus ? message : { ...message, turnStatus };
    })];
    return reuseRows(previous ?? [], incoming, (message) => message.id);
  });
  const buildRows = createConversationRows();
  const rows = computed(() => {
    const transcript = messages();
    return buildRows(transcript, activeDelegation(props.agent.status) ? transcript.at(-1)?.turnId : null);
  });
  const snapshotRows = createKeyedListSource<ConversationRow>((row) => row.key);
  const list = computed(() => snapshotRows(rows()));
  return <View testID="native-agent-transcript" class="min-h-0 min-w-0 flex-1">
    {!!timeline.error() && <Text role="alert" class="px-3 py-2 text-xs text-destructive">{timeline.error()}</Text>}
    {props.agent.truncated && <Text role="alert" class="px-3 py-2 text-xs leading-5 text-muted-foreground">{props.english ? "Some legacy records or agent metadata may be incomplete; persisted transcript content remains readable." : "部分旧版记录或代理信息可能不完整；已保存的会话正文可继续读取。"}</Text>}
    <List testID="native-agent-messages" class="min-h-0 flex-1" contentClass="gap-5 py-4" each={list()} keyExtractor={(row) => row.key} initialScrollAtEnd loadMoreAtStartThreshold={0.25}
      onLoadMoreAtStart={() => { if (timeline.nextBefore() != null && !timeline.loading()) void timeline.loadOlder(); }}
      header={() => <View class="items-center">{timeline.nextBefore() != null && <Button testID="native-agent-older-messages" class={QUIET_BUTTON} disabled={timeline.loading()} onPress={() => { void timeline.loadOlder(); }}>{props.text.older}</Button>}</View>}
      empty={() => <Text class="px-4 py-3 text-xs text-muted-foreground">{props.text.noHistory}</Text>}>
      {(row) => <ConversationMessageRow row={row().value()} sessionId={props.agent.owner} collaboration={props.collaboration} onInspectAgent={props.onInspectAgent} embedded />}
    </List>
  </View>;
}
