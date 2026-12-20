import { effect, keymap, Scroll, signal, Text, View, type InputRef } from "nsh";
import { Button, Input, type CommandRef } from "nsh/base";
import type { PasteEvent } from "nsh";
import { CARD_ICON_BUTTON, FOCUS } from "../design/controls";
import { Icon } from "../design/icons";
import { ModelPicker } from "./model-picker/model-picker";
import { SlashCommandMenu } from "./slash-commands/slash-command-menu";
import { useSlashCommands } from "./slash-commands/use-slash-commands";
import type { AgentCatalog, Attachment, Session } from "../workbench";
import { Hint } from "../design/hint";
import { AttachmentCards } from "./attachment-cards";
import { MAX_ATTACHMENT_BYTES } from "./attachments";

export interface ConversationComposerProps {
  session: Session;
  catalog: AgentCatalog;
  value: string;
  attachments: Attachment[];
  pickingAttachments: boolean;
  sending: boolean;
  active: boolean;
  configuring: boolean;
  error: string;
  queued: { id: string; text: string; attachments?: Attachment[]; status: "queued" | "sending" | "failed"; error?: string }[];
  queuePaused: boolean;
  onChange(value: string): void;
  onAttach(): void;
  onPasteAttachments(paste: PasteEvent, pasteMaxSize: number): void;
  onRemoveAttachment(id: string): void;
  onSend(): void;
  onCancel(): void;
  onQueue(): void;
  onEditQueued(message: { id: string; text: string; attachments?: Attachment[] }): void;
  onRemoveQueued(id: string): void;
  onRetryQueued(id: string): void;
  onSendQueuedNow(id: string): void;
  onResumeQueued(): void;
  onConfigure(backend: string, model: string, permission: string, reasoningEffort?: string): Promise<boolean>;
}

const QUEUE_ACTION = `h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 ${FOCUS}`;

export function ConversationComposer(props: ConversationComposerProps) {
  const disabled = () => props.session.archived || props.sending || props.pickingAttachments;
  const sendDisabled = () => disabled() || props.configuring;
  const hasContent = () => !!props.value.trim() || props.attachments.length > 0;
  const configDisabled = () => disabled() || props.active || props.configuring;
  const showStop = () => props.active && !hasContent();
  let input: InputRef | undefined;
  let commandList: CommandRef | undefined;
  const inputFocused = signal(false);
  const slash = useSlashCommands({
    get session() { return props.session; }, get catalog() { return props.catalog; },
    get value() { return props.value; }, get disabled() { return disabled() || props.configuring; },
  });
  const dismissCommands = () => { slash.dismiss(); input?.focus(); };
  const selectCommand = (name: string, execute = false) => {
    if (execute && (props.active || props.configuring || !slash.canExecute())) return;
    const selected = slash.choose(name);
    if (!selected) return;
    slash.selection.set({ start: selected.caret, end: selected.caret });
    props.onChange(execute ? selected.text.trim() : selected.text);
    slash.dismiss();
    if (execute) props.onSend();
    else { input?.focus(); input?.setSelection(selected.caret); }
  };
  const submit = () => {
    if (slash.composing() || sendDisabled()) return;
    if (slash.open()) { const command = slash.chosen(); if (command) selectCommand(command.name); }
    else if (props.active) props.onQueue();
    else props.onSend();
  };
  const moveCommand = (direction: number) => {
    const commands = slash.commands();
    if (!commands.length) return;
    const current = commands.findIndex((command) => command.name === slash.chosen()?.name);
    const index = (current + direction + commands.length) % commands.length;
    const command = commands[index];
    slash.highlighted.set(command.name);
    commandList?.highlight(command.name);
  };
  effect(() => {
    if (!inputFocused() || !slash.open()) return;
    return keymap.bind({
      escape: dismissCommands,
      tab: () => { const command = slash.chosen(); if (command) selectCommand(command.name); },
      up: () => moveCommand(-1),
      down: () => moveCommand(1),
    }, { forFocus: true, when: "always", repeat: true });
  });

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
                tooltip={<Hint text="继续发送待发送消息" />}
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
                  {!!message().attachments?.length && <AttachmentCards attachments={message().attachments!} testID={`queued-attachments-${message().id}`} size={56} />}
                  <View class="min-w-0 flex-row items-center gap-2.5">
                    {message().status === "sending" && (
                      <Icon name="loader" size={13} class="animate-spin text-muted-foreground motion-reduce:animate-none" />
                    )}
                    {message().status === "failed" && (
                      <Icon name="circleAlert" size={13} class="text-destructive" />
                    )}
                    <Text class="min-w-0 flex-1 line-clamp-2 text-xs leading-5 text-foreground">
                      {message().text || (message().attachments?.length ? "附件消息" : "")}
                    </Text>
                    <View class="shrink-0 flex-row items-center gap-0.5">
                      {message().status === "queued" && (
                        <Button
                          testID={"send-queued-now-" + message().id}
                          class={QUEUE_ACTION + " text-primary hover:bg-primary/10"}
                          accessibilityLabel="立即发送待发送消息"
                          tooltip={<Hint text="立即发送（暂停当前回复）" />}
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
                          tooltip={<Hint text="重试发送" />}
                          disabled={props.sending || props.session.archived}
                          onPress={() => props.onRetryQueued(message().id)}
                        >
                          <Icon name="refresh" size={13} />
                        </Button>
                      )}
                      <Button
                        class={QUEUE_ACTION}
                        accessibilityLabel="编辑待发送消息"
                        tooltip={<Hint text="编辑待发送消息" />}
                        disabled={message().status === "sending" || props.session.archived}
                        onPress={() => props.onEditQueued(message())}
                      >
                        <Icon name="pencil" size={13} />
                      </Button>
                      <Button
                        class={`${QUEUE_ACTION} hover:text-destructive`}
                        accessibilityLabel="删除待发送消息"
                        tooltip={<Hint text="删除待发送消息" />}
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

      {slash.open() && <SlashCommandMenu backend={props.session.backend} picker={slash} executingDisabled={disabled() || props.active || props.configuring}
        onSelect={selectCommand} onDismiss={dismissCommands} onRef={(ref) => { commandList = ref; }} />}
      <View testID="composer-input-surface" class="rounded-2xl border border-input bg-card transition-colors focus-within:border-ring/60 dark:bg-input/30">
        {!!props.attachments.length && <View class="px-2 pt-2"><AttachmentCards attachments={props.attachments} testID="composer-attachments"
          onRemove={props.onRemoveAttachment} disabled={sendDisabled()} /></View>}
        <Input
          testID="message-input"
          ref={(ref) => { input = ref; }}
          multiline
          submitBehavior="submit"
          pasteMaxSize={MAX_ATTACHMENT_BYTES}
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
          onChange={({ value }) => { slash.selection.set(null); props.onChange(value); }}
          onPaste={(paste) => { if (paste.files.length || paste.uris.length || paste.tooLarge.length) props.onPasteAttachments(paste, MAX_ATTACHMENT_BYTES); }}
          onSelectionChange={({ start, end }) => slash.selection.set({ start, end })}
          onCompositionChange={({ composing }) => slash.composing.set(composing)}
          onFocus={() => inputFocused.set(true)}
          onBlur={() => inputFocused.set(false)}
          onSubmit={submit}
          disabled={disabled()}
        />
        {!!props.error && (
          <Text class="px-3 pb-1.5 text-xs text-destructive" accessibilityLiveRegion="polite">
            {props.error}
          </Text>
        )}
        <View testID="composer-actions" class="flex-row items-center gap-2 px-2.5 pt-1 pb-2">
          <Button
            testID="composer-attach"
            class={CARD_ICON_BUTTON}
            disabled={sendDisabled()}
            accessibilityLabel="添加文件或图片"
            tooltip={<Hint text={props.pickingAttachments ? "正在添加附件…" : "添加文件或图片"} />}
            onPress={props.onAttach}
          >
            <Icon name={props.pickingAttachments ? "loader" : "plus"} size={16} class={props.pickingAttachments ? "animate-spin motion-reduce:animate-none" : ""} />
          </Button>
          <View class="min-w-0 flex-1 flex-row justify-end">
            <ModelPicker
              session={props.session}
              catalog={props.catalog}
              disabled={configDisabled()}
              saving={props.configuring}
              error={props.error}
              onConfigure={props.onConfigure}
            />
          </View>
          {showStop() ? (
            <Button
              testID="cancel-turn"
              class={CARD_ICON_BUTTON}
              disabled={props.sending}
              accessibilityLabel="停止生成"
              tooltip={<Hint text="停止生成" />}
              onPress={props.onCancel}
            >
              <Icon name="stop" size={13} />
            </Button>
          ) : props.active ? (
            <Button
              testID="queue-message"
              class={CARD_ICON_BUTTON + " text-primary"}
              disabled={sendDisabled() || !hasContent()}
              accessibilityLabel="排队发送消息"
              tooltip={<Hint text="当前回复完成后发送" />}
              onPress={props.onQueue}
            >
              <Icon name="arrowUp" size={16} />
            </Button>
          ) : (
            <Button
              testID="send-message"
              class={CARD_ICON_BUTTON + " text-primary"}
              disabled={sendDisabled() || !hasContent()}
              accessibilityLabel="发送消息"
              tooltip={<Hint text="发送消息（Enter；Shift+Enter 换行）" />}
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
