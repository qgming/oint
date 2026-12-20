import { Text, View } from "nsh";
import { Button } from "nsh/base";
import { backendLabel } from "../../configuration";
import { ROW } from "../../design/controls";
import { AgentIcon } from "../../design/icons";
import { StatusDot } from "../controls";
import type { NativeAgent } from "./types";
import { Hint } from "../../design/hint";
import { agentDisplayName } from "../agent-name";

export function NativeAgentRow(props: { agent: NativeAgent; onSelect(): void }) {
  const details = [agentDisplayName(props.agent.name), backendLabel(props.agent.backend), props.agent.model, props.agent.status, props.agent.instruction].filter(Boolean).join(" · ");
  return <Button testID={"native-agent-row-" + props.agent.id} class={ROW + " h-[38px] min-w-0 w-full gap-2.5"} accessibilityLabel={details} tooltip={<Hint text={details} />} onPress={props.onSelect}>
    <View class="relative shrink-0"><AgentIcon backend={props.agent.backend} size={18} /><View class="absolute -bottom-0.5 -right-0.5 rounded-full border-2 border-background"><StatusDot testID={`native-agent-status-${props.agent.id}`} status={props.agent.status} size={7} /></View></View>
    <Text class="min-w-0 flex-1 line-clamp-1 text-xs">{agentDisplayName(props.agent.name)}</Text>
  </Button>;
}
