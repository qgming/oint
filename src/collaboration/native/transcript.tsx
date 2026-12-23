import { computed, List, signal, Text, View, type ListRef, type ScrollEvent } from "nsh";
import { Button } from "nsh/base";
import { ConversationMessageRow } from "../../conversation/message-row";
import { createConversationRows, type ConversationRow } from "../../conversation/conversation-rows";
import { activeDelegation, type CollaborationState } from "../types";
import type { CollaborationCopy } from "../copy";
import { nativeInstructionMessages, type NativeAgent } from "./types";
import { createNativeTimeline } from "./timeline";
import { FOCUS, QUIET_BUTTON } from "../../design/controls";
import { Hint } from "../../design/hint";
import { Icon } from "../../design/icons";
import { scrollerButtonStyle } from "../../design/motion";
import { t } from "../../i18n";
import { reuseRows } from "../../records";
import type { Message } from "../../workbench";
import { createKeyedListSource } from "../../list-source";

export function NativeTranscript(props: {
  agent: NativeAgent;
  text: CollaborationCopy;
  english: boolean;
  collaboration?: CollaborationState | null;
  embedded?: boolean;
  onInspectAgent?(id: string): void;
}) {
  const timeline = createNativeTimeline(() => props.agent);
  const messageList = signal<ListRef | undefined>(undefined);
  const followingLatest = signal(true);
  let dragging = false;
  let momentum = false;
  let scrollIntentUntil = 0;
  let lastScroll: ScrollEvent | null = null;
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
  const showLatestButton = computed(() => !props.embedded && rows().length > 0 && !followingLatest());
  const bannerClass = () => props.embedded ? "w-full px-3 py-2" : "mx-auto w-full max-w-3xl px-8 py-2";

  return (
    <View testID="native-agent-transcript" class="relative min-h-0 min-w-0 flex-1">
      {!!timeline.error() && (
        <View class={bannerClass()}>
          <Text role="alert" class="text-xs text-destructive">{timeline.error()}</Text>
        </View>
      )}
      {props.agent.truncated && (
        <View class={bannerClass()}>
          <Text role="alert" class="text-xs leading-5 text-muted-foreground">
            {props.english
              ? "Some legacy records or agent metadata may be incomplete; persisted transcript content remains readable."
              : "部分旧版记录或代理信息可能不完整；已保存的会话正文可继续读取。"}
          </Text>
        </View>
      )}
      <List
        testID="native-agent-messages"
        class="min-h-0 min-w-0 flex-1"
        contentClass={props.embedded ? "gap-5 py-4" : "gap-6 pt-6 pb-8"}
        each={list()}
        keyExtractor={(row) => row.key}
        ref={(value) => messageList.set(value)}
        initialScrollAtEnd
        maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 48 }}
        loadMoreAtStartThreshold={0.25}
        onLoadMoreAtStart={() => { if (timeline.nextBefore() != null && !timeline.loading()) void timeline.loadOlder(); }}
        onScrollDragStart={() => { dragging = true; }}
        onScrollDragEnd={() => { dragging = false; }}
        onMomentumStart={() => { momentum = true; }}
        onMomentumEnd={() => { momentum = false; }}
        onWheel={({ delta, modifiers }) => { if (delta.y && !modifiers.control && !modifiers.shift) scrollIntentUntil = Date.now() + 500; }}
        onKeyDown={({ key, defaultPrevented, isComposing }) => {
          if (!defaultPrevented && !isComposing && ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(key)) scrollIntentUntil = Date.now() + 500;
        }}
        onScrollEnd={() => { dragging = false; momentum = false; scrollIntentUntil = 0; }}
        onScroll={(event) => {
          const { offset, contentSize, size } = event;
          const previous = lastScroll;
          lastScroll = event;
          const offsetChanged = !previous || Math.abs(offset.y - previous.offset.y) > 0.5;
          const stableLayout = previous && Math.abs(contentSize.height - previous.contentSize.height) <= 0.5
            && Math.abs(contentSize.width - previous.contentSize.width) <= 0.5
            && Math.abs(size.height - previous.size.height) <= 0.5 && Math.abs(size.width - previous.size.width) <= 0.5;
          if (offsetChanged && (dragging || momentum || Date.now() <= scrollIntentUntil || stableLayout)) {
            followingLatest.set(contentSize.height - size.height - offset.y <= 48);
          }
        }}
        header={() => (
          <View class={props.embedded ? "items-center" : "mx-auto w-full max-w-3xl items-center px-8"}>
            {timeline.nextBefore() != null && (
              <Button testID="native-agent-older-messages" class={`${QUIET_BUTTON} my-2 text-muted-foreground`} disabled={timeline.loading()} onPress={() => { void timeline.loadOlder(); }}>
                {props.text.older}
              </Button>
            )}
          </View>
        )}
        empty={() => (
          <View class={props.embedded ? "px-4 py-3" : "mx-auto w-full max-w-3xl px-8 py-8 items-center"}>
            <Text class="text-xs text-muted-foreground">{props.text.noHistory}</Text>
          </View>
        )}
      >
        {(row) => (
          <ConversationMessageRow
            row={row().value()}
            sessionId={props.agent.owner}
            collaboration={props.collaboration}
            onInspectAgent={props.onInspectAgent}
            embedded={props.embedded}
          />
        )}
      </List>
      {!props.embedded && (
        <View
          class="absolute bottom-4 left-1/2 z-10 -translate-x-1/2"
          style={scrollerButtonStyle(showLatestButton())}
          accessibilityElementsHidden={!showLatestButton()}
          importantForAccessibility={showLatestButton() ? "auto" : "no-hide-descendants"}
        >
          <Button
            testID={showLatestButton() ? "native-agent-latest-messages" : undefined}
            class={`h-8 w-8 items-center justify-center rounded-full border border-border bg-background text-foreground shadow-sm transition-colors hover:bg-muted ${FOCUS}`}
            accessibilityLabel={t("conversation.scrollLatest")}
            tooltip={<Hint text={t("conversation.scrollLatest")} />}
            onPress={() => {
              dragging = false;
              momentum = false;
              scrollIntentUntil = 0;
              followingLatest.set(true);
              messageList()?.scrollToEnd({ animated: false });
            }}
          >
            <Icon name="arrowDown" size={15} />
          </Button>
        </View>
      )}
    </View>
  );
}
