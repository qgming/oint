import { computed, effect, List, Scroll, signal, Text, untracked, View, type ListRef } from "nsh";
import { Button, Collapsible, TextView } from "nsh/base";
import { chevronStyle, COLLAPSIBLE_SPRING } from "../design/motion";
import { createAgentTimeline } from "../collaboration/agent-timeline";
import { createCollaborationView } from "../collaboration/controller";
import { NativeAgentRow } from "../collaboration/native/agent-row";
import { NativeTranscript } from "../collaboration/native/transcript";
import { agentDisplayName } from "../collaboration/agent-name";
import { nativeSelection, type NativeAgent } from "../collaboration/native/types";
import { collaborationCopy, collaborationStatus, type CollaborationCopy } from "../collaboration/copy";
import { StatusDot } from "../collaboration/controls";
import { activeDelegation, descendantAgents, descendantNativeAgents, participantName, type CollaborationAgent, type CollaborationLanguage, type CollaborationState, type Delegation } from "../collaboration/types";
import { ConversationMessageRow } from "../conversation/message-row";
import { createConversationRows, type ConversationRow } from "../conversation/conversation-rows";
import type { Message, Project, Session } from "../workbench";
import { backendLabel } from "../configuration";
import { IconButton, QUIET_BUTTON, ROW } from "../design/controls";
import { AgentIcon, Icon } from "../design/icons";
import { createKeyedListSource } from "../list-source";
import { reconcileCollaborationState } from "../collaboration/types";
import { reuseRows } from "../records";
import { utf8Bytes } from "../utf8";
import { Hint } from "../design/hint";
import { InspectorEmptyState } from "./empty-state";

const EMPTY_MESSAGES: Message[] = [];

function incomingBody(text: string, kind: string): string {
  const lines = text.split("\n");
  if (kind !== "task" || lines[2] !== "") return text;
  if (lines[0] === "[Oint 团队 / independent teammate]" && lines[1]?.includes("独立 CLI 会话") && lines[1].includes("oint_team")) {
    return lines.slice(3).join("\n");
  }
  if (lines[0] === "[Oint 蜂群 / Swarm]" && lines[1]?.includes("oint_board_post")) {
    return lines.slice(3).join("\n");
  }
  return text;
}

export function agentDetailMessages(messages: Message[], agentId: string, state: CollaborationState | null | undefined, completeHistory: boolean): Message[] {
  const tasks = state?.tasks.filter((task) => task.childSessionId === agentId) ?? [];
  const letters = state?.mailbox.filter((letter) => letter.to === agentId && letter.kind !== "receipt" && letter.delivered) ?? [];
  const representedTasks = new Set<string>();
  const representedLetters = new Set<string>();
  const normalized = messages.flatMap((message): Message[] => {
    if (message.role !== "user") return [message];
    const task = tasks.find((item) => (!item.turn || item.turn === message.turnId) && (item.task === message.text || !!item.prompt && (item.prompt === message.text || message.textTruncated && !!message.text && item.prompt.startsWith(message.text))));
    if (task) {
      representedTasks.add(task.taskId);
      return [task.task === message.text ? message : { ...message, text: task.task, textBytes: utf8Bytes(task.task), textTruncated: false }];
    }
    const internal = /^\[Oint (?:团队消息|team messages)/.test(message.text);
    const payload = internal ? message.text.split("\n").slice(1).join("\n") : message.text;
    const body = internal ? payload.replace(/^(?:来自|from) [^\n]*\n/i, "") : payload;
    const content = `\n${payload.replace(/\r\n/g, "\n")}\n`;
    const matchingLetters = letters.filter((item) => !item.turn || item.turn === message.turnId);
    const included = matchingLetters.filter((item) => item.text === body || incomingBody(item.text, item.kind) === body || internal && !!item.text && (content.includes(`\n${item.text.replace(/\r\n/g, "\n")}\n`) || message.textTruncated && !!body && item.text.startsWith(body)));
    if (!included.length) return [message];
    const available = included.filter((item) => !representedLetters.has(item.id));
    if (!internal && !available.length) return [message];
    return (internal ? available : available.slice(0, 1)).map((letter, index): Message => {
      representedLetters.add(letter.id);
      const text = incomingBody(letter.text, letter.kind);
      return { ...message, id: index === 0 ? message.id : `${message.id}-letter-${letter.id}`, turnId: "", text, textBytes: utf8Bytes(text), textTruncated: false };
    });
  });
  if (!completeHistory) return normalized;
  const missing = tasks.filter((task) => !representedTasks.has(task.taskId));
  const synthetic = missing.map((task): Message => ({
    id: `agent-task-prompt-${task.taskId}`, sequence: 0, role: "user", createdAt: task.createdAt,
    turnId: task.turn && normalized.some((message) => message.role === "user" && message.turnId === task.turn) ? "" : task.turn || `agent-task-${task.taskId}`, turnStartedAt: null, turnFinishedAt: task.finishedAt ?? null,
    backend: state?.agents.find((agent) => agent.id === agentId)?.backend ?? "", turnStatus: activeDelegation(task.status) ? "running" : task.status,
    toolName: "", toolStatus: "", toolInput: "", toolInputBytes: 0, contentVersion: 0,
    text: task.task, textBytes: utf8Bytes(task.task), textTruncated: false,
  }));
  for (const letter of letters) {
    if (representedLetters.has(letter.id)) continue;
    const text = incomingBody(letter.text, letter.kind);
    synthetic.push({
      id: `agent-incoming-message-${letter.id}`, sequence: 0, role: "user", createdAt: letter.createdAt,
      turnId: "", turnStartedAt: null, turnFinishedAt: null,
      backend: state?.agents.find((agent) => agent.id === agentId)?.backend ?? "", turnStatus: "completed",
      toolName: "", toolStatus: "", toolInput: "", toolInputBytes: 0, contentVersion: 0,
      text, textBytes: utf8Bytes(text), textTruncated: false,
    });
  }
  return synthetic.length ? [...synthetic, ...normalized].sort((first, second) => first.createdAt - second.createdAt || first.sequence - second.sequence) : normalized;
}

export interface AgentsSurfaceProps {
  session?: Session | null;
  projects?: readonly Project[];
  language?: CollaborationLanguage;
  selectedAgentId?: string | null;
  selectionVersion?: number;
  onOpenAgentTab?: (agent: CollaborationAgent) => void;
  onOpenNativeAgentTab?: (agent: NativeAgent) => void;
}

function AgentRow(props: { agent: CollaborationAgent; task?: Delegation; parent: string; text: CollaborationCopy; onSelect(): void }) {
  const status = () => props.task?.status ?? props.agent.status;
  const details = () => [agentDisplayName(props.agent.name), backendLabel(props.agent.backend), props.agent.model, collaborationStatus(status(), props.text), props.parent !== "lead" && props.parent !== "coordinator" ? agentDisplayName(props.parent) : "", props.agent.cwd, props.agent.workspace?.mode === "worktree" ? props.agent.workspace.branch : "", props.task?.task].filter(Boolean).join(" · ");
  return <Button testID={`agent-row-${props.agent.id}`} class={`${ROW} h-[38px] min-w-0 w-full gap-2.5`} tooltip={<Hint text={details()} />} accessibilityLabel={details()} onPress={props.onSelect}>
    <View class="relative shrink-0"><AgentIcon backend={props.agent.backend} size={18} /><View class="absolute -bottom-0.5 -right-0.5 rounded-full border-2 border-background"><StatusDot testID={`agent-status-${props.agent.id}`} status={status()} size={7} /></View></View>
    <Text class="min-w-0 flex-1 line-clamp-1 text-xs">{agentDisplayName(props.agent.name)}</Text>
  </Button>;
}

export function AgentsSurface(props: AgentsSurfaceProps) {
  const text = () => collaborationCopy(props.language);
  const view = createCollaborationView(() => props.session);
  const selected = signal("");
  const expanded = signal<Set<string>>(new Set());
  const descendants = computed(() => descendantAgents(view.state(), props.session?.id ?? ""));
  const agents = computed(() => descendants().filter((agent) => !agent.member));
  const agent = computed(() => descendants().find((item) => item.id === selected()));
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
  let current = props.session?.id ?? "";
  effect(() => {
    const id = props.session?.id ?? "";
    if (id === current) return;
    current = id;
    queueMicrotask(() => {
      if ((props.session?.id ?? "") !== id) return;
      selected.set("");
      expanded.set(new Set());
    });
  });
  let followedAgent = "";
  let followedVersion = -1;
  effect(() => {
    const id = props.selectedAgentId ?? "";
    const version = props.selectionVersion ?? 0;
    if (id === followedAgent && version === followedVersion) return;
    if (props.onOpenAgentTab || props.onOpenNativeAgentTab) {
      if (!id) {
        followedAgent = id;
        followedVersion = version;
        return;
      }
      const matchedAgent = descendants().find((item) => item.id === id);
      const matchedNative = nativeAgents().find((item) => nativeSelection(item) === id || item.id === id);
      if (matchedAgent && props.onOpenAgentTab) {
        followedAgent = id;
        followedVersion = version;
        queueMicrotask(() => props.onOpenAgentTab?.(matchedAgent));
        return;
      }
      if (matchedNative && props.onOpenNativeAgentTab) {
        followedAgent = id;
        followedVersion = version;
        queueMicrotask(() => props.onOpenNativeAgentTab?.(matchedNative));
        return;
      }
      if (view.state()) {
        followedAgent = id;
        followedVersion = version;
      }
      return;
    }
    followedAgent = id;
    followedVersion = version;
    queueMicrotask(() => { selected.set(id); });
  });
  const toggleTask = (id: string) => expanded.update((previous) => { const next = new Set(previous); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const collaborationState = computed(() => timeline.page()?.collaborationState);
  const collaboration = computed(() => collaborationState() ?? view.state());
  const detailCollaboration = computed((previous: ReturnType<typeof collaboration> | null | undefined) => {
    const state = collaboration();
    if (!state) return null;
    const id = agent()?.id;
    const next = { ...state, mailbox: state.mailbox.filter((letter) => letter.to !== id || letter.kind === "receipt") };
    return reconcileCollaborationState(previous ?? null, next);
  });
  const messageItems = computed((previous: Message[] | undefined) => reuseRows(previous ?? EMPTY_MESSAGES, agentDetailMessages(timeline.page()?.items ?? EMPTY_MESSAGES, agent()?.id ?? "", collaboration(), !!timeline.page() && timeline.page()?.nextBefore == null && !timeline.loading()), (message) => message.id));
  const activeTurnId = computed(() => timeline.page()?.activeTurnId);
  const buildRows = createConversationRows();
  const conversation = computed(() => buildRows(messageItems(), activeTurnId(), detailCollaboration(), agent()?.id ?? ""));
  const snapshotRows = createKeyedListSource<ConversationRow>((row) => row.key);
  const conversationList = computed(() => snapshotRows(conversation()));

  return <View testID="agents-surface" class="min-h-0 min-w-0 flex-1">
    {!!view.error() && <Text role="alert" accessibilityLiveRegion="polite" class="shrink-0 border-b border-border px-3 py-2 text-xs leading-5 text-destructive">{view.error()}</Text>}
    {view.loading() && !view.state() && <Text class="shrink-0 px-3 py-2 text-xs text-muted-foreground" accessibilityLiveRegion="polite">{text().loading}</Text>}
    <If when={!!props.session} else={<InspectorEmptyState icon="inspectorAgents" message={text().noSession} />}>
      <If when={!!nativeAgent()}>
        <Each of={nativeAgent() ? [nativeAgent()!] : []} key={(item) => nativeSelection(item)}>{(item) => <View class="min-h-0 min-w-0 flex-1">
          <View class="min-h-10 shrink-0 flex-row items-center border-t border-border px-2">
            <IconButton testID="agents-back" icon="arrowLeft" label={text().back} onPress={() => selected.set("")} />
          </View>
          <NativeTranscript agent={item()} text={text()} english={props.language === "en"} collaboration={view.state()} embedded onInspectAgent={(id) => selected.set(id)} />
        </View>}</Each>
      </If>
      <If when={!nativeAgent() && !agent()}>
        <View testID="agent-list" class="min-h-0 flex-1">
          <If
            when={agents().length > 0 || nativeAgents().length > 0 || view.loading()}
            else={<InspectorEmptyState icon="inspectorAgents" message={text().noAgents} />}
          >
            <Scroll class="min-h-0 flex-1" contentClass="p-2">
              <Each of={agents()} key={(item) => item.id}>{(item) => <AgentRow agent={item()} task={latestTasks().get(item().id)} parent={view.state() ? participantName(view.state()!, item().parent) : item().parent} text={text()} onSelect={() => { if (props.onOpenAgentTab) props.onOpenAgentTab(item()); else selected.set(item().id); }} />}</Each>
              <If when={nativeAgents().length > 0}><View><Each of={nativeAgents()} key={(item) => nativeSelection(item)}>{(item) => <NativeAgentRow agent={item()} onSelect={() => { if (props.onOpenNativeAgentTab) props.onOpenNativeAgentTab(item()); else selected.set(nativeSelection(item())); }} />}</Each></View></If>
            </Scroll>
          </If>
        </View>
      </If>
      <If when={!nativeAgent() && !!agent()}>
        <Each of={agent() ? [agent()!] : []} key={(item) => item.id}>{() => <>
          <View class="min-h-10 shrink-0 flex-row items-center border-t border-border px-2">
            <IconButton testID="agents-back" icon="arrowLeft" label={text().back} onPress={() => selected.set("")} />
          </View>
          <Scroll class="max-h-48 shrink-0" contentClass="gap-1 px-3 py-2">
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
            {(row) => <ConversationMessageRow row={row().value()} sessionId={agent()?.id} embedded projectId={props.session?.projectId} projectPath={project()?.path} collaboration={collaboration()} onInspectAgent={(id) => selected.set(id)} />}
          </List>
        </>}</Each>
      </If>
    </If>
  </View>;
}
