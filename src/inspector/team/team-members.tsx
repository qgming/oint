import { computed, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { collaborationStatus, type CollaborationCopy } from "../../collaboration/copy";
import { StatusDot } from "../../collaboration/controls";
import type { BoardPost, CollaborationAgent, CollaborationState } from "../../collaboration/types";
import { backendLabel } from "../../configuration";
import { ROW } from "../../design/controls";
import { AgentIcon, Icon } from "../../design/icons";
import type { Session } from "../../workbench";
import { Hint } from "../../design/hint";

const ACTIVE_STATUSES = new Set([
  "running", "busy", "starting", "dispatching", "pendingInit",
  "awaitingApproval", "awaiting_approval", "waiting-approval",
  "queued", "waiting-child", "waiting_child", "failed", "error", "errored",
]);

function roleBadge(role: string, text: CollaborationCopy): string {
  if (role === "verifier") return text.roleVerifier;
  if (role === "reviewer") return text.roleReviewer;
  return text.roleWorker;
}

function compactSnippet(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

function latestPostBy(posts: readonly BoardPost[], id: string, name?: string): BoardPost | undefined {
  const lower = name?.toLowerCase();
  for (let index = posts.length - 1; index >= 0; index -= 1) {
    const post = posts[index]!;
    if (post.author === id) return post;
    if (lower && post.authorName.toLowerCase() === lower) return post;
  }
  return undefined;
}

function memberPreview(state: CollaborationState, agent: CollaborationAgent): string {
  const task = state.board.find((card) => card.owner === agent.id && card.status === "in_progress");
  if (task?.subject) return compactSnippet(task.subject);
  const post = latestPostBy(state.posts, agent.id, agent.name);
  if (post?.text) return `#${post.seq} ${compactSnippet(post.text)}`;
  return "";
}

function coordinatorPreview(state: CollaborationState): string {
  const post = latestPostBy(state.posts, state.root, "coordinator");
  if (post?.text) return `#${post.seq} ${compactSnippet(post.text)}`;
  return "";
}

export function TeamMembers(props: {
  state: CollaborationState; lead?: Session; sessionId: string; text: CollaborationCopy;
  onSelectSession?(id: string): void;
}) {
  const query = signal("");
  const retiredExpanded = signal(false);

  const allMembers = computed(() => props.state.agents.filter((agent) => agent.member));
  const normalizedQuery = () => query().trim().toLowerCase();

  const matchesQuery = (agent: CollaborationAgent) => {
    const q = normalizedQuery();
    if (!q) return true;
    const preview = memberPreview(props.state, agent).toLowerCase();
    return agent.name.toLowerCase().includes(q)
      || agent.role.toLowerCase().includes(q)
      || agent.group.toLowerCase().includes(q)
      || agent.backend.toLowerCase().includes(q)
      || preview.includes(q);
  };

  const filtered = computed(() => allMembers().filter(matchesQuery));
  const activeMembers = computed(() => filtered().filter((agent) => !agent.stopped && ACTIVE_STATUSES.has(agent.status)));
  const standingByMembers = computed(() => filtered().filter((agent) => !agent.stopped && !ACTIVE_STATUSES.has(agent.status)));
  const retiredMembers = computed(() => filtered().filter((agent) => agent.stopped));

  const showRetired = computed(() => {
    if (normalizedQuery().length > 0) return true;
    if (activeMembers().length === 0 && standingByMembers().length === 0) return true;
    return retiredExpanded();
  });

  const latestSeq = () => props.state.nextSeq;
  const leadPreview = () => coordinatorPreview(props.state);

  const renderMember = (agent: () => CollaborationAgent) => {
    const unread = () => Math.max(0, latestSeq() - agent().lastReadSeq);
    const preview = () => memberPreview(props.state, agent());
    return <Button
      testID={"team-member-" + agent().id}
      class={ROW + ` min-h-[50px] min-w-0 w-full py-1.5 ${agent().stopped ? "opacity-75" : ""}`}
      disabled={!props.onSelectSession}
      selected={props.sessionId === agent().id}
      onPress={() => props.onSelectSession?.(agent().id)}
      tooltip={<Hint text={[agent().name, roleBadge(agent().role, props.text), agent().group, backendLabel(agent().backend), collaborationStatus(agent().status, props.text), `#${agent().lastReadSeq}/#${latestSeq()}`].filter(Boolean).join(" · ")} />}
    >
      <AgentIcon backend={agent().backend} size={17} />
      <View class="min-w-0 flex-1 gap-0.5">
        <View class="flex-row items-center gap-1.5">
          <Text class="min-w-0 truncate text-xs font-medium">{agent().name}</Text>
          <Text class="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{roleBadge(agent().role, props.text)}</Text>
          {!!agent().group && <Text class="shrink-0 rounded bg-accent px-1.5 py-0.5 text-[10px] text-foreground/80">@{agent().group}</Text>}
        </View>
        <View class="flex-row items-center gap-1.5">
          <Text class="min-w-0 flex-1 truncate text-[10px] text-muted-foreground">{backendLabel(agent().backend)} · {collaborationStatus(agent().status, props.text)}</Text>
          {latestSeq() > 0 && !agent().stopped && <Text class={`shrink-0 font-mono text-[10px] ${unread() > 0 ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"}`}>#{agent().lastReadSeq}/{latestSeq()}</Text>}
        </View>
        {!!preview() && <Text class="truncate text-[11px] text-muted-foreground/90">{preview()}</Text>}
      </View>
      <StatusDot status={agent().status} size={7} />
    </Button>;
  };

  return <View testID="team-members" class="gap-1.5 px-2 py-2">
    <View class="flex-row items-center gap-1.5 rounded-md border border-border bg-background/60 px-2 py-1">
      <Icon name="search" size={12} class="text-muted-foreground" />
      <Input
        testID="swarm-members-search"
        autoCorrect={false}
        class="min-w-0 flex-1 text-xs"
        placeholder={props.text.searchMembersPlaceholder}
        value={query()}
        onChange={({ value }) => query.set(value)}
      />
      {!!query() && <Button testID="swarm-members-search-clear" class="h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground" accessibilityLabel={props.text.clearSearch} onPress={() => query.set("")}>
        <Icon name="close" size={11} />
      </Button>}
    </View>

    <Button
      testID="team-member-lead"
      class={ROW + " min-h-[46px] min-w-0 w-full py-1.5"}
      disabled={!props.onSelectSession}
      selected={props.sessionId === props.state.root}
      onPress={() => props.onSelectSession?.(props.state.root)}
      tooltip={<Hint text={props.lead ? `${props.text.coordinator} · ${backendLabel(props.lead.backend)} · ${collaborationStatus(props.lead.status, props.text)}` : props.text.coordinator} />}
    >
      <AgentIcon backend={props.lead?.backend ?? ""} size={17} />
      <View class="min-w-0 flex-1 gap-0.5">
        <View class="flex-row items-center gap-1.5">
          <Text class="min-w-0 truncate text-xs font-medium">{props.text.coordinator}</Text>
          {props.state.swarm?.coordinatorMode && <Text class="shrink-0 rounded bg-primary/15 px-1.5 py-0.5 text-[10px] text-primary">{props.text.coordinatorMode}</Text>}
        </View>
        {props.lead && <Text class="truncate text-[10px] text-muted-foreground">{backendLabel(props.lead.backend)} · {collaborationStatus(props.lead.status, props.text)}</Text>}
        {!!leadPreview() && <Text class="truncate text-[11px] text-muted-foreground/90">{leadPreview()}</Text>}
      </View>
      {props.lead && <StatusDot status={props.lead.status} size={7} />}
    </Button>

    {activeMembers().length > 0 && <View testID="swarm-members-active" class="gap-0.5 pt-1">
      <View class="flex-row items-center gap-1.5 px-2 py-0.5">
        <View class="h-1.5 w-1.5 rounded-full bg-emerald-500" />
        <Text class="text-[10px] font-medium text-muted-foreground">{props.text.activeGroup}</Text>
        <Text class="font-mono text-[10px] text-muted-foreground">{activeMembers().length}</Text>
      </View>
      <Each of={activeMembers()} key={(agent) => agent.id}>{(agent) => renderMember(agent)}</Each>
    </View>}

    {standingByMembers().length > 0 && <View testID="swarm-members-waiting" class="gap-0.5 pt-1">
      <View class="flex-row items-center gap-1.5 px-2 py-0.5">
        <View class="h-1.5 w-1.5 rounded-full bg-sky-500/80" />
        <Text class="text-[10px] font-medium text-muted-foreground">{props.text.standingByGroup}</Text>
        <Text class="font-mono text-[10px] text-muted-foreground">{standingByMembers().length}</Text>
      </View>
      <Each of={standingByMembers()} key={(agent) => agent.id}>{(agent) => renderMember(agent)}</Each>
    </View>}

    {retiredMembers().length > 0 && <View testID="swarm-members-retired" class="gap-0.5 pt-1">
      <Button
        testID="swarm-retired-toggle"
        class="flex-row items-center gap-1.5 rounded-md px-2 py-1 text-left hover:bg-accent/60"
        expanded={showRetired()}
        onPress={() => retiredExpanded.set(!showRetired())}
      >
        <Icon name={showRetired() ? "chevronDown" : "chevronRight"} size={12} class="text-muted-foreground" />
        <Text class="text-[10px] font-medium text-muted-foreground">{props.text.retiredGroup}</Text>
        <Text class="font-mono text-[10px] text-muted-foreground">{retiredMembers().length}</Text>
      </Button>
      {showRetired() && <Each of={retiredMembers()} key={(agent) => agent.id}>{(agent) => renderMember(agent)}</Each>}
    </View>}

    {normalizedQuery().length > 0 && filtered().length === 0 && (
      <Text testID="swarm-members-empty" class="px-2 py-4 text-center text-xs text-muted-foreground">{props.text.noMatchingMembers}</Text>
    )}
  </View>;
}
