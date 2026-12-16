import { effect, List, Scroll, signal, Text, untracked, View } from "nsh";
import { Button, Collapsible, TextView } from "nsh/base";
import { chevronStyle, COLLAPSIBLE_SPRING } from "../design/motion";
import { createAgentTimeline } from "../collaboration/agent-timeline";
import { createCollaborationView } from "../collaboration/controller";
import { NativeAgentRow } from "../collaboration/native/agent-row";
import { NativeTranscript } from "../collaboration/native/transcript";
import { nativeSelection } from "../collaboration/native/types";
import { collaborationCopy, collaborationStatus, type CollaborationCopy } from "../collaboration/copy";
import { CollaborationNotice, StatusDot } from "../collaboration/controls";
import { SpawnForm } from "../collaboration/spawn-form";
import { activeDelegation, descendantAgents, descendantNativeAgents, participantName, parseCollaborationState, type CollaborationAgent, type CollaborationLanguage, type Delegation } from "../collaboration/types";
import { ConversationMessageRow } from "../conversation/message-row";
import { conversationRows } from "../conversation/conversation-rows";
import type { Project } from "../workbench";
import { backendLabel } from "../configuration";
import { IconButton, OUTLINE_BUTTON, QUIET_BUTTON, ROW } from "../design/controls";
import { AgentIcon, Icon } from "../design/icons";
import type { AgentCatalog, Session } from "../workbench";

export interface CollaborationSurfaceProps {
  session?: Session | null;
  catalog?: AgentCatalog | null;
  sessions?: readonly Session[];
  projects?: readonly Project[];
  language?: CollaborationLanguage;
  selectedAgentId?: string | null;
  selectionVersion?: number;
  onSelectSession?(id: string): void;
}

function AgentRow(props: { agent: CollaborationAgent; task?: Delegation; parent: string; text: CollaborationCopy; onSelect(): void }) {
  const status = () => props.task?.status ?? props.agent.status;
  const details = () => [props.agent.name, backendLabel(props.agent.backend), props.agent.model, collaborationStatus(status(), props.text), props.parent !== "lead" ? props.parent : "", props.agent.cwd, props.agent.workspace?.mode === "worktree" ? props.agent.workspace.branch : "", props.task?.task].filter(Boolean).join(" · ");
  return <Button testID={`agent-row-${props.agent.id}`} class={`${ROW} h-[38px] min-w-0 w-full gap-2.5`} tooltip={details()} accessibilityLabel={details()} onPress={props.onSelect}>
    <View class="relative shrink-0"><AgentIcon backend={props.agent.backend} size={18} /><View class="absolute -bottom-0.5 -right-0.5 rounded-full border-2 border-background"><StatusDot status={status()} size={7} /></View></View>
    <Text class="min-w-0 flex-1 line-clamp-1 text-xs">{props.agent.name}</Text>
  </Button>;
}

export function AgentsSurface(props: CollaborationSurfaceProps) {
  const text = () => collaborationCopy(props.language);
  const view = createCollaborationView(() => props.session);
  const selected = signal("");
  const creating = signal(false);
  const expanded = signal<Set<string>>(new Set());
  const agents = () => descendantAgents(view.state(), props.session?.id ?? "").filter((agent) => !agent.member);
  const agent = () => agents().find((item) => item.id === selected());
  const nativeAgents = () => descendantNativeAgents(view.state(), props.session?.id ?? "");
  const nativeAgent = () => nativeAgents().find((item) => nativeSelection(item) === selected());
  const tasks = () => view.state()?.tasks.filter((item) => item.childSessionId === selected()).sort((first, second) => second.createdAt - first.createdAt) ?? [];
  const taskStatus = (task: Delegation) => task.status === "completed" ? "completed" : ["failed", "error", "errored"].includes(task.status) ? "failed" : activeDelegation(task.status) ? "running" : task.status;
  const task = () => tasks()[0];
  const detailLabel = () => {
    const current = agent();
    if (current) return [backendLabel(current.backend), current.model, collaborationStatus(task()?.status ?? current.status, text()), current.cwd, current.workspace?.branch].filter(Boolean).join(" · ");
    const native = nativeAgent();
    return native ? [backendLabel(native.backend), native.model, collaborationStatus(native.status, text()), native.instruction].filter(Boolean).join(" · ") : "";
  };
  const project = () => props.projects?.find((item) => item.id === props.session?.projectId);
  const timeline = createAgentTimeline(() => agent()?.id ?? "");
  const disabled = () => view.busy() || !props.session || props.session.archived;
  let current = "";
  effect(() => {
    const id = props.session?.id ?? "";
    if (id === current) return;
    current = id;
    untracked(() => { selected.set(""); creating.set(false); expanded.set(new Set()); });
  });
  let followedAgent = "";
  let followedVersion = -1;
  effect(() => {
    const id = props.selectedAgentId ?? "";
    const version = props.selectionVersion ?? 0;
    if (id === followedAgent && version === followedVersion) return;
    followedAgent = id;
    followedVersion = version;
    untracked(() => { selected.set(id); creating.set(false); });
  });
  const toggleTask = (id: string) => expanded.update((previous) => { const next = new Set(previous); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const conversation = () => {
    const page = timeline.page();
    const collaboration = page?.collaborationState ? parseCollaborationState(page.collaborationState) : null;
    return conversationRows(page?.items ?? [], page?.activeTurnId, collaboration, agent()?.id ?? "");
  };

  return <View testID="agents-surface" class="min-h-0 min-w-0 flex-1">
    <View class="min-h-10 min-w-0 shrink-0 flex-row items-center gap-1.5 border-b border-border px-2">
      {(agent() || nativeAgent()) && <IconButton testID="agents-back" icon="chevronLeft" label={text().back} onPress={() => { selected.set(""); }} />}
      {(agent() || nativeAgent()) ? <Text class="min-w-0 flex-1 line-clamp-1 text-xs font-medium">{agent()?.name ?? nativeAgent()?.name}</Text> : <View class="min-w-0 flex-1" />}
      {(agent() || nativeAgent()) && <View class="h-7 w-7 items-center justify-center rounded-md" accessibilityLabel={detailLabel()} tooltip={detailLabel()}><View class="relative"><AgentIcon backend={agent()?.backend ?? nativeAgent()?.backend ?? ""} size={16} /><View class="absolute -bottom-0.5 -right-0.5 rounded-full border-2 border-background"><StatusDot status={task()?.status ?? agent()?.status ?? nativeAgent()?.status ?? "idle"} size={7} /></View></View></View>}
      {agent() && task() && activeDelegation(task()!.status) && <IconButton testID="agent-cancel-task" icon="stop" label={text().cancelTask} disabled={disabled()} onPress={() => { const active = task(); if (active) void view.run("oint_delegate", { action: "cancel", taskId: active.taskId }); }} />}
      {!agent() && !nativeAgent() && <Button testID="agents-delegate" class={QUIET_BUTTON} disabled={disabled()} onPress={() => creating.set(!creating())}><Icon name="plus" size={13} /><Text>{text().delegate}</Text></Button>}
      {agent() && props.onSelectSession && <IconButton testID="agent-open-session" icon="external" label={text().viewConversation} onPress={() => { const target = agent(); if (target) props.onSelectSession?.(target.id); }} />}
      <IconButton testID="agents-refresh" icon="refresh" label={text().refresh} disabled={view.loading() || !props.session} onPress={() => { void view.refresh(); void timeline.refresh(); }} />
    </View>
    <CollaborationNotice view={view} text={text()} />
    {creating() && props.session && <SpawnForm session={props.session} catalog={props.catalog} team={false} text={text()} disabled={disabled()} onCancel={() => creating.set(false)} onSubmit={async (input) => !!await view.run("oint_delegate", { action: "delegate", backend: input.backend, model: input.model, reasoningEffort: input.reasoningEffort, task: input.task, workspace: input.workspace })} />}
    {!props.session ? <Text class="p-4 text-xs leading-5 text-muted-foreground">{text().noSession}</Text> : nativeAgent() ? <NativeTranscript agent={nativeAgent()!} text={text()} english={props.language === "en"} /> : !agent() ? <View testID="agent-list" class="min-h-0 flex-1">
      <Scroll class="min-h-0 flex-1" contentClass="p-2"><Each of={agents()} key={(item) => item.id}>{(item) => <AgentRow agent={item()} task={view.state()?.tasks.filter((entry) => entry.childSessionId === item().id).at(-1)} parent={view.state() ? participantName(view.state()!, item().parent) : item().parent} text={text()} onSelect={() => selected.set(item().id)} />}</Each>
      {!!nativeAgents().length && <View class="mt-2 border-t border-border pt-2"><Each of={nativeAgents()} key={(item) => nativeSelection(item)}>{(item) => <NativeAgentRow agent={item()} onSelect={() => selected.set(nativeSelection(item()))} />}</Each></View>}
      {!agents().length && !nativeAgents().length && !view.loading() && <Text class="px-2 py-3 text-xs leading-5 text-muted-foreground">{text().noAgents}</Text>}
    </Scroll></View> : <>
      <Scroll class="max-h-48 shrink-0 border-b border-border" contentClass="gap-1 px-3 py-2">
        <Each of={tasks()} key={(entry) => entry.taskId}>{(entry) => <Collapsible
          open={expanded().has(entry().taskId)}
          reveal
          revealSpring={COLLAPSIBLE_SPRING}
          class="w-full"
          content={<View class="gap-2 py-2"><Text class="text-xs leading-5">{entry().task}</Text><TextView testID={`agent-result-${entry().taskId}`} markdown={entry().result || text().resultEmpty} selectable class="text-xs leading-5 text-muted-foreground" /><Button testID={`agent-read-${entry().taskId}`} class={`${OUTLINE_BUTTON} self-start`} disabled={disabled()} onPress={() => { void view.run("oint_delegate", { action: "read", taskId: entry().taskId }); }}>{text().readResult}</Button></View>}
        >
          <Button testID={`agent-task-${entry().taskId}`} class="min-w-0 flex-row items-center gap-1.5 py-1 text-left text-muted-foreground hover:text-foreground" tooltip={collaborationStatus(entry().status, text())} expanded={expanded().has(entry().taskId)} onPress={() => toggleTask(entry().taskId)}>
            <View class="h-3.5 w-3.5 shrink-0 items-center justify-center" style={chevronStyle(expanded().has(entry().taskId))}><Icon name="chevronRight" size={12} /></View>
            <Text class="min-w-0 flex-1 line-clamp-1 text-xs">{entry().task}</Text>
            <StatusDot status={taskStatus(entry())} size={7} />
          </Button>
        </Collapsible>}</Each>
      </Scroll>
      {!!timeline.error() && <Text role="alert" class="px-3 py-2 text-xs text-destructive">{timeline.error()}</Text>}
      <List testID="agent-messages" class="min-h-0 flex-1" contentClass="gap-5 py-4" each={conversation()} keyExtractor={(row) => row.key} initialScrollAtEnd
        header={() => <View class="items-center">{timeline.page()?.nextBefore != null && <Button testID="agent-older-messages" class={QUIET_BUTTON} disabled={timeline.loading()} onPress={() => { void timeline.loadOlder(); }}>{text().older}</Button>}</View>}
        empty={() => <Text class="px-4 py-3 text-xs text-muted-foreground">{timeline.loading() ? text().loading : text().noHistory}</Text>}>
        {(row) => <ConversationMessageRow row={row()} embedded projectId={props.session?.projectId} projectPath={project()?.path} collaboration={timeline.page()?.collaborationState ? parseCollaborationState(timeline.page()!.collaborationState!) : null} onInspectAgent={(id) => selected.set(id)} />}
      </List>
    </>}
  </View>;
}
