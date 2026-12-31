import { Storage } from "nsh";
import {
  Workbench, type AttachmentView as Attachment, type BoardNoticeView, type BoardTaskView as BoardTask,
  type DirtySequenceView, type MessageView, type OverviewView, type PreferenceView,
  type ProjectBoardView as ProjectBoard, type SessionPage as NativeSessionPage, type SessionView,
} from "oint-workbench";
import { createImageUrlCache, type ImageUrlLease } from "./design/image-urls";
import { parseCollaborationResult, type CollaborationInput, type CollaborationTool } from "./collaboration/types";
import { t } from "./i18n";
import { createPreferenceStore } from "./preferences";
export { hasWorkbenchChange, watchWorkbench as watch } from "./workbench-changes";

// Use NSH's generated contract directly unless the UI needs a different shape.
export type { Attachment, BoardTask, ProjectBoard };
export type {
  AgentCatalog, ApprovalAnswer, ApprovalView as Approval, BackendView as Backend,
  BoardActivityView as BoardActivity, BoardLaneView as BoardLane, ChangeFile, ChangeStamp, ChangeStats,
  CollaborationMembershipView, CommandCatalogView as CommandCatalog, CommandView as CliCommand,
  DirectoryPage, DirtySequenceView as DirtySequence, FileEntryView, FilePreview,
  GitBranchItem, GitBranchesView, GitOverview, GitRepoProbe, IndexLanguageStatView, IndexProgressView,
  ModelCatalogView as ModelCatalog, PersistentCheckpointView as PersistentCheckpoint,
  PersistentStatusView as PersistentStatus, ProjectIndexStatusView, ProjectView as Project,
  SessionTodoItemView as SessionTodoItem, SkillFileView, SkillView, TerminalChunk, TurnView as Turn,
} from "oint-workbench";
export type Preferences = PreferenceView[];
export type Session = SessionView & {
  ownerKind?: string | null;
  ownerId?: string | null;
  notice?: string | null;
};
export type Message = Omit<MessageView, "attachments" | "toolCallId" | "toolCompletedAt" | "toolMeta"> & {
  attachments?: MessageView["attachments"];
  toolCallId?: string;
  toolCompletedAt?: number | null;
  toolMeta?: string;
};
export type Overview = Omit<OverviewView, "sessions" | "ownedSessions" | "boardNotices"> & {
  sessions: Session[];
  boardNotices?: BoardNoticeView[];
};
export type SessionPage = Omit<NativeSessionPage, "items" | "dirtySequences"> & {
  items: Message[];
  dirtySequences?: DirtySequenceView[];
};

type BoardTaskFields = Partial<Pick<BoardTask, "title" | "description" | "statusId" | "priority" | "agent" | "deadline" | "tags">>;
export type BoardAction =
  | ({ action: "create_task"; title: string; verification?: string } & BoardTaskFields)
  | { action: "run_verified"; taskId: string; verification: string }
  | ({ action: "update_task"; taskId: string } & BoardTaskFields)
  | { action: "move_task"; taskId: string; statusId: string; beforeTaskId?: string }
  | { action: "delete_task"; taskId: string; confirmed?: boolean }
  | { action: "add_status"; title: string; color?: string; autoStart?: boolean }
  | { action: "update_status"; statusId: string; title?: string; color?: string; hidden?: boolean; autoStart?: boolean; position?: number }
  | { action: "delete_status"; statusId: string; moveToStatusId?: string; confirmed?: boolean }
  | { action: "run_task" | "stop_task" | "complete_task"; taskId: string };

export const {
  changeStamp, agentCatalog, backendVersion, refreshAgents, configureBackend, setDefaults,
  skills, importSkill, createSkill, copySkill, updateSkill, deleteSkill, setSkillEnabled,
  addProject, removeProject, updateProject, openProjectFolder, readFile, openLocalImage,
  gitOverview, gitStage, gitStageAll, gitBranches, gitCheckout, gitCreateBranch, gitProbe,
  projectBoard, openSideConversation, terminalOpen, terminalWrite, terminalResize, terminalClose,
  searchCredentialConfigured, setSearchCredential, removeSearchCredential,
  createSession, deleteSession, renameSession, archiveSession, nativeTranscriptPage, persistentStatus,
  importAttachment, readAttachment, cancelTurn, answerApproval, shutdown, cancelProjectIndex, clearProjectIndex,
} = Workbench;

export const { read: preferences, readUi: uiPreference, write: setPreference } = createPreferenceStore(Storage, {
  read: Workbench.preferences,
  write: Workbench.setPreference,
});

function workspaceOverview({ ownedSessions, ...overview }: OverviewView): Overview {
  return ownedSessions?.length
    ? { ...overview, sessions: [...overview.sessions, ...ownedSessions] }
    : overview;
}

export async function initialize(home?: string): Promise<Overview> {
  return workspaceOverview(await Workbench.initialize(home));
}
export async function overview(): Promise<Overview> {
  return workspaceOverview(await Workbench.overview());
}
export function backendModels(projectId: string, backend: string, model = "", refresh = false) {
  return Workbench.backendModels(projectId, backend, model, refresh);
}
export function sessionCommands(sessionId: string, refresh = false) {
  return Workbench.sessionCommands(sessionId, refresh);
}
export async function builtinToolDefinition(name: string): Promise<Record<string, unknown>> {
  return JSON.parse(await Workbench.builtinToolDefinition(name));
}
export function readSkill(id: string, path?: string) {
  return Workbench.readSkill(id, path ?? null);
}
export function configureSession(sessionId: string, backend: string, model: string, permissionMode: string, reasoningEffort = "", sessionMode?: string): Promise<Session> {
  return Workbench.configureSession(sessionId, backend, model, permissionMode, reasoningEffort, sessionMode ?? null);
}
export function listDirectory(projectId: string, path = "") {
  return Workbench.listDirectory(projectId, path);
}

const imageUrls = createImageUrlCache<Blob | string>({
  maxBytes: 128 * 1024 * 1024,
  maxEntries: 64,
  sizeOf: (image) => image instanceof Blob ? image.size : Math.ceil(image.length * 3 / 4),
  createUrl: (image) => image instanceof Blob ? URL.createObjectURL(image) : image,
  revokeUrl: (source) => { if (source.startsWith("blob:")) URL.revokeObjectURL(source); },
});

export function readImage(projectId: string, path: string): Promise<ImageUrlLease> {
  return imageUrls.acquire("project:" + projectId + ":" + path, () => Workbench.readImage(projectId, path), false);
}
export function readLocalImage(projectId: string, path: string): Promise<ImageUrlLease> {
  return imageUrls.acquire("local:" + projectId + ":" + path, () => Workbench.readLocalImage(projectId, path), false);
}
export function projectImage(icon: string): Promise<ImageUrlLease> {
  return imageUrls.acquire("icon:" + icon, () => Workbench.readLocalImage("", icon));
}

export type GitMode = "combined" | "changes" | "staged" | "committed";
export type GitSyncAction = "fetch" | "pull" | "push";
export function gitPatch(project: string, path: string, mode: GitMode) {
  return Workbench.gitPatch(project, path, mode);
}
export function gitCommit(project: string, message: string, amend = false) {
  return Workbench.gitCommit(project, message, amend);
}
export function gitSync(project: string, action: GitSyncAction) {
  return Workbench.gitSync(project, action);
}
export function gitInitRepository(projectId: string, createInitialCommit = true) {
  return Workbench.gitInitRepository(projectId, createInitialCommit);
}
export function projectBoardAction(projectId: string, input: BoardAction): Promise<ProjectBoard> {
  return Workbench.projectBoardAction(projectId, JSON.stringify(input));
}
export function openBoardConversation(projectId: string, taskId?: string): Promise<Session> {
  return Workbench.openBoardConversation(projectId, taskId ?? null);
}

export const NATIVE_TRANSCRIPT_MESSAGE_PREFIX = "nsh-native:";
function nativeMessageParts(id: string): string[] | null {
  if (!id.startsWith(NATIVE_TRANSCRIPT_MESSAGE_PREFIX)) return null;
  const parts: unknown = JSON.parse(decodeURIComponent(id.slice(NATIVE_TRANSCRIPT_MESSAGE_PREFIX.length)));
  if (!Array.isArray(parts) || parts.length !== 4 || !parts.every((part) => typeof part === "string")) throw new Error(t("conversation.collaboration.nativeIdentityInvalid"));
  return parts;
}

export function messages(sessionId: string, before?: number): Promise<SessionPage> {
  return Workbench.messages(sessionId, before);
}
export function messageText(id: string, offset: number): Promise<string> {
  const native = nativeMessageParts(id);
  if (native) return Workbench.nativeTranscriptText(native[0], native[1], native[2], native[3], offset, false);
  return Workbench.messageText(id, offset);
}
export function toolInput(id: string, offset: number): Promise<string> {
  const native = nativeMessageParts(id);
  if (native) return Workbench.nativeTranscriptText(native[0], native[1], native[2], native[3], offset, true);
  return Workbench.toolInput(id, offset);
}
export async function collaborationState(sessionId: string) {
  return Workbench.collaborationState(sessionId);
}
export function resolveProgress(sessionId: string, source: "todos" | "checkpoint") {
  return Workbench.resolveProgress(sessionId, source);
}
export async function collaborationAction(sessionId: string, tool: CollaborationTool, input: CollaborationInput) {
  return parseCollaborationResult(await Workbench.collaborationAction(sessionId, tool, JSON.stringify(input)));
}
export function startTurn(sessionId: string, commandId: string, text: string, attachments: Attachment[] = []) {
  return attachments.length ? Workbench.startTurnWithAttachments(sessionId, commandId, text, attachments) : Workbench.startTurn(sessionId, commandId, text);
}

export function projectIndexStatus(projectId: string, checkStale = false) {
  return Workbench.projectIndexStatus(projectId, checkStale);
}
export function startProjectIndex(projectId: string, full = false) {
  return Workbench.startProjectIndex(projectId, full);
}
