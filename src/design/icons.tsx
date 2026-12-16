import { Image } from "nsh";
import { Icon as NativeIcon } from "nsh-icon";
import {
  Archive, ArchiveRestore, ArrowDown, Bot, Brain, BriefcaseBusiness, Check, ChevronDown, ChevronLeft, ChevronRight,
  CircleCheck, CircleMinus, CircleStop, CircleX, Code, Copy, ExternalLink, File, FileDiff, FilePlus2, FilePenLine, Folder, FolderOpen, FolderPlus, FolderTree, GitBranch, History,
  Image as ImageIcon, Info, LoaderCircle, Monitor, Moon, MoreHorizontal, PanelLeft, PanelRight,
  Plus, RefreshCw, Search, Send, Settings, Shield, ShieldCheck, ShieldOff, SquareMenu, SquarePen, Clock,
  ListTodo, Mail, Route, Sparkles, Square, Sun, Terminal, Trash2, TriangleAlert, UsersRound, Wrench, X,
} from "nsh-icon-lucide";
import claude from "../../assets/icons/agent/claude.svg";
import codex from "../../assets/icons/agent/codex.svg";
import pi from "../../assets/icons/agent/pi.svg";
import antigravity from "../../assets/icons/agent/antigravity.svg";
import opencode from "../../assets/icons/agent/opencode.svg";

const controls = {
  panelLeft: PanelLeft, panelRight: PanelRight, chevronLeft: ChevronLeft, chevronRight: ChevronRight, chevronDown: ChevronDown,
  plus: Plus, folderPlus: FolderPlus, squarePen: SquarePen, details: Info, search: Search, settings: Settings,
  more: MoreHorizontal, archive: Archive, restore: ArchiveRestore, history: History, folder: Folder, folderOpen: FolderOpen,
  code: Code, terminal: Terminal, git: GitBranch, briefcase: BriefcaseBusiness, refresh: RefreshCw, file: File,
  external: ExternalLink, shield: Shield, shieldCheck: ShieldCheck, shieldOff: ShieldOff, check: Check, close: X,
  send: Send, stop: Square, loader: LoaderCircle, warning: TriangleAlert, monitor: Monitor, sun: Sun, moon: Moon,
  squareMenu: SquareMenu, gitBranch: GitBranch, fileDiff: FileDiff, usersRound: UsersRound,
  inspectorFiles: FolderTree, inspectorDiff: FileDiff, inspectorAgents: Bot, inspectorTeam: UsersRound,
  brain: Brain, wrench: Wrench, image: ImageIcon, trash: Trash2, arrowDown: ArrowDown, copy: Copy,
  pending: CircleMinus, interrupted: CircleStop, clock: Clock,
  write: FilePlus2, edit: FilePenLine, plan: ListTodo, mail: Mail, sparkles: Sparkles, route: Route,
  completed: CircleCheck, denied: CircleX,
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
