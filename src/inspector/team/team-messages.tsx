import { effect, signal, Text, View } from "nsh";
import { Button, TextView } from "nsh/base";
import type { CollaborationCopy } from "../../collaboration/copy";
import { participantName, type BoardPost, type CollaborationState } from "../../collaboration/types";
import { AgentIcon, Icon } from "../../design/icons";

function kindMeta(kind: string, text: CollaborationCopy): { label: string; tone: string } | null {
  switch (kind) {
    case "brief": return { label: text.briefKind, tone: "bg-primary/15 text-primary" };
    case "verdict": return { label: text.verdictKind, tone: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400" };
    case "task": return { label: text.taskMessage, tone: "bg-muted text-muted-foreground" };
    case "user": return { label: text.userKind, tone: "bg-accent text-foreground" };
    case "idle": return { label: text.idleKind, tone: "bg-muted text-muted-foreground" };
    case "error": return { label: text.errorKind, tone: "bg-destructive/15 text-destructive" };
    case "stalled": return { label: text.stalledKind, tone: "bg-amber-500/15 text-amber-700 dark:text-amber-400" };
    case "system": return { label: text.systemMessage, tone: "bg-muted text-muted-foreground" };
    default: return null;
  }
}

export function BoardPostCard(props: {
  post: BoardPost; state: CollaborationState; selected: boolean; showNewDivider?: boolean;
  text: CollaborationCopy; language: string; onSelect(seq: number): void;
}) {
  const expanded = signal(props.post.text.length <= 320);
  effect(() => { if (props.selected) expanded.set(true); });
  const from = () => {
    const raw = props.post.author;
    if (raw === "user") return props.text.userKind;
    if (raw === "system") return props.text.systemMessage;
    if (raw === "coordinator" || raw === "lead" || raw === props.state.root) return props.text.coordinator;
    return props.post.authorName || participantName(props.state, raw);
  };
  const sender = () => props.state.agents.find((agent) => agent.id === props.post.author || (agent.member && agent.name.toLowerCase() === props.post.author.toLowerCase()));
  const kind = () => kindMeta(props.post.kind, props.text);
  const expandable = () => props.post.text.length > 320;
  const displayMentions = () => props.post.mentionNames.length ? props.post.mentionNames : props.post.mentions;
  return <View class="min-w-0">
    {props.showNewDivider && <View testID="swarm-new-divider" class="flex-row items-center gap-2 px-3 pt-2 pb-1">
      <View class="h-[1px] flex-1 bg-primary/40" />
      <Text class="rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary">{props.text.newDivider}</Text>
      <View class="h-[1px] flex-1 bg-primary/40" />
    </View>}
    <View testID={`team-message-${props.post.seq}`} class={`min-w-0 gap-1.5 border-b border-border px-3 py-2.5 ${props.selected ? "bg-accent/50" : ""}`}>
      <Button testID={`team-message-expand-${props.post.seq}`} class="min-w-0 flex-row items-center gap-1.5 py-0.5 text-left focus-visible:bg-accent"
        accessibilityLabel={`#${props.post.seq} ${from()}`} expanded={expanded()} onPress={() => { if (expandable()) expanded.set(!expanded()); props.onSelect(props.post.seq); }}>
        <Text class="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">#{props.post.seq}</Text>
        {sender() ? <AgentIcon backend={sender()!.backend} size={14} /> : <Icon name={props.post.author === "user" ? "messageSquare" : "terminal"} size={14} class="text-muted-foreground" />}
        <Text class="min-w-0 flex-1 truncate text-xs font-medium">{from()}</Text>
        {props.post.channel && props.post.channel !== "general" && <Text class="shrink-0 rounded bg-muted/70 px-1.5 py-0.5 text-[10px] text-muted-foreground">#{props.post.channel}</Text>}
        {kind() && <Text class={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${kind()!.tone}`}>{kind()!.label}</Text>}
        <Text class="shrink-0 text-[10px] text-muted-foreground">{new Date(props.post.createdAt).toLocaleTimeString(props.language, { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</Text>
        {expandable() && <Icon name={expanded() ? "chevronDown" : "chevronRight"} size={12} class="text-muted-foreground" />}
      </Button>
      {(displayMentions().length > 0 || props.post.fyi.length > 0) && <View class="flex-row flex-wrap items-center gap-1">
        {displayMentions().map((mention) => <Text class="rounded bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] text-primary">@{mention}</Text>)}
        {props.post.fyi.map((mention) => <Text class="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">fyi @{mention}</Text>)}
      </View>}
      {expanded()
        ? <TextView testID={`team-message-body-${props.post.seq}`} markdown={props.post.text} selectable class="text-xs leading-5" />
        : <Text class="line-clamp-4 text-xs leading-5 text-muted-foreground">{props.post.text}</Text>}
    </View>
  </View>;
}
