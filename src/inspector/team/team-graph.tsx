import { Canvas, cleanup, colorScheme, computed, effect, Path2D, signal, Text, token, View, type CanvasRenderingContext2D } from "nsh";
import { Button } from "nsh/base";
import type { CollaborationCopy } from "../../collaboration/copy";
import { StatusDot } from "../../collaboration/controls";
import { participantName, type CollaborationState } from "../../collaboration/types";
import { backendLabel } from "../../configuration";
import { ICON_BUTTON } from "../../design/controls";
import { AgentIcon, Icon } from "../../design/icons";
import type { Session } from "../../workbench";
import { TEAM_GRAPH_RADIUS, TEAM_GRAPH_SIZE, teamGraph, type TeamGraph } from "./graph";
import { Hint } from "../../design/hint";

const COLORS = { light: ["#4f6fbf", "#2f8f83", "#b7791f", "#7c5cbf", "#b45464"], dark: ["#7aa2ef", "#55b3a5", "#d8a64a", "#a98ae6", "#e08594"] };

interface ReplayState {
  index: number;
  playing: boolean;
}

export function TeamGraphView(props: {
  state: CollaborationState; lead?: Session; selected: number; text: CollaborationCopy;
  onSelectPost(seq: number): void; onSelectSession?(id: string): void;
}) {
  const replay = signal<ReplayState | null>(null);
  const width = signal(1);
  const fullGraph = computed<TeamGraph>(() => teamGraph(props.state));
  const replayPosts = () => fullGraph().posts;
  const activePost = computed(() => {
    const current = replay();
    const posts = replayPosts();
    if (!current || !posts.length) return undefined;
    const clamped = Math.max(0, Math.min(current.index, posts.length - 1));
    return posts[clamped];
  });
  const graph = computed<TeamGraph>(() => {
    const post = activePost();
    return post ? teamGraph(props.state, post.seq) : fullGraph();
  });
  const color = (index: number) => index < 0 ? token("muted-foreground") : COLORS[colorScheme()][index % 5];

  let timer: ReturnType<typeof setTimeout> | undefined;
  let root = props.state.root;
  let context: CanvasRenderingContext2D | undefined;
  let drawn: TeamGraph | undefined;
  let paths = new Map<string, Path2D>();

  effect(() => {
    const nextRoot = props.state.root;
    if (root !== nextRoot) {
      root = nextRoot;
      replay.set(null);
    }
  });

  effect(() => {
    const current = replay();
    const posts = replayPosts();
    if (timer) { clearTimeout(timer); timer = undefined; }
    if (!current || !current.playing || !posts.length) return;
    const delay = Math.max(420, Math.min(1100, 12_000 / Math.max(posts.length, 1)));
    timer = setTimeout(() => {
      if (current.index + 1 < posts.length) {
        replay.set({ index: current.index + 1, playing: true });
      } else {
        replay.set({ index: posts.length - 1, playing: false });
      }
    }, delay);
  });
  cleanup(() => { if (timer) clearTimeout(timer); });

  const select = (seq: number) => {
    props.onSelectPost(seq);
  };

  const stepBack = () => {
    const posts = replayPosts();
    if (!posts.length) return;
    const current = replay();
    if (!current) {
      replay.set({ index: Math.max(0, posts.length - 2), playing: false });
    } else if (current.index > 0) {
      replay.set({ index: current.index - 1, playing: false });
    }
  };

  const stepForward = () => {
    const posts = replayPosts();
    if (!posts.length) return;
    const current = replay();
    if (!current) return;
    if (current.index + 1 < posts.length) {
      replay.set({ index: current.index + 1, playing: false });
    } else {
      replay.set(null);
    }
  };

  const togglePlay = () => {
    const posts = replayPosts();
    if (!posts.length) return;
    const current = replay();
    if (!current) {
      replay.set({ index: 0, playing: true });
    } else if (current.playing) {
      replay.set({ ...current, playing: false });
    } else {
      const nextIndex = current.index >= posts.length - 1 ? 0 : current.index;
      replay.set({ index: nextIndex, playing: true });
    }
  };

  const goLive = () => replay.set(null);

  const hit = (horizontal: number, vertical: number) => {
    if (!context) return;
    context.lineWidth = 14;
    const scale = TEAM_GRAPH_SIZE / Math.max(width(), 1);
    for (const edge of [...graph().edges].reverse()) {
      const path = paths.get(edge.id);
      if (path && context.isPointInStroke(path, horizontal * scale, vertical * scale)) {
        select(edge.seq);
        break;
      }
    }
  };

  const highlightSeq = () => activePost()?.seq ?? props.selected;
  const hasPosts = () => replayPosts().length > 0;
  const canStepBack = () => {
    const posts = replayPosts();
    if (posts.length <= 1) return false;
    const current = replay();
    return !current || current.index > 0;
  };
  const canStepForward = () => {
    const current = replay();
    return !!current;
  };

  return <View class="gap-1.5 px-3 pt-2 pb-2">
    <View class="flex-row items-center justify-between gap-1">
      <Text class="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">{props.text.graph}</Text>
      <View testID="team-replay-controls" class="shrink-0 flex-row items-center gap-0.5">
        <Button testID="team-replay-prev" class={ICON_BUTTON} accessibilityLabel={props.text.stepBack} tooltip={<Hint text={props.text.stepBack} />} disabled={!canStepBack()} onPress={stepBack}>
          <Icon name="chevronLeft" size={14} />
        </Button>
        <Button testID="team-replay" class={ICON_BUTTON + " selected:bg-accent selected:text-foreground"} accessibilityLabel={replay()?.playing ? props.text.pauseReplay : props.text.playReplay} tooltip={<Hint text={replay()?.playing ? props.text.pauseReplay : props.text.playReplay} />} selected={!!replay()?.playing} disabled={!hasPosts()} onPress={togglePlay}>
          <Icon name={replay()?.playing ? "paused" : "history"} size={14} />
        </Button>
        <Button testID="team-replay-next" class={ICON_BUTTON} accessibilityLabel={props.text.stepForward} tooltip={<Hint text={props.text.stepForward} />} disabled={!canStepForward()} onPress={stepForward}>
          <Icon name="chevronRight" size={14} />
        </Button>
        <Button testID="team-replay-live" selected={!replay()} disabled={!replay()} class={`ml-1 h-6 flex-row items-center gap-1 rounded-md px-2 text-[10px] font-medium ${!replay() ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400" : "bg-primary/15 text-primary hover:bg-primary/25"}`} onPress={goLive}>
          <View class={`h-1.5 w-1.5 rounded-full ${!replay() ? "bg-emerald-500" : "bg-primary"}`} />
          <Text class="text-[10px]">{props.text.backToLive}</Text>
        </Button>
      </View>
    </View>

    <View testID="team-graph" role="group" accessibilityLabel={props.text.graph} class="relative w-full" style={{ aspectRatio: 1 }} onLayout={({ bounds }) => width.set(bounds.size.width)}>
      <Canvas testID="team-graph-canvas" accessible={false} class="absolute inset-0" onPress={({ position }) => hit(position.x, position.y)} draw={(drawing, size) => {
        const current = graph();
        if (drawn !== current) {
          drawn = current;
          paths = new Map(current.edges.map((edge) => [edge.id, new Path2D(edge.path)]));
        }
        context = drawing;
        const activeSeq = highlightSeq();
        const maxCount = Math.max(current.maxCount, 1);

        drawing.save();
        drawing.scale(size.width / TEAM_GRAPH_SIZE, size.height / TEAM_GRAPH_SIZE);
        drawing.strokeStyle = token("border");
        drawing.lineWidth = 1;
        drawing.beginPath();
        drawing.arc(TEAM_GRAPH_SIZE / 2, TEAM_GRAPH_SIZE / 2, TEAM_GRAPH_RADIUS, 0, Math.PI * 2);
        drawing.stroke();
        drawing.lineCap = "round";

        for (const edge of current.edges) {
          const path = paths.get(edge.id);
          if (!path) continue;
          const isHighlighted = activeSeq > 0 && edge.seqs.includes(activeSeq);
          const ratio = maxCount > 1 ? (edge.count - 1) / (maxCount - 1) : 0;
          const baseWidth = 1.5 + ratio * 3.0;
          const strokeColor = color(edge.from.colorIndex);
          drawing.strokeStyle = strokeColor;
          drawing.fillStyle = strokeColor;
          drawing.globalAlpha = isHighlighted ? 1 : activeSeq > 0 ? 0.28 : 0.72;
          drawing.lineWidth = isHighlighted ? Math.max(baseWidth + 0.9, 2.8) : baseWidth;
          drawing.setLineDash(edge.delivered ? [] : [4, 4]);
          drawing.stroke(path);
          drawing.setLineDash([]);

          const headLen = 6.5 + ratio * 2.5;
          drawing.beginPath();
          drawing.moveTo(edge.tip.x, edge.tip.y);
          drawing.lineTo(edge.tip.x - Math.cos(edge.tip.angle - 0.48) * headLen, edge.tip.y - Math.sin(edge.tip.angle - 0.48) * headLen);
          drawing.lineTo(edge.tip.x - Math.cos(edge.tip.angle + 0.48) * headLen, edge.tip.y - Math.sin(edge.tip.angle + 0.48) * headLen);
          drawing.closePath();
          drawing.fill();

          if (edge.count > 1 || isHighlighted) {
            const labelText = String(edge.count);
            drawing.globalAlpha = isHighlighted ? 1 : activeSeq > 0 ? 0.4 : 0.92;
            drawing.font = "600 10px sans-serif";
            const pillW = Math.max(16, labelText.length * 7 + 8);
            const pillH = 15;
            const px = edge.label.x - pillW / 2;
            const py = edge.label.y - pillH / 2;
            drawing.fillStyle = token("background");
            drawing.strokeStyle = strokeColor;
            drawing.lineWidth = 1.2;
            drawing.beginPath();
            drawing.roundRect(px, py, pillW, pillH, 7.5);
            drawing.fill();
            drawing.stroke();
            drawing.fillStyle = strokeColor;
            drawing.textAlign = "center";
            drawing.textBaseline = "middle";
            drawing.fillText(labelText, edge.label.x, edge.label.y + 0.5);
          }
        }
        drawing.restore();
      }} />
      <Each of={graph().nodes} key={(node) => node.id}>{(node) => {
        const retired = () => !!node().agent?.stopped;
        const left = () => node().x / TEAM_GRAPH_SIZE * width();
        const top = () => node().y / TEAM_GRAPH_SIZE * width();
        const displayName = () => node().lead ? props.text.coordinator : `@${node().name}`;
        return <View class="absolute items-center" style={{ left: left() - 36, top: top() - 24, width: 72 }}>
          <Button testID={`team-node-${node().id}`} accessibilityLabel={`${props.text.openConversation}: ${node().name}`}
            class={`h-12 w-12 items-center justify-center rounded-full border-2 bg-background shadow-sm focus-visible:ring-1 focus-visible:ring-ring/60 disabled:opacity-60 ${retired() ? "opacity-55" : ""}`}
            style={{ borderColor: color(node().colorIndex) }}
            disabled={!props.onSelectSession || !node().lead && !node().agent} onPress={() => props.onSelectSession?.(node().id)}
            tooltip={<View class="gap-0.5"><Text class="text-xs font-medium">{node().lead ? props.text.coordinator : node().name}</Text>{node().agent && <Text class="text-[11px]">{[node().agent!.role, node().agent!.group, backendLabel(node().agent!.backend)].filter(Boolean).join(" · ")}</Text>}</View>}>
            {node().agent || node().lead && props.lead ? <AgentIcon backend={node().agent?.backend ?? props.lead!.backend} size={22} /> : <Icon name="terminal" size={20} />}
            {(node().agent || node().lead && props.lead) && <View class="absolute -bottom-0.5 -right-0.5 rounded-full border-2 border-background"><StatusDot status={node().agent?.status ?? props.lead!.status} size={8} /></View>}
          </Button>
          <Text class={`mt-0.5 max-w-[70px] truncate rounded bg-background/85 px-1 text-center text-[10px] ${retired() ? "text-muted-foreground line-through" : "text-foreground/85"}`}>{displayName()}</Text>
        </View>;
      }}</Each>
    </View>

    {activePost() && <Button testID="team-replay-post" class="flex-row items-center gap-2 rounded-md border border-border bg-muted/40 px-2.5 py-1.5 text-left hover:bg-accent" onPress={() => select(activePost()!.seq)}>
      <Text class="shrink-0 rounded bg-primary/15 px-1.5 py-0.5 font-mono text-[10px] text-primary">#{activePost()!.seq}</Text>
      <Text class="min-w-0 flex-1 truncate text-[11px] text-foreground">{activePost()!.authorName || participantName(props.state, activePost()!.author)}: {activePost()!.text.replace(/\s+/g, " ").trim()}</Text>
      <Text class="shrink-0 font-mono text-[10px] text-muted-foreground">{(replay()?.index ?? 0) + 1}/{replayPosts().length}</Text>
    </Button>}
  </View>;
}
