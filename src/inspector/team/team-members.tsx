import { Text, View } from "nsh";
import { Button } from "nsh/base";
import type { CollaborationCopy } from "../../collaboration/copy";
import { StatusDot } from "../../collaboration/controls";
import type { CollaborationAgent, CollaborationState } from "../../collaboration/types";
import { backendLabel } from "../../configuration";
import { ICON_BUTTON, ROW } from "../../design/controls";
import { ActionMenu, type MenuAction } from "../../design/action-menu";
import { AgentIcon, Icon } from "../../design/icons";
import type { Session } from "../../workbench";
import { Hint } from "../../design/hint";

export function TeamMembers(props: {
  state: CollaborationState; lead?: Session; sessionId: string; text: CollaborationCopy; disabled: boolean; canManage: boolean;
  onSelectSession?(id: string): void; onAction(action: string, agent: CollaborationAgent): void;
}) {
  const members = () => props.state.agents.filter((agent) => agent.member);
  return <View testID="team-members" class="gap-0.5 border-b border-border px-2 py-2">
    <Button testID="team-member-lead" class={ROW + " h-[38px] min-w-0 w-full"} disabled={!props.onSelectSession} selected={props.sessionId === props.state.root} onPress={() => props.onSelectSession?.(props.state.root)} tooltip={<Hint text={props.lead ? `lead · ${props.lead.backend} · ${props.lead.status}` : "lead"} />}><AgentIcon backend={props.lead?.backend ?? ""} size={17} /><Text class="min-w-0 flex-1 line-clamp-1 text-xs">lead</Text>{props.lead && <StatusDot status={props.lead.status} size={7} />}</Button>
    <Each of={members()} key={(agent) => agent.id}>{(agent) => <View class="min-w-0 flex-row items-center">
      <Button testID={"team-member-" + agent().id} class={ROW + " h-[38px] min-w-0 flex-1"} disabled={!props.onSelectSession} selected={props.sessionId === agent().id} onPress={() => props.onSelectSession?.(agent().id)} tooltip={<Hint text={agent().name + " · " + backendLabel(agent().backend) + (agent().model ? " · " + agent().model : "") + " · " + agent().status} />}><AgentIcon backend={agent().backend} size={17} /><Text class="min-w-0 flex-1 line-clamp-1 text-xs">{agent().name}</Text><StatusDot status={agent().status} size={7} /></Button>
      {props.canManage && <ActionMenu trigger={<Button testID={"team-member-menu-" + agent().id} class={ICON_BUTTON} accessibilityLabel={agent().name} disabled={props.disabled}><Icon name="more" size={14} /></Button>} items={memberActions(agent(), props)} />}
    </View>}</Each>
  </View>;
}

function memberActions(agent: CollaborationAgent, props: { text: CollaborationCopy; onAction(action: string, agent: CollaborationAgent): void }): MenuAction[] {
  return [
    agent.stopped
      ? { testID: "team-member-resume-" + agent.id, label: props.text.resumeMember, icon: "send", onSelect: () => props.onAction("resume", agent) }
      : { testID: "team-member-stop-" + agent.id, label: props.text.stopMember, icon: "stop", onSelect: () => props.onAction("shutdown", agent) },
    { testID: "team-member-respawn-" + agent.id, label: props.text.respawn, icon: "refresh", onSelect: () => props.onAction("respawn", agent) },
  ];
}
