import { open } from "nsh/test";
import type { Attachment, GitOverview, GitRepoProbe, KanbanBoard, AgentCatalog, Backend, ChangeStamp, CommandCatalog, Message, ModelCatalog, Overview, PersistentStatus, Project, ProjectIndexStatusView, Session, SessionPage, SkillView } from "../src/workbench";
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
  const sessionSequences = new Map<string, number>();
  let nextId = 1;
  let nextHomeSession = 1;
  // Tests assert the Chinese UI; production follows the device until a
  // language is chosen in Settings.
  const savedPreferences = new Map<string, string>([["language", "zh-CN"]]);
  const storage = new Map<string, string>();
  const uiPreferences = new Map<string, string>();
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
    kanbanBoards: [] as KanbanBoard[],
    patches: [] as string[],
    stages: [] as [string, string, boolean][],
    openedFolders: [] as string[],
    files: new Map<string, string>(),
    preferences: savedPreferences,
    uiPreferences,
    storage,
    preferenceWrites: [] as { key: string; value: string }[],
    toolDefinitionRequests: [] as string[],
    toolDefinitions: new Map<string, Record<string, unknown>>(),
    toolDefinitionError: "",
    searchCredentials: new Map<string, string>(),
    catalog: { backends: defaultBackends, defaultBackend: "claude", defaultPermissionMode: "ask-for-approval", executionMode: "native" } satisfies AgentCatalog,
    catalogGate: undefined as Promise<void> | undefined,
    catalogError: "",
    catalogRequests: 0,
    modelCatalogs: new Map<string, ModelCatalog>(),
    modelRequests: [] as { projectId: string; backend: string; model: string; refresh: boolean }[],
    modelError: "",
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
  const stamp = (): ChangeStamp => ({ runtimeId: model.overview.runtimeId, sequence, workspaceSequence, catalogSequence, indexSequence, globalSequence, sessionSequences: [...sessionSequences].map(([sessionId, sequence]) => ({ sessionId, sequence })) });
  const changed = (scope: "workspace" | "catalog" | "index" | "preferences" = "workspace", sessionId?: string) => {
    sequence += 1;
    if (scope === "workspace") {
      workspaceSequence += 1;
      if (sessionId) sessionSequences.set(sessionId, workspaceSequence);
      else globalSequence += 1;
    }
    if (scope === "catalog") catalogSequence += 1;
    if (scope === "index") indexSequence += 1;
    model.overview.sequence = sequence;
    model.overview.workspaceSequence = workspaceSequence;
    model.overview.revision += 1;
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
  const createFixtureSession = (projectId: string, title = "新会话"): Session => {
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
      reasoningEffort: "",
    };
    model.overview.sessions.push(session);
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
    const session = model.overview.sessions.find((item) => item.id === sessionId)!;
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
    },
    "nsh/desktop": {
      "FileDialog.openFolder": async (options: { title: string; buttonLabel: string }) => {
        model.pickerRequests.push(options);
        if (model.pickerError) throw new Error(model.pickerError);
        return model.pickerPath;
      },
    },
    "oint-workbench": {
      "Workbench.initialize": async () => { model.initializeRequests += 1; return model.overview; },
      "Workbench.changeStamp": () => { model.stampRequests += 1; return stamp(); },
      "Workbench.watch": (callback: ((stamp: ChangeStamp) => void) | null) => {
        model.watchRequests += 1;
        if (typeof callback !== "function") return () => {};
        listeners.add(callback);
        return () => { listeners.delete(callback); };
      },
      "Workbench.overview": async () => { model.overviewRequests += 1; return model.overview; },
      "Workbench.agentCatalog": async () => {
        model.catalogRequests += 1;
        await model.catalogGate;
        if (model.catalogError) throw new Error(model.catalogError);
        return model.catalog;
      },
      "Workbench.backendVersion": async () => "v1.2.3",
      "Workbench.refreshAgents": async () => {
        model.catalogRefreshes += 1;
        await model.catalogGate;
        if (model.catalogError) throw new Error(model.catalogError);
        changed("catalog");
        return model.catalog;
      },
      "Workbench.backendModels": async (projectId: string, backend: string, selection: string, refresh: boolean) => {
        model.modelRequests.push({ projectId, backend, model: selection, refresh });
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
        const session = model.overview.sessions.find((item) => item.id === sessionId)!;
        model.commandRequests.push({ sessionId, backend: session.backend, refresh });
        const catalog = model.commandCatalogs.get(sessionId) ?? model.commandCatalogs.get(session.backend) ?? { commands: [], supported: false, notice: "" };
        const error = model.commandError;
        if (error) throw new Error(error);
        const managedSkills = model.skills.filter((skill) => skill.enabled).sort((a, b) => Number(b.builtin) - Number(a.builtin) || a.name.localeCompare(b.name)).map((skill) => ({
          name: skill.name, description: skill.description, argumentHint: "", insertText: "/" + skill.name, source: "oint-skill",
        }));
        return { ...catalog, commands: [...managedSkills, ...catalog.commands], supported: catalog.supported || managedSkills.length > 0 };
      },
      "Workbench.skills": async () => model.skills,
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
        const session = model.overview.sessions.find((item) => item.id === sessionId)!;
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
        const session = model.overview.sessions.find((item) => item.id === sessionId)!;
        session.title = title;
        changed();
        return session;
      },
      "Workbench.removeProject": async (projectId: string) => {
        model.overview.projects = model.overview.projects.filter((item) => item.id !== projectId);
        model.overview.sessions = model.overview.sessions.filter((item) => item.projectId !== projectId);
        model.kanbanBoards = model.kanbanBoards.filter((b) => b.projectId !== projectId);
        changed();
        return true;
      },
      "Workbench.deleteSession": async (sessionId: string) => {
        const ownedBoard = model.kanbanBoards.find((b) => b.orchestratorSessionId === sessionId);
        const removed = new Set([sessionId]);
        if (ownedBoard) {
          for (const stage of ownedBoard.stages) {
            for (const mod of stage.modules) removed.add(mod.sessionId);
          }
          model.kanbanBoards = model.kanbanBoards.filter((b) => b.id !== ownedBoard.id);
        }
        model.overview.sessions = model.overview.sessions.filter((item) => !removed.has(item.id));
        changed();
        return true;
      },
      "Workbench.archiveSession": async (sessionId: string, archived: boolean) => {
        const session = model.overview.sessions.find((item) => item.id === sessionId)!;
        session.archived = archived;
        changed();
        return session;
      },
      "Workbench.listDirectory": async (projectId: string, path: string) => {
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
      "Workbench.gitPatch": async (project: string, path: string, mode: string) => {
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
      "Workbench.readImage": async (projectId: string, path: string) => {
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
      "Workbench.answerApproval": async (sessionId: string, approvalId: string, turnId: string, answer: { choice: string }) => {
        const allow = answer.choice === "allow";
        model.approvals.set(sessionId, []);
        model.overview.sessions.find((item) => item.id === sessionId)!.status = allow ? "completed" : "failed";
        model.turns.set(sessionId, { activeTurnId: null, lastStatus: allow ? "completed" : "failed" });
        if (allow) append(sessionId, "assistant", "fixture: approved");
        changed();
        return true;
      },
      "Workbench.cancelTurn": async (sessionId: string, turnId: string) => {
        model.overview.sessions.find((item) => item.id === sessionId)!.status = "cancelled";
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
      "Workbench.listKanbanBoards": async (projectId?: string | null): Promise<KanbanBoard[]> => {
        return projectId ? model.kanbanBoards.filter((b) => b.projectId === projectId) : [...model.kanbanBoards];
      },
      "Workbench.getKanbanBoard": async (boardId: string): Promise<KanbanBoard> => {
        const board = model.kanbanBoards.find((b) => b.id === boardId);
        if (!board) throw new Error(`kanban board not found: ${boardId}`);
        return board;
      },
      "Workbench.createKanbanBoard": async (sessionId: string, title: string, description: string, autoFlow: boolean): Promise<KanbanBoard> => {
        const session = model.overview.sessions.find((item) => item.id === sessionId);
        if (!session || !session.projectId) throw new Error("当前会话未关联项目目录");
        const project = model.overview.projects.find((item) => item.id === session.projectId);
        const resolvedTitle = title.trim() || session.title || "项目看板";
        const probe = model.gitProbes.get(session.projectId);
        const hasGit = probe ? (probe.isGitRepo && !probe.unborn) : true;
        const now = Date.now();
        const board: KanbanBoard = {
          id: `board-${nextId++}`,
          projectId: session.projectId,
          projectName: project?.name ?? "",
          projectPath: project?.path ?? "",
          orchestratorSessionId: session.id,
          title: resolvedTitle,
          description,
          status: "planning",
          autoFlow,
          pauseReason: "",
          gitEnabled: false,
          baselineBranch: hasGit ? (probe?.branch || "main") : "",
          baselineCommit: hasGit ? (probe?.headCommit || "abc1234") : "",
          integrationBranch: "",
          integrationCwd: "",
          stages: [],
          events: [{ id: `ev-${nextId++}`, kind: "board_created", message: `已创建看板「${resolvedTitle}」`, stageId: "", moduleId: "", createdAt: now }],
          createdAt: now,
          updatedAt: now,
        };
        model.kanbanBoards.push(board);
        changed();
        return board;
      },
      "Workbench.updateKanbanBoard": async (boardId: string, title?: string | null, description?: string | null, autoFlow?: boolean | null): Promise<KanbanBoard> => {
        const board = model.kanbanBoards.find((b) => b.id === boardId)!;
        if (title != null) board.title = title;
        if (description != null) board.description = description;
        if (autoFlow != null) board.autoFlow = autoFlow;
        board.updatedAt = Date.now();
        changed();
        return board;
      },
      "Workbench.deleteKanbanBoard": async (boardId: string): Promise<boolean> => {
        const board = model.kanbanBoards.find((b) => b.id === boardId);
        if (board) {
          const moduleSessions = new Set(board.stages.flatMap((s) => s.modules.map((m) => m.sessionId)));
          model.overview.sessions = model.overview.sessions.filter((s) => !moduleSessions.has(s.id));
          model.kanbanBoards = model.kanbanBoards.filter((b) => b.id !== boardId);
        }
        changed();
        return true;
      },
      "Workbench.addKanbanStage": async (boardId: string, title: string, summary: string, checkCommand: string, pauseGate: boolean): Promise<KanbanBoard> => {
        const board = model.kanbanBoards.find((b) => b.id === boardId)!;
        board.stages.push({ id: `stage-${nextId++}`, index: board.stages.length + 1, title, summary, status: "pending", checkCommand, pauseGate, handoffBrief: "", snapshotRef: "", modules: [] });
        board.updatedAt = Date.now();
        changed();
        return JSON.parse(JSON.stringify(board)) as KanbanBoard;
      },
      "Workbench.updateKanbanStage": async (boardId: string, stageId: string, title?: string | null, summary?: string | null, checkCommand?: string | null, pauseGate?: boolean | null): Promise<KanbanBoard> => {
        const board = model.kanbanBoards.find((b) => b.id === boardId)!;
        const stage = board.stages.find((s) => s.id === stageId)!;
        if (title != null) stage.title = title;
        if (summary != null) stage.summary = summary;
        if (checkCommand != null) stage.checkCommand = checkCommand;
        if (pauseGate != null) stage.pauseGate = pauseGate;
        board.updatedAt = Date.now();
        changed();
        return JSON.parse(JSON.stringify(board)) as KanbanBoard;
      },
      "Workbench.deleteKanbanStage": async (boardId: string, stageId: string): Promise<KanbanBoard> => {
        const board = model.kanbanBoards.find((b) => b.id === boardId)!;
        board.stages = board.stages.filter((s) => s.id !== stageId);
        board.updatedAt = Date.now();
        changed();
        return JSON.parse(JSON.stringify(board)) as KanbanBoard;
      },
      "Workbench.addKanbanModule": async (boardId: string, stageId: string, title: string, prompt: string, cli?: string | null, modelName?: string | null, workspace?: string | null, readonly = false, blockedBy: string[] = []): Promise<KanbanBoard> => {
        const board = model.kanbanBoards.find((b) => b.id === boardId)!;
        const stage = board.stages.find((s) => s.id === stageId)!;
        const sess = createFixtureSession(board.projectId, title);
        if (cli) sess.backend = cli;
        stage.modules.push({
          id: `mod-${nextId++}`, key: `m-${nextId}`, stageId, sessionId: sess.id, title, prompt,
          cli: cli || sess.backend, model: modelName || "", workspace: workspace || "worktree",
          readonly, status: "pending", blockedBy, worktreeBranch: "", worktreeCwd: "",
          summary: "", error: "", conflictFiles: [], swarmActive: false, swarmMemberCount: 0, diff: null, updatedAt: Date.now(),
        });
        board.updatedAt = Date.now();
        changed();
        return JSON.parse(JSON.stringify(board)) as KanbanBoard;
      },
      "Workbench.updateKanbanModule": async (boardId: string, moduleId: string, title?: string | null, prompt?: string | null, cli?: string | null, modelName?: string | null, workspace?: string | null, readonly?: boolean | null): Promise<KanbanBoard> => {
        const board = model.kanbanBoards.find((b) => b.id === boardId)!;
        const mod = board.stages.flatMap((s) => s.modules).find((m) => m.id === moduleId)!;
        if (title != null) mod.title = title;
        if (prompt != null) mod.prompt = prompt;
        if (cli != null) mod.cli = cli;
        if (modelName != null) mod.model = modelName;
        if (workspace != null) mod.workspace = workspace;
        if (readonly != null) mod.readonly = readonly;
        board.updatedAt = Date.now();
        changed();
        return board;
      },
      "Workbench.deleteKanbanModule": async (boardId: string, moduleId: string): Promise<KanbanBoard> => {
        const board = model.kanbanBoards.find((b) => b.id === boardId)!;
        for (const stage of board.stages) {
          const target = stage.modules.find((m) => m.id === moduleId);
          if (target) {
            model.overview.sessions = model.overview.sessions.filter((s) => s.id !== target.sessionId);
            stage.modules = stage.modules.filter((m) => m.id !== moduleId);
          }
        }
        board.updatedAt = Date.now();
        changed();
        return board;
      },
      "Workbench.startKanbanBoard": async (boardId: string): Promise<KanbanBoard> => {
        const board = model.kanbanBoards.find((b) => b.id === boardId)!;
        board.status = "running";
        board.integrationBranch = `oint/board-${board.id}`;
        if (board.stages[0]) board.stages[0].status = "running";
        board.updatedAt = Date.now();
        changed();
        return board;
      },
      "Workbench.pauseKanbanBoard": async (boardId: string, reason: string): Promise<KanbanBoard> => {
        const board = model.kanbanBoards.find((b) => b.id === boardId)!;
        board.status = "paused";
        board.pauseReason = reason;
        board.updatedAt = Date.now();
        changed();
        return board;
      },
      "Workbench.resumeKanbanBoard": async (boardId: string): Promise<KanbanBoard> => {
        const board = model.kanbanBoards.find((b) => b.id === boardId)!;
        board.status = "running";
        board.pauseReason = "";
        board.updatedAt = Date.now();
        changed();
        return board;
      },
      "Workbench.retryKanbanModule": async (boardId: string, moduleId: string): Promise<KanbanBoard> => {
        const board = model.kanbanBoards.find((b) => b.id === boardId)!;
        const mod = board.stages.flatMap((s) => s.modules).find((m) => m.id === moduleId);
        if (mod) { mod.status = "queued"; mod.error = ""; mod.conflictFiles = []; }
        board.status = "running";
        board.updatedAt = Date.now();
        changed();
        return board;
      },
      "Workbench.approveKanbanStageGate": async (boardId: string, stageId: string): Promise<KanbanBoard> => {
        const board = model.kanbanBoards.find((b) => b.id === boardId)!;
        const stage = board.stages.find((s) => s.id === stageId);
        if (stage) stage.status = "completed";
        board.status = "running";
        board.updatedAt = Date.now();
        changed();
        return board;
      },
      "Workbench.mergeKanbanBoardToBaseline": async (boardId: string, _squash: boolean): Promise<KanbanBoard> => {
        const board = model.kanbanBoards.find((b) => b.id === boardId)!;
        board.status = "merged";
        board.updatedAt = Date.now();
        changed();
        return board;
      },
      "Workbench.kanbanGitOverview": async (_boardId: string): Promise<GitOverview> => model.git,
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

export async function openSkillDetailsFixture(skillId = "skill-3") {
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
