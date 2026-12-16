import { effect, List, Scroll, signal, Text, untracked, View, type ListRef } from "nsh";
import { Button, Tab, Tabs, TextView } from "nsh/base";
import { createCollaborationView } from "../../collaboration/controller";
import { collaborationCopy } from "../../collaboration/copy";
import { CollaborationNotice } from "../../collaboration/controls";
import { SpawnForm } from "../../collaboration/spawn-form";
import { ICON_BUTTON, IconButton, OUTLINE_BUTTON } from "../../design/controls";
import { Icon } from "../../design/icons";
import { ActionMenu } from "../../design/action-menu";
import type { CollaborationSurfaceProps } from "../agents-surface";
import { TeamMessage, TeamMessageComposer } from "./team-messages";
import { TeamBoard } from "./team-board";
import { TeamGraphView } from "./team-graph";
import { TeamMembers } from "./team-members";
import { TeamConfirmationDialog, type TeamConfirmation } from "./team-confirmation";

export function TeamSurface(props: CollaborationSurfaceProps) {
  const text = () => collaborationCopy(props.language);
  const view = createCollaborationView(() => props.session);
  const snapshot = view.state;
  const creating = signal(false);
  const tab = signal("messages");
  const selected = signal("");
  const confirmation = signal<TeamConfirmation | null>(null);
  const mailbox = signal<ListRef | undefined>(undefined);
  const canManage = () => !!props.session && props.session.id === snapshot()?.root && !props.session.archived;
  const closed = () => snapshot()?.team?.status === "closed";
  const disabled = () => view.busy() || !props.session || props.session.archived || closed();
  const lead = () => props.sessions?.find((item) => item.id === snapshot()?.root) ?? (props.session?.id === snapshot()?.root ? props.session ?? undefined : undefined);
  const letters = () => snapshot()?.mailbox ?? [];
  let previous = "";
  effect(() => {
    const id = props.session?.id ?? "";
    if (id === previous) return;
    previous = id;
    untracked(() => { creating.set(false); tab.set("messages"); selected.set(""); confirmation.set(null); });
  });
  const selectMessage = (id: string) => {
    selected.set(id);
    const index = letters().findIndex((letter) => letter.id === id);
    if (index >= 0) mailbox()?.scrollToIndex({ index, viewPosition: 0.5, animated: false });
  };
  const confirm = async () => {
    const current = confirmation();
    if (!current) return;
    const accepted = await view.run("oint_team", { action: current.action, ...(current.name ? { name: current.name } : {}) });
    if (accepted) confirmation.set(null);
  };
  const createMember = () => creating.set(!creating());
  const status = () => snapshot()?.team?.status ?? "idle";
  const tabs = () => [["messages", text().messages], ["tasks", text().tasks], ["members", text().members], ["minutes", text().minutes]] as const;

  return <View testID="team-surface" class="min-h-0 min-w-0 flex-1">
    <View class="min-h-10 min-w-0 shrink-0 flex-row items-center gap-1 border-b border-border px-2">
      {snapshot()?.team ? <Text class="min-w-0 flex-1 line-clamp-1 px-1 text-xs font-medium">{snapshot()!.team!.name}</Text> : <View class="min-w-0 flex-1" />}
      {canManage() && <IconButton testID="team-create-member" icon="plus" label={text().createMember} disabled={disabled()} selected={creating()} onPress={createMember} />}
      <IconButton testID="team-refresh" icon="refresh" label={text().refresh} disabled={!props.session || view.loading()} onPress={() => { void view.refresh(); }} />
      {canManage() && snapshot()?.team && <ActionMenu trigger={<Button testID="team-management" class={ICON_BUTTON} accessibilityLabel={text().team} disabled={disabled()}><Icon name="more" size={15} /></Button>} items={[
        { testID: "team-pause-resume", label: status() === "paused" ? text().resume : text().pause, icon: status() === "paused" ? "send" : "stop", onSelect: () => { void view.run("oint_team", { action: status() === "paused" ? "resume" : "pause" }); } },
        { testID: "team-close", label: text().closeTeam, icon: "close", destructive: true, onSelect: () => confirmation.set({ action: "close" }) },
      ]} />}
    </View>
    <CollaborationNotice view={view} text={text()} />
    {creating() && props.session && <Scroll class="max-h-[440px] shrink-0"><SpawnForm session={props.session} catalog={props.catalog} team text={text()} disabled={disabled()} onCancel={() => creating.set(false)} onSubmit={async (input) => !!await view.run("oint_team", { action: "spawn", cli: input.backend, model: input.model, reasoningEffort: input.reasoningEffort, name: input.name, prompt: input.task, workspace: input.workspace })} /></Scroll>}
    {!props.session ? <Text class="p-4 text-xs leading-5 text-muted-foreground">{text().noSession}</Text>
      : !snapshot()?.team ? <Scroll class="min-h-0 flex-1" contentClass="grow items-center justify-center p-5"><View class="max-w-[300px] items-center gap-3"><Icon name="briefcase" size={24} class="text-muted-foreground" /><Text class="text-center text-xs leading-5 text-muted-foreground">{view.loading() ? text().loading : text().noTeam}</Text>{canManage() && <Button testID="team-empty-create" class={OUTLINE_BUTTON} disabled={disabled()} onPress={createMember}><Icon name="plus" size={13} /><Text>{text().createMember}</Text></Button>}</View></Scroll>
      : <View class="min-h-0 flex-1">
        <Tabs class="min-h-9 shrink-0 flex-row items-center gap-1 border-b border-border px-2" accessibilityLabel={text().team}><Each of={tabs()} key={(item) => item[0]}>{(item) => <Tab testID={"team-tab-" + item()[0]} class="h-7 rounded-md px-2 text-xs text-muted-foreground selected:bg-muted selected:text-foreground hover:bg-accent focus-visible:bg-accent" selected={tab() === item()[0]} onPress={() => tab.set(item()[0])}><Text>{item()[1]}</Text></Tab>}</Each></Tabs>
        {tab() === "tasks" ? <TeamBoard state={snapshot()!} view={view} sessionId={props.session.id} text={text()} disabled={disabled() || status() === "paused"} />
          : tab() === "minutes" ? <Scroll testID="team-minutes" class="min-h-0 flex-1" contentClass="p-3"><TextView markdown={snapshot()?.team?.minutes || text().resultEmpty} selectable class="text-xs leading-5" /></Scroll>
          : tab() === "members" ? <Scroll testID="team-member-list" class="min-h-0 flex-1"><TeamMembers state={snapshot()!} lead={lead()} sessionId={props.session.id} text={text()} disabled={disabled() || status() === "paused"} canManage={canManage()} onSelectSession={props.onSelectSession} onAction={(action, agent) => { if (action === "shutdown") confirmation.set({ action, name: agent.name }); else void view.run("oint_team", { action, name: agent.name }); }} /></Scroll>
          : <List testID="team-messages" class="min-h-0 flex-1" contentClass="pb-4" each={letters()} keyExtractor={(letter) => letter.id} ref={(value) => mailbox.set(value)}
            header={() => <View>{snapshot() && <TeamGraphView state={snapshot()!} lead={lead()} selected={selected()} text={text()} onSelectMessage={selectMessage} onSelectSession={props.onSelectSession} />}{snapshot() && props.session && <TeamMessageComposer state={snapshot()!} sessionId={props.session.id} view={view} disabled={disabled() || status() === "paused"} text={text()} />}<Text class="border-b border-border px-3 py-2 text-xs font-medium">{text().messages}</Text></View>}
            empty={() => <Text testID="team-message-empty" class="p-4 text-xs text-muted-foreground">{text().noMessages}</Text>}>
            {(letter) => <TeamMessage message={letter()} state={snapshot()!} selected={selected() === letter().id} text={text()} language={props.language ?? "zh"} onSelect={(id) => selected.set(id)} />}
          </List>}
      </View>}
    <TeamConfirmationDialog value={confirmation()} text={text()} busy={view.busy()} onCancel={() => confirmation.set(null)} onConfirm={() => { void confirm(); }} />
  </View>;
}
