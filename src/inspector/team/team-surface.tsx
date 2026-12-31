import { computed, effect, linkedSignal, List, Scroll, signal, Text, View, type ListRef } from "nsh";
import { Button, Input, Tab, Tabs } from "nsh/base";
import { createCollaborationView } from "../../collaboration/controller";
import { collaborationCopy, collaborationStatus } from "../../collaboration/copy";
import { CollaborationNotice } from "../../collaboration/controls";
import type { BoardPost } from "../../collaboration/types";
import { Icon } from "../../design/icons";
import { Hint } from "../../design/hint";
import { listSnapshot, type ListSnapshot } from "../../list-source";
import { reuseRows } from "../../records";
import { TeamBoard } from "./team-board";
import { TeamGraphView } from "./team-graph";
import { TeamMembers } from "./team-members";
import { BoardPostCard } from "./team-messages";
import type { TeamSurfaceProps } from "./team-types";
import { InspectorEmptyState } from "../empty-state";

type SwarmTab = "board" | "members" | "graph";

const WORKING_STATUSES = new Set([
  "running", "busy", "starting", "dispatching", "pendingInit",
  "awaitingApproval", "awaiting_approval", "waiting-approval",
  "queued", "waiting-child", "waiting_child",
]);

function displaySwarmTitle(name: string | undefined, fallback: string): string {
  const trimmed = name?.trim() ?? "";
  if (!trimmed || /^swarm-[a-z0-9-]+$/i.test(trimmed)) return fallback;
  return trimmed;
}

function postMatchesQuery(post: BoardPost, query: string): boolean {
  if (!query) return true;
  if (`#${post.seq}`.includes(query)) return true;
  if (post.text.toLowerCase().includes(query)) return true;
  if (post.authorName.toLowerCase().includes(query)) return true;
  if (post.channel.toLowerCase().includes(query)) return true;
  if (post.mentionNames.some((name) => name.toLowerCase().includes(query))) return true;
  if (post.fyi.some((name) => name.toLowerCase().includes(query))) return true;
  return false;
}

export function TeamSurface(props: TeamSurfaceProps) {
  const text = () => collaborationCopy(props.language);
  const view = createCollaborationView(() => props.session);
  const snapshot = view.state;
  const selectParticipant = (id: string) => {
    const state = snapshot();
    const agent = id === state?.root ? undefined : state?.agents.find((candidate) => candidate.id === id);
    if (agent && props.onOpenAgentTab) props.onOpenAgentTab(agent);
    else props.onSelectSession?.(id);
  };
  const onSelectParticipant = () => props.onOpenAgentTab || props.onSelectSession ? selectParticipant : undefined;
  const sessionId = () => props.session?.id ?? "";
  const activeTab = signal<SwarmTab>("board");
  const activeChannel = linkedSignal<string>(() => { sessionId(); return "__all__"; });
  const boardQuery = linkedSignal<string>(() => { sessionId(); return ""; });
  const follow = linkedSignal<boolean>(() => { sessionId(); return true; });
  const selectedSeq = linkedSignal(() => { sessionId(); return 0; });
  const boardList = signal<ListRef | undefined>(undefined);

  const swarm = () => snapshot()?.swarm;
  const closed = () => swarm()?.status === "closed";
  const paused = () => swarm()?.status === "paused";
  const lead = () => props.sessions?.find((item) => item.id === snapshot()?.root) ?? (props.session?.id === snapshot()?.root ? props.session ?? undefined : undefined);
  const members = computed(() => (snapshot()?.agents ?? []).filter((agent) => agent.member));
  const activeMembers = computed(() => members().filter((agent) => !agent.stopped));
  const workingNow = computed(() => {
    if (closed() || paused()) return false;
    if (activeMembers().some((agent) => WORKING_STATUSES.has(agent.status))) return true;
    const leadStatus = lead()?.status ?? "";
    return WORKING_STATUSES.has(leadStatus);
  });

  const viewerReadSeq = computed(() => {
    const state = snapshot();
    const sessionId = props.session?.id;
    if (!state?.swarm || !sessionId) return 0;
    if (sessionId === state.root) return state.swarm.coordinatorReadSeq;
    const member = state.agents.find((agent) => agent.id === sessionId);
    return member ? member.lastReadSeq : state.swarm.coordinatorReadSeq;
  });

  const unreadCount = computed(() => {
    const state = snapshot();
    if (!state?.swarm || !state.posts.length) return 0;
    const readSeq = viewerReadSeq();
    return state.posts.filter((post) => post.seq > readSeq).length;
  });

  const channels = computed(() => {
    const seen = new Set<string>(["general"]);
    for (const post of snapshot()?.posts ?? []) if (post.channel) seen.add(post.channel);
    return [...seen];
  });

  const hasFilters = computed(() => activeChannel() !== "__all__" || boardQuery().trim().length > 0);

  const posts = computed((previous: BoardPost[] | undefined) => {
    const state = snapshot();
    if (!state) return [];
    const channel = activeChannel();
    const query = boardQuery().trim().toLowerCase();
    const raw = state.posts.filter((post) => {
      if (channel !== "__all__" && post.channel !== channel) return false;
      if (query && !postMatchesQuery(post, query)) return false;
      return true;
    });
    return reuseRows(previous ?? [], raw, (post) => String(post.seq));
  });

  const firstUnreadSeq = computed(() => {
    const state = snapshot();
    if (!state?.swarm) return 0;
    const readSeq = viewerReadSeq();
    if (readSeq <= 0 || readSeq >= state.nextSeq) return 0;
    const first = posts().find((post) => post.seq > readSeq);
    return first?.seq ?? 0;
  });

  const postsList = computed((previous: ListSnapshot<BoardPost> | undefined) => listSnapshot(posts(), previous));

  let lastFollowedSeq = 0;
  effect(() => {
    const list = posts();
    const tail = list[list.length - 1]?.seq ?? 0;
    const shouldFollow = follow() && activeTab() === "board";
    if (!shouldFollow || tail <= 0 || tail === lastFollowedSeq) return;
    lastFollowedSeq = tail;
    const ref = boardList();
    if (ref && list.length > 0) {
      queueMicrotask(() => {
        if (follow() && activeTab() === "board") {
          ref.scrollToIndex({ index: list.length - 1, viewPosition: 1, animated: false });
        }
      });
    }
  });

  const selectPost = (seq: number) => {
    selectedSeq.set(seq);
    follow.set(false);
    activeTab.set("board");
    activeChannel.set("__all__");
    boardQuery.set("");
    const index = (snapshot()?.posts ?? []).findIndex((post) => post.seq === seq);
    if (index >= 0) boardList()?.scrollToIndex({ index, viewPosition: 0.5, animated: false });
  };

  const toggleFollow = () => {
    const next = !follow();
    follow.set(next);
    if (next) {
      const list = posts();
      if (list.length > 0) boardList()?.scrollToIndex({ index: list.length - 1, viewPosition: 1, animated: false });
    }
  };

  const statusMeta = () => {
    if (!swarm()) return null;
    if (closed()) {
      return {
        label: collaborationStatus("closed", text()),
        dot: "bg-muted-foreground/60",
        pill: "bg-muted text-muted-foreground",
      };
    }
    if (paused()) {
      return {
        label: collaborationStatus("paused", text()),
        dot: "bg-amber-500",
        pill: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
      };
    }
    if (workingNow()) {
      return {
        label: text().live,
        dot: "bg-emerald-500",
        pill: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
      };
    }
    return {
      label: text().standingBy,
      dot: "bg-sky-500",
      pill: "bg-sky-500/15 text-sky-700 dark:text-sky-400",
    };
  };

  const headerBar = () => {
    const status = statusMeta();
    const title = displaySwarmTitle(swarm()?.name, text().swarm);
    return <View testID="swarm-header" class="shrink-0 border-b border-border px-3 py-2">
      <View class="flex-row items-center gap-2">
        <Icon name="inspectorTeam" size={15} class="text-muted-foreground" />
        <Text testID="swarm-title" class="min-w-0 flex-1 truncate text-xs font-medium">{title}</Text>
        {swarm()?.coordinatorMode && <Text testID="swarm-coordinator-badge" class="shrink-0 rounded bg-accent px-1.5 py-0.5 text-[10px] text-foreground/80">{text().coordinatorMode}</Text>}
        {status && <View testID="swarm-status-badge" class={`shrink-0 flex-row items-center gap-1 rounded px-1.5 py-0.5 ${status.pill}`}>
          <View testID="swarm-live-indicator" class={`h-1.5 w-1.5 rounded-full ${status.dot}`} />
          <Text class="text-[10px] font-medium">{status.label} · {activeMembers().length}</Text>
        </View>}
      </View>
    </View>;
  };

  return <View testID="team-surface" class="min-h-0 min-w-0 flex-1 flex-col">
    <If when={!!props.session} else={<View testID="team-content" class="min-h-0 flex-1 flex-col"><CollaborationNotice view={view} text={text()} /><InspectorEmptyState icon="inspectorTeam" message={text().noSession} /></View>}>
      {headerBar()}
      <CollaborationNotice view={view} text={text()} />
      <If when={!!swarm()} else={<View testID="team-content" class="min-h-0 flex-1 flex-col">
        <InspectorEmptyState icon="inspectorTeam" message={view.loading() ? text().loading : text().noTeam} />
      </View>}>
        <Tabs testID="swarm-tabs" orientation="horizontal" accessibilityLabel={text().swarm} class="shrink-0 flex-row items-center gap-1 border-b border-border px-2 py-1.5">
          <Tab testID="swarm-tab-board" selected={activeTab() === "board"} class={`h-7 flex-1 flex-row items-center justify-center gap-1 rounded-md px-2 text-xs ${activeTab() === "board" ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}`} onPress={() => activeTab.set("board")}>
            <Text class="text-xs">{text().boardTab}</Text>
            {(snapshot()?.posts.length ?? 0) > 0 && <Text class="font-mono text-[10px] text-muted-foreground">#{snapshot()!.nextSeq}</Text>}
            {unreadCount() > 0 && <View class="h-1.5 w-1.5 rounded-full bg-primary" />}
          </Tab>
          <Tab testID="swarm-tab-members" selected={activeTab() === "members"} class={`h-7 flex-1 flex-row items-center justify-center gap-1 rounded-md px-2 text-xs ${activeTab() === "members" ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}`} onPress={() => activeTab.set("members")}>
            <Text class="text-xs">{text().members}</Text>
            <Text class="text-[10px] text-muted-foreground">{activeMembers().length}</Text>
          </Tab>
          <Tab testID="swarm-tab-graph" selected={activeTab() === "graph"} class={`h-7 flex-1 flex-row items-center justify-center gap-1 rounded-md px-2 text-xs ${activeTab() === "graph" ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}`} onPress={() => activeTab.set("graph")}>
            <Text class="text-xs">{text().graphTab}</Text>
            {(snapshot()?.board.length ?? 0) > 0 && <Text class="text-[10px] text-muted-foreground">{snapshot()!.board.length}</Text>}
          </Tab>
        </Tabs>

        {activeTab() === "board" && <View testID="swarm-board-panel" class="min-h-0 flex-1 flex-col">
          {!!swarm()?.minutes.trim() && <View testID="team-minutes" class="shrink-0 border-b border-border bg-muted/25 px-3 py-2">
            <Text class="text-[11px] font-medium text-muted-foreground">{text().minutes}</Text>
            <Text class="mt-0.5 select-text text-xs leading-5">{swarm()!.minutes}</Text>
          </View>}

          <View class="shrink-0 flex-row items-center gap-1.5 border-b border-border px-2.5 py-1.5">
            <View class="min-w-0 flex-1 flex-row items-center gap-1.5 rounded-md border border-border bg-background/60 px-2 py-1">
              <Icon name="search" size={12} class="text-muted-foreground" />
              <Input
                testID="swarm-board-search"
                autoCorrect={false}
                class="min-w-0 flex-1 text-xs"
                placeholder={text().searchBoardPlaceholder}
                value={boardQuery()}
                onChange={({ value }) => boardQuery.set(value)}
              />
              {!!boardQuery() && <Button testID="swarm-board-search-clear" class="h-4 w-4 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground" accessibilityLabel={text().clearSearch} onPress={() => boardQuery.set("")}>
                <Icon name="close" size={11} />
              </Button>}
            </View>
            <Button
              testID="swarm-board-follow"
              selected={follow()}
              accessibilityLabel={text().follow}
              tooltip={<Hint text={text().follow} />}
              class={`h-7 shrink-0 flex-row items-center gap-1 rounded-md border px-2 text-[11px] ${follow() ? "border-primary/35 bg-primary/10 font-medium text-primary" : "border-border text-muted-foreground hover:bg-accent hover:text-foreground"}`}
              onPress={toggleFollow}
            >
              <Icon name="arrowDown" size={11} />
              <Text class="text-[11px]">{text().follow}</Text>
            </Button>
          </View>

          {channels().length > 1 && <Scroll horizontal scrollbar={false} testID="swarm-board-filters" class="shrink-0 border-b border-border" contentClass="flex-row items-center gap-1 px-2.5 py-1.5">
            <Button testID="swarm-channel-all" selected={activeChannel() === "__all__"} class={`rounded-md px-2 py-0.5 text-[11px] ${activeChannel() === "__all__" ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}`} onPress={() => activeChannel.set("__all__")}>{text().allChannels}</Button>
            {channels().map((channel) => <Button testID={`swarm-channel-${channel}`} selected={activeChannel() === channel} class={`rounded-md px-2 py-0.5 text-[11px] ${activeChannel() === channel ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}`} onPress={() => activeChannel.set(channel)}>#{channel}</Button>)}
          </Scroll>}

          <List testID="team-messages" class="min-h-0 flex-1" contentClass="pb-3" each={postsList()} keyExtractor={(post) => String(post.seq)} ref={(value) => boardList.set(value)}
            empty={() => <Text testID="team-message-empty" class="p-4 text-xs text-muted-foreground">{hasFilters() ? text().noMatchingPosts : text().noMessages}</Text>}>
            {(post) => <BoardPostCard
              post={post()}
              state={snapshot()!}
              selected={selectedSeq() === post().seq}
              showNewDivider={firstUnreadSeq() === post().seq}
              text={text()}
              language={props.language ?? "zh"}
              onSelect={(seq) => { selectedSeq.set(seq); follow.set(false); }}
            />}
          </List>
        </View>}

        {activeTab() === "members" && <Scroll testID="swarm-members-panel" class="min-h-0 flex-1" contentClass="pb-4">
          <TeamMembers state={snapshot()!} lead={lead()} sessionId={props.session!.id} text={text()} onSelectSession={onSelectParticipant()} />
        </Scroll>}

        {activeTab() === "graph" && <Scroll testID="swarm-graph-panel" class="min-h-0 flex-1" contentClass="pb-4">
          <TeamGraphView state={snapshot()!} lead={lead()} selected={selectedSeq()} text={text()} onSelectPost={selectPost} onSelectSession={onSelectParticipant()} />
          <TeamBoard state={snapshot()!} text={text()} />
        </Scroll>}
      </If>
    </If>
  </View>;
}
