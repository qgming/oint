import { effect, signal, Text, untracked, View } from "nsh";
import { Button, Input, Select, TextView } from "nsh/base";
import type { CollaborationCopy } from "../../collaboration/copy";
import type { CollaborationView } from "../../collaboration/controller";
import { participantName, type CollaborationState, type TeamLetter } from "../../collaboration/types";
import { MENU, MENU_ITEM, PRIMARY_BUTTON } from "../../design/controls";
import { AgentIcon, Icon } from "../../design/icons";

export function TeamMessage(props: { message: TeamLetter; state: CollaborationState; selected: boolean; text: CollaborationCopy; language: string; onSelect(id: string): void }) {
  const expanded = signal(false);
  effect(() => { if (props.selected) expanded.set(true); });
  const from = () => participantName(props.state, props.message.from);
  const to = () => participantName(props.state, props.message.to);
  const sender = () => props.state.agents.find((agent) => agent.id === props.message.from);
  const label = () => props.message.delivered ? props.text.delivered : props.message.error ? props.text.unconfirmed : props.text.pending;
  const kind = () => props.message.kind === "task" ? props.text.taskMessage : props.message.kind === "system" ? props.text.systemMessage : props.message.kind === "shutdown" ? props.text.shutdownMessage : props.message.kind === "receipt" ? props.text.receiptMessage : "";
  return <View testID={`team-message-${props.message.id}`} class={`min-w-0 border-b border-border px-3 py-3 ${props.selected ? "bg-accent/50" : ""}`}>
    <Button testID={`team-message-expand-${props.message.id}`} class="min-w-0 flex-row items-center gap-2 py-1 text-left focus-visible:bg-accent"
      accessibilityLabel={`${expanded() ? props.text.collapse : props.text.expand}: ${from()} → ${to()}`} expanded={expanded()} onPress={() => { expanded.set(!expanded()); props.onSelect(props.message.id); }}>
      {sender() ? <AgentIcon backend={sender()!.backend} size={15} /> : <Icon name="terminal" size={15} />}
      <Text class="min-w-0 flex-1 line-clamp-1 text-xs font-medium">{from()} → {to()}</Text><Text class="shrink-0 text-[10px] text-muted-foreground">{new Date(props.message.createdAt).toLocaleTimeString(props.language, { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</Text><Icon name={expanded() ? "chevronDown" : "chevronRight"} size={12} />
    </Button>
    <View class="mb-1 flex-row items-center gap-2">{!!kind() && <Text class="text-[10px] text-muted-foreground">{kind()}</Text>}<Text class={`text-[10px] ${props.message.error ? "text-destructive" : "text-muted-foreground"}`}>{label()}</Text></View>
    {expanded() ? <TextView testID={`team-message-body-${props.message.id}`} markdown={props.message.text} selectable class="text-xs leading-5" /> : <Text class="line-clamp-3 text-xs leading-5 text-muted-foreground">{props.message.text}</Text>}
    {!!props.message.error && <Text role="alert" class="pt-1 text-xs leading-5 text-destructive">{props.message.error}</Text>}
  </View>;
}

export function TeamMessageComposer(props: { state: CollaborationState; sessionId: string; view: CollaborationView; disabled: boolean; text: CollaborationCopy }) {
  const recipient = signal("");
  const draft = signal("");
  const recipients = () => [
    ...(props.state.root !== props.sessionId ? [{ value: props.state.root, title: "lead" }] : []),
    ...props.state.agents.filter((agent) => agent.member && !agent.stopped && agent.id !== props.sessionId).map((agent) => ({ value: agent.id, title: agent.name })),
  ];
  effect(() => { const items = recipients(); const current = recipient(); if (!items.some((item) => item.value === current)) untracked(() => recipient.set(items[0]?.value ?? "")); });
  const send = async () => {
    const body = draft();
    if (!recipient() || !body.trim() || props.disabled) return;
    const result = await props.view.run("oint_team", { action: "send", to: recipient(), message: body });
    if (result && draft() === body) draft.set("");
  };
  return <View testID="team-message-composer" class="gap-2 border-b border-border p-3">
    <Select testID="team-message-recipient" accessibilityLabel={props.text.recipient} value={recipient()} items={recipients()} disabled={props.disabled || !recipients().length}
      popupClass={MENU} itemClass={MENU_ITEM} onChange={({ value }) => recipient.set(value ?? "")}
      trigger={<View class="h-8 min-w-0 flex-row items-center gap-2 rounded-md border border-input px-2 text-xs"><Text class="min-w-0 flex-1 line-clamp-1">{recipients().find((item) => item.value === recipient())?.title ?? props.text.recipient}</Text><Icon name="chevronDown" size={12} /></View>} />
    <Input testID="team-message-input" accessibilityLabel={props.text.sendMessage} multiline class="min-h-16 max-h-40 rounded-md border border-input px-2 py-2 text-xs leading-5" value={draft()} placeholder={props.text.messagePlaceholder} disabled={props.disabled || !recipient()} onChange={({ value }) => draft.set(value)} />
    <Button testID="team-message-send" class={`${PRIMARY_BUTTON} self-end`} disabled={props.disabled || !draft().trim() || !recipient()} onPress={() => { void send(); }}>{props.text.send}</Button>
  </View>;
}
