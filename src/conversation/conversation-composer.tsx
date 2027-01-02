import { effect, keymap, Overlay, Scroll, signal, Text, View, type InputRef } from "nsh";
import { Button, Input, type CommandRef } from "nsh/base";
import { ActionMenu, type MenuAction } from "../design/action-menu";
import { openDrawingBoard, registerDrawingAttachmentTarget } from "./drawing-board-state";
import type { PasteEvent } from "nsh";
import { FOCUS } from "../design/controls";
import { Icon } from "../design/icons";
import { interactionMotion, spinnerClass } from "../design/motion";
import { ModePicker } from "./mode-picker";
import { ModelPicker } from "./model-picker/model-picker";
import { PermissionPicker } from "./permission-picker";
import { SlashCommandMenu } from "./slash-commands/slash-command-menu";
import { useSlashCommands } from "./slash-commands/use-slash-commands";
import type { AgentCatalog, Attachment, Project, Session, SessionPage } from "../workbench";
import { Hint } from "../design/hint";
import { AttachmentCards } from "./attachment-cards";
import { MAX_ATTACHMENT_BYTES } from "./attachments";
import { ComposerWorkspaceStatus } from "./composer-workspace-status";
import { t } from "../i18n";

export interface ConversationComposerProps {
  session: Session;
  compact?: boolean;
  onEscape?(): void;
  readonlyPermission?: boolean;
  readOnly?: boolean;
  project?: Project;
  page?: SessionPage | null;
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
  onOpenFiles(projectId: string): void;
  onOpenGit(projectId: string): void;
  onChange(value: string): void;
  onAttach(): void;
  onAttachImages(): void;
  onAddDrawing(sessionId: string, file: File): Promise<boolean>;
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
  onConfigure(backend: string, model: string, permission: string, reasoningEffort?: string, sessionMode?: string): Promise<boolean>;
}

const queueAction = () => `h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground disabled:opacity-40 ${interactionMotion()} ${FOCUS}`;
const COMPOSER_ACTION = "h-9 w-9 shrink-0 items-center justify-center rounded-xl " + FOCUS;
const COMPOSER_ICON_BUTTON = COMPOSER_ACTION + " bg-muted-surface text-foreground hover:bg-hover disabled:opacity-40";
const COMPOSER_SEND_BUTTON = COMPOSER_ACTION + " bg-primary-fill text-primary-foreground hover:opacity-90 disabled:bg-muted-surface disabled:text-muted-foreground";

export function ConversationComposer(props: ConversationComposerProps) {
  const disabled = () => props.session.archived || props.readOnly || props.sending || props.pickingAttachments;
  const sendDisabled = () => disabled() || props.configuring;
  const hasContent = () => !!props.value.trim() || props.attachments.length > 0;
  const configDisabled = () => disabled() || props.active || props.configuring;
  const showStop = () => props.active && !hasContent();
  const drawingTarget = () => {
    const session = props.session;
    const add = props.onAddDrawing;
    return { sessionId: session.id, label: session.title, add: (file: File) => add(session.id, file) };
  };
  effect(() => {
    if (props.compact || props.session.archived) return;
    const target = drawingTarget();
    let active = true;
    let unregister: (() => void) | undefined;
    // Register after the reactive pass rather than writing global state inside it.
    queueMicrotask(() => { if (active) unregister = registerDrawingAttachmentTarget(target); });
    return () => { active = false; unregister?.(); };
  });
  const attachActions = (): MenuAction[] => [
    { testID: "composer-attach-file", label: t("conversation.composer.attachFile"), icon: "file", onSelect: props.onAttach },
    { testID: "composer-attach-image", label: t("conversation.composer.attachImage"), icon: "image", onSelect: props.onAttachImages },
    { testID: "composer-attach-drawing", label: t("conversation.composer.drawImage"), icon: "pencil", onSelect: () => {
      const target = drawingTarget();
      openDrawingBoard(target.add, undefined, target.label);
    } },
  ];
  let input: InputRef | undefined;
  let commandList: CommandRef | undefined;
  const inputFocused = signal(false);
  const slash = useSlashCommands({
    get session() { return props.session; }, get catalog() { return props.catalog; },
    get value() { return props.value; }, get disabled() { return disabled() || props.configuring; },
  });
  const dismissCommands = () => { slash.dismiss(); input?.focus(); };
  const cancelPanel = () => {
    if (slash.open()) dismissCommands();
    else props.onEscape?.();
  };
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
    <View testID={props.compact ? "side-session-composer" : "conversation-composer"}
      class={props.compact ? "w-full min-w-0 shrink-0 px-2 pb-2" : "mx-auto w-full max-w-3xl shrink-0 px-8 pb-2.5"}>
      {props.compact && props.onEscape && <Overlay onCancel={cancelPanel} style={{ pointerEvents: "none", width: 0, height: 0 }} />}
      {!!props.queued.length && (
        <View testID="queued-messages" class="mb-2 gap-1.5">
          {props.queuePaused && (
            <View class="flex-row items-center justify-between gap-2 px-1">
              <Text class="text-[11px] text-warning">{t("conversation.composer.paused")}</Text>
              <Button
                testID="resume-queued-messages"
                class={`h-7 flex-row items-center gap-1.5 rounded-md px-2 text-xs text-foreground hover:bg-hover disabled:opacity-40 ${interactionMotion()} ${FOCUS}`}
                accessibilityLabel={t("conversation.composer.resumeLabel")}
                tooltip={<Hint text={t("conversation.composer.resumeLabel")} />}
                disabled={props.sending || props.session.archived}
                onPress={props.onResumeQueued}
              >
                <Icon name="arrowUp" size={13} />
                <Text>{t("conversation.composer.resume")}</Text>
              </Button>
            </View>
          )}
          <Scroll class={props.compact ? "max-h-28" : "max-h-[180px]"} contentClass="gap-1.5">
            <Each of={props.queued} key={(message) => message.id}>
              {(message) => (
                <View
                  testID={"queued-message-" + message().id}
                  class={
                    "min-w-0 gap-1 rounded-[10px] border px-2.5 py-2 " +
                    (message().status === "failed"
                      ? "border-destructive/40 bg-destructive/5"
                      : "border-border bg-card")
                  }
                >
                  {!!message().attachments?.length && <AttachmentCards attachments={message().attachments!} testID={`queued-attachments-${message().id}`} size={56} />}
                  <View class="min-w-0 flex-row items-center gap-2.5">
                    {message().status === "sending" && (
                      <Icon name="loader" size={13} class={"text-muted-foreground " + spinnerClass()} />
                    )}
                    {message().status === "failed" && (
                      <Icon name="circleAlert" size={13} class="text-destructive" />
                    )}
                    <Text class="min-w-0 flex-1 line-clamp-2 text-xs leading-5 text-foreground">
                      {message().text || (message().attachments?.length ? t("conversation.composer.attachmentMessage") : "")}
                    </Text>
                    <View class="shrink-0 flex-row items-center gap-0.5">
                      {message().status === "queued" && (
                        <Button
                          testID={"send-queued-now-" + message().id}
                          class={queueAction() + " text-primary hover:bg-primary/10"}
                          accessibilityLabel={t("conversation.composer.sendNowLabel")}
                          tooltip={<Hint text={t("conversation.composer.sendNowHint")} />}
                          disabled={props.sending || props.session.archived}
                          onPress={() => props.onSendQueuedNow(message().id)}
                        >
                          <Icon name="send" size={13} />
                        </Button>
                      )}
                      {message().status === "failed" && (
                        <Button
                          testID={"retry-queued-" + message().id}
                          class={queueAction()}
                          accessibilityLabel={t("conversation.composer.retryLabel")}
                          tooltip={<Hint text={t("conversation.composer.retryHint")} />}
                          disabled={props.sending || props.session.archived}
                          onPress={() => props.onRetryQueued(message().id)}
                        >
                          <Icon name="refresh" size={13} />
                        </Button>
                      )}
                      <Button
                        class={queueAction()}
                        accessibilityLabel={t("conversation.composer.editLabel")}
                        tooltip={<Hint text={t("conversation.composer.editLabel")} />}
                        disabled={message().status === "sending" || props.session.archived}
                        onPress={() => props.onEditQueued(message())}
                      >
                        <Icon name="pencil" size={13} />
                      </Button>
                      <Button
                        class={queueAction() + " hover:text-destructive"}
                        accessibilityLabel={t("conversation.composer.deleteLabel")}
                        tooltip={<Hint text={t("conversation.composer.deleteLabel")} />}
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
      <View testID="composer-input-surface" class="rounded-2xl border border-input bg-composer">
        {!!props.attachments.length && <View class="px-2 pt-2"><AttachmentCards attachments={props.attachments} testID={props.compact ? "side-session-attachments" : "composer-attachments"}
          onRemove={props.onRemoveAttachment} disabled={sendDisabled()} /></View>}
        <Input
          testID={props.compact ? "side-session-input" : "message-input"}
          ref={(ref) => { input = ref; }}
          multiline
          autoCorrect={false}
          submitBehavior="submit"
          pasteMaxSize={MAX_ATTACHMENT_BYTES}
          class={props.compact ? "min-h-12 max-h-32 bg-transparent px-3 pt-2.5 pb-1 text-sm leading-5" : "min-h-14 max-h-64 bg-transparent px-3 pt-3 pb-1.5 text-sm leading-5"}
          accessibilityLabel={t("conversation.composer.inputLabel")}
          placeholder={
            props.session.archived || props.readOnly
              ? t("conversation.composer.readOnly")
              : props.active
                ? t("conversation.composer.queuedPlaceholder")
                : t("conversation.composer.placeholder")
          }
          value={props.value}
          onChange={({ value }) => { slash.selection.set(null); props.onChange(value); }}
          onPaste={(paste) => { if (paste.files.length || paste.uris.length || paste.tooLarge.length) props.onPasteAttachments(paste, MAX_ATTACHMENT_BYTES); }}
          onSelectionChange={({ start, end }) => slash.selection.set({ start, end })}
          onCompositionChange={({ composing }) => slash.composing.set(composing)}
          onFocus={() => inputFocused.set(true)}
          onBlur={() => inputFocused.set(false)}
          onSubmit={submit}
          readonly={props.session.archived || props.readOnly}
        />
        {!!props.error && (
          <Text class="px-3 pb-1.5 text-xs text-destructive" accessibilityLiveRegion="polite">
            {props.error}
          </Text>
        )}
        <View testID="composer-actions" class={props.compact ? "min-w-0 flex-row items-center gap-0.5 px-1.5 py-1.5" : "flex-row items-center gap-1.5 px-2.5 pt-1 pb-2"}>
          <ActionMenu placement="top" align="start"
            trigger={
              <Button
                testID={props.compact ? "side-session-attach" : "composer-attach"}
                class={COMPOSER_ICON_BUTTON + " " + interactionMotion()}
                disabled={sendDisabled()}
                accessibilityLabel={t("conversation.composer.attachLabel")}
                tooltip={<Hint text={props.pickingAttachments ? t("conversation.composer.attaching") : t("conversation.composer.attachLabel")} />}
              >
                <Icon name={props.pickingAttachments ? "loader" : "plus"} size={16} class={props.pickingAttachments ? spinnerClass() : ""} />
              </Button>
            }
            items={attachActions()}
          />
          <ModePicker
            value={props.session.sessionMode || "default"}
            disabled={configDisabled()}
            onChange={(sessionMode) => {
              void props.onConfigure(
                props.session.backend,
                props.session.model,
                props.session.permissionMode,
                props.session.reasoningEffort,
                sessionMode,
              );
            }}
          />
          <PermissionPicker
            compact
            iconOnly={props.compact}
            value={props.session.permissionMode}
            disabled={configDisabled() || !!props.readonlyPermission}
            onChange={(permissionMode) => {
              void props.onConfigure(
                props.session.backend,
                props.session.model,
                permissionMode,
                props.session.reasoningEffort,
                props.session.sessionMode,
              );
            }}
          />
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
          <If when={showStop()} else={<If when={props.active} else={
            <Button
              testID={props.compact ? "side-session-send" : "send-message"}
              class={COMPOSER_SEND_BUTTON + " " + interactionMotion()}
              disabled={sendDisabled() || !hasContent()}
              accessibilityLabel={t("conversation.composer.sendLabel")}
              tooltip={<Hint text={t("conversation.composer.sendHint")} />}
              onPress={props.onSend}
            >
              {props.sending ? (
                <Icon name="loader" size={15} class={spinnerClass()} />
              ) : (
                <Icon name="arrowUp" size={16} />
              )}
            </Button>
          }>
            <Button
              testID={props.compact ? "side-session-queue" : "queue-message"}
              class={COMPOSER_SEND_BUTTON + " " + interactionMotion()}
              disabled={sendDisabled() || !hasContent()}
              accessibilityLabel={t("conversation.composer.queueLabel")}
              tooltip={<Hint text={t("conversation.composer.queueHint")} />}
              onPress={props.onQueue}
            >
              <Icon name="arrowUp" size={16} />
            </Button>
          </If>}>
            <Button
              testID={props.compact ? "side-session-cancel" : "cancel-turn"}
              class={COMPOSER_ICON_BUTTON + " " + interactionMotion()}
              disabled={props.sending}
              accessibilityLabel={t("conversation.composer.stopLabel")}
              tooltip={<Hint text={t("conversation.composer.stopLabel")} />}
              onPress={props.onCancel}
            >
              <Icon name="stop" size={13} />
            </Button>
          </If>
        </View>
      </View>
      <ComposerWorkspaceStatus
        sessionId={props.session.id}
        project={props.project}
        telemetry={props.page?.sessionId === props.session.id ? props.page : null}
        onOpenFiles={props.onOpenFiles}
        onOpenGit={props.onOpenGit}
      />
    </View>
  );
}
