import { Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { Icon } from "../design/icons";
import { ModelPicker } from "./model-picker/model-picker";
import { PermissionPicker } from "./permission-picker";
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
  onResumeQueued(): void;
  onConfigure(backend: string, model: string, permission: string, reasoningEffort?: string): Promise<boolean>;
}

const ICON_BUTTON = "h-8 w-8 shrink-0 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40";

export function ConversationComposer(props: ConversationComposerProps) {
  const disabled = () => props.session.archived || props.sending;
  const configDisabled = () => disabled() || props.active || props.configuring;
  return <View testID="conversation-composer" class="mx-auto w-full max-w-3xl shrink-0 px-8 pb-5">
    {!!props.queued.length && <View testID="queued-messages" class="mb-2 gap-1.5">
      <View class="flex-row items-center gap-2 px-1">
        <Text class="flex-1 text-[11px] font-medium text-muted-foreground">待发送 · {props.queued.length}</Text>
        {props.queuePaused && <>
          <Text class="text-[11px] text-amber-600">已暂停</Text>
          <Button testID="resume-queued-messages" class="h-7 flex-row items-center gap-1.5 rounded-md px-2 text-[11px] text-primary hover:bg-accent" accessibilityLabel="继续发送待发送消息" tooltip="继续发送待发送消息" disabled={props.sending || props.session.archived} onPress={props.onResumeQueued}><Icon name="send" size={12} /><Text>继续</Text></Button>
        </>}
      </View>
      <Each of={props.queued} key={(message) => message.id}>
        {(message) => <View testID={"queued-message-" + message().id} class={"min-w-0 gap-1 rounded-lg border px-2.5 py-1.5 " + (message().status === "failed" ? "border-destructive/40 bg-destructive/5" : "border-border bg-card/80")}>
          <View class="min-h-7 flex-row items-center gap-2">
            <Icon name={message().status === "sending" ? "loader" : message().status === "failed" ? "warning" : "clock"} size={13} class={message().status === "failed" ? "text-destructive" : message().status === "sending" ? "animate-spin text-primary motion-reduce:animate-none" : "text-muted-foreground"} />
            <Text class="min-w-0 flex-1 truncate text-xs text-foreground">{message().text}</Text>
            {message().status === "failed" && <Button testID={"retry-queued-" + message().id} class="h-7 flex-row items-center gap-1 rounded-md px-2 text-[11px] text-primary hover:bg-accent disabled:opacity-40" accessibilityLabel="重试发送待发送消息" tooltip="重试发送" disabled={props.sending || props.session.archived} onPress={() => props.onRetryQueued(message().id)}><Icon name="refresh" size={12} /><Text>重试</Text></Button>}
            <Button class="h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent" accessibilityLabel="编辑待发送消息" tooltip="编辑待发送消息" disabled={message().status === "sending" || props.session.archived} onPress={() => props.onEditQueued(message())}><Icon name="squarePen" size={13} /></Button>
            <Button class="h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-destructive" accessibilityLabel="删除待发送消息" tooltip="删除待发送消息" disabled={message().status === "sending" || props.session.archived} onPress={() => props.onRemoveQueued(message().id)}><Icon name="trash" size={13} /></Button>
          </View>
          {!!message().error && <Text class="pl-5 text-[11px] leading-4 text-destructive">{message().error}</Text>}
        </View>}
      </Each>
    </View>}
    <View class="rounded-2xl border border-border bg-card px-2.5 pt-1.5 pb-2 focus-within:border-ring">
      <Input testID="message-input" multiline submitBehavior="submit" class="min-h-16 max-h-64 px-0.5 py-1.5 text-[13px] leading-5" accessibilityLabel="消息内容" placeholder={props.session.archived ? "已归档会话为只读" : props.active ? "描述后续任务，按 Enter 加入队列…" : "描述任务，按 Enter 发送…"} value={props.value} onChange={({ value }) => props.onChange(value)} onSubmit={() => props.active ? props.onQueue() : props.onSend()} disabled={disabled()} />
      {!!props.error && <Text class="px-1 pb-2 text-xs text-destructive" accessibilityLiveRegion="polite">{props.error}</Text>}
      <View class="flex-row items-center gap-1.5">
        <Button testID="composer-attach" class={`${ICON_BUTTON} border border-border text-muted-foreground hover:bg-accent`} disabled accessibilityLabel="添加文件或图片" tooltip="添加文件或图片尚未接入原生工作台"><Icon name="plus" size={17} /></Button>
        <PermissionPicker iconOnly value={props.session.permissionMode} disabled={configDisabled()} onChange={(permission) => { void props.onConfigure(props.session.backend, props.session.model, permission, props.session.reasoningEffort); }} />
        <View class="min-w-0 flex-1" />
        <ModelPicker session={props.session} catalog={props.catalog} disabled={configDisabled()} saving={props.configuring} error={props.error} onConfigure={props.onConfigure} />
        {props.active && !props.value.trim()
          ? <Button testID="cancel-turn" class={`${ICON_BUTTON} bg-secondary text-secondary-foreground hover:bg-accent`} disabled={props.sending} accessibilityLabel="停止生成" tooltip="停止生成" onPress={props.onCancel}><Icon name="stop" size={15} /></Button>
          : props.active
            ? <Button testID="queue-message" class={`${ICON_BUTTON} bg-primary text-primary-foreground hover:opacity-90`} disabled={disabled() || !props.value.trim()} accessibilityLabel="排队发送消息" tooltip="当前回复完成后发送" onPress={props.onQueue}><Icon name="send" size={17} /></Button>
            : <Button testID="send-message" class={`${ICON_BUTTON} bg-primary text-primary-foreground hover:opacity-90`} disabled={disabled() || !props.value.trim()} accessibilityLabel="发送消息" tooltip="发送消息（Enter；Shift+Enter 换行）" onPress={props.onSend}><Icon name="send" size={17} /></Button>}
      </View>
    </View>
  </View>;
}
