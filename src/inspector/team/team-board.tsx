import { Scroll, signal, Text, View } from "nsh";
import { Button, Input, Select, TextView } from "nsh/base";
import { collaborationStatus, type CollaborationCopy } from "../../collaboration/copy";
import type { CollaborationView } from "../../collaboration/controller";
import { participantName, type CollaborationState, type TeamCard } from "../../collaboration/types";
import { MENU, MENU_ITEM, OUTLINE_BUTTON, PRIMARY_BUTTON, QUIET_BUTTON } from "../../design/controls";
import { Icon } from "../../design/icons";

type BoardProps = { state: CollaborationState; view: CollaborationView; sessionId: string; text: CollaborationCopy; disabled: boolean };

function TaskCard(props: BoardProps & { card: TeamCard }) {
  const editing = signal(false);
  const owner = signal(props.card.owner);
  const result = signal(props.card.result);
  const blocked = () => props.card.blockedBy.some((id) => props.state.board.find((card) => card.id === id)?.status !== "completed");
  const transition = () => props.card.status === "pending" ? "in_progress" : props.card.status === "in_progress" ? "completed" : "pending";
  const actionLabel = () => props.card.status === "pending" ? props.text.startTask : props.card.status === "in_progress" ? props.text.completeTask : props.text.reopenTask;
  const canEdit = () => !props.disabled && (props.sessionId === props.state.root || !props.card.owner || props.card.owner === props.sessionId);
  const owners = () => [{ value: "", title: props.text.unassigned },
    { value: props.state.root, title: "lead", disabled: props.sessionId !== props.state.root },
    ...props.state.agents.filter((agent) => agent.member && !agent.stopped).map((agent) => ({ value: agent.id, title: agent.name, disabled: props.sessionId !== props.state.root && agent.id !== props.sessionId }))];
  const save = async () => {
    const accepted = await props.view.run("oint_team", { action: "task_update", taskId: props.card.id, owner: owner(), result: result() });
    if (accepted) editing.set(false);
  };
  return <View testID={"team-task-" + props.card.id} class="min-w-0 gap-2 border-b border-border px-3 py-3">
    <View class="flex-row items-start gap-2"><Icon name={props.card.status === "completed" ? "check" : "briefcase"} size={13} class="mt-0.5 text-muted-foreground" /><Text class="min-w-0 flex-1 text-xs font-medium">{props.card.subject}</Text><Text class="text-[10px] text-muted-foreground">{collaborationStatus(props.card.status, props.text)}</Text></View>
    {!!props.card.description && <Text class="text-xs leading-5 text-muted-foreground">{props.card.description}</Text>}
    {!!props.card.result && <TextView testID={"team-task-result-" + props.card.id} markdown={props.card.result} selectable class="text-xs leading-5" />}
    {!!props.card.blockedBy.length && <Text class="text-[11px] leading-5 text-muted-foreground">{props.text.dependencies}: {props.card.blockedBy.map((id) => props.state.board.find((item) => item.id === id)?.subject ?? id).join(", ")}{blocked() ? " · " + props.text.blocked : ""}</Text>}
    <View class="flex-row flex-wrap items-center gap-2"><Text class="min-w-0 flex-1 text-[11px] text-muted-foreground">{props.card.owner ? participantName(props.state, props.card.owner) : props.text.unassigned}</Text><Button testID={"team-task-edit-" + props.card.id} class={OUTLINE_BUTTON + " min-h-7 px-2"} disabled={!canEdit()} onPress={() => { owner.set(props.card.owner); result.set(props.card.result); editing.set(!editing()); }}>{props.text.edit}</Button><Button testID={"team-task-transition-" + props.card.id} class={PRIMARY_BUTTON + " min-h-7 px-2"} disabled={!canEdit() || blocked() && transition() !== "pending"} onPress={() => { void props.view.run("oint_team", { action: "task_update", taskId: props.card.id, status: transition() }); }}>{actionLabel()}</Button></View>
    {editing() && <View class="gap-2 pt-1"><Select testID={"team-task-owner-" + props.card.id} accessibilityLabel={props.text.owner} value={owner()} items={owners()} disabled={!canEdit()} popupClass={MENU} itemClass={MENU_ITEM} onChange={({ value }) => owner.set(value ?? "")} trigger={<View class="h-8 flex-row items-center gap-2 rounded-md border border-input px-2"><Text class="min-w-0 flex-1 line-clamp-1 text-xs">{owners().find((item) => item.value === owner())?.title ?? props.text.unassigned}</Text><Icon name="chevronDown" size={12} /></View>} /><Input testID={"team-task-result-input-" + props.card.id} accessibilityLabel={props.text.result} multiline class="min-h-16 max-h-36 rounded-md border border-input px-2 py-2 text-xs leading-5" value={result()} placeholder={props.text.resultPlaceholder} disabled={!canEdit()} onChange={({ value }) => result.set(value)} /><View class="flex-row justify-end gap-2"><Button class={QUIET_BUTTON} disabled={props.view.busy()} onPress={() => editing.set(false)}>{props.text.cancel}</Button><Button testID={"team-task-save-" + props.card.id} class={PRIMARY_BUTTON} disabled={!canEdit()} onPress={() => { void save(); }}>{props.text.save}</Button></View></View>}
  </View>;
}

export function TeamBoard(props: BoardProps) {
  const subject = signal("");
  const description = signal("");
  const owner = signal("");
  const dependencies = signal<string[]>([]);
  const creating = signal(false);
  const owners = () => [{ value: "", title: props.text.unassigned }, { value: props.state.root, title: "lead", disabled: props.sessionId !== props.state.root }, ...props.state.agents.filter((agent) => agent.member && !agent.stopped).map((agent) => ({ value: agent.id, title: agent.name, disabled: props.sessionId !== props.state.root && agent.id !== props.sessionId }))];
  const saveNew = async () => {
    if (!subject().trim() || props.disabled) return;
    const accepted = await props.view.run("oint_team", { action: "task_create", subject: subject().trim(), description: description().trim(), owner: owner(), blockedBy: dependencies() });
    if (accepted) { subject.set(""); description.set(""); owner.set(""); dependencies.set([]); creating.set(false); }
  };
  return <View testID="team-board" class="min-h-0 flex-1">
    <View class="min-h-10 shrink-0 flex-row items-center gap-2 border-b border-border px-3"><Text class="min-w-0 flex-1 text-xs font-medium">{props.text.tasks}</Text><Button testID="team-task-create" class="h-7 flex-row items-center gap-1 rounded-md px-2 text-xs hover:bg-accent disabled:opacity-40" disabled={props.disabled || !props.state.team} onPress={() => creating.set(!creating())}><Icon name="plus" size={13} />{props.text.createTask}</Button></View>
    <Scroll class="min-h-0 flex-1" contentClass="pb-3">
      {creating() && <View testID="team-new-task" class="gap-2 border-b border-border bg-muted/20 p-3"><Input testID="team-task-subject" accessibilityLabel={props.text.subject} class="h-9 rounded-md border border-input px-2 text-xs" value={subject()} placeholder={props.text.subjectPlaceholder} disabled={props.disabled} onChange={({ value }) => subject.set(value)} /><Input testID="team-task-description" accessibilityLabel={props.text.description} class="min-h-16 max-h-36 rounded-md border border-input px-2 py-2 text-xs leading-5" multiline value={description()} placeholder={props.text.descriptionPlaceholder} disabled={props.disabled} onChange={({ value }) => description.set(value)} /><Select testID="team-task-owner" accessibilityLabel={props.text.owner} value={owner()} items={owners()} disabled={props.disabled} popupClass={MENU} itemClass={MENU_ITEM} onChange={({ value }) => owner.set(value ?? "")} trigger={<View class="h-8 min-w-0 flex-row items-center gap-2 rounded-md border border-input px-2"><Text class="min-w-0 flex-1 line-clamp-1 text-xs">{owners().find((item) => item.value === owner())?.title ?? props.text.unassigned}</Text><Icon name="chevronDown" size={12} /></View>} />
        {!!props.state.board.length && <><Text class="pt-1 text-[11px] text-muted-foreground">{props.text.dependencies}</Text><Each of={props.state.board} key={(card) => card.id}>{(card) => <Button testID={"team-task-dependency-" + card().id} class="min-h-7 min-w-0 flex-row items-center gap-2 rounded px-1 text-left hover:bg-accent" selected={dependencies().includes(card().id)} disabled={props.disabled} onPress={() => dependencies.update((items) => items.includes(card().id) ? items.filter((id) => id !== card().id) : [...items, card().id])}><Icon name={dependencies().includes(card().id) ? "check" : "plus"} size={12} /><Text class="min-w-0 flex-1 line-clamp-1 text-[11px]">{card().subject}</Text></Button>}</Each></>}
        <View class="flex-row justify-end gap-2"><Button testID="team-task-create-cancel" class={QUIET_BUTTON} disabled={props.disabled} onPress={() => creating.set(false)}>{props.text.cancel}</Button><Button testID="team-task-create-submit" class={PRIMARY_BUTTON} disabled={props.disabled || !subject().trim() || !props.state.team} onPress={() => { void saveNew(); }}>{props.text.createTask}</Button></View></View>}
      {props.state.board.length ? <Each of={props.state.board} key={(card) => card.id}>{(card) => <TaskCard state={props.state} view={props.view} sessionId={props.sessionId} text={props.text} disabled={props.disabled} card={card()} />}</Each> : <Text testID="team-task-empty" class="p-4 text-xs text-muted-foreground">{props.text.noTasks}</Text>}
    </Scroll>
  </View>;
}
