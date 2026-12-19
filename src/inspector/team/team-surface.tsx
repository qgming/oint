import { computed, effect, List, Scroll, signal, Text, untracked, View, type ListRef } from "nsh";
import { Button, TextView } from "nsh/base";
import { createCollaborationView } from "../../collaboration/controller";
import { collaborationCopy } from "../../collaboration/copy";
import { CollaborationNotice } from "../../collaboration/controls";
import { SpawnForm } from "../../collaboration/spawn-form";
import { OUTLINE_BUTTON } from "../../design/controls";
import { Icon } from "../../design/icons";
import type { TeamSurfaceProps } from "./team-types";
import { TeamMessage } from "./team-messages";
import { TeamGraphView } from "./team-graph";
import type { TeamLetter } from "../../collaboration/types";
import { listSnapshot, type ListSnapshot } from "../../list-source";
import { reuseRows } from "../../records";

export function TeamSurface(props: TeamSurfaceProps) {
  const text = () => collaborationCopy(props.language);
  const view = createCollaborationView(() => props.session);
  const snapshot = view.state;
  const creating = signal(false);
  const selected = signal("");
  const mailbox = signal<ListRef | undefined>(undefined);
  const canManage = () => !!props.session && props.session.id === snapshot()?.root && !props.session.archived;
  const closed = () => snapshot()?.team?.status === "closed";
  const disabled = () => view.busy() || !props.session || props.session.archived || closed();
  const lead = () => props.sessions?.find((item) => item.id === snapshot()?.root) ?? (props.session?.id === snapshot()?.root ? props.session ?? undefined : undefined);
  const letters = computed((previous: TeamLetter[] | undefined) => reuseRows(previous ?? [], snapshot()?.mailbox ?? [], (letter) => letter.id));
  const lettersList = computed((previous: ListSnapshot<TeamLetter> | undefined) => listSnapshot(letters(), previous));
  let previous = "";
  effect(() => {
    const id = props.session?.id ?? "";
    if (id === previous) return;
    previous = id;
    untracked(() => { creating.set(false); selected.set(""); });
  });
  const selectMessage = (id: string) => {
    selected.set(id);
    const index = letters().findIndex((letter) => letter.id === id);
    if (index >= 0) mailbox()?.scrollToIndex({ index, viewPosition: 0.5, animated: false });
  };
  const createMember = () => creating.set(!creating());
  const teamHeader = () => <View>
    <TeamGraphView state={snapshot()!} lead={lead()} selected={selected()} text={text()} refreshing={view.loading()} onRefresh={() => { void view.refresh(); }} onSelectMessage={selectMessage} onSelectSession={props.onSelectSession} />
    <CollaborationNotice view={view} text={text()} />
    <If when={creating() && !!props.session}><Scroll class="max-h-[440px] shrink-0"><SpawnForm session={props.session!} catalog={props.catalog} team text={text()} disabled={disabled()} onCancel={() => creating.set(false)} onSubmit={async (input) => !!await view.run("oint_team", { action: "spawn", cli: input.backend, model: input.model, reasoningEffort: input.reasoningEffort, name: input.name, prompt: input.task, workspace: input.workspace })} /></Scroll></If>
    <If when={!!snapshot()?.team?.minutes.trim()}><View testID="team-minutes"><Text class="border-y border-border px-3 py-2 text-xs font-medium">{text().minutes}</Text><TextView markdown={snapshot()!.team!.minutes} selectable class="px-3 py-2 text-xs leading-5" /></View></If>
    <Text class="border-y border-border px-3 py-2 text-xs font-medium">{text().messages}</Text>
  </View>;
  return <View testID="team-surface" class="min-h-0 min-w-0 flex-1">
    <If when={!!props.session} else={<Scroll testID="team-content" class="min-h-0 flex-1" contentClass="grow"><CollaborationNotice view={view} text={text()} /><Text class="p-4 text-xs leading-5 text-muted-foreground">{text().noSession}</Text></Scroll>}>
      <If when={!!snapshot()?.team} else={<Scroll testID="team-content" class="min-h-0 flex-1" contentClass="grow">
        <CollaborationNotice view={view} text={text()} />
        <If when={creating()}><Scroll class="max-h-[440px] shrink-0"><SpawnForm session={props.session!} catalog={props.catalog} team text={text()} disabled={disabled()} onCancel={() => creating.set(false)} onSubmit={async (input) => !!await view.run("oint_team", { action: "spawn", cli: input.backend, model: input.model, reasoningEffort: input.reasoningEffort, name: input.name, prompt: input.task, workspace: input.workspace })} /></Scroll></If>
        <View class="min-h-full items-center justify-center p-5"><View class="max-w-[300px] items-center gap-3"><Icon name="briefcase" size={24} class="text-muted-foreground" /><Text class="text-center text-xs leading-5 text-muted-foreground">{view.loading() ? text().loading : text().noTeam}</Text><If when={canManage()}><Button testID="team-empty-create" class={OUTLINE_BUTTON} disabled={disabled()} onPress={createMember}><Icon name="plus" size={13} /><Text>{text().createMember}</Text></Button></If></View></View>
      </Scroll>}>
        <List testID="team-messages" class="min-h-0 flex-1" contentClass="pb-4" each={lettersList()} keyExtractor={(letter) => letter.id} ref={(value) => mailbox.set(value)} header={teamHeader}
          empty={() => <Text testID="team-message-empty" class="p-4 text-xs text-muted-foreground">{text().noMessages}</Text>}>
          {(letter) => <TeamMessage message={letter()} state={snapshot()!} selected={selected() === letter().id} text={text()} language={props.language ?? "zh"} onSelect={(id) => selected.set(id)} />}
        </List>
      </If>
    </If>
  </View>;
}
