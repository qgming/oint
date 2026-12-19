import { computed, effect, List, Scroll, signal, Text, untracked, View, type ListRef } from "nsh";
import { Button, Collapsible, TextView } from "nsh/base";
import { chevronStyle, COLLAPSIBLE_SPRING } from "../design/motion";
import { createAgentTimeline } from "../collaboration/agent-timeline";
import { createCollaborationView } from "../collaboration/controller";
import { NativeAgentRow } from "../collaboration/native/agent-row";
import { NativeTranscript } from "../collaboration/native/transcript";
import { agentDisplayName } from "../collaboration/agent-name";
import { nativeSelection } from "../collaboration/native/types";
import { collaborationCopy, collaborationStatus, type CollaborationCopy } from "../collaboration/copy";
import { StatusDot } from "../collaboration/controls";
import { activeDelegation, descendantAgents, descendantNativeAgents, participantName, parseCollaborationState, type CollaborationAgent, type CollaborationLanguage, type Delegation } from "../collaboration/types";
import { ConversationMessageRow } from "../conversation/message-row";
import { createConversationRows, type ConversationRow } from "../conversation/conversation-rows";
import type { Message, Project, Session } from "../workbench";
import { backendLabel } from "../configuration";
import { QUIET_BUTTON, ROW } from "../design/controls";
import { AgentIcon, Icon } from "../design/icons";
import { createKeyedListSource } from "../list-source";
import { Hint } from "../design/hint";

const EMPTY_MESSAGES: Message[] = [];

export interface AgentsSurfaceProps {
  session?: Session | null;
  projects?: readonly Project[];
  language?: CollaborationLanguage;
  selectedAgentId?: string | null;
  selectionVersion?: number;
}

function AgentRow(props: { agent: CollaborationAgent; task?: Delegation; parent: string; text: CollaborationCopy; onSelect(): void }) {
  const status = () => props.task?.status ?? props.agent.status;
  const details = () => [agentDisplayName(props.agent.name), backendLabel(props.agent.backend), props.agent.model, collaborationStatus(status(), props.text), props.parent !== "lead" ? agentDisplayName(props.parent) : "", props.agent.cwd, props.agent.workspace?.mode === "worktree" ? props.agent.workspace.branch : "", props.task?.task].filter(Boolean).join(" · ");
  return <Button testID={`agent-row-${props.agent.id}`} class={`${ROW} h-[38px] min-w-0 w-full gap-2.5`} tooltip={<Hint text={details()} />} accessibilityLabel={details()} onPress={props.onSelect}>
    <View class="relative shrink-0"><AgentIcon backend={props.agent.backend} size={18} /><View class="absolute -bottom-0.5 -right-0.5 rounded-full border-2 border-background"><StatusDot status={status()} size={7} /></View></View>
    <Text class="min-w-0 flex-1 line-clamp-1 text-xs">{agentDisplayName(props.agent.name)}</Text>
  </Button>;
}

export function AgentsSurface(props: AgentsSurfaceProps) {
  const text = () => collaborationCopy(props.language);
  const view = createCollaborationView(() => props.session);
  const selected = signal("");
  const expanded = signal<Set<string>>(new Set());
  const agents = computed(() => descendantAgents(view.state(), props.session?.id ?? "").filter((agent) => !agent.member));
  const agent = computed(() => agents().find((item) => item.id === selected()));
  const nativeAgents = computed(() => descendantNativeAgents(view.state(), props.session?.id ?? ""));
  const nativeAgent = computed(() => nativeAgents().find((item) => nativeSelection(item) === selected() || item.id === selected()));
  const tasks = computed(() => view.state()?.tasks.filter((item) => item.childSessionId === selected()).sort((first, second) => second.createdAt - first.createdAt) ?? []);
  const latestTasks = computed(() => new Map((view.state()?.tasks ?? []).map((task) => [task.childSessionId, task])));
  const taskStatus = (task: Delegation) => task.status === "completed" ? "completed" : ["failed", "error", "errored"].includes(task.status) ? "failed" : activeDelegation(task.status) ? "running" : task.status;
  const project = computed(() => props.projects?.find((item) => item.id === props.session?.projectId));
  const timeline = createAgentTimeline(() => agent()?.id ?? "");
  const messageList = signal<ListRef | undefined>(undefined);
  let resetScrollFor = "";
  let initialScrollPending = false;
  effect(() => {
    const id = agent()?.id ?? "";
    if (id === resetScrollFor) return;
    resetScrollFor = id;
    initialScrollPending = !!id;
  });
  effect(() => {
    const id = agent()?.id ?? "";
    const page = timeline.page();
    if (!id || id !== resetScrollFor || !initialScrollPending || timeline.loading() || !page?.items.length || page.nextBefore != null) return;
    initialScrollPending = false;
    setTimeout(() => {
      if (agent()?.id === id && resetScrollFor === id) messageList()?.scrollToEnd({ animated: false });
    }, 0);
  });
  let current = "";
  effect(() => {
    const id = props.session?.id ?? "";
    if (id === current) return;
    current = id;
    untracked(() => { selected.set(""); expanded.set(new Set()); });
  });
  let followedAgent = "";
  let followedVersion = -1;
  effect(() => {
    const id = props.selectedAgentId ?? "";
    const version = props.selectionVersion ?? 0;
    if (id === followedAgent && version === followedVersion) return;
    followedAgent = id;
    followedVersion = version;
    untracked(() => { selected.set(id); });
  });
  const toggleTask = (id: string) => expanded.update((previous) => { const next = new Set(previous); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const collaborationState = computed(() => timeline.page()?.collaborationState);
  const collaboration = computed(() => collaborationState() ? parseCollaborationState(collaborationState()!) : null);
  const messageItems = computed(() => timeline.page()?.items ?? EMPTY_MESSAGES);
  const activeTurnId = computed(() => timeline.page()?.activeTurnId);
  const buildRows = createConversationRows();
  const conversation = computed(() => buildRows(messageItems(), activeTurnId(), collaboration(), agent()?.id ?? ""));
  const snapshotRows = createKeyedListSource<ConversationRow>((row) => row.key);
  const conversationList = computed(() => snapshotRows(conversation()));

  return <View testID="agents-surface" class="min-h-0 min-w-0 flex-1">
    {!!view.error() && <Text role="alert" accessibilityLiveRegion="polite" class="shrink-0 border-b border-border px-3 py-2 text-xs leading-5 text-destructive">{view.error()}</Text>}
    {view.loading() && !view.state() && <Text class="shrink-0 px-3 py-2 text-xs text-muted-foreground" accessibilityLiveRegion="polite">{text().loading}</Text>}
    <If when={!!props.session} else={<Text class="p-4 text-xs leading-5 text-muted-foreground">{text().noSession}</Text>}>
      <If when={!!nativeAgent()}>
        <Each of={nativeAgent() ? [nativeAgent()!] : []} key={(item) => nativeSelection(item)}>{(item) => <View class="min-h-0 min-w-0 flex-1">
          <Button testID="agents-back" class={`${QUIET_BUTTON} mx-2 mt-1.5 self-start`} onPress={() => selected.set("")}><Icon name="chevronLeft" size={14} /><Text>{text().back}</Text></Button>
          <NativeTranscript agent={item()} text={text()} english={props.language === "en"} />
        </View>}</Each>
      </If>
      <If when={!nativeAgent() && !agent()}>
        <View testID="agent-list" class="min-h-0 flex-1">
          <Scroll class="min-h-0 flex-1" contentClass="p-2">
            <Each of={agents()} key={(item) => item.id}>{(item) => <AgentRow agent={item()} task={latestTasks().get(item().id)} parent={view.state() ? participantName(view.state()!, item().parent) : item().parent} text={text()} onSelect={() => selected.set(item().id)} />}</Each>
            <If when={nativeAgents().length > 0}><View class="mt-2 border-t border-border pt-2"><Each of={nativeAgents()} key={(item) => nativeSelection(item)}>{(item) => <NativeAgentRow agent={item()} onSelect={() => selected.set(nativeSelection(item()))} />}</Each></View></If>
            {!agents().length && !nativeAgents().length && !view.loading() && <Text class="px-2 py-3 text-xs leading-5 text-muted-foreground">{text().noAgents}</Text>}
          </Scroll>
        </View>
      </If>
      <If when={!nativeAgent() && !!agent()}>
        <Each of={agent() ? [agent()!] : []} key={(item) => item.id}>{() => <>
          <Button testID="agents-back" class={`${QUIET_BUTTON} mx-2 mt-1.5 self-start`} onPress={() => selected.set("")}><Icon name="chevronLeft" size={14} /><Text>{text().back}</Text></Button>
          <Scroll class="max-h-48 shrink-0 border-b border-border" contentClass="gap-1 px-3 py-2">
            <Each of={tasks()} key={(entry) => entry.taskId}>{(entry) => <Collapsible
              open={expanded().has(entry().taskId)}
              reveal
              revealSpring={COLLAPSIBLE_SPRING}
              class="w-full"
              content={<View class="gap-2 py-2"><Text class="text-xs leading-5">{entry().task}</Text><TextView testID={`agent-result-${entry().taskId}`} markdown={entry().result || text().resultEmpty} selectable class="text-xs leading-5 text-muted-foreground" /></View>}
            >
              <Button testID={`agent-task-${entry().taskId}`} class="min-w-0 flex-row items-center gap-1.5 py-1 text-left text-muted-foreground hover:text-foreground" tooltip={<Hint text={collaborationStatus(entry().status, text())} />} expanded={expanded().has(entry().taskId)} onPress={() => toggleTask(entry().taskId)}>
                <View class="h-3.5 w-3.5 shrink-0 items-center justify-center" style={chevronStyle(expanded().has(entry().taskId))}><Icon name="chevronRight" size={12} /></View>
                <Text class="min-w-0 flex-1 line-clamp-1 text-xs">{entry().task}</Text>
                <StatusDot status={taskStatus(entry())} size={7} />
              </Button>
            </Collapsible>}</Each>
          </Scroll>
          {!!timeline.error() && <Text role="alert" class="px-3 py-2 text-xs text-destructive">{timeline.error()}</Text>}
          <List testID="agent-messages" class="min-h-0 min-w-0 flex-1" contentClass="gap-5 py-4" each={conversationList()} keyExtractor={(row) => row.key} ref={(value) => messageList.set(value)} initialScrollAtEnd maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 48 }}
            header={() => <View class="items-center">{timeline.page()?.nextBefore != null && <Button testID="agent-older-messages" class={QUIET_BUTTON} disabled={timeline.loading()} onPress={() => { void timeline.loadOlder(); }}>{text().older}</Button>}</View>}
            empty={() => <Text class="px-4 py-3 text-xs text-muted-foreground">{timeline.loading() ? text().loading : text().noHistory}</Text>}>
            {(row) => <ConversationMessageRow row={row().value()} embedded projectId={props.session?.projectId} projectPath={project()?.path} collaboration={collaboration()} onInspectAgent={(id) => selected.set(id)} />}
          </List>
        </>}</Each>
      </If>
    </If>
  </View>;
}
