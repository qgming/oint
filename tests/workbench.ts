import { open } from "nsh/test";
import type { Attachment, GitOverview, AgentCatalog, Backend, ChangeStamp, CommandCatalog, Message, ModelCatalog, Overview, PersistentStatus, Project, Session, SessionPage } from "../src/workbench";
import { sessionDefaults } from "../src/configuration";
import type { CollaborationState } from "../src/collaboration/types";

export function fakeWorkbench() {
  const listeners = new Set<(stamp: ChangeStamp) => void>();
  let sequence = 1;
  let workspaceSequence = 1;
  let catalogSequence = 1;
  let globalSequence = 1;
  const sessionSequences = new Map<string, number>();
  let nextId = 1;
  let nextHomeSession = 1;
  // Tests assert the Chinese UI; production follows the device until a
  // language is chosen in Settings.
  const savedPreferences = new Map<string, string>([["language", "zh-CN"]]);
  const storedAttachments = new Map<string, Uint8Array>();
  const defaultBackends: Backend[] = [
    { id: "claude", label: "Claude", enabled: true, available: false, configuredPath: "", executablePath: "", status: "unavailable", error: "", defaultModel: "", defaultReasoningEffort: "", models: [], launchMode: "direct", magpieExecutable: "", detectedMagpiePath: "" },
    { id: "codex", label: "Codex", enabled: true, available: false, configuredPath: "", executablePath: "", status: "unavailable", error: "", defaultModel: "", defaultReasoningEffort: "", models: [], launchMode: "direct", magpieExecutable: "", detectedMagpiePath: "" },
    { id: "pi", label: "Pi", enabled: true, available: true, configuredPath: "", executablePath: "C:/fixture/pi.exe", status: "available", error: "", defaultModel: "", defaultReasoningEffort: "", models: [], launchMode: "direct", magpieExecutable: "", detectedMagpiePath: "" },
    { id: "antigravity", label: "Antigravity", enabled: true, available: false, configuredPath: "", executablePath: "", status: "unavailable", error: "", defaultModel: "", defaultReasoningEffort: "", models: [], launchMode: "direct", magpieExecutable: "", detectedMagpiePath: "" },
    { id: "opencode", label: "OpenCode", enabled: true, available: false, configuredPath: "", executablePath: "", status: "unavailable", error: "", defaultModel: "", defaultReasoningEffort: "", models: [], launchMode: "direct", magpieExecutable: "", detectedMagpiePath: "" },
  ];
  const model = {
    pickerPath: "C:/fixture/project",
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
    approvals: new Map<string, SessionPage["approvals"]>(),
    turns: new Map<string, { activeTurnId: string | null; lastStatus: string | null }>(),
    fileReads: 0,
    imageReads: 0,
    gitRequests: 0,
    gitGate: undefined as Promise<void> | undefined,
    gitError: "",
    git: { files: [], branch: "main", upstream: "", ahead: 0, behind: 0, detached: false, unborn: false, truncated: false } as GitOverview,
    patches: [] as string[],
    stages: [] as [string, string, boolean][],
    files: new Map<string, string>(),
    preferences: savedPreferences,
    searchCredentials: new Map<string, string>(),
    catalog: { backends: defaultBackends, defaultBackend: "claude", defaultPermissionMode: "ask-for-approval", executionMode: "native" } satisfies AgentCatalog,
    catalogGate: undefined as Promise<void> | undefined,
    catalogError: "",
    catalogRequests: 0,
    modelCatalogs: new Map<string, ModelCatalog>(),
    modelRequests: [] as { projectId: string; backend: string; model: string }[],
    modelError: "",
    commandCatalogs: new Map<string, CommandCatalog>(),
    commandRequests: [] as { sessionId: string; backend: string; refresh: boolean }[],
    commandError: "",
    turnBehavior: "complete",
    failNextStarts: 0,
    startRequests: [] as { sessionId: string; commandId: string; text: string; attachments: Attachment[] }[],
    importedAttachments: [] as Attachment[],
    catalogRefreshes: 0,
    backendChanges: [] as { backend: string; enabled: boolean; path: string; model: string }[],
    defaultChanges: [] as { backend: string; permissionMode: string }[],
    sessionChanges: [] as { sessionId: string; backend: string; model: string; permissionMode: string; reasoningEffort: string; sessionMode: string }[],
  };
  const stamp = (): ChangeStamp => ({ runtimeId: model.overview.runtimeId, sequence, workspaceSequence, catalogSequence, globalSequence, sessionSequences: [...sessionSequences].map(([sessionId, sequence]) => ({ sessionId, sequence })) });
  const changed = (scope: "workspace" | "catalog" | "preferences" = "workspace", sessionId?: string) => {
    sequence += 1;
    if (scope === "workspace") {
      workspaceSequence += 1;
      if (sessionId) sessionSequences.set(sessionId, workspaceSequence);
      else globalSequence += 1;
    }
    if (scope === "catalog") catalogSequence += 1;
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
      error: null,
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
      "Workbench.backendModels": async (projectId: string, backend: string, selection: string) => {
        model.modelRequests.push({ projectId, backend, model: selection });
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
        return catalog;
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
        savedPreferences.set(key, value);
        changed("preferences");
        return true;
      },
      "Workbench.searchCredentialConfigured": async (provider: string) => model.searchCredentials.has(provider),
      "Workbench.setSearchCredential": async (provider: string, value: string) => { model.searchCredentials.set(provider, value); return true; },
      "Workbench.removeSearchCredential": async (provider: string) => { model.searchCredentials.delete(provider); return true; },
      "Workbench.chooseDirectory": async () => model.pickerPath,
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
        changed();
        return true;
      },
      "Workbench.deleteSession": async (sessionId: string) => {
        model.overview.sessions = model.overview.sessions.filter((item) => item.id !== sessionId);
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
        return "data:image/png;base64,iVBORw0KGgo=";
      },
      "Workbench.readLocalImage": async (_projectId: string, _path: string) => {
        model.imageReads++;
        return "data:image/png;base64,iVBORw0KGgo=";
      },
      "Workbench.importAttachment": async (name: string, mediaType: string, data: string): Promise<Attachment> => {
        const hash = `sha256-${data.length}-${Array.from(data).reduce((sum, character) => (sum * 31 + character.charCodeAt(0)) >>> 0, 7).toString(16)}`;
        const attachment: Attachment = { id: `attachment-${hash}`, name, mediaType, size: Buffer.from(data, "base64").length, hash };
        storedAttachments.set(hash, new Uint8Array(Buffer.from(data, "base64")));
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
      "Workbench.openProjectFolder": async () => true,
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
        return {
          sessionMode: session?.sessionMode ?? "default",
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
          checkpoint: null,
          todos: [],
        };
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
    modules: fake.modules,
  });
  await app.waitFor("id:empty-state");
  return { app, model: fake.model, changed: fake.changed };
}

export async function createProjectAndSession(app: Awaited<ReturnType<typeof openApp>>["app"]) {
  await app.press("id:navigation-add-project");
  await app.waitFor("label:新建会话：project");
  await app.press("id:navigation-new-session-project-1");
  await app.waitFor("id:message-input");
}
