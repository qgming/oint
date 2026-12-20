import { Canvas, cleanup, colorScheme, effect, Path2D, signal, Text, token, View, type CanvasRenderingContext2D } from "nsh";
import { Button } from "nsh/base";
import type { CollaborationCopy } from "../../collaboration/copy";
import { StatusDot } from "../../collaboration/controls";
import type { CollaborationState } from "../../collaboration/types";
import { ICON_BUTTON } from "../../design/controls";
import { AgentIcon, Icon } from "../../design/icons";
import type { Session } from "../../workbench";
import { TEAM_GRAPH_RADIUS, TEAM_GRAPH_SIZE, teamGraph, type TeamGraph } from "./graph";
import { Hint } from "../../design/hint";

const COLORS = { light: ["#4f6fbf", "#2f8f83", "#b7791f", "#7c5cbf", "#b45464"], dark: ["#7aa2ef", "#55b3a5", "#d8a64a", "#a98ae6", "#e08594"] };
type Replay = { graph: TeamGraph; index: number; duration: number };

export function TeamGraphView(props: {
  state: CollaborationState; lead?: Session; selected: string; text: CollaborationCopy;
  refreshing: boolean; onRefresh(): void;
  onSelectMessage(id: string): void; onSelectSession?(id: string): void;
}) {
  const live = signal<TeamGraph>(teamGraph(props.state));
  const replay = signal<Replay | null>(null);
  const width = signal(1);
  const graph = () => replay()?.graph ?? live();
  const shown = () => { const current = replay(); return current ? current.graph.edges.slice(0, current.index + 1) : live().edges; };
  const color = (index: number) => index < 0 ? token("muted-foreground") : COLORS[colorScheme()][index % 5];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let root = props.state.root;
  let context: CanvasRenderingContext2D | undefined;
  let drawn: TeamGraph | undefined;
  let paths = new Map<string, Path2D>();
  effect(() => { const next = props.state; live.set(teamGraph(next)); if (root !== next.root) { root = next.root; replay.set(null); } });
  effect(() => {
    const current = replay();
    if (timer) clearTimeout(timer);
    timer = current ? setTimeout(() => replay.set(current.index + 1 < current.graph.edges.length ? { ...current, index: current.index + 1 } : null), current.duration) : undefined;
  });
  cleanup(() => { if (timer) clearTimeout(timer); });
  const select = (id: string) => { replay.set(null); props.onSelectMessage(id); };
  const hit = (horizontal: number, vertical: number) => {
    if (!context) return;
    context.lineWidth = 12;
    for (const edge of [...shown()].reverse()) {
      const path = paths.get(edge.message.id);
      if (path && context.isPointInStroke(path, horizontal * TEAM_GRAPH_SIZE / width(), vertical * TEAM_GRAPH_SIZE / width())) { select(edge.message.id); break; }
    }
  };
  return <View class="gap-1 px-3 pt-2">
    <View class="flex-row items-center justify-end gap-1">
      <Button testID="team-refresh" class={ICON_BUTTON} accessibilityLabel={props.text.refresh} tooltip={<Hint text={props.text.refresh} />} disabled={props.refreshing} onPress={props.onRefresh}><Icon name="refresh" size={16} class={props.refreshing ? "animate-spin motion-reduce:animate-none" : ""} /></Button>
      <Button testID="team-replay" class={ICON_BUTTON + " selected:bg-accent selected:text-foreground"} accessibilityLabel={replay() ? props.text.stopReplay : props.text.replay} tooltip={<Hint text={replay() ? props.text.stopReplay : props.text.replay} />} selected={!!replay()} disabled={!replay() && !live().edges.length} onPress={() => { const current = live(); replay.set(replay() ? null : { graph: current, index: 0, duration: Math.max(120, Math.min(600, 30_000 / current.edges.length)) }); }}><Icon name={replay() ? "loader" : "history"} size={16} class={replay() ? "animate-spin motion-reduce:animate-none" : ""} /></Button>
    </View>
    <View testID="team-graph" role="group" accessibilityLabel={props.text.graph} class="relative w-full" style={{ aspectRatio: 1 }} onLayout={({ bounds }) => width.set(bounds.size.width)}>
      <Canvas testID="team-graph-canvas" accessible={false} class="absolute inset-0" onPress={({ position }) => hit(position.x, position.y)} draw={(drawing, size) => {
        const current = graph();
        if (drawn !== current) { drawn = current; paths = new Map(current.edges.map((edge) => [edge.message.id, new Path2D(edge.path)])); }
        context = drawing;
        const edges = shown();
        drawing.save();
        drawing.scale(size.width / TEAM_GRAPH_SIZE, size.height / TEAM_GRAPH_SIZE);
        drawing.strokeStyle = token("border");
        drawing.lineWidth = 1;
        drawing.beginPath();
        drawing.arc(TEAM_GRAPH_SIZE / 2, TEAM_GRAPH_SIZE / 2, TEAM_GRAPH_RADIUS, 0, Math.PI * 2);
        drawing.stroke();
        drawing.lineCap = "round";
        for (const edge of edges) {
          const path = paths.get(edge.message.id);
          if (!path) continue;
          const selected = edge.message.id === props.selected;
          drawing.strokeStyle = color(edge.from.colorIndex);
          drawing.fillStyle = color(edge.from.colorIndex);
          drawing.globalAlpha = selected ? 1 : props.selected ? 0.25 : 0.55;
          drawing.lineWidth = selected ? 2.5 : 1.3;
          drawing.setLineDash(edge.message.delivered ? [] : [4, 4]);
          drawing.stroke(path);
          drawing.setLineDash([]);
          drawing.beginPath();
          drawing.moveTo(edge.tip.x, edge.tip.y);
          drawing.lineTo(edge.tip.x - Math.cos(edge.tip.angle - 0.5) * 7, edge.tip.y - Math.sin(edge.tip.angle - 0.5) * 7);
          drawing.lineTo(edge.tip.x - Math.cos(edge.tip.angle + 0.5) * 7, edge.tip.y - Math.sin(edge.tip.angle + 0.5) * 7);
          drawing.closePath();
          drawing.fill();
        }
        drawing.restore();
      }} />
      <Each of={graph().nodes} key={(node) => node.id}>{(node) => <Button testID={`team-node-${node().id}`} accessibilityLabel={`${props.text.openConversation}: ${node().name}`}
        class="absolute h-12 w-12 items-center justify-center rounded-full border-2 bg-background shadow-sm focus-visible:ring-1 focus-visible:ring-ring/60 disabled:opacity-60"
        style={{ left: node().x / TEAM_GRAPH_SIZE * width() - 24, top: node().y / TEAM_GRAPH_SIZE * width() - 24, borderColor: color(node().colorIndex) }}
        disabled={!props.onSelectSession || !node().lead && !node().agent} onPress={() => props.onSelectSession?.(node().id)} tooltip={<View class="gap-1"><Text class="text-xs font-medium">{node().name}</Text>{node().agent && <Text class="text-[11px]">{node().agent!.model || node().agent!.backend}</Text>}</View>}>
        {node().agent || node().lead && props.lead ? <AgentIcon backend={node().agent?.backend ?? props.lead!.backend} size={22} /> : <Icon name="terminal" size={20} />}
        {(node().agent || node().lead && props.lead) && <View class="absolute -bottom-0.5 -right-0.5 rounded-full border-2 border-background"><StatusDot status={node().agent?.status ?? props.lead!.status} size={8} /></View>}
      </Button>}</Each>
    </View>
    {replay() && <Text accessibilityLiveRegion="polite" class="text-center text-[11px] text-muted-foreground">{replay()!.index + 1} / {replay()!.graph.edges.length}</Text>}
  </View>;
}
