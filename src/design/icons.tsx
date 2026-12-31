import { computed, effect, Image, signal, Text, View } from "nsh";
import { Icon as NativeIcon } from "nsh-icon";
import {
  Activity, Archive, ArchiveRestore, ArrowDown, ArrowDownToLine, ArrowLeft, ArrowUp, ArrowUpFromLine, ArrowUpRight, Bell, BookOpen, Bot, Brain, BriefcaseBusiness, Check, ChevronDown, ChevronLeft, ChevronRight,
  Circle, CircleAlert, CircleCheck, CircleDot, CircleMinus, CirclePause, CircleStop, CircleX, Code, CodeXml, Columns3, Copy, Cpu, Database, Download, ExternalLink, Eye, File, FileDiff, FilePlus2, FilePenLine, Files, FileText, Folder, FolderKanban, FolderOpen, FolderPlus, FolderSearch, FolderTree, GitBranch, GitMerge, Glasses, Globe, History,
  Image as ImageIcon, ImageOff, Images, Inbox, Info, Layers, Link, ListChecks, LoaderCircle, Maximize2, Megaphone, MessageSquare, Minus, Monitor, Moon, MoreHorizontal, NotebookPen, PanelLeft, PanelLeftClose, PanelLeftOpen, PanelRight, PanelRightClose, PanelRightOpen, PanelsTopLeft,
  Pause, Pencil, Play, Plug, Plus, Power, Radar, RefreshCw, RotateCcw, ScrollText, Search, SearchCode, Send, Settings, Shield, ShieldCheck, ShieldOff, ShieldQuestion, SquareKanban, SquareMenu, SquarePen, SquareTerminal, Clock, Clock3, Brush, Highlighter, Eraser,
  ListTodo, Mail, Route, Sparkles, Square, Sun, Tag, Terminal, Trash2, TriangleAlert, UserMinus, UserPlus, UsersRound, Wrench, X, ZoomIn, ZoomOut, Filter,
} from "nsh-icon-lucide";
import claude from "../../assets/icons/agent/claude.svg";
import codex from "../../assets/icons/agent/codex.svg";
import pi from "../../assets/icons/agent/pi.svg";
import antigravity from "../../assets/icons/agent/antigravity.svg";
import opencode from "../../assets/icons/agent/opencode.svg";
import omp from "../../assets/icons/agent/omp.svg";
import oint from "../../assets/branding/oint.png";
import code from "../../assets/icons/code.svg";
import terminal from "../../assets/icons/terminal.svg";
import git from "../../assets/icons/git.svg";
import briefcase from "../../assets/icons/briefcase.svg";
import { projectAvatarColor, projectInitials } from "./project-avatar";
import { projectImage } from "../workbench";
import type { TranslationKey } from "../i18n";

const controls = {
  panelLeft: PanelLeft, panelLeftClose: PanelLeftClose, panelLeftOpen: PanelLeftOpen,
  panelRight: PanelRight, panelRightClose: PanelRightClose, panelRightOpen: PanelRightOpen,
  chevronLeft: ChevronLeft, chevronRight: ChevronRight, chevronDown: ChevronDown,
  plus: Plus, folderPlus: FolderPlus, squarePen: SquarePen, pencil: Pencil, details: Info, search: Search, settings: Settings,
  more: MoreHorizontal, archive: Archive, restore: ArchiveRestore, history: History, folder: Folder, folderOpen: FolderOpen,
  code: Code, terminal: Terminal, git: GitBranch, briefcase: BriefcaseBusiness, refresh: RefreshCw, file: File, fileText: FileText,
  external: ExternalLink, arrowUpRight: ArrowUpRight, globe: Globe, link: Link, plug: Plug,
  webSearch: Search, webFetch: Glasses,
  shield: Shield, shieldCheck: ShieldCheck, shieldOff: ShieldOff, shieldQuestion: ShieldQuestion, check: Check, close: X,
  send: Send, arrowUp: ArrowUp, stop: Square, loader: LoaderCircle, warning: TriangleAlert, circleAlert: CircleAlert,
  monitor: Monitor, sun: Sun, moon: Moon,
  squareMenu: SquareMenu, gitBranch: GitBranch, fileDiff: FileDiff, usersRound: UsersRound, messageSquare: MessageSquare,
  inspectorFiles: Files, inspectorDiff: FileDiff, inspectorAgents: Bot, inspectorTeam: UsersRound, inspectorTerminal: SquareTerminal, inspectorIndex: SearchCode, database: Database,
  brain: Brain, wrench: Wrench, image: ImageIcon, imageOff: ImageOff, images: Images, notebook: NotebookPen, trash: Trash2, arrowDown: ArrowDown, arrowLeft: ArrowLeft, copy: Copy,
  pending: CircleMinus, interrupted: CircleStop, paused: CirclePause, circle: Circle, circleDot: CircleDot, clock: Clock, clock3: Clock3,
  write: FilePlus2, edit: FilePenLine, plan: ListTodo, mail: Mail, sparkles: Sparkles, route: Route,
  completed: CircleCheck, denied: CircleX,
  codeXml: CodeXml, eye: Eye, download: Download, minus: Minus, zoomIn: ZoomIn, zoomOut: ZoomOut, maximize: Maximize2, restoreWindow: PanelsTopLeft, rotateCcw: RotateCcw,
  tag: Tag, pull: ArrowDownToLine, push: ArrowUpFromLine, folderTree: FolderTree,
  kanban: SquareKanban, columns3: Columns3, folderKanban: FolderKanban, play: Play, pause: Pause, gitMerge: GitMerge, layers: Layers, activity: Activity, filter: Filter,
  brush: Brush, highlighter: Highlighter, eraser: Eraser,
  megaphone: Megaphone, inbox: Inbox, scrollText: ScrollText, userPlus: UserPlus, userMinus: UserMinus, cpu: Cpu, listChecks: ListChecks, folderSearch: FolderSearch, power: Power, radar: Radar, bell: Bell, bookOpen: BookOpen,
};
const brands = { claude, codex, pi, antigravity, opencode, omp };
const fullColorBrands = new Set(["claude", "antigravity", "omp"]);
export type IconName = keyof typeof controls;

export function Icon(props: { name: IconName; size?: number; class?: string }) {
  return <NativeIcon icon={controls[props.name]} size={props.size ?? 16} class={`shrink-0 ${props.class ?? ""}`} />;
}

export function AgentIcon(props: { backend: string; size?: number }) {
  const isBrand = () => Object.hasOwn(brands, props.backend);
  return isBrand() ? <Image src={brands[props.backend as keyof typeof brands]} class={fullColorBrands.has(props.backend) ? "shrink-0" : "shrink-0 tint-current"} style={{ width: props.size ?? 16, height: props.size ?? 16 }} />
    : <Icon name="terminal" size={props.size} />;
}

export const PROJECT_ICON_CATEGORIES = ["常用", "表情", "人物", "动物自然", "食物", "活动", "旅行", "物品", "符号"] as const;
export type ProjectIconCategory = typeof PROJECT_ICON_CATEGORIES[number];

export const PROJECT_ICONS = [
  { id: "emoji-rocket", label: "design.emoji.rocket", emoji: "🚀", category: "常用", color: "bg-[#fff0e1] dark:bg-[#503326]" },
  { id: "emoji-sparkles", label: "design.emoji.sparkles", emoji: "✨", category: "常用", color: "bg-[#fff6d6] dark:bg-[#484025]" },
  { id: "emoji-laptop", label: "design.emoji.laptop", emoji: "💻", category: "常用", color: "bg-[#e5eefc] dark:bg-[#293c57]" },
  { id: "emoji-art", label: "design.emoji.art", emoji: "🎨", category: "常用", color: "bg-[#fce7ee] dark:bg-[#50303f]" },
  { id: "emoji-plant", label: "design.emoji.plant", emoji: "🌱", category: "常用", color: "bg-[#e7f4df] dark:bg-[#30442b]" },
  { id: "emoji-globe", label: "design.emoji.globe", emoji: "🌍", category: "常用", color: "bg-[#def2ee] dark:bg-[#254641]" },
  { id: "emoji-book", label: "design.emoji.book", emoji: "📚", category: "常用", color: "bg-[#e7ebfc] dark:bg-[#313a57]" },
  { id: "emoji-coffee", label: "design.emoji.coffee", emoji: "☕", category: "常用", color: "bg-[#f3e9df] dark:bg-[#46392e]" },
  { id: "emoji-robot", label: "design.emoji.robot", emoji: "🤖", category: "常用", color: "bg-[#e8eafb] dark:bg-[#373653]" },
  { id: "emoji-lightbulb", label: "design.emoji.lightbulb", emoji: "💡", category: "常用", color: "bg-[#fff4cf] dark:bg-[#4b4024]" },
  { id: "emoji-target", label: "design.emoji.target", emoji: "🎯", category: "常用", color: "bg-[#fbe4e4] dark:bg-[#512f32]" },
  { id: "emoji-puzzle", label: "design.emoji.puzzle", emoji: "🧩", category: "常用", color: "bg-[#e2f1e7] dark:bg-[#2b4437]" },
  { id: "emoji-cube", label: "design.emoji.cube", emoji: "🧱", category: "常用", color: "bg-[#fce8df] dark:bg-[#51362c]" },
  { id: "emoji-music", label: "design.emoji.music", emoji: "🎵", category: "常用", color: "bg-[#f0e5fc] dark:bg-[#433353]" },
  { id: "emoji-star", label: "design.emoji.star", emoji: "⭐", category: "常用", color: "bg-[#fff0da] dark:bg-[#493b28]" },
  { id: "emoji-mountain", label: "design.emoji.mountain", emoji: "🏔️", category: "常用", color: "bg-[#e4eff2] dark:bg-[#2d4149]" },
  { id: "emoji-smile", label: "design.emoji.smile", emoji: "😀", category: "表情", color: "bg-[#fff4d1] dark:bg-[#4c4024]" },
  { id: "emoji-grin", label: "design.emoji.grin", emoji: "😁", category: "表情", color: "bg-[#fff1cf] dark:bg-[#4c3d23]" },
  { id: "emoji-joy", label: "design.emoji.joy", emoji: "😂", category: "表情", color: "bg-[#ffefd6] dark:bg-[#4b3b29]" },
  { id: "emoji-rolling-laugh", label: "design.emoji.rolling-laugh", emoji: "🤣", category: "表情", color: "bg-[#ffefd6] dark:bg-[#4b3b29]" },
  { id: "emoji-blush", label: "design.emoji.blush", emoji: "😊", category: "表情", color: "bg-[#fff0dc] dark:bg-[#4c382b]" },
  { id: "emoji-heart-eyes", label: "design.emoji.heart-eyes", emoji: "😍", category: "表情", color: "bg-[#ffe9e9] dark:bg-[#512e35]" },
  { id: "emoji-kiss", label: "design.emoji.kiss", emoji: "😘", category: "表情", color: "bg-[#ffe9ec] dark:bg-[#512e38]" },
  { id: "emoji-thinking", label: "design.emoji.thinking", emoji: "🤔", category: "表情", color: "bg-[#f1eddf] dark:bg-[#413c2d]" },
  { id: "emoji-sunglasses", label: "design.emoji.sunglasses", emoji: "😎", category: "表情", color: "bg-[#e8f3e8] dark:bg-[#2e4635]" },
  { id: "emoji-party", label: "design.emoji.party", emoji: "🥳", category: "表情", color: "bg-[#f8e8fa] dark:bg-[#49334c]" },
  { id: "emoji-cry", label: "design.emoji.cry", emoji: "😢", category: "表情", color: "bg-[#e6f1ff] dark:bg-[#2d4059]" },
  { id: "emoji-sob", label: "design.emoji.sob", emoji: "😭", category: "表情", color: "bg-[#e2efff] dark:bg-[#2c3d5b]" },
  { id: "emoji-angry", label: "design.emoji.angry", emoji: "😡", category: "表情", color: "bg-[#fbe5e3] dark:bg-[#512f31]" },
  { id: "emoji-sleep", label: "design.emoji.sleep", emoji: "😴", category: "表情", color: "bg-[#e9e9fb] dark:bg-[#373754]" },
  { id: "emoji-mind-blown", label: "design.emoji.mind-blown", emoji: "🤯", category: "表情", color: "bg-[#f8e6e7] dark:bg-[#4c303b]" },
  { id: "emoji-hug", label: "design.emoji.hug", emoji: "🫂", category: "表情", color: "bg-[#fbe9df] dark:bg-[#4c362d]" },
  { id: "emoji-wave", label: "design.emoji.wave", emoji: "👋", category: "人物", color: "bg-[#fff0dc] dark:bg-[#4a3828]" },
  { id: "emoji-thumbs-up", label: "design.emoji.thumbs-up", emoji: "👍", category: "人物", color: "bg-[#e8f2df] dark:bg-[#35452c]" },
  { id: "emoji-clap", label: "design.emoji.clap", emoji: "👏", category: "人物", color: "bg-[#fff1df] dark:bg-[#4a382a]" },
  { id: "emoji-pray", label: "design.emoji.pray", emoji: "🙏", category: "人物", color: "bg-[#e8eafa] dark:bg-[#363751]" },
  { id: "emoji-muscle", label: "design.emoji.muscle", emoji: "💪", category: "人物", color: "bg-[#f9e9dd] dark:bg-[#4b352c]" },
  { id: "emoji-eyes", label: "design.emoji.eyes", emoji: "👀", category: "人物", color: "bg-[#e8f0fa] dark:bg-[#303d50]" },
  { id: "emoji-technologist", label: "design.emoji.technologist", emoji: "🧑‍💻", category: "人物", color: "bg-[#e4eefb] dark:bg-[#2d3f56]" },
  { id: "emoji-astronaut", label: "design.emoji.astronaut", emoji: "🧑‍🚀", category: "人物", color: "bg-[#e8eafa] dark:bg-[#333753]" },
  { id: "emoji-artist", label: "design.emoji.artist", emoji: "🧑‍🎨", category: "人物", color: "bg-[#fae8f0] dark:bg-[#4e3041]" },
  { id: "emoji-scientist", label: "design.emoji.scientist", emoji: "🧑‍🔬", category: "人物", color: "bg-[#e3f2ec] dark:bg-[#2b453b]" },
  { id: "emoji-teacher", label: "design.emoji.teacher", emoji: "🧑‍🏫", category: "人物", color: "bg-[#f5eadb] dark:bg-[#48382c]" },
  { id: "emoji-dog", label: "design.emoji.dog", emoji: "🐶", category: "动物自然", color: "bg-[#f7eadc] dark:bg-[#49392e]" },
  { id: "emoji-cat", label: "design.emoji.cat", emoji: "🐱", category: "动物自然", color: "bg-[#f9e7eb] dark:bg-[#4d303c]" },
  { id: "emoji-fox", label: "design.emoji.fox", emoji: "🦊", category: "动物自然", color: "bg-[#fae9de] dark:bg-[#4e342a]" },
  { id: "emoji-panda", label: "design.emoji.panda", emoji: "🐼", category: "动物自然", color: "bg-[#e7ebed] dark:bg-[#333a40]" },
  { id: "emoji-bear", label: "design.emoji.bear", emoji: "🐻", category: "动物自然", color: "bg-[#f0e7df] dark:bg-[#45372e]" },
  { id: "emoji-unicorn", label: "design.emoji.unicorn", emoji: "🦄", category: "动物自然", color: "bg-[#f5e8fa] dark:bg-[#46334e]" },
  { id: "emoji-butterfly", label: "design.emoji.butterfly", emoji: "🦋", category: "动物自然", color: "bg-[#e4eafd] dark:bg-[#303958]" },
  { id: "emoji-bee", label: "design.emoji.bee", emoji: "🐝", category: "动物自然", color: "bg-[#fff2d3] dark:bg-[#4b4028]" },
  { id: "emoji-fish", label: "design.emoji.fish", emoji: "🐠", category: "动物自然", color: "bg-[#e1f0f5] dark:bg-[#29414a]" },
  { id: "emoji-flower", label: "design.emoji.flower", emoji: "🌸", category: "动物自然", color: "bg-[#fde8ef] dark:bg-[#4d303e]" },
  { id: "emoji-cherry-blossom", label: "design.emoji.cherry-blossom", emoji: "🌺", category: "动物自然", color: "bg-[#fce7eb] dark:bg-[#512f3a]" },
  { id: "emoji-sunflower", label: "design.emoji.sunflower", emoji: "🌻", category: "动物自然", color: "bg-[#fff1d4] dark:bg-[#4d4028]" },
  { id: "emoji-leaf", label: "design.emoji.leaf", emoji: "🍃", category: "动物自然", color: "bg-[#e5f2e2] dark:bg-[#30452f]" },
  { id: "emoji-cactus", label: "design.emoji.cactus", emoji: "🌵", category: "动物自然", color: "bg-[#e4f0e0] dark:bg-[#31452f]" },
  { id: "emoji-rainbow", label: "design.emoji.rainbow", emoji: "🌈", category: "动物自然", color: "bg-[#f6e8f1] dark:bg-[#483347]" },
  { id: "emoji-sun", label: "design.emoji.sun", emoji: "☀️", category: "动物自然", color: "bg-[#fff3d1] dark:bg-[#4c4025]" },
  { id: "emoji-moon", label: "design.emoji.moon", emoji: "🌙", category: "动物自然", color: "bg-[#e8eafa] dark:bg-[#353753]" },
  { id: "emoji-cloud", label: "design.emoji.cloud", emoji: "☁️", category: "动物自然", color: "bg-[#e9eef4] dark:bg-[#343e4b]" },
  { id: "emoji-fire", label: "design.emoji.fire", emoji: "🔥", category: "动物自然", color: "bg-[#fce7dd] dark:bg-[#4c322a]" },
  { id: "emoji-water", label: "design.emoji.water", emoji: "💧", category: "动物自然", color: "bg-[#e2f0fd] dark:bg-[#2c4059]" },
  { id: "emoji-apple", label: "design.emoji.apple", emoji: "🍎", category: "食物", color: "bg-[#fbe5e5] dark:bg-[#502f33]" },
  { id: "emoji-avocado", label: "design.emoji.avocado", emoji: "🥑", category: "食物", color: "bg-[#e8f1dc] dark:bg-[#36442b]" },
  { id: "emoji-pizza", label: "design.emoji.pizza", emoji: "🍕", category: "食物", color: "bg-[#f8e9dc] dark:bg-[#49372b]" },
  { id: "emoji-burger", label: "design.emoji.burger", emoji: "🍔", category: "食物", color: "bg-[#f4e8d9] dark:bg-[#46372a]" },
  { id: "emoji-sushi", label: "design.emoji.sushi", emoji: "🍣", category: "食物", color: "bg-[#f8e7e5] dark:bg-[#4b3034]" },
  { id: "emoji-cake", label: "design.emoji.cake", emoji: "🎂", category: "食物", color: "bg-[#fbe8ef] dark:bg-[#4d3041]" },
  { id: "emoji-donut", label: "design.emoji.donut", emoji: "🍩", category: "食物", color: "bg-[#f8e5e8] dark:bg-[#49303a]" },
  { id: "emoji-boba", label: "design.emoji.boba", emoji: "🧋", category: "食物", color: "bg-[#efe8e0] dark:bg-[#40372e]" },
  { id: "emoji-wine", label: "design.emoji.wine", emoji: "🍷", category: "食物", color: "bg-[#f4e4e7] dark:bg-[#462d39]" },
  { id: "emoji-soccer", label: "design.emoji.soccer", emoji: "⚽", category: "活动", color: "bg-[#e8ecec] dark:bg-[#343c3c]" },
  { id: "emoji-basketball", label: "design.emoji.basketball", emoji: "🏀", category: "活动", color: "bg-[#f8e8db] dark:bg-[#4c352b]" },
  { id: "emoji-game", label: "design.emoji.game", emoji: "🎮", category: "活动", color: "bg-[#eae8fa] dark:bg-[#39344f]" },
  { id: "emoji-dice", label: "design.emoji.dice", emoji: "🎲", category: "活动", color: "bg-[#e4eee2] dark:bg-[#304333]" },
  { id: "emoji-trophy", label: "design.emoji.trophy", emoji: "🏆", category: "活动", color: "bg-[#fff0d0] dark:bg-[#4a3c24]" },
  { id: "emoji-medal", label: "design.emoji.medal", emoji: "🏅", category: "活动", color: "bg-[#f5ead5] dark:bg-[#483d29]" },
  { id: "emoji-camera", label: "design.emoji.camera", emoji: "📷", category: "活动", color: "bg-[#e8e9ef] dark:bg-[#363840]" },
  { id: "emoji-microphone", label: "design.emoji.microphone", emoji: "🎤", category: "活动", color: "bg-[#f1e7f4] dark:bg-[#423248]" },
  { id: "emoji-plane", label: "design.emoji.plane", emoji: "✈️", category: "旅行", color: "bg-[#e4eef8] dark:bg-[#2d3f50]" },
  { id: "emoji-car", label: "design.emoji.car", emoji: "🚗", category: "旅行", color: "bg-[#f8e3e3] dark:bg-[#4c2e34]" },
  { id: "emoji-train", label: "design.emoji.train", emoji: "🚄", category: "旅行", color: "bg-[#e4eef5] dark:bg-[#2d4049]" },
  { id: "emoji-bicycle", label: "design.emoji.bicycle", emoji: "🚲", category: "旅行", color: "bg-[#e7f0e4] dark:bg-[#314331]" },
  { id: "emoji-compass", label: "design.emoji.compass", emoji: "🧭", category: "旅行", color: "bg-[#e7ebf5] dark:bg-[#343c50]" },
  { id: "emoji-camping", label: "design.emoji.camping", emoji: "🏕️", category: "旅行", color: "bg-[#e8f0e3] dark:bg-[#32432f]" },
  { id: "emoji-beach", label: "design.emoji.beach", emoji: "🏖️", category: "旅行", color: "bg-[#e2f2f2] dark:bg-[#294444]" },
  { id: "emoji-city", label: "design.emoji.city", emoji: "🏙️", category: "旅行", color: "bg-[#e8e9f3] dark:bg-[#34394d]" },
  { id: "emoji-house", label: "design.emoji.house", emoji: "🏠", category: "旅行", color: "bg-[#f3e9df] dark:bg-[#44392e]" },
  { id: "emoji-phone", label: "design.emoji.phone", emoji: "📱", category: "物品", color: "bg-[#e7eaf5] dark:bg-[#34394e]" },
  { id: "emoji-keyboard", label: "design.emoji.keyboard", emoji: "⌨️", category: "物品", color: "bg-[#e7edf4] dark:bg-[#343d48]" },
  { id: "emoji-mouse", label: "design.emoji.mouse", emoji: "🖱️", category: "物品", color: "bg-[#e8edf3] dark:bg-[#343c46]" },
  { id: "emoji-floppy", label: "design.emoji.floppy", emoji: "💾", category: "物品", color: "bg-[#e3ebfa] dark:bg-[#2f3c58]" },
  { id: "emoji-folder", label: "design.emoji.folder", emoji: "📁", category: "物品", color: "bg-[#fff0cf] dark:bg-[#4b4025]" },
  { id: "emoji-clipboard", label: "design.emoji.clipboard", emoji: "📋", category: "物品", color: "bg-[#e8edf1] dark:bg-[#353d44]" },
  { id: "emoji-pencil", label: "design.emoji.pencil", emoji: "✏️", category: "物品", color: "bg-[#f8e8dc] dark:bg-[#4a362d]" },
  { id: "emoji-wrench", label: "design.emoji.wrench", emoji: "🔧", category: "物品", color: "bg-[#e8e9ed] dark:bg-[#383b43]" },
  { id: "emoji-lock", label: "design.emoji.lock", emoji: "🔒", category: "物品", color: "bg-[#e5eaf4] dark:bg-[#323b50]" },
  { id: "emoji-gift", label: "design.emoji.gift", emoji: "🎁", category: "物品", color: "bg-[#f9e5e8] dark:bg-[#4d3039]" },
  { id: "emoji-heart", label: "design.emoji.heart", emoji: "❤️", category: "符号", color: "bg-[#fbe5e6] dark:bg-[#512e38]" },
  { id: "emoji-orange-heart", label: "design.emoji.orange-heart", emoji: "🧡", category: "符号", color: "bg-[#fbe9dd] dark:bg-[#4b362a]" },
  { id: "emoji-green-heart", label: "design.emoji.green-heart", emoji: "💚", category: "符号", color: "bg-[#e5f0e2] dark:bg-[#304333]" },
  { id: "emoji-blue-heart", label: "design.emoji.blue-heart", emoji: "💙", category: "符号", color: "bg-[#e4ecfb] dark:bg-[#2e3d58]" },
  { id: "emoji-purple-heart", label: "design.emoji.purple-heart", emoji: "💜", category: "符号", color: "bg-[#efe7fa] dark:bg-[#40334d]" },
  { id: "emoji-check", label: "design.emoji.check", emoji: "✅", category: "符号", color: "bg-[#e5f1e5] dark:bg-[#304333]" },
  { id: "emoji-warning", label: "design.emoji.warning", emoji: "⚠️", category: "符号", color: "bg-[#fff2d2] dark:bg-[#4c4027]" },
  { id: "emoji-question", label: "design.emoji.question", emoji: "❓", category: "符号", color: "bg-[#e8eafa] dark:bg-[#353752]" },
  { id: "emoji-infinity", label: "design.emoji.infinity", emoji: "♾️", category: "符号", color: "bg-[#e5eafa] dark:bg-[#333a52]" },
  { id: "emoji-peace", label: "design.emoji.peace", emoji: "☮️", category: "符号", color: "bg-[#e7f1e6] dark:bg-[#304335]" },
] as const satisfies readonly { id: string; label: TranslationKey; emoji: string; category: ProjectIconCategory; color: string }[];
const PROJECT_ICON_BY_ID = new Map<string, (typeof PROJECT_ICONS)[number]>(PROJECT_ICONS.map((item) => [item.id, item]));

const projectArtwork = { oint, ...brands, code, terminal, git, briefcase };

export function ProjectIcon(props: { icon: string; name?: string; projectId?: string; size?: number }) {
  const loaded = signal<{ icon: string; source: string } | null>(null);
  const failed = signal("");
  effect(() => {
    const icon = props.icon;
    if (!icon.startsWith("image:")) return;
    let active = true;
    let imageLease: { source: string; release(): void } | undefined;
    void projectImage(icon).then((lease) => {
      if (active) {
        imageLease = lease;
        loaded.set({ icon, source: lease.source });
      } else lease.release();
    }).catch(() => {});
    return () => { active = false; imageLease?.release(); };
  });
  const source = computed(() => Object.hasOwn(projectArtwork, props.icon) ? projectArtwork[props.icon as keyof typeof projectArtwork]
    : props.icon.startsWith("data:image/") ? props.icon
    : loaded()?.icon === props.icon ? loaded()!.source : undefined);
  const hasImage = () => !!source() && failed() !== props.icon;
  const emoji = computed(() => PROJECT_ICON_BY_ID.get(props.icon));
  const size = () => props.size ?? 20;
  const initials = computed(() => projectInitials(props.name ?? "Oint"));
  const color = computed(() => projectAvatarColor(props.projectId || props.name || "Oint"));
  const externalImage = () => props.icon.startsWith("image:") || props.icon.startsWith("data:image/");
  return <View accessibilityElementsHidden class={`shrink-0 items-center justify-center overflow-hidden ${hasImage() ? externalImage() ? "bg-muted" : "" : emoji()?.color ?? color()}`}
    style={{ width: size(), height: size(), borderRadius: Math.max(4, Math.round(size() * 0.22)) }}>
    <If when={hasImage()} else={<Text class="font-semibold" style={{ fontSize: Math.max(9, Math.round(size() * (emoji() ? 0.58 : 0.38))) }}>{emoji()?.emoji ?? initials()}</Text>}>
      <Image src={source()} fadeDuration={0} class={`h-full w-full ${externalImage() ? "object-contain" : "object-cover"}`} onError={() => failed.set(props.icon)} />
    </If>
  </View>;
}
