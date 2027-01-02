import { open } from "nsh/test";
import type { Attachment, BoardAction, BoardTask, GitOverview, GitRepoProbe, AgentCatalog, Backend, ChangeStamp, CommandCatalog, Message, ModelCatalog, Overview, PersistentStatus, Project, ProjectBoard, ProjectIndexStatusView, Session, SessionPage, SkillView } from "../src/workbench";
import { sessionDefaults } from "../src/configuration";
import type { CollaborationState } from "../src/collaboration/types";
import { UI_PREFERENCE_PREFIX } from "../src/preferences";
import { TEST_IMAGE_SOURCE } from "./fixtures/image";

export function fixtureProgress(overrides: Partial<PersistentStatus> = {}): PersistentStatus {
  return {
    sessionMode: "default",
    active: false,
    sessionElapsedSeconds: 0,
    turnElapsedSeconds: 0,
    budgetSeconds: 24 * 60 * 60,
    budgetRemainingSeconds: 24 * 60 * 60,
    budgetDeadlineUtc: "",
    compactionCount: 0,
    sleeping: false,
    sleepRequestedSeconds: 0,
    sleepRemainingSeconds: 0,
    sleepReason: "",
    checkpointEnabled: false,
    checkpointConflict: false,
    checkpointStale: false,
    todosRecorded: false,
    checkpoint: null,
    todos: [],
    ...overrides,
  };
}

export function fakeWorkbench() {
  const listeners = new Set<(stamp: ChangeStamp) => void>();
  let sequence = 1;
  let workspaceSequence = 1;
  let catalogSequence = 1;
  let indexSequence = 1;
  let globalSequence = 1;
  let preferenceSequence = 1;
  let sessionChangeOverflowSequence = 1;
  let sessionContentOverflowSequence = 1;
  let projectBoardOverflowSequence = 1;
  const sessionSequences = new Map<string, number>();
  const sessionContentSequences = new Map<string, number>();
  const projectBoardSequences = new Map<string, number>();
  let nextId = 1;
  let nextHomeSession = 1;
  // Tests assert the Chinese UI; production follows the device until a
  // language is chosen in Settings.
  const savedPreferences = new Map<string, string>([["language", "zh-CN"]]);
  const storage = new Map<string, string>();
  const uiPreferences = new Map<string, string>();
  const storageListeners = new Set<(change: { key: string | null; value: string | null }) => void>();
  const storedAttachments = new Map<string, Uint8Array>();
  const defaultBackends: Backend[] = [
    { id: "claude", label: "Claude", enabled: true, available: false, configuredPath: "", executablePath: "", status: "unavailable", error: "", defaultModel: "", defaultReasoningEffort: "", models: [], launchMode: "direct", magpieExecutable: "", detectedMagpiePath: "" },
    { id: "codex", label: "Codex", enabled: true, available: false, configuredPath: "", executablePath: "", status: "unavailable", error: "", defaultModel: "", defaultReasoningEffort: "", models: [], launchMode: "direct", magpieExecutable: "", detectedMagpiePath: "" },
    { id: "pi", label: "Pi", enabled: true, available: true, configuredPath: "", executablePath: "C:/fixture/pi.exe", status: "available", error: "", defaultModel: "", defaultReasoningEffort: "", models: [], launchMode: "direct", magpieExecutable: "", detectedMagpiePath: "" },
    { id: "antigravity", label: "Antigravity", enabled: true, available: false, configuredPath: "", executablePath: "", status: "unavailable", error: "", defaultModel: "", defaultReasoningEffort: "", models: [], launchMode: "direct", magpieExecutable: "", detectedMagpiePath: "" },
    { id: "opencode", label: "OpenCode", enabled: true, available: false, configuredPath: "", executablePath: "", status: "unavailable", error: "", defaultModel: "", defaultReasoningEffort: "", models: [], launchMode: "direct", magpieExecutable: "", detectedMagpiePath: "" },
  ];
  const model = {
    pickerPath: "C:/fixture/project" as string | null,
    pickerError: "",
    pickerRequests: [] as { title: string; buttonLabel: string }[],
    overview: {
      runtimeId: "test-runtime",
      sequence,
      workspaceSequence,
      revision: 0,
      projects: [] as Project[],
      sessions: [] as Session[],
      collaboration: [] as Overview["collaboration"],
    } satisfies Overview,
    messages: new Map<string, Message[]>(),
    initializeRequests: 0,
    overviewRequests: 0,
    preferenceRequests: 0,
    stampRequests: 0,
    watchRequests: 0,
    messageRequests: [] as { sessionId: string; before?: number }[],
    collaborations: new Map<string, CollaborationState>(),
    nativeTranscriptRequests: [] as { owner: string; backend: string; agent: string; before?: number }[],
    nativeTranscriptReads: [] as { message: string; offset: number; toolInput: boolean }[],
    collaborationRequests: [] as { sessionId: string; tool: string; input: Record<string, unknown> }[],
    collaborationReads: [] as string[],
    collaborationError: "",
    persistentStatuses: new Map<string, PersistentStatus>(),
    persistentReads: [] as string[],
    progressResolutions: [] as { sessionId: string; source: string }[],
    progressResolutionError: "",
    approvals: new Map<string, SessionPage["approvals"]>(),
    turns: new Map<string, { activeTurnId: string | null; lastStatus: string | null; error?: string }>(),
    fileReads: 0,
    imageReads: 0,
    imageSource: TEST_IMAGE_SOURCE,
    clipboardImages: [] as string[],
    clipboardImageError: "",
    clipboardImageGate: undefined as Promise<void> | undefined,
    gitRequests: 0,
    gitGate: undefined as Promise<void> | undefined,
    gitError: "",
    git: { files: [], branch: "main", upstream: "", ahead: 0, behind: 0, detached: false, unborn: false, truncated: false } as GitOverview,
    gitProbes: new Map<string, GitRepoProbe>(),
    codeIndexes: new Map<string, ProjectIndexStatusView>(),
    boards: new Map<string, ProjectBoard>(),
    ownedSessions: new Map<string, Session>(),
    boardActions: [] as BoardAction[],
    patches: [] as string[],
    stages: [] as [string, string, boolean][],
    openedFolders: [] as string[],
    files: new Map<string, string>(),
    preferences: savedPreferences,
    uiPreferences,
    storage,
    storageListeners,
    preferenceWrites: [] as { key: string; value: string }[],
    preferenceWriteError: "",
    toolDefinitionRequests: [] as string[],
    toolDefinitions: new Map<string, Record<string, unknown>>(),
    toolDefinitionError: "",
    searchCredentials: new Map<string, string>(),
    catalog: { backends: defaultBackends, defaultBackend: "claude", defaultPermissionMode: "ask-for-approval", executionMode: "native" } satisfies AgentCatalog,
    catalogGate: undefined as Promise<void> | undefined,
    catalogError: "",
    catalogRequests: 0,
    versionGates: new Map<string, Promise<string>>(),
    modelCatalogs: new Map<string, ModelCatalog>(),
    modelRequests: [] as { projectId: string; backend: string; model: string; refresh: boolean }[],
    modelError: "",
    modelGates: new Map<string, Promise<void>>(),
    commandCatalogs: new Map<string, CommandCatalog>(),
    commandRequests: [] as { sessionId: string; backend: string; refresh: boolean }[],
    commandError: "",
    skills: [
      { id: "builtin-grilling", name: "grilling", description: "Clarify the problem through focused questions.", builtin: true, enabled: true, files: ["SKILL.md"] },
      { id: "builtin-domain-modeling", name: "domain-modeling", description: "Model domains and record decisions.", builtin: true, enabled: true, files: ["SKILL.md", "references/glossary.md", "assets/adr-template.md"] },
    ] as SkillView[],
    skillReads: [] as { id: string; path?: string }[],
    skillMutations: [] as string[],
    skillBodies: new Map<string, string>([
      ["builtin-grilling", "Ask focused questions before proposing a solution."],
      ["builtin-domain-modeling", "Identify domain concepts and record decisions."],
    ]),
    turnBehavior: "complete",
    failNextStarts: 0,
    startRequests: [] as { sessionId: string; commandId: string; text: string; attachments: Attachment[] }[],
    importedAttachments: [] as Attachment[],
    catalogRefreshes: 0,
    backendChanges: [] as { backend: string; enabled: boolean; path: string; model: string }[],
    defaultChanges: [] as { backend: string; permissionMode: string }[],
    sessionChanges: [] as { sessionId: string; backend: string; model: string; permissionMode: string; reasoningEffort: string; sessionMode: string }[],
  };
  const stamp = (): ChangeStamp => ({ runtimeId: model.overview.runtimeId, sequence, workspaceSequence, catalogSequence, indexSequence, globalSequence,
    preferenceSequence, sessionChangeOverflowSequence, sessionContentOverflowSequence, projectBoardOverflowSequence,
    sessionSequences: [...sessionSequences].map(([sessionId, sequence]) => ({ sessionId, sequence })),
    sessionContentSequences: [...sessionContentSequences].map(([sessionId, sequence]) => ({ sessionId, sequence })),
    projectBoardSequences: [...projectBoardSequences].map(([projectId, sequence]) => ({ projectId, sequence })) });
  const rememberScopedChange = (entries: Map<string, number>, id: string, version: number, onOverflow: () => void) => {
    entries.delete(id);
    if (entries.size >= 256) {
      const oldest = entries.keys().next().value;
      if (oldest !== undefined) entries.delete(oldest);
      onOverflow();
    }
    entries.set(id, version);
  };
  const changed = (scope: "workspace" | "catalog" | "index" | "preferences" | "content" | "board" = "workspace", sessionId?: string) => {
    sequence += 1;
    if (scope === "workspace") {
      workspaceSequence += 1;
      if (sessionId) rememberScopedChange(sessionSequences, sessionId, workspaceSequence, () => { sessionChangeOverflowSequence += 1; });
      else globalSequence += 1;
    }
    if (scope === "content" && sessionId) rememberScopedChange(sessionContentSequences, sessionId, sequence, () => { sessionContentOverflowSequence += 1; });
    if (scope === "board" && sessionId) rememberScopedChange(projectBoardSequences, sessionId, sequence, () => { projectBoardOverflowSequence += 1; });
    if (scope === "preferences") preferenceSequence += 1;
    if (scope === "catalog") catalogSequence += 1;
    if (scope === "index") indexSequence += 1;
    model.overview.sequence = sequence;
    model.overview.workspaceSequence = workspaceSequence;
    if (scope === "workspace") model.overview.revision += 1;
    for (const listener of listeners) listener(stamp());
  };
  const getPage = (sessionId: string, before?: number): SessionPage => {
    model.messageRequests.push({ sessionId, before });
    const all = model.messages.get(sessionId) ?? [];
    const eligible = before == null ? all : all.filter((item) => item.sequence < before);
    const items = eligible.slice(-40);
    const hasOlder = eligible.length > items.length;
    const turn = model.turns.get(sessionId) ?? { activeTurnId: null, lastStatus: null };
    const collaboration = model.collaborations.get(sessionId);
    return {
      runtimeId: model.overview.runtimeId,
      sequence,
      sessionId,
      items,
      nextBefore: hasOlder ? items[0]?.sequence ?? null : null,
      approvals: model.approvals.get(sessionId) ?? [],
      activeTurnId: turn.activeTurnId,
      lastStatus: turn.lastStatus,
      error: turn.error ?? null,
      collaborationState: collaboration ? { ...collaboration, nativeAgents: collaboration.nativeAgents ?? [] } : null,
    };
  };
  const append = (sessionId: string, role: string, text: string, attachments: Attachment[] = []) => {
    const items = model.messages.get(sessionId) ?? [];
    const message: Message = {
      id: `message-${nextId++}`,
      sequence: (items.at(-1)?.sequence ?? 0) + 1,
      role,
      createdAt: Date.now(), turnId: "", turnStartedAt: null, turnFinishedAt: null, backend: "fixture", turnStatus: "completed",
      toolName: "", toolStatus: "", toolInput: "", toolInputBytes: 0, contentVersion: 0,
      text,
      textBytes: new TextEncoder().encode(text).length,
      textTruncated: false,
      attachments,
    };
    items.push(message);
    model.messages.set(sessionId, items);
  };
  const findSession = (id: string) => model.ownedSessions.get(id) ?? model.overview.sessions.find((session) => session.id === id);
  const snapshotOverview = () => ({
    ...model.overview,
    ownedSessions: [...model.ownedSessions.values()],
  });
  const createFixtureSession = (projectId: string, title = "新会话", ownerKind?: string, ownerId?: string, parent?: Session): Session => {
    const now = Date.now() + nextId;
    const defaults = sessionDefaults(model.catalog);
    const session: Session = {
      id: projectId ? `session-${nextId++}` : `home-session-${nextHomeSession++}`,
      projectId,
      title,
      ...defaults,
      executionMode: "native",
      status: "idle",
      createdAt: now,
      updatedAt: now,
      archived: false,
      reasoningEffort: parent?.reasoningEffort ?? "",
      ...(ownerKind ? { ownerKind, ownerId } : {}),
    };
    if (parent) Object.assign(session, { backend: parent.backend, model: parent.model, permissionMode: parent.permissionMode });
    if (ownerKind) model.ownedSessions.set(session.id, session);
    else model.overview.sessions.push(session);
    model.messages.set(session.id, []);
    model.approvals.set(session.id, []);
    model.turns.set(session.id, { activeTurnId: null, lastStatus: null });
    changed();
    return session;
  };
  const startFixtureTurn = async (sessionId: string, commandId: string, text: string, attachments: Attachment[] = []) => {
    model.startRequests.push({ sessionId, commandId, text, attachments });
    if (model.failNextStarts > 0) { model.failNextStarts--; throw new Error("fixture send failed"); }
    const approval = model.turnBehavior === "approve";
    const slow = model.turnBehavior === "wait";
    const session = findSession(sessionId)!;
    const turnId = `turn-${commandId}`;
    const status = approval ? "awaitingApproval" : slow ? "running" : "completed";
    const startedAt = Date.now();
    append(sessionId, "user", text, attachments);
    const turnMessages = model.messages.get(sessionId)!;
    turnMessages[turnMessages.length - 1] = { ...turnMessages[turnMessages.length - 1]!, turnId, turnStartedAt: startedAt, turnFinishedAt: status === "completed" ? startedAt : null, turnStatus: status };
    session.updatedAt += 1;
    if (approval) {
      model.approvals.set(sessionId, [{ id: `approval-${nextId++}`, sessionId, sourceName: "Fixture Agent", turnId, summary: "允许本地验证步骤继续？",
        choices: [{ id: "allow", label: "允许" }, { id: "deny", label: "拒绝" }], questions: [], form: false, formErrors: [], url: "" }]);
    }
    session.status = status;
    model.turns.set(sessionId, { activeTurnId: slow || approval ? turnId : null, lastStatus: status });
    if (!slow && !approval) {
      append(sessionId, "assistant", `fixture: ${text}`);
      turnMessages[turnMessages.length - 1] = { ...turnMessages[turnMessages.length - 1]!, turnId, turnStartedAt: startedAt, turnFinishedAt: startedAt, turnStatus: status };
    }
    changed();
    return { id: turnId, replayed: false, status };
  };
  const readBoard = (projectId: string): ProjectBoard => {
    if (!model.overview.projects.some((project) => project.id === projectId)) throw new Error("Project not found");
    let board = model.boards.get(projectId);
    if (!board) {
      board = {
        projectId, sessionId: null, tasks: [],
        lanes: [
          { id: "backlog", title: "待规划", color: "#8b8f97", kind: "backlog", hidden: false, autoStart: false },
          { id: "todo", title: "待办", color: "#3578e5", kind: "todo", hidden: false, autoStart: true },
          { id: "inProgress", title: "进行中", color: "#8849d8", kind: "inProgress", hidden: false, autoStart: true },
          { id: "review", title: "待评审", color: "#d29024", kind: "review", hidden: false, autoStart: false },
          { id: "blocked", title: "阻塞", color: "#d24a43", kind: "blocked", hidden: false, autoStart: false },
          { id: "completed", title: "已完成", color: "#3a9a68", kind: "completed", hidden: false, autoStart: false },
          { id: "cancelled", title: "已取消", color: "#787b83", kind: "cancelled", hidden: false, autoStart: false },
        ],
      };
      model.boards.set(projectId, board);
    }
    return board;
  };
  const deleteOwned = (id: string | null | undefined) => {
    if (!id) return;
    model.ownedSessions.delete(id);
    model.messages.delete(id);
    model.turns.delete(id);
    model.approvals.delete(id);
  };
  const snapshotBoard = (board: ProjectBoard): ProjectBoard => JSON.parse(JSON.stringify(board));
  const boardAction = (projectId: string, input: BoardAction): ProjectBoard => {
    const board = readBoard(projectId);
    model.boardActions.push(input);
    const task = "taskId" in input ? board.tasks.find((item) => item.id === input.taskId) : undefined;
    const lane = "statusId" in input ? board.lanes.find((item) => item.id === input.statusId) : undefined;
    switch (input.action) {
      case "create_task":
        board.tasks.push({
          id: `task-${nextId++}`, number: Math.max(0, ...board.tasks.map((item) => item.number)) + 1,
          statusId: input.statusId ?? "backlog", title: input.title, description: input.description ?? "",
          priority: input.priority ?? "none", agent: input.agent ?? model.catalog.defaultBackend,
          verification: input.verification ?? "", deadline: input.deadline ?? "", tags: input.tags ?? [], sessionId: null, runStatus: input.verification ? "queued" : "idle", runMessage: "",
          worktreePath: "", targetBranch: "", mergedCommit: "",
          activities: [{ id: `activity-${nextId++}`, kind: "created", message: "Task created", at: Date.now() }],
        } satisfies BoardTask);
        break;
      case "run_verified":
        task!.verification = input.verification;
        task!.runStatus = "queued";
        break;
      case "update_task": {
        const { action: _action, taskId: _taskId, ...patch } = input;
        Object.assign(task!, Object.fromEntries(Object.entries(patch).filter(([, value]) => value != null)));
        break;
      }
      case "move_task": {
        task!.statusId = input.statusId;
        board.tasks = board.tasks.filter((item) => item !== task);
        const before = board.tasks.findIndex((item) => item.id === input.beforeTaskId);
        board.tasks.splice(before < 0 ? board.tasks.length : before, 0, task!);
        break;
      }
      case "delete_task":
        if (!input.confirmed) throw new Error("Confirmation required");
        deleteOwned(task?.sessionId);
        board.tasks = board.tasks.filter((item) => item !== task);
        break;
      case "add_status":
        board.lanes.push({ id: `lane-${nextId++}`, title: input.title, kind: "custom", color: input.color ?? "#8b8f97", hidden: false, autoStart: input.autoStart ?? false });
        break;
      case "update_status": {
        const { action: _action, statusId: _statusId, position, ...patch } = input;
        Object.assign(lane!, Object.fromEntries(Object.entries(patch).filter(([, value]) => value != null)));
        if (position != null) {
          board.lanes = board.lanes.filter((item) => item !== lane);
          board.lanes.splice(position, 0, lane!);
        }
        break;
      }
      case "delete_status":
        for (const item of board.tasks.filter((item) => item.statusId === input.statusId)) item.statusId = input.moveToStatusId!;
        board.lanes = board.lanes.filter((item) => item !== lane);
        break;
      case "run_task": task!.runStatus = "running"; break;
      case "stop_task": task!.runStatus = "stopped"; break;
      case "complete_task": task!.runStatus = "completed"; task!.statusId = "completed"; break;
    }
    changed("board", projectId);
    return snapshotBoard(board);
  };
  // Mirrors the native message_text/tool_input nsh-native: envelope routing and
  // dispatches native reads through modules["oint-workbench"].nativeTranscriptText
  // so tests overriding that mock method still intercept native body reads.
  const readMockBody = (id: string, offset: number, toolInput: boolean): Promise<string> => {
    if (id.startsWith("nsh-native:")) {
      const parts: unknown = JSON.parse(decodeURIComponent(id.slice("nsh-native:".length)));
      if (!Array.isArray(parts) || parts.length !== 4 || !parts.every((part) => typeof part === "string")) throw new Error("原生消息标识无效");
      const [owner, backend, agent, message] = parts as string[];
      return modules["oint-workbench"]["Workbench.nativeTranscriptText"](owner, backend, agent, message, offset, toolInput);
    }
    const found = [...model.messages.values()].flat().find((item) => item.id === id);
    const bytes = new TextEncoder().encode(found ? toolInput ? found.toolInput : found.text : "");
    return Promise.resolve(new TextDecoder().decode(bytes.slice(offset, offset + 128 * 1024), { stream: true }));
  };
  const modules = {
    "nsh": {
      // The ordinary headless renderer does not decode images; native coverage
      // verifies the real dimensions, loading and pixels without these stand-ins.
      "Image.getSize": async () => ({ width: 320, height: 200 }),
      "Image.prefetch": async () => {},
      "Clipboard.writeImage": async (source: string) => {
        model.clipboardImages.push(source);
        if (model.clipboardImageGate) await model.clipboardImageGate;
        if (model.clipboardImageError) throw new Error(model.clipboardImageError);
      },
      "Storage.getItem": async (key: string) => storage.get(key) ?? null,
      "Storage.setItem": async (key: string, value: string) => {
        storage.set(key, value);
        if (key.startsWith(UI_PREFERENCE_PREFIX)) uiPreferences.set(key.slice(UI_PREFERENCE_PREFIX.length), value);
      },
      "Storage.on": (_event: string, listener: (change: { key?: string | null; value?: string | null }) => void) => {
        const wrapped = (change: { key: string | null; value: string | null }) => listener(change);
        storageListeners.add(wrapped);
        return () => { storageListeners.delete(wrapped); };
      },
    },
    "nsh/desktop": {
      "FileDialog.openFolder": async (options: { title: string; buttonLabel: string }) => {
        model.pickerRequests.push(options);
        if (model.pickerError) throw new Error(model.pickerError);
        return model.pickerPath;
      },
    },
    "oint-workbench": {
      "Workbench.initialize": async () => { model.initializeRequests += 1; return snapshotOverview(); },
      "Workbench.changeStamp": () => { model.stampRequests += 1; return stamp(); },
      "Workbench.watch": (callback: ((stamp: ChangeStamp) => void) | null) => {
        model.watchRequests += 1;
        if (typeof callback !== "function") return () => {};
        listeners.add(callback);
        return () => { listeners.delete(callback); };
      },
      "Workbench.overview": async () => { model.overviewRequests += 1; return snapshotOverview(); },
      "Workbench.agentCatalog": async () => {
        model.catalogRequests += 1;
        await model.catalogGate;
        if (model.catalogError) throw new Error(model.catalogError);
        return model.catalog;
      },
      "Workbench.backendVersion": async (backend: string) => await model.versionGates.get(backend) ?? "v1.2.3",
      "Workbench.refreshAgents": async () => {
        model.catalogRefreshes += 1;
        await model.catalogGate;
        if (model.catalogError) throw new Error(model.catalogError);
        changed("catalog");
        return model.catalog;
      },
      "Workbench.backendModels": async (projectId: string, backend: string, selection: string, refresh: boolean) => {
        model.modelRequests.push({ projectId, backend, model: selection, refresh });
        const gate = model.modelGates.get(backend);
        if (gate) await gate;
        if (model.modelError) throw new Error(model.modelError);
        const agent = model.catalog.backends.find((item) => item.id === backend)!;
        const catalog = model.modelCatalogs.get(backend) ?? { models: agent.models, defaultModel: agent.defaultModel, defaultReasoningEffort: agent.defaultReasoningEffort };
        agent.models = catalog.models;
        if (!agent.defaultModel) agent.defaultModel = catalog.defaultModel;
        if (!agent.defaultReasoningEffort) agent.defaultReasoningEffort = catalog.defaultReasoningEffort;
        changed("catalog");
        return catalog;
      },
      "Workbench.sessionCommands": async (sessionId: string, refresh: boolean) => {
        const session = findSession(sessionId)!;
        model.commandRequests.push({ sessionId, backend: session.backend, refresh });
        const catalog = model.commandCatalogs.get(sessionId) ?? model.commandCatalogs.get(session.backend) ?? { commands: [], supported: false, notice: "" };
        const error = model.commandError;
        if (error) throw new Error(error);
        return catalog;
      },
      "Workbench.skills": async () => [...model.skills].sort((a, b) => Number(b.builtin) - Number(a.builtin) || a.name.localeCompare(b.name)),
      "Workbench.readSkill": async (id: string, path?: string | null) => {
        model.skillReads.push({ id, path: path ?? undefined });
        const skill = model.skills.find((entry) => entry.id === id);
        if (!skill) throw new Error("skill not found");
        const filePath = path || "SKILL.md";
        const content = filePath === "SKILL.md" ? model.skillBodies.get(skill.id) ?? `# ${skill.name}\n\n${skill.description}\n\nDetailed guidance for ${skill.name}.` : `# ${filePath}\n\nSupporting material.`;
        return { skill, path: filePath, content };
      },
      "Workbench.importSkill": async (sourcePath: string) => {
        const id = `skill-${model.skills.length + 1}`;
        const skill = { id, name: sourcePath.split(/[\\/]/).filter(Boolean).at(-1) ?? "imported-skill", description: "Imported workflow", builtin: false, enabled: true, files: ["SKILL.md", "references/guide.md"] };
        model.skills.push(skill);
        model.skillBodies.set(skill.id, "Imported skill instructions.");
        model.skillMutations.push("import");
        changed("catalog");
        return skill;
      },
      "Workbench.createSkill": async (name: string, description: string, content: string) => {
        const skill = { id: `skill-${model.skills.length + 1}`, name, description, builtin: false, enabled: true, files: ["SKILL.md"] };
        model.skills.push(skill);
        model.skillBodies.set(skill.id, content);
        model.skillMutations.push("create");
        changed("catalog");
        return skill;
      },
      "Workbench.copySkill": async (id: string, name: string, description: string, content: string) => {
        const skill = { id: `skill-${model.skills.length + 1}`, name, description, builtin: false, enabled: true, files: [...(model.skills.find((entry) => entry.id === id)?.files ?? ["SKILL.md"])] };
        model.skills.push(skill);
        model.skillBodies.set(skill.id, content);
        model.skillMutations.push("copy");
        changed("catalog");
        return skill;
      },
      "Workbench.updateSkill": async (id: string, name: string, description: string, content: string) => {
        const skill = model.skills.find((entry) => entry.id === id)!;
        Object.assign(skill, { name, description });
        model.skillBodies.set(skill.id, content);
        model.skillMutations.push("update");
        changed("catalog");
        return skill;
      },
      "Workbench.deleteSkill": async (id: string) => {
        model.skills = model.skills.filter((entry) => entry.id !== id);
        model.skillBodies.delete(id);
        model.skillMutations.push("delete");
        changed("catalog");
        return true;
      },
      "Workbench.setSkillEnabled": async (id: string, enabled: boolean) => {
        const skill = model.skills.find((entry) => entry.id === id)!;
        skill.enabled = enabled;
        model.skillMutations.push(enabled ? "enable" : "disable");
        changed("catalog");
        return skill;
      },
      "Workbench.configureBackend": async (backendId: string, enabled: boolean, path: string, defaultModel: string, launchMode: string, magpieExecutable: string) => {
        model.backendChanges.push({ backend: backendId, enabled, path, model: defaultModel });
        const backend = model.catalog.backends.find((item) => item.id === backendId)!;
          const autoDetected = path === "" && !backend.configuredPath && backend.available;
          const found = path.startsWith("C:/fixture/") || autoDetected;
          Object.assign(backend, { enabled, configuredPath: path, defaultModel, launchMode, magpieExecutable, available: found, executablePath: found ? (path || backend.executablePath) : "", status: found ? "available" : path ? "invalid" : "unavailable", error: !found && path ? "configured executable was not found as a file" : "" });
        changed("catalog");
        return model.catalog;
      },
      "Workbench.setDefaults": async (backend: string, permissionMode: string) => {
        model.defaultChanges.push({ backend, permissionMode });
        model.catalog.defaultBackend = backend;
        model.catalog.defaultPermissionMode = permissionMode;
        changed("catalog");
        return model.catalog;
      },
      "Workbench.configureSession": async (sessionId: string, backend: string, modelName: string, permissionMode: string, reasoningEffort: string, sessionMode?: string | null) => {
        const session = findSession(sessionId)!;
        if (session.archived) throw new Error("archived sessions are read-only");
        const nextMode = sessionMode ?? session.sessionMode ?? "default";
        model.sessionChanges.push({ sessionId, backend, model: modelName, permissionMode, reasoningEffort, sessionMode: nextMode });
        Object.assign(session, { backend, model: modelName, permissionMode, reasoningEffort, sessionMode: nextMode });
        changed();
        return session;
      },
      "Workbench.preferences": async () => {
        model.preferenceRequests += 1;
        return [...savedPreferences].map(([key, value]) => ({ key, value }));
      },

      "Workbench.setPreference": async (key: string, value: string) => {
        model.preferenceWrites.push({ key, value });
        if (model.preferenceWriteError) throw new Error(model.preferenceWriteError);
        savedPreferences.set(key, value);
        changed("preferences");
        return true;
      },
      "Workbench.builtinToolDefinition": async (name: string) => {
        model.toolDefinitionRequests.push(name);
        if (model.toolDefinitionError) throw new Error(model.toolDefinitionError);
        const definition = model.toolDefinitions.get(name) ?? {
          name,
          group: name === "oint_skills" ? "skills" : "swarm",
          description: `Original Agent definition for ${name}.`,
          inputSchema: { type: "object", properties: { action: { type: "string", enum: ["read", "write"] } }, additionalProperties: false },
          example: { op: "call", tool: name, input: { action: "read" } },
          router: { name: "oint_tools", description: "Use Oint tools.", inputSchema: { type: "object", properties: { op: { type: "string", enum: ["list", "describe", "call"] } }, required: ["op"] } },
        };
        return JSON.stringify(definition);
      },
      "Workbench.searchCredentialConfigured": async (provider: string) => model.searchCredentials.has(provider),
      "Workbench.setSearchCredential": async (provider: string, value: string) => { model.searchCredentials.set(provider, value); return true; },
      "Workbench.removeSearchCredential": async (provider: string) => { model.searchCredentials.delete(provider); return true; },
      "Workbench.addProject": async (path: string) => {
        const project: Project = {
          id: `project-${nextId++}`,
          name: path.split(/[\\/]/).filter(Boolean).at(-1) || path,
          path,
          icon: "folder",
        };
        model.overview.projects.push(project);
        changed();
        return project;
      },
      "Workbench.createSession": async (projectId: string) => createFixtureSession(projectId),
      "Workbench.updateProject": async (projectId: string, name: string, icon: string) => {
        const project = model.overview.projects.find((item) => item.id === projectId)!;
        project.name = name;
        project.icon = icon;
        changed();
        return project;
      },
      "Workbench.renameSession": async (sessionId: string, title: string) => {
        const session = findSession(sessionId)!;
        session.title = title;
        changed();
        return session;
      },
      "Workbench.removeProject": async (projectId: string) => {
        model.overview.projects = model.overview.projects.filter((item) => item.id !== projectId);
        model.overview.sessions = model.overview.sessions.filter((item) => item.projectId !== projectId);
        model.boards.delete(projectId);
        for (const owned of model.ownedSessions.values()) {
          if (owned.projectId === projectId) deleteOwned(owned.id);
        }
        changed();
        return true;
      },
      "Workbench.deleteSession": async (sessionId: string) => {
        model.overview.sessions = model.overview.sessions.filter((item) => item.id !== sessionId);
        for (const owned of model.ownedSessions.values()) {
          if (owned.ownerKind === "side" && owned.ownerId === sessionId) deleteOwned(owned.id);
        }
        model.messages.delete(sessionId);
        changed();
        return true;
      },
      "Workbench.archiveSession": async (sessionId: string, archived: boolean) => {
        const session = findSession(sessionId)!;
        session.archived = archived;
        for (const owned of model.ownedSessions.values()) {
          if (owned.ownerKind === "side" && owned.ownerId === sessionId) owned.archived = archived;
        }
        changed();
        return session;
      },
      "Workbench.listDirectory": async (_projectId: string, path: string) => {
        const entries = path === ""
          ? [
              { name: "README.md", path: "README.md", directory: false, link: false, bytes: 18 },
              { name: "screenshot.png", path: "screenshot.png", directory: false, link: false, bytes: 24 },
              { name: "src", path: "src", directory: true, link: false, bytes: 0 },
            ]
          : [{ name: "main.rs", path: `${path}/main.rs`, directory: false, link: false, bytes: 16 }];
        return { path, entries, truncated: false };
      },
      "Workbench.gitOverview": async () => {
        model.gitRequests++;
        await model.gitGate;
        if (model.gitError) throw new Error(model.gitError);
        return model.git;
      },
      "Workbench.gitPatch": async (_project: string, path: string, mode: string) => {
        model.patches.push(mode);
        return "--- a/" + path + "\n+++ b/" + path + "\n@@ -1 +1 @@\n-old\n+new\n";
      },
      "Workbench.gitStage": async (project: string, path: string, value: boolean) => {
        model.stages.push([project, path, value]);
        model.git = { ...model.git, files: model.git.files.map((file) => file.path === path ? {
          ...file, index: value ? "M" : " ", worktree: value ? " " : "M",
        } : file) };
        return model.git;
      },
      "Workbench.readFile": async (projectId: string, path: string) => {
        model.fileReads += 1;
        return {
          path,
          text: model.files.get(`${projectId}:${path}`) ?? `fixture file: ${path}`,
          bytes: 18,
          kind: "text",
          truncated: false,
        };
      },
      "Workbench.readImage": async (_projectId: string, _path: string) => {
        model.imageReads++;
        return model.imageSource;
      },
      "Workbench.readLocalImage": async (_projectId: string, _path: string) => {
        model.imageReads++;
        return model.imageSource;
      },
      "Workbench.importAttachment": async (name: string, mediaType: string, data: Uint8Array | Record<string, number>): Promise<Attachment> => {
        const bytes = data instanceof Uint8Array ? data : Uint8Array.from(Object.values(data));
        const hash = `sha256-${bytes.length}-${Array.from(bytes).reduce((sum, byte) => (sum * 31 + byte) >>> 0, 7).toString(16)}`;
        const attachment: Attachment = { id: `attachment-${hash}`, name, mediaType, size: bytes.length, hash };
        storedAttachments.set(hash, new Uint8Array(bytes));
        model.importedAttachments.push(attachment);
        return attachment;
      },
      "Workbench.readAttachment": async (attachment: Attachment) => {
        const bytes = storedAttachments.get(attachment.hash);
        if (!bytes) throw new Error("fixture attachment not found");
        return `data:${attachment.mediaType};base64,${Buffer.from(bytes).toString("base64")}`;
      },
      "Workbench.openLocalImage": async () => true,
      "Workbench.gitStageAll": async (_project: string, value: boolean) => {
        model.git = {
          ...model.git,
          files: model.git.files.map((file) => ({
            ...file,
            index: value ? "M" : " ",
            worktree: value ? " " : "M",
          })),
        };
        return model.git;
      },
      "Workbench.gitCommit": async (_project: string, _message: string, _amend: boolean) => {
        model.git = { ...model.git, files: [] };
        return model.git;
      },
      "Workbench.gitBranches": async () => ({
        local: [{ name: model.git.branch || "main", kind: "local", current: true, upstream: model.git.upstream || "", updatedAt: Date.now() }],
        remote: [],
        tags: [],
      }),
      "Workbench.gitCheckout": async (_project: string, name: string) => {
        model.git = { ...model.git, branch: name };
        return model.git;
      },
      "Workbench.gitCreateBranch": async (_project: string, name: string) => {
        model.git = { ...model.git, branch: name };
        return model.git;
      },
      "Workbench.gitSync": async () => model.git,
      "Workbench.terminalOpen": () => `term-${nextId++}`,
      "Workbench.terminalWrite": () => true,
      "Workbench.terminalResize": () => true,
      "Workbench.terminalClose": () => true,
      "Workbench.openProjectFolder": async (projectId: string) => {
        model.openedFolders.push(projectId);
        return true;
      },
      "Workbench.messages": async (sessionId: string, before?: number) => getPage(sessionId, before),
      "Workbench.nativeTranscriptPage": async (owner: string, backend: string, agent: string, before?: number) => {
        model.nativeTranscriptRequests.push({ owner, backend, agent, before });
        const native = [...model.collaborations.values()].flatMap((state) => state.nativeAgents ?? []).find((item) => item.owner === owner && item.backend === backend && item.id === agent);
        const all = (native?.messages ?? []).map((message, index) => ({
          ...message, sequence: index + 1, contentVersion: message.version,
          textBytes: new TextEncoder().encode(message.text).length, textTruncated: new TextEncoder().encode(message.text).length > 16 * 1024,
          text: new TextDecoder().decode(new TextEncoder().encode(message.text).slice(0, 16 * 1024), { stream: true }),
          toolInputBytes: new TextEncoder().encode(message.toolInput).length,
          toolInput: new TextDecoder().decode(new TextEncoder().encode(message.toolInput).slice(0, 16 * 1024), { stream: true }),
        }));
        const eligible = before == null ? all : all.filter((message) => message.sequence < before);
        const items = eligible.slice(-40);
        return { items, nextBefore: eligible.length > items.length ? items[0]?.sequence ?? null : null };
      },
      "Workbench.nativeTranscriptText": async (owner: string, backend: string, agent: string, message: string, offset: number, toolInput: boolean) => {
        model.nativeTranscriptReads.push({ message, offset, toolInput });
        const native = [...model.collaborations.values()].flatMap((state) => state.nativeAgents ?? []).find((item) => item.owner === owner && item.backend === backend && item.id === agent);
        const item = native?.messages?.find((item) => item.id === message);
        const bytes = new TextEncoder().encode(item ? toolInput ? item.toolInput : item.text : "");
        return new TextDecoder().decode(bytes.slice(offset, offset + 128 * 1024), { stream: true });
      },
      "Workbench.messageText": (id: string, offset: number) => readMockBody(id, offset, false),
      "Workbench.toolInput": (id: string, offset: number) => readMockBody(id, offset, true),
      "Workbench.collaborationState": async (sessionId: string) => {
        model.collaborationReads.push(sessionId);
        if (model.collaborationError) throw new Error(model.collaborationError);
        const state = model.collaborations.get(sessionId) ?? { root: sessionId, agents: [], nativeAgents: [], tasks: [], swarm: null, posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [] };
        return { ...state, nativeAgents: state.nativeAgents ?? [] };
      },
      "Workbench.persistentStatus": async (sessionId: string): Promise<PersistentStatus> => {
        model.persistentReads.push(sessionId);
        const existing = model.persistentStatuses.get(sessionId);
        if (existing) return existing;
        const session = model.overview.sessions.find((item) => item.id === sessionId);
        return fixtureProgress({ sessionMode: session?.sessionMode ?? "default", checkpointEnabled: session?.sessionMode === "persistent" });
      },
      "Workbench.resolveProgress": async (sessionId: string, source: string): Promise<PersistentStatus> => {
        model.progressResolutions.push({ sessionId, source });
        if (model.progressResolutionError) throw new Error(model.progressResolutionError);
        const state = model.persistentStatuses.get(sessionId);
        if (!state?.checkpointConflict || !state.checkpoint || !["todos", "checkpoint"].includes(source)) throw new Error("Invalid progress resolution");
        const todos = source === "todos" ? state.todos : [
          ...state.checkpoint.completed.map((content, index) => ({ id: "done-" + index, content, status: "completed" })),
          ...state.checkpoint.nextSteps.map((content, index) => ({ id: "next-" + index, content, status: "pending" })),
        ];
        const resolved = { ...state, checkpointConflict: false, checkpointStale: false, todosRecorded: true, todos };
        model.persistentStatuses.set(sessionId, resolved);
        return resolved;
      },
      "Workbench.collaborationAction": async (sessionId: string, tool: string, raw: string) => {
        model.collaborationRequests.push({ sessionId, tool, input: JSON.parse(raw) });
        if (model.collaborationError) throw new Error(model.collaborationError);
        return JSON.stringify({ text: "操作已接收" });
      },
      "Workbench.startTurn": async (sessionId: string, commandId: string, text: string) => startFixtureTurn(sessionId, commandId, text),
      "Workbench.startTurnWithAttachments": async (sessionId: string, commandId: string, text: string, attachments: Attachment[]) => startFixtureTurn(sessionId, commandId, text, attachments),
      "Workbench.answerApproval": async (sessionId: string, _approvalId: string, _turnId: string, answer: { choice: string }) => {
        const allow = answer.choice === "allow";
        model.approvals.set(sessionId, []);
        findSession(sessionId)!.status = allow ? "completed" : "failed";
        model.turns.set(sessionId, { activeTurnId: null, lastStatus: allow ? "completed" : "failed" });
        if (allow) append(sessionId, "assistant", "fixture: approved");
        changed();
        return true;
      },
      "Workbench.cancelTurn": async (sessionId: string, _turnId: string) => {
        findSession(sessionId)!.status = "cancelled";
        model.turns.set(sessionId, { activeTurnId: null, lastStatus: "cancelled" });
        changed();
        return true;
      },
      "Workbench.gitProbe": async (projectId: string): Promise<GitRepoProbe> => {
        const existing = model.gitProbes.get(projectId);
        if (existing) return existing;
        const project = model.overview.projects.find((item) => item.id === projectId);
        return { isGitRepo: true, unborn: false, gitRoot: project?.path ?? "", branch: model.git.branch || "main", headCommit: "abc1234", subprojectPrefix: "" };
      },
      "Workbench.gitInitRepository": async (projectId: string, _createInitialCommit: boolean): Promise<GitRepoProbe> => {
        const project = model.overview.projects.find((item) => item.id === projectId);
        const probe: GitRepoProbe = { isGitRepo: true, unborn: false, gitRoot: project?.path ?? "", branch: "main", headCommit: "init0001", subprojectPrefix: "" };
        model.gitProbes.set(projectId, probe);
        model.gitError = "";
        changed();
        return probe;
      },
      "Workbench.projectBoard": async (projectId: string) => snapshotBoard(readBoard(projectId)),
      "Workbench.projectBoardAction": async (projectId: string, input: BoardAction) => boardAction(projectId, input),
      "Workbench.openBoardConversation": async (projectId: string, taskId?: string | null) => {
        const board = readBoard(projectId);
        const task = taskId ? board.tasks.find((item) => item.id === taskId) : undefined;
        if (taskId && !task) throw new Error("Task not found");
        const existing = task ? task.sessionId : board.sessionId;
        if (existing) return findSession(existing)!;
        const parent = task && board.sessionId ? findSession(board.sessionId) : undefined;
        const session = createFixtureSession(projectId, task?.title ?? "看板会话", task ? "task" : "board", task?.id ?? projectId, parent);
        if (task) {
          task.sessionId = session.id;
          if (task.agent !== session.backend) Object.assign(session, { backend: task.agent, model: "", reasoningEffort: "" });
        } else board.sessionId = session.id;
        changed();
        return session;
      },
      "Workbench.openSideConversation": async (parentId: string) => {
        const parent = findSession(parentId);
        if (!parent || parent.ownerKind || parent.archived) throw new Error("Main session not available");
        return [...model.ownedSessions.values()].find((item) => item.ownerKind === "side" && item.ownerId === parentId)
          ?? createFixtureSession(parent.projectId, "侧边会话", "side", parentId, parent);
      },
      "Workbench.getSession": async (sessionId: string) => findSession(sessionId) ?? null,
      "Workbench.projectIndexStatus": async (projectId: string, _checkStale: boolean): Promise<ProjectIndexStatusView> => {
        return model.codeIndexes.get(projectId) ?? {
          projectId,
          state: "unindexed",
          indexed: false,
          totalFiles: 0,
          totalSymbols: 0,
          totalEdges: 0,
          totalLines: 0,
          dbBytes: 0,
          staleFiles: 0,
          lastIndexedAt: 0,
          lastDurationMs: 0,
          error: "",
          progress: null,
          languages: [],
        };
      },
      "Workbench.startProjectIndex": async (projectId: string, _full: boolean): Promise<ProjectIndexStatusView> => {
        const next: ProjectIndexStatusView = {
          projectId,
          state: "ready",
          indexed: true,
          totalFiles: 12,
          totalSymbols: 48,
          totalEdges: 30,
          totalLines: 980,
          dbBytes: 65536,
          staleFiles: 0,
          lastIndexedAt: Date.now(),
          lastDurationMs: 120,
          error: "",
          progress: null,
          languages: [{ language: "rust", files: 8, symbols: 32, lines: 700 }],
        };
        model.codeIndexes.set(projectId, next);
        changed("index");
        return next;
      },
      "Workbench.cancelProjectIndex": async (_projectId: string): Promise<boolean> => true,
      "Workbench.clearProjectIndex": async (projectId: string): Promise<ProjectIndexStatusView> => {
        const next: ProjectIndexStatusView = {
          projectId,
          state: "unindexed",
          indexed: false,
          totalFiles: 0,
          totalSymbols: 0,
          totalEdges: 0,
          totalLines: 0,
          dbBytes: 0,
          staleFiles: 0,
          lastIndexedAt: 0,
          lastDurationMs: 0,
          error: "",
          progress: null,
          languages: [],
        };
        model.codeIndexes.set(projectId, next);
        changed("index");
        return next;
      },
    },
  };
  return { model, modules, changed };
}

export async function openApp(setup?: (model: ReturnType<typeof fakeWorkbench>["model"]) => void) {
  const fake = fakeWorkbench();
  setup?.(fake.model);
  const app = await open("../App.tsx", {
    width: 1180,
    height: 780,
    platform: "windows",
    modules: fake.modules,
  });
  await app.waitFor("id:empty-state");
  return { app, model: fake.model, changed: fake.changed };
}

export async function openSkillDetailsFixture() {
  const fake = fakeWorkbench();
  const app = await open("./fixtures/skill-details.tsx", {
    width: 1080,
    height: 760,
    platform: "windows",
    modules: fake.modules,
  });
  await app.waitFor("id:skill-details-page");
  return { app, model: fake.model };
}

export async function createProjectAndSession(app: Awaited<ReturnType<typeof openApp>>["app"]) {
  await app.press("id:navigation-add-project");
  await app.waitFor("label:新建会话：project");
  await app.press("id:navigation-new-session-project-1");
  await app.waitFor("id:message-input");
}
