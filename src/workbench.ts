import { Storage } from "nsh";
import {
  Workbench,
  type ApprovalAnswer,
  type ApprovalView,
  type AttachmentView,
  type AgentCatalog as NativeAgentCatalog,
  type BackendView as NativeBackendView,
  type BoardActivityView,
  type BoardLaneView,
  type BoardNoticeView,
  type BoardTaskView,
  type ChangeStamp as NativeChangeStamp,
  type CollaborationMembershipView,
  type DirtySequenceView,
  type DirectoryPage,
  type FileEntryView,
  type FilePreview,
  type GitBranchItem,
  type GitBranchesView,
  type GitRepoProbe,
  type IndexLanguageStatView,
  type IndexProgressView,
  type PreferenceView,
  type MessageView,
  type OverviewView,
  type PersistentCheckpointView,
  type PersistentStatusView,
  type ProjectBoardView,
  type ProjectIndexStatusView,
  type SessionTodoItemView,
  type SkillView as NativeSkillView,
  type SkillFileView as NativeSkillFileView,
  type ProjectView,
  type SessionPage as NativeSessionPage,
  type SessionView,
  type ModelCatalogView,
  type CommandCatalogView,
  type CommandView,
  type TerminalChunk,
  type TurnView,
} from "oint-workbench";
import { createImageUrlCache, type ImageUrlLease } from "./design/image-urls";
import { parseCollaborationResult, type CollaborationInput, type CollaborationTool } from "./collaboration/types";
import { watchWorkbench, type ChangeScope } from "./workbench-changes";
import { t } from "./i18n";
import { createPreferenceStore } from "./preferences";
export { hasWorkbenchChange } from "./workbench-changes";

// Rust's generated DTOs are the only wire contract, including Option/null.
export type AgentCatalog = NativeAgentCatalog;
export type ModelCatalog = ModelCatalogView;
export type CommandCatalog = CommandCatalogView;
export type CliCommand = CommandView;
export type Backend = NativeBackendView;
export type Project = ProjectView;
export type Session = SessionView & {
  ownerKind?: string | null;
  ownerId?: string | null;
  notice?: string | null;
};
export type Attachment = AttachmentView;
export type DirtySequence = DirtySequenceView;
export type Message = Omit<MessageView, "attachments" | "toolCallId" | "toolCompletedAt" | "toolMeta"> & {
  attachments?: MessageView["attachments"];
  toolCallId?: string;
  toolCompletedAt?: number | null;
  toolMeta?: string;
};
export type Approval = ApprovalView;
export type Overview = Omit<OverviewView, "sessions" | "ownedSessions" | "boardNotices"> & {
  sessions: Session[];
  boardNotices?: BoardNoticeView[];
};
export type SessionPage = Omit<NativeSessionPage, "items" | "dirtySequences"> & {
  items: Message[];
  dirtySequences?: DirtySequenceView[];
};
export type ChangeStamp = NativeChangeStamp & {
  preferenceSequence: number;
  sessionChangeOverflowSequence: number;
  sessionContentOverflowSequence: number;
  projectBoardOverflowSequence: number;
  sessionContentSequences: { sessionId: string; sequence: number }[];
  projectBoardSequences: { projectId: string; sequence: number }[];
};
export type Preferences = PreferenceView[];
export type PersistentCheckpoint = PersistentCheckpointView;
export type PersistentStatus = PersistentStatusView;
export type SessionTodoItem = SessionTodoItemView;
export type SkillView = NativeSkillView;
export type SkillFileView = NativeSkillFileView;
export type ProjectBoard = ProjectBoardView;
export type BoardLane = BoardLaneView;
export type BoardTask = BoardTaskView;
export type BoardActivity = BoardActivityView;
type BoardTaskFields = Partial<Pick<BoardTask, "title" | "description" | "statusId" | "priority" | "agent" | "deadline" | "tags">>;
export type BoardAction =
  | ({ action: "create_task"; title: string } & BoardTaskFields)
  | ({ action: "update_task"; taskId: string } & BoardTaskFields)
  | { action: "move_task"; taskId: string; statusId: string; beforeTaskId?: string }
  | { action: "delete_task"; taskId: string; confirmed?: boolean }
  | { action: "add_status"; title: string; color?: string; autoStart?: boolean }
  | { action: "update_status"; statusId: string; title?: string; color?: string; hidden?: boolean; autoStart?: boolean; position?: number }
  | { action: "delete_status"; statusId: string; moveToStatusId?: string; confirmed?: boolean }
  | { action: "run_task" | "stop_task" | "complete_task"; taskId: string };
const preferenceStore = createPreferenceStore(Storage, {
  read: () => Workbench.preferences(),
  write: (key, value) => Workbench.setPreference(key, value),
});
export type {
  ApprovalAnswer,
  CollaborationMembershipView,
  DirectoryPage,
  FileEntryView,
  FilePreview,
  GitBranchItem,
  GitBranchesView,
  GitRepoProbe,
  IndexLanguageStatView,
  IndexProgressView,
  ProjectIndexStatusView,
  TerminalChunk,
};
export type Turn = TurnView;
export const NATIVE_TRANSCRIPT_MESSAGE_PREFIX = "nsh-native:";

function nativeMessageParts(id: string): string[] | null {
  if (!id.startsWith(NATIVE_TRANSCRIPT_MESSAGE_PREFIX)) return null;
  const parts: unknown = JSON.parse(decodeURIComponent(id.slice(NATIVE_TRANSCRIPT_MESSAGE_PREFIX.length)));
  if (!Array.isArray(parts) || parts.length !== 4 || !parts.every((part) => typeof part === "string")) throw new Error(t("conversation.collaboration.nativeIdentityInvalid"));
  return parts;
}

export function nativeTranscriptPage(owner: string, backend: string, agent: string, before?: number) {
  return Workbench.nativeTranscriptPage(owner, backend, agent, before);
}

function workspaceOverview({ ownedSessions, ...overview }: OverviewView): Overview {
  return ownedSessions?.length
    ? { ...overview, sessions: [...overview.sessions, ...ownedSessions] }
    : overview;
}

export async function initialize(home?: string): Promise<Overview> {
  return workspaceOverview(await Workbench.initialize(home));
}
export function changeStamp(): ChangeStamp {
  return Workbench.changeStamp();
}
export async function overview(): Promise<Overview> {
  return workspaceOverview(await Workbench.overview());
}
export function agentCatalog(): Promise<AgentCatalog> {
  return Workbench.agentCatalog();
}
export function backendVersion(backendId: string): Promise<string> {
  return Workbench.backendVersion(backendId);
}
export function refreshAgents(): Promise<AgentCatalog> {
  return Workbench.refreshAgents();
}
export function magpieModels(): Promise<string[]> {
  return Workbench.magpieModels();
}
export function backendModels(projectId: string, backend: string, model = "", refresh = false): Promise<ModelCatalog> {
  return Workbench.backendModels(projectId, backend, model, refresh);
}
export function sessionCommands(sessionId: string, refresh = false): Promise<CommandCatalog> {
  return Workbench.sessionCommands(sessionId, refresh);
}
export function skills(): Promise<SkillView[]> { return Workbench.skills(); }
export async function builtinToolDefinition(name: string): Promise<Record<string, unknown>> {
  return JSON.parse(await Workbench.builtinToolDefinition(name));
}
export function readSkill(id: string, path?: string): Promise<SkillFileView> { return Workbench.readSkill(id, path ?? null); }
export function importSkill(path: string): Promise<SkillView> { return Workbench.importSkill(path); }
export function createSkill(name: string, description: string, content: string): Promise<SkillView> { return Workbench.createSkill(name, description, content); }
export function copySkill(id: string, name: string, description: string, content: string): Promise<SkillView> { return Workbench.copySkill(id, name, description, content); }
export function updateSkill(id: string, name: string, description: string, content: string): Promise<SkillView> { return Workbench.updateSkill(id, name, description, content); }
export function deleteSkill(id: string): Promise<boolean> { return Workbench.deleteSkill(id); }
export function setSkillEnabled(id: string, enabled: boolean): Promise<SkillView> { return Workbench.setSkillEnabled(id, enabled); }
export function configureBackend(backend: string, enabled: boolean, path: string, model: string, launchMode: string, magpieExecutable: string): Promise<AgentCatalog> {
  return Workbench.configureBackend(backend, enabled, path, model, launchMode, magpieExecutable);
}
export function setDefaults(backend: string, permissionMode: string): Promise<AgentCatalog> {
  return Workbench.setDefaults(backend, permissionMode);
}
export function configureSession(sessionId: string, backend: string, model: string, permissionMode: string, reasoningEffort = "", sessionMode?: string): Promise<Session> {
  return Workbench.configureSession(sessionId, backend, model, permissionMode, reasoningEffort, sessionMode ?? null);
}
export function addProject(path: string): Promise<Project> {
  return Workbench.addProject(path);
}
export function removeProject(projectId: string): Promise<boolean> {
  return Workbench.removeProject(projectId);
}
export function deleteSession(sessionId: string): Promise<boolean> {
  return Workbench.deleteSession(sessionId);
}
export function openProjectFolder(projectId: string): Promise<boolean> {
  return Workbench.openProjectFolder(projectId);
}
export function listDirectory(projectId: string, path = ""): Promise<DirectoryPage> {
  return Workbench.listDirectory(projectId, path);
}
export function readFile(projectId: string, path: string): Promise<FilePreview> {
  return Workbench.readFile(projectId, path);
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
export function openLocalImage(projectId: string, path: string): Promise<boolean> {
  return Workbench.openLocalImage(projectId, path);
}
export type { GitOverview, ChangeFile, ChangeStats } from "oint-workbench";
export type GitMode = "combined" | "changes" | "staged" | "committed";
export type GitSyncAction = "fetch" | "pull" | "push";
export function gitOverview(project: string) {
  return Workbench.gitOverview(project);
}
export function gitPatch(project: string, path: string, mode: GitMode) {
  return Workbench.gitPatch(project, path, mode);
}
export function gitStage(project: string, path: string, value: boolean) {
  return Workbench.gitStage(project, path, value);
}
export function gitStageAll(project: string, value: boolean) {
  return Workbench.gitStageAll(project, value);
}
export function gitCommit(project: string, message: string, amend = false) {
  return Workbench.gitCommit(project, message, amend);
}
export function gitBranches(project: string) {
  return Workbench.gitBranches(project);
}
export function gitCheckout(project: string, name: string, kind: string) {
  return Workbench.gitCheckout(project, name, kind);
}
export function gitCreateBranch(project: string, name: string) {
  return Workbench.gitCreateBranch(project, name);
}
export function gitSync(project: string, action: GitSyncAction) {
  return Workbench.gitSync(project, action);
}
export function gitProbe(projectId: string): Promise<GitRepoProbe> {
  return Workbench.gitProbe(projectId);
}
export function gitInitRepository(projectId: string, createInitialCommit = true): Promise<GitRepoProbe> {
  return Workbench.gitInitRepository(projectId, createInitialCommit);
}
export function projectBoard(projectId: string): Promise<ProjectBoard> {
  return Workbench.projectBoard(projectId);
}
export function projectBoardAction(projectId: string, input: BoardAction): Promise<ProjectBoard> {
  return Workbench.projectBoardAction(projectId, JSON.stringify(input));
}
export function openBoardConversation(projectId: string, taskId?: string): Promise<Session> {
  return Workbench.openBoardConversation(projectId, taskId ?? null);
}
export function openSideConversation(parentId: string): Promise<Session> {
  return Workbench.openSideConversation(parentId);
}
export function terminalOpen(cwd: string, cols: number, rows: number, listener: (chunk: TerminalChunk) => void): string {
  return Workbench.terminalOpen(cwd, cols, rows, listener);
}
export function terminalWrite(id: string, data: string): boolean {
  return Workbench.terminalWrite(id, data);
}
export function terminalResize(id: string, cols: number, rows: number): boolean {
  return Workbench.terminalResize(id, cols, rows);
}
export function terminalClose(id: string): boolean {
  return Workbench.terminalClose(id);
}
export function updateProject(projectId: string, name: string, icon: string): Promise<Project> {
  return Workbench.updateProject(projectId, name, icon);
}
export function renameSession(sessionId: string, title: string): Promise<Session> {
  return Workbench.renameSession(sessionId, title);
}
export function archiveSession(sessionId: string, archived: boolean): Promise<Session> {
  return Workbench.archiveSession(sessionId, archived);
}
export function preferences(fresh = false): Promise<Preferences> {
  return preferenceStore.read(fresh);
}
export function setPreference(key: string, value: string): Promise<boolean> {
  return preferenceStore.write(key, value);
}
export function searchCredentialConfigured(provider: string): Promise<boolean> {
  return Workbench.searchCredentialConfigured(provider);
}
export function setSearchCredential(provider: string, value: string): Promise<boolean> {
  return Workbench.setSearchCredential(provider, value);
}
export function removeSearchCredential(provider: string): Promise<boolean> {
  return Workbench.removeSearchCredential(provider);
}
export function createSession(projectId: string): Promise<Session> {
  return Workbench.createSession(projectId);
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
export function persistentStatus(sessionId: string): Promise<PersistentStatus> {
  return Workbench.persistentStatus(sessionId);
}
export function resolveProgress(sessionId: string, source: "todos" | "checkpoint"): Promise<PersistentStatus> {
  return Workbench.resolveProgress(sessionId, source);
}
export async function collaborationAction(sessionId: string, tool: CollaborationTool, input: CollaborationInput) {
  return parseCollaborationResult(await Workbench.collaborationAction(sessionId, tool, JSON.stringify(input)));
}
export function startTurn(
  sessionId: string,
  commandId: string,
  text: string,
  attachments: Attachment[] = [],
): Promise<Turn> {
  return attachments.length ? Workbench.startTurnWithAttachments(sessionId, commandId, text, attachments) : Workbench.startTurn(sessionId, commandId, text);
}
export function importAttachment(name: string, mediaType: string, bytes: Uint8Array): Promise<Attachment> {
  return Workbench.importAttachment(name, mediaType, bytes);
}
export function readAttachment(attachment: Attachment): Promise<string> {
  return Workbench.readAttachment(attachment);
}
export function cancelTurn(sessionId: string, turnId: string): Promise<boolean> {
  return Workbench.cancelTurn(sessionId, turnId);
}
export function answerApproval(
  sessionId: string,
  approvalId: string,
  turnId: string,
  answer: ApprovalAnswer,
): Promise<boolean> {
  return Workbench.answerApproval(sessionId, approvalId, turnId, answer);
}
export function shutdown(): Promise<boolean> {
  return Workbench.shutdown();
}

export function projectIndexStatus(projectId: string, checkStale = false): Promise<ProjectIndexStatusView> {
  return Workbench.projectIndexStatus(projectId, checkStale);
}
export function startProjectIndex(projectId: string, full = false): Promise<ProjectIndexStatusView> {
  return Workbench.startProjectIndex(projectId, full);
}
export function cancelProjectIndex(projectId: string): Promise<boolean> {
  return Workbench.cancelProjectIndex(projectId);
}
export function clearProjectIndex(projectId: string): Promise<ProjectIndexStatusView> {
  return Workbench.clearProjectIndex(projectId);
}

export function watch(listener: (stamp: ChangeStamp) => void, scope: ChangeScope = "workspace", immediate = true): () => void {
  return watchWorkbench(listener, scope, immediate);
}
