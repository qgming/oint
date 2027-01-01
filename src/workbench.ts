import { Storage } from "nsh";
import {
  Workbench,
  type AgentCatalog as NativeAgentCatalog, type ApprovalView, type AttachmentView, type BackendView as NativeBackendView,
  type BoardAction as NativeBoardAction, type BoardActivityView, type BoardLaneView, type BoardNoticeView, type BoardTaskView,
  type ChangeStamp as NativeChangeStamp, type CommandCatalogView, type CommandView, type DirtySequenceView, type MessageView,
  type ModelCatalogView, type OverviewView, type PersistentCheckpointView, type PersistentStatusView, type PreferenceView,
  type ProjectBoardView, type ProjectView, type SessionPage as NativeSessionPage, type SessionTodoItemView, type SessionView,
  type SkillFileView as NativeSkillFileView, type SkillView as NativeSkillView, type TerminalChunk, type TurnView,
} from "oint-workbench";
import { createImageUrlCache, type ImageUrlLease } from "./design/image-urls";
import { parseCollaborationResult, type CollaborationInput, type CollaborationTool } from "./collaboration/types";
import { watchWorkbench, type ChangeScope } from "./workbench-changes";
import { createPreferenceStore } from "./preferences";
export { hasWorkbenchChange } from "./workbench-changes";
export type {
  ApprovalAnswer, CollaborationMembershipView, DirectoryPage, FileEntryView, FilePreview, GitBranchItem, GitBranchesView,
  GitRepoProbe, IndexLanguageStatView, IndexProgressView, ProjectIndexStatusView, TerminalChunk, GitOverview, ChangeFile, ChangeStats,
} from "oint-workbench";

export type AgentCatalog = NativeAgentCatalog;
export type ModelCatalog = ModelCatalogView;
export type CommandCatalog = CommandCatalogView;
export type CliCommand = CommandView;
export type Backend = NativeBackendView;
export type Project = ProjectView;
export type Session = SessionView & { ownerKind?: string | null; ownerId?: string | null; notice?: string | null };
export type Attachment = AttachmentView;
export type DirtySequence = DirtySequenceView;
export type Message = Omit<MessageView, "attachments" | "toolCallId" | "toolCompletedAt" | "toolMeta"> & {
  attachments?: MessageView["attachments"]; toolCallId?: string; toolCompletedAt?: number | null; toolMeta?: string;
};
export type Approval = ApprovalView;
export type Overview = Omit<OverviewView, "sessions" | "ownedSessions" | "boardNotices"> & { sessions: Session[]; boardNotices?: BoardNoticeView[] };
export type SessionPage = Omit<NativeSessionPage, "items" | "dirtySequences"> & { items: Message[]; dirtySequences?: DirtySequenceView[] };
export type ChangeStamp = NativeChangeStamp & {
  preferenceSequence: number; sessionChangeOverflowSequence: number; sessionContentOverflowSequence: number;
  projectBoardOverflowSequence: number; sessionContentSequences: { sessionId: string; sequence: number }[];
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
export type BoardAction = Exclude<NativeBoardAction, { action: "get_board" | "get_task" | "list_tasks" | "report_progress" }>;
export type Turn = TurnView;
export type GitMode = "combined" | "changes" | "staged" | "committed";
export type GitSyncAction = "fetch" | "pull" | "push";
export const NATIVE_TRANSCRIPT_MESSAGE_PREFIX = "nsh-native:";

type RuntimeInitialization = { home?: string; promise: Promise<Overview> };
let runtimeInitialization: RuntimeInitialization | undefined;

function initializeOnce(home?: string): Promise<Overview> {
  const current = runtimeInitialization;
  if (current && (home === undefined || current.home === home)) return current.promise;
  const entry = { home, promise: null as unknown as Promise<Overview> };
  entry.promise = Promise.resolve()
    .then(() => Workbench.initialize(home))
    .then(workspaceOverview)
    .catch((reason) => {
      if (runtimeInitialization === entry) runtimeInitialization = undefined;
      throw reason;
    });
  runtimeInitialization = entry;
  return entry.promise;
}

function isUninitializedRuntime(reason: unknown): boolean {
  return (reason instanceof Error ? reason.message : String(reason)).includes("工作台尚未初始化");
}

// Runtime-backed calls share one initialize() instead of assuming workspace
// startup already finished (or that a native reload kept slot.client alive).
// changeStamp/watch stay synchronous and retry in the watcher itself.
async function withRuntime<T>(call: () => Promise<T>): Promise<T> {
  const ready = initializeOnce();
  await ready;
  try {
    return await call();
  } catch (reason) {
    if (!isUninitializedRuntime(reason)) throw reason;
    if (runtimeInitialization?.promise === ready) runtimeInitialization = undefined;
    await initializeOnce();
    try {
      return await call();
    } catch (retryReason) {
      if (isUninitializedRuntime(retryReason) && runtimeInitialization) runtimeInitialization = undefined;
      throw retryReason;
    }
  }
}

function callRuntime<A extends unknown[], R>(fn: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return (...args) => withRuntime(() => fn.apply(Workbench, args));
}

const preferenceStore = createPreferenceStore(Storage, {
  read: () => withRuntime(() => Workbench.preferences()),
  write: (key, value) => withRuntime(() => Workbench.setPreference(key, value)),
});

function workspaceOverview({ ownedSessions, ...overview }: OverviewView): Overview {
  return ownedSessions?.length ? { ...overview, sessions: [...overview.sessions, ...ownedSessions] } : overview;
}

const imageUrls = createImageUrlCache<Blob | string>({
  maxBytes: 128 * 1024 * 1024,
  maxEntries: 64,
  sizeOf: (image) => image instanceof Blob ? image.size : Math.ceil(image.length * 3 / 4),
  createUrl: (image) => image instanceof Blob ? URL.createObjectURL(image) : image,
  revokeUrl: (source) => { if (source.startsWith("blob:")) URL.revokeObjectURL(source); },
});

export function initialize(home?: string): Promise<Overview> { return initializeOnce(home); }
export const changeStamp = (): ChangeStamp => Workbench.changeStamp();
export const overview = (): Promise<Overview> => withRuntime(() => Workbench.overview()).then(workspaceOverview);
export const nativeTranscriptPage = callRuntime(Workbench.nativeTranscriptPage);
export const agentCatalog = callRuntime(Workbench.agentCatalog);
export const backendVersion = callRuntime(Workbench.backendVersion);
export const refreshAgents = callRuntime(Workbench.refreshAgents);
export const backendModels = callRuntime((projectId: string, backend: string, model: string = "", refresh: boolean = false) => Workbench.backendModels(projectId, backend, model, refresh));
export const sessionCommands = callRuntime((sessionId: string, refresh: boolean = false) => Workbench.sessionCommands(sessionId, refresh));
export const skills = callRuntime(Workbench.skills);
export const builtinToolDefinition = (name: string): Promise<Record<string, unknown>> => withRuntime(() => Workbench.builtinToolDefinition(name)).then((raw) => JSON.parse(raw));
export const readSkill: (id: string, path?: string) => Promise<SkillFileView> = callRuntime(Workbench.readSkill);
export const importSkill = callRuntime(Workbench.importSkill);
export const createSkill = callRuntime(Workbench.createSkill);
export const copySkill = callRuntime(Workbench.copySkill);
export const updateSkill = callRuntime(Workbench.updateSkill);
export const deleteSkill = callRuntime(Workbench.deleteSkill);
export const setSkillEnabled = callRuntime(Workbench.setSkillEnabled);
export const configureBackend = callRuntime(Workbench.configureBackend);
export const setDefaults = callRuntime(Workbench.setDefaults);
export const configureSession = callRuntime((sessionId: string, backend: string, model: string, permissionMode: string, reasoningEffort: string = "", sessionMode?: string): Promise<Session> =>
  Workbench.configureSession(sessionId, backend, model, permissionMode, reasoningEffort, sessionMode));
export const addProject = callRuntime(Workbench.addProject);
export const removeProject = callRuntime(Workbench.removeProject);
export const deleteSession = callRuntime(Workbench.deleteSession);
export const openProjectFolder = callRuntime(Workbench.openProjectFolder);
export const listDirectory = callRuntime((projectId: string, path: string = "") => Workbench.listDirectory(projectId, path));
export const readFile = callRuntime(Workbench.readFile);
export const readImage = (projectId: string, path: string): Promise<ImageUrlLease> =>
  imageUrls.acquire("project:" + projectId + ":" + path, () => withRuntime(() => Workbench.readImage(projectId, path)), false);
export const readLocalImage = (projectId: string, path: string): Promise<ImageUrlLease> =>
  imageUrls.acquire("local:" + projectId + ":" + path, () => withRuntime(() => Workbench.readLocalImage(projectId, path)), false);
export const projectImage = (icon: string): Promise<ImageUrlLease> => imageUrls.acquire("icon:" + icon, () => withRuntime(() => Workbench.readLocalImage("", icon)));
export const openLocalImage = callRuntime(Workbench.openLocalImage);
export const gitOverview = callRuntime(Workbench.gitOverview);
export const gitPatch = callRuntime(Workbench.gitPatch);
export const gitStage = callRuntime(Workbench.gitStage);
export const gitStageAll = callRuntime(Workbench.gitStageAll);
export const gitCommit = callRuntime((project: string, message: string, amend: boolean = false) => Workbench.gitCommit(project, message, amend));
export const gitBranches = callRuntime(Workbench.gitBranches);
export const gitCheckout = callRuntime(Workbench.gitCheckout);
export const gitCreateBranch = callRuntime(Workbench.gitCreateBranch);
export const gitSync = callRuntime(Workbench.gitSync);
export const gitProbe = callRuntime(Workbench.gitProbe);
export const gitInitRepository = callRuntime((projectId: string, createInitialCommit: boolean = true) => Workbench.gitInitRepository(projectId, createInitialCommit));
export const projectBoard = callRuntime(Workbench.projectBoard);
export const projectBoardAction: (projectId: string, input: BoardAction) => Promise<ProjectBoard> = callRuntime(Workbench.projectBoardAction);
export const openBoardConversation: (projectId: string, taskId?: string) => Promise<Session> = callRuntime(Workbench.openBoardConversation);
export const openSideConversation = callRuntime(Workbench.openSideConversation);
export const terminalOpen = (cwd: string, cols: number, rows: number, listener: (chunk: TerminalChunk) => void): string => Workbench.terminalOpen(cwd, cols, rows, listener);
export const terminalWrite = (id: string, data: string): boolean => Workbench.terminalWrite(id, data);
export const terminalResize = (id: string, cols: number, rows: number): boolean => Workbench.terminalResize(id, cols, rows);
export const terminalClose = (id: string): boolean => Workbench.terminalClose(id);
export const updateProject = callRuntime(Workbench.updateProject);
export const renameSession = callRuntime(Workbench.renameSession);
export const archiveSession = callRuntime(Workbench.archiveSession);
export const preferences = (fresh = false): Promise<Preferences> => preferenceStore.read(fresh);
export const uiPreference = (key: "oint:model-catalogs:v1"): Promise<string | undefined> => preferenceStore.readUi(key);
export const setPreference = (key: string, value: string): Promise<boolean> => preferenceStore.write(key, value);
// Search credentials live in the OS keychain and do not require an initialized runtime.
export const searchCredentialConfigured = (provider: string): Promise<boolean> => Workbench.searchCredentialConfigured(provider);
export const setSearchCredential = (provider: string, value: string): Promise<boolean> => Workbench.setSearchCredential(provider, value);
export const removeSearchCredential = (provider: string): Promise<boolean> => Workbench.removeSearchCredential(provider);
export const createSession = callRuntime(Workbench.createSession);
export const messages = (sessionId: string, before?: number): Promise<SessionPage> => withRuntime(() => Workbench.messages(sessionId, before));
export const messageText = callRuntime(Workbench.messageText);
export const toolInput = callRuntime(Workbench.toolInput);
export const collaborationState = callRuntime(Workbench.collaborationState);
export const persistentStatus = callRuntime(Workbench.persistentStatus);
export const resolveProgress = callRuntime(Workbench.resolveProgress);
export const collaborationAction = (sessionId: string, tool: CollaborationTool, input: CollaborationInput) =>
  withRuntime(() => Workbench.collaborationAction(sessionId, tool, JSON.stringify(input))).then(parseCollaborationResult);
export const startTurn = (sessionId: string, commandId: string, text: string, attachments: Attachment[] = []): Promise<Turn> =>
  withRuntime(() => attachments.length ? Workbench.startTurnWithAttachments(sessionId, commandId, text, attachments) : Workbench.startTurn(sessionId, commandId, text));
export const importAttachment = callRuntime(Workbench.importAttachment);
export const readAttachment = callRuntime(Workbench.readAttachment);
export const cancelTurn = callRuntime(Workbench.cancelTurn);
export const answerApproval = callRuntime(Workbench.answerApproval);
export const shutdown = (): Promise<boolean> => Workbench.shutdown();
export const projectIndexStatus = callRuntime((projectId: string, checkStale: boolean = false) => Workbench.projectIndexStatus(projectId, checkStale));
export const startProjectIndex = callRuntime((projectId: string, full: boolean = false) => Workbench.startProjectIndex(projectId, full));
export const cancelProjectIndex = callRuntime(Workbench.cancelProjectIndex);
export const clearProjectIndex = callRuntime(Workbench.clearProjectIndex);
export const watch = (listener: (stamp: ChangeStamp) => void, scope: ChangeScope = "workspace", immediate = true): (() => void) => watchWorkbench(listener, scope, immediate);
