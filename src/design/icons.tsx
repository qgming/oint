import { computed, effect, Image, signal, Text, View } from "nsh";
import { Icon as NativeIcon } from "nsh-icon";
import {
  Archive, ArchiveRestore, ArrowDown, ArrowDownToLine, ArrowLeft, ArrowUp, ArrowUpFromLine, ArrowUpRight, Bot, Brain, BriefcaseBusiness, Check, ChevronDown, ChevronLeft, ChevronRight,
  Circle, CircleAlert, CircleCheck, CircleDot, CircleMinus, CirclePause, CircleStop, CircleX, Code, CodeXml, Copy, Download, ExternalLink, Eye, File, FileDiff, FilePlus2, FilePenLine, Files, FileText, Folder, FolderOpen, FolderPlus, FolderTree, GitBranch, Globe, History,
  Image as ImageIcon, ImageOff, Images, Info, Link, LoaderCircle, Maximize2, MessageSquare, Minus, Monitor, Moon, MoreHorizontal, NotebookPen, PanelLeft, PanelLeftClose, PanelLeftOpen, PanelRight, PanelRightClose, PanelRightOpen,
  Pencil, Plug, Plus, RefreshCw, RotateCcw, Search, Send, Settings, Shield, ShieldCheck, ShieldOff, ShieldQuestion, SquareMenu, SquarePen, SquareTerminal, Clock, Clock3,
  ListTodo, Mail, Route, Sparkles, Square, Sun, Tag, Terminal, Trash2, TriangleAlert, UsersRound, Wrench, X, ZoomIn, ZoomOut,
} from "nsh-icon-lucide";
import claude from "../../assets/icons/agent/claude.svg";
import codex from "../../assets/icons/agent/codex.svg";
import pi from "../../assets/icons/agent/pi.svg";
import antigravity from "../../assets/icons/agent/antigravity.svg";
import opencode from "../../assets/icons/agent/opencode.svg";
import oint from "../../assets/branding/oint.png";
import code from "../../assets/icons/code.svg";
import terminal from "../../assets/icons/terminal.svg";
import git from "../../assets/icons/git.svg";
import briefcase from "../../assets/icons/briefcase.svg";
import { projectAvatarColor, projectInitials } from "./project-avatar";
import { projectImage } from "../workbench";

const controls = {
  panelLeft: PanelLeft, panelLeftClose: PanelLeftClose, panelLeftOpen: PanelLeftOpen,
  panelRight: PanelRight, panelRightClose: PanelRightClose, panelRightOpen: PanelRightOpen,
  chevronLeft: ChevronLeft, chevronRight: ChevronRight, chevronDown: ChevronDown,
  plus: Plus, folderPlus: FolderPlus, squarePen: SquarePen, pencil: Pencil, details: Info, search: Search, settings: Settings,
  more: MoreHorizontal, archive: Archive, restore: ArchiveRestore, history: History, folder: Folder, folderOpen: FolderOpen,
  code: Code, terminal: Terminal, git: GitBranch, briefcase: BriefcaseBusiness, refresh: RefreshCw, file: File, fileText: FileText,
  external: ExternalLink, arrowUpRight: ArrowUpRight, globe: Globe, link: Link, plug: Plug,
  shield: Shield, shieldCheck: ShieldCheck, shieldOff: ShieldOff, shieldQuestion: ShieldQuestion, check: Check, close: X,
  send: Send, arrowUp: ArrowUp, stop: Square, loader: LoaderCircle, warning: TriangleAlert, circleAlert: CircleAlert,
  monitor: Monitor, sun: Sun, moon: Moon,
  squareMenu: SquareMenu, gitBranch: GitBranch, fileDiff: FileDiff, usersRound: UsersRound, messageSquare: MessageSquare,
  inspectorFiles: Files, inspectorDiff: FileDiff, inspectorAgents: Bot, inspectorTeam: UsersRound, inspectorTerminal: SquareTerminal,
  brain: Brain, wrench: Wrench, image: ImageIcon, imageOff: ImageOff, images: Images, notebook: NotebookPen, trash: Trash2, arrowDown: ArrowDown, arrowLeft: ArrowLeft, copy: Copy,
  pending: CircleMinus, interrupted: CircleStop, paused: CirclePause, circle: Circle, circleDot: CircleDot, clock: Clock, clock3: Clock3,
  write: FilePlus2, edit: FilePenLine, plan: ListTodo, mail: Mail, sparkles: Sparkles, route: Route,
  completed: CircleCheck, denied: CircleX,
  codeXml: CodeXml, eye: Eye, download: Download, minus: Minus, zoomIn: ZoomIn, zoomOut: ZoomOut, maximize: Maximize2, rotateCcw: RotateCcw,
  tag: Tag, pull: ArrowDownToLine, push: ArrowUpFromLine, folderTree: FolderTree,
};
const brands = { claude, codex, pi, antigravity, opencode };
export type IconName = keyof typeof controls;

export function Icon(props: { name: IconName; size?: number; class?: string }) {
  return <NativeIcon icon={controls[props.name]} size={props.size ?? 16} class={`shrink-0 ${props.class ?? ""}`} />;
}

export function AgentIcon(props: { backend: string; size?: number }) {
  const isBrand = () => props.backend in brands;
  return isBrand() ? <Image src={brands[props.backend as keyof typeof brands]} class={`shrink-0 ${props.backend === "claude" || props.backend === "antigravity" ? "" : "tint-current"}`} style={{ width: props.size ?? 16, height: props.size ?? 16 }} />
    : <Icon name="terminal" size={props.size} />;
}

export const PROJECT_ICONS = [
  { id: "folder", label: "文字头像", name: "code" },
  { id: "oint", label: "Oint", name: "sparkles" },
  { id: "claude", label: "Claude", name: "sparkles" },
  { id: "codex", label: "Codex", name: "code" },
  { id: "pi", label: "Pi", name: "terminal" },
  { id: "antigravity", label: "Antigravity", name: "sparkles" },
  { id: "opencode", label: "OpenCode", name: "code" },
  { id: "code", label: "代码", name: "code" },
  { id: "terminal", label: "终端", name: "terminal" },
  { id: "git", label: "Git 仓库", name: "git" },
  { id: "briefcase", label: "工作项目", name: "briefcase" },
] as const;

const projectArtwork = { oint, ...brands, code, terminal, git, briefcase };

export function ProjectIcon(props: { icon: string; name?: string; projectId?: string; size?: number }) {
  const loaded = signal<{ icon: string; source: string } | null>(null);
  const failed = signal("");
  effect(() => {
    const icon = props.icon;
    let active = true;
    failed.set("");
    if (icon.startsWith("image:")) {
      void projectImage(icon).then((source) => { if (active) loaded.set({ icon, source }); }).catch(() => {});
    }
    return () => { active = false; };
  });
  const source = computed(() => Object.hasOwn(projectArtwork, props.icon) ? projectArtwork[props.icon as keyof typeof projectArtwork]
    : props.icon.startsWith("data:image/") ? props.icon
    : loaded()?.icon === props.icon ? loaded()!.source : undefined);
  const hasImage = () => !!source() && failed() !== props.icon;
  const size = () => props.size ?? 20;
  const initials = computed(() => projectInitials(props.name ?? "Oint"));
  const color = computed(() => projectAvatarColor(props.projectId || props.name || "Oint"));
  return <View accessibilityElementsHidden class={`shrink-0 items-center justify-center overflow-hidden ${hasImage() ? "" : color()}`}
    style={{ width: size(), height: size(), borderRadius: Math.max(4, Math.round(size() * 0.22)) }}>
    <If when={hasImage()} else={<Text class="font-semibold" style={{ fontSize: Math.max(9, Math.round(size() * 0.38)) }}>{initials()}</Text>}>
      <Image src={source()} fadeDuration={0} class="h-full w-full object-cover" onError={() => failed.set(props.icon)} />
    </If>
  </View>;
}
