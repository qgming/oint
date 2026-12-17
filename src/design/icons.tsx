import { Image } from "nsh";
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
  { id: "folder", label: "文件夹", name: "folder" },
  { id: "code", label: "代码", name: "code" },
  { id: "terminal", label: "终端", name: "terminal" },
  { id: "git", label: "Git 仓库", name: "git" },
  { id: "briefcase", label: "工作项目", name: "briefcase" },
] as const;

export function ProjectIcon(props: { icon: string; expanded?: boolean; size?: number }) {
  const name = (): IconName => props.icon === "folder" && props.expanded
    ? "folderOpen"
    : PROJECT_ICONS.find((item) => item.id === props.icon)?.name ?? "folder";
  return <Icon name={name()} size={props.size} />;
}
