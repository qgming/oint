import { Text, View } from "nsh";
import { TextView } from "nsh/base";
import { collaborationStatus, type CollaborationCopy } from "../../collaboration/copy";
import { participantName, type CollaborationState, type TeamCard } from "../../collaboration/types";
import { Icon } from "../../design/icons";

function TaskCard(props: { state: CollaborationState; text: CollaborationCopy; card: TeamCard }) {
  const blocked = () => props.card.blockedBy.some((id) => props.state.board.find((card) => card.id === id)?.status !== "completed");
  return <View testID={"team-task-" + props.card.id} class="min-w-0 gap-2 border-b border-border px-3 py-3">
    <View class="flex-row items-start gap-2">
      <Icon name={props.card.status === "completed" ? "check" : "briefcase"} size={13} class="mt-0.5 text-muted-foreground" />
      <Text class="min-w-0 flex-1 text-xs font-medium">{props.card.subject}</Text>
      <Text class="text-[10px] text-muted-foreground">{collaborationStatus(props.card.status, props.text)}</Text>
    </View>
    {!!props.card.description && <Text class="text-xs leading-5 text-muted-foreground">{props.card.description}</Text>}
    {!!props.card.result && <TextView testID={"team-task-result-" + props.card.id} markdown={props.card.result} selectable class="text-xs leading-5" />}
    {!!props.card.blockedBy.length && <Text class="text-[11px] leading-5 text-muted-foreground">{props.text.dependencies}: {props.card.blockedBy.map((id) => props.state.board.find((item) => item.id === id)?.subject ?? id).join(", ")}{blocked() ? " · " + props.text.blocked : ""}</Text>}
    <Text class="text-[11px] text-muted-foreground">{props.card.owner ? participantName(props.state, props.card.owner) : props.text.unassigned}</Text>
  </View>;
}

export function TeamBoard(props: { state: CollaborationState; text: CollaborationCopy }) {
  return <View testID="team-board" class="min-w-0 border-t border-border">
    <View class="min-h-10 shrink-0 flex-row items-center gap-2 border-b border-border px-3">
      <Text class="min-w-0 flex-1 text-xs font-medium">{props.text.tasks}</Text>
    </View>
    {props.state.board.length
      ? <Each of={props.state.board} key={(card) => card.id}>{(card) => <TaskCard state={props.state} text={props.text} card={card()} />}</Each>
      : <Text testID="team-task-empty" class="p-4 text-xs text-muted-foreground">{props.text.noTasks}</Text>}
  </View>;
}
