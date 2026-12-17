import { Scroll, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { FOCUS } from "../design/controls";
import { Icon } from "../design/icons";
import { ModelPicker } from "./model-picker/model-picker";
import type { AgentCatalog, Session } from "../workbench";

export interface ConversationComposerProps {
  session: Session;
  catalog: AgentCatalog;
  value: string;
  sending: boolean;
  active: boolean;
  configuring: boolean;
  error: string;
  queued: { id: string; text: string; status: "queued" | "sending" | "failed"; error?: string }[];
  queuePaused: boolean;
  onChange(value: string): void;
  onSend(): void;
  onCancel(): void;
  onQueue(): void;
  onEditQueued(message: { id: string; text: string }): void;
  onRemoveQueued(id: string): void;
  onRetryQueued(id: string): void;
  onSendQueuedNow(id: string): void;
  onResumeQueued(): void;
  onConfigure(backend: string, model: string, permission: string, reasoningEffort?: string): Promise<boolean>;
}

const CIRCLE_BUTTON = `h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-40 ${FOCUS}`;
const QUEUE_ACTION = `h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 ${FOCUS}`;

export function ConversationComposer(props: ConversationComposerProps) {
  const disabled = () => props.session.archived || props.sending;
  const configDisabled = () => disabled() || props.active || props.configuring;
  const showStop = () => props.active && !props.value.trim();

  return (
    <View testID="conversation-composer" class="mx-auto w-full max-w-3xl shrink-0 px-8 pb-5">
      {!!props.queued.length && (
        <View testID="queued-messages" class="mb-2 gap-1.5">
          {props.queuePaused && (
            <View class="flex-row items-center justify-between gap-2 px-1">
              <Text class="text-[11px] text-[#b2802d] dark:text-[#d4ad67]">待发送队列已暂停</Text>
              <Button
                testID="resume-queued-messages"
                class={`h-7 flex-row items-center gap-1.5 rounded-md px-2 text-xs text-foreground transition-colors hover:bg-accent disabled:opacity-40 ${FOCUS}`}
                accessibilityLabel="继续发送待发送消息"
                tooltip="继续发送待发送消息"
                disabled={props.sending || props.session.archived}
                onPress={props.onResumeQueued}
              >
                <Icon name="arrowUp" size={13} />
                <Text>继续发送</Text>
              </Button>
            </View>
          )}
          <Scroll class="max-h-[180px]" contentClass="gap-1.5">
            <Each of={props.queued} key={(message) => message.id}>
              {(message) => (
                <View
                  testID={"queued-message-" + message().id}
                  class={
                    "min-w-0 gap-1 rounded-[10px] border px-2.5 py-2 " +
                    (message().status === "failed"
                      ? "border-destructive/40 bg-destructive/5"
                      : "border-border bg-muted")
                  }
                >
                  <View class="min-w-0 flex-row items-center gap-2.5">
                    {message().status === "sending" && (
                      <Icon name="loader" size={13} class="animate-spin text-muted-foreground motion-reduce:animate-none" />
                    )}
                    {message().status === "failed" && (
                      <Icon name="circleAlert" size={13} class="text-destructive" />
                    )}
                    <Text class="min-w-0 flex-1 line-clamp-2 text-xs leading-5 text-foreground">
                      {message().text}
                    </Text>
                    <View class="shrink-0 flex-row items-center gap-0.5">
                      {message().status === "queued" && (
                        <Button
                          testID={"send-queued-now-" + message().id}
                          class={QUEUE_ACTION + " text-primary hover:bg-primary/10"}
                          accessibilityLabel="立即发送待发送消息"
                          tooltip="立即发送（暂停当前回复）"
                          disabled={props.sending || props.session.archived}
                          onPress={() => props.onSendQueuedNow(message().id)}
                        >
                          <Icon name="send" size={13} />
                        </Button>
                      )}
                      {message().status === "failed" && (
                        <Button
                          testID={"retry-queued-" + message().id}
                          class={QUEUE_ACTION}
                          accessibilityLabel="重试发送待发送消息"
                          tooltip="重试发送"
                          disabled={props.sending || props.session.archived}
                          onPress={() => props.onRetryQueued(message().id)}
                        >
                          <Icon name="refresh" size={13} />
                        </Button>
                      )}
                      <Button
                        class={QUEUE_ACTION}
                        accessibilityLabel="编辑待发送消息"
                        tooltip="编辑待发送消息"
                        disabled={message().status === "sending" || props.session.archived}
                        onPress={() => props.onEditQueued(message())}
                      >
                        <Icon name="pencil" size={13} />
                      </Button>
                      <Button
                        class={`${QUEUE_ACTION} hover:text-destructive`}
                        accessibilityLabel="删除待发送消息"
                        tooltip="删除待发送消息"
                        disabled={message().status === "sending" || props.session.archived}
                        onPress={() => props.onRemoveQueued(message().id)}
                      >
                        <Icon name="trash" size={13} />
                      </Button>
                    </View>
                  </View>
                  {!!message().error && (
                    <Text class="text-[11px] leading-4 text-destructive">{message().error}</Text>
                  )}
                </View>
              )}
            </Each>
          </Scroll>
        </View>
      )}

      <View class="rounded-2xl border border-input bg-card transition-colors focus-within:border-ring dark:bg-input/30">
        <Input
          testID="message-input"
          multiline
          submitBehavior="submit"
          class="min-h-14 max-h-64 bg-transparent px-3 pt-3 pb-1.5 text-sm leading-5"
          accessibilityLabel="消息内容"
          placeholder={
            props.session.archived
              ? "已归档会话为只读"
              : props.active
                ? "描述后续任务，按 Enter 加入队列…"
                : "描述任务，或让当前 Agent 派遣另一位 Agent…"
          }
          value={props.value}
          onChange={({ value }) => props.onChange(value)}
          onSubmit={() => (props.active ? props.onQueue() : props.onSend())}
          disabled={disabled()}
        />
        {!!props.error && (
          <Text class="px-3 pb-1.5 text-xs text-destructive" accessibilityLiveRegion="polite">
            {props.error}
          </Text>
        )}
        <View class="flex-row items-center gap-2 px-2.5 pt-1 pb-2">
          <Button
            testID="composer-attach"
            class={`${CIRCLE_BUTTON} border border-border text-muted-foreground hover:bg-accent hover:text-foreground`}
            disabled
            accessibilityLabel="添加文件或图片"
            tooltip="添加文件或图片尚未接入原生工作台"
          >
            <Icon name="plus" size={16} />
          </Button>
          <View class="min-w-0 flex-1" />
          <ModelPicker
            session={props.session}
            catalog={props.catalog}
            disabled={configDisabled()}
            saving={props.configuring}
            error={props.error}
            onConfigure={props.onConfigure}
          />
          {showStop() ? (
            <Button
              testID="cancel-turn"
              class={`${CIRCLE_BUTTON} bg-primary text-primary-foreground hover:opacity-90`}
              disabled={props.sending}
              accessibilityLabel="停止生成"
              tooltip="停止生成"
              onPress={props.onCancel}
            >
              <Icon name="stop" size={13} />
            </Button>
          ) : props.active ? (
            <Button
              testID="queue-message"
              class={`${CIRCLE_BUTTON} bg-primary text-primary-foreground hover:opacity-90`}
              disabled={disabled() || !props.value.trim()}
              accessibilityLabel="排队发送消息"
              tooltip="当前回复完成后发送"
              onPress={props.onQueue}
            >
              <Icon name="arrowUp" size={16} />
            </Button>
          ) : (
            <Button
              testID="send-message"
              class={`${CIRCLE_BUTTON} bg-primary text-primary-foreground hover:opacity-90`}
              disabled={disabled() || !props.value.trim()}
              accessibilityLabel="发送消息"
              tooltip="发送消息（Enter；Shift+Enter 换行）"
              onPress={props.onSend}
            >
              {props.sending ? (
                <Icon name="loader" size={15} class="animate-spin motion-reduce:animate-none" />
              ) : (
                <Icon name="arrowUp" size={16} />
              )}
            </Button>
          )}
        </View>
      </View>
    </View>
  );
}
