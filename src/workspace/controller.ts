import { batch, computed, effect, setColorScheme, signal, windowSize, type ListRef } from "nsh";
import { createInspector } from "../inspector/controller";
import type { ConfirmationTarget } from "../navigation/edit-dialogs";
import { createDrawerAnimator, type DrawerAnimator } from "../design/animated-panels";
import { DESKTOP_WIDTH, INSPECTOR, panelSizes, SIDEBAR } from "../design/layout";
import { applyTheme, readTheme } from "../design/theme";
import { isActive } from "../navigation/navigation";
import { fillLatestGap, latestWindow, olderWindow, refreshCachedActivity, type MessageWindow } from "../conversation/message-window";
import { seedPrewarmedCatalogs } from "../agents/models";
import { sessionDefaults } from "../configuration";
import { applyLanguage, LANGUAGE_PREFERENCE, languageRevision, shouldApplyStartupLanguage, t } from "../i18n";
import { reconcileOverview } from "./overview";
import { MAX_TOTAL_ATTACHMENT_BYTES, pasteAttachments, pickAttachments } from "../conversation/attachments";
import type { PasteEvent } from "nsh";
import {
  addProject, agentCatalog, archiveSession, changeStamp, chooseDirectory, configureSession, createSession,
  cancelTurn, deleteSession, hasWorkbenchChange, initialize, messages, openProjectFolder, overview, preferences, refreshAgents,
  removeProject, setPreference, startTurn, watch, type AgentCatalog,
  type Attachment, type ChangeStamp, type Overview, type Project, type Session,
} from "../workbench";

const EMPTY_OVERVIEW: Overview = { runtimeId: "", sequence: 0, workspaceSequence: 0, revision: 0, projects: [], sessions: [], collaboration: [] };
const EMPTY_CATALOG: AgentCatalog = { backends: [], defaultBackend: "claude", defaultPermissionMode: "ask-for-approval", executionMode: "native" };
const EMPTY = "";
const DRAFT_HOME_SESSION_ID = "draft-home";
const STALE_REFRESH = Symbol("stale-refresh");
type QueuedMessage = { id: string; text: string; attachments?: Attachment[]; status: "queued" | "sending" | "failed"; error?: string; commandId?: string };
type EditTarget = { kind: "project"; item: Project } | { kind: "session"; item: Session } | null;

export function createWorkspace() {
  const state = signal<Overview>(EMPTY_OVERVIEW);
  const catalog = signal<AgentCatalog>(EMPTY_CATALOG);
  const settingsOpen = signal(false);
  const selectedSession = signal(EMPTY);
  const selectedProject = signal(EMPTY);
  const search = signal(EMPTY);
  const searchOpen = signal(false);
  const draft = signal(EMPTY);
  const drafts = signal<Record<string, string>>({});
  const attachmentDrafts = signal<Record<string, Attachment[]>>({});
  const pickingSession = signal(EMPTY);
  const attachments = computed(() => attachmentDrafts()[selectedSession()] ?? []);
  const pickingAttachments = computed(() => !!selectedSession() && pickingSession() === selectedSession());
  const queued = signal<Record<string, QueuedMessage[]>>({});
  const pausedQueues = signal<Record<string, boolean>>({});
  const pendingCommands = signal<Record<string, { commandId: string; text: string; attachmentsKey: string; files: Attachment[] }[]>>({});
  let queueTask = false;
  const sidebarWidth = signal<number | undefined>(undefined);
  const inspectorWidth = signal<number | undefined>(undefined);
  const sidebarOpen = signal(true);
  const expanded = signal<Set<string>>(new Set());
  const pendingSession = signal<Session | null>(null);
  const archivedView = signal(false);
  const editTarget = signal<EditTarget>(null);
  const page = signal<MessageWindow | null>(null);
  const ready = signal(false);
  const languageReady = signal(false);
  const busy = signal(false);
  const configurationBusy = signal(false);
  const error = signal(EMPTY);
  const olderLoading = signal(false);
  const followingLatest = signal(true);
  let disposed = false;
  let refreshQueued = false;
  let overviewQueued = false;
  let messagesQueued = false;
  let workbenchMessagesPending = false;
  let refreshTask: Promise<void> | undefined;
  let refreshVersion = 0;
  const messageList = signal<ListRef | undefined>(undefined);
  let scrollLatestOnRefresh = true;
  let catalogRequest = 0;
  let errorClearTimer: ReturnType<typeof setTimeout> | undefined;
  let activityRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  let workbenchRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  let lastActivityRefresh = 0;
  let persistChain: Promise<void> = Promise.resolve();
  const touchedPreferences = new Set<string>();
  const pendingPreferences = new Map<string, string>();
  const invalidateMessageRequests = () => {
    refreshVersion += 1;
    olderLoading.set(false);
    if (activityRefreshTimer) clearTimeout(activityRefreshTimer);
    activityRefreshTimer = undefined;
    lastActivityRefresh = 0;
  };

  const projects = computed(() => state().projects);
  const sessions = computed(() => state().sessions);
  const projectIndex = computed(() => new Map(projects().map((item) => [item.id, item])));
  const sessionIndex = computed(() => new Map(sessions().map((item) => [item.id, item])));
  const selected = computed(() => sessionIndex().get(selectedSession())
    ?? (pendingSession()?.id === selectedSession() ? pendingSession()! : undefined));
  const currentProjectId = computed(() => selected()?.projectId ?? selectedProject());
  const currentProject = computed(() => projectIndex().get(currentProjectId()));
  const projectEdit = () => {
    const target = editTarget();
    return target?.kind === "project" ? target.item : null;
  };
  const sessionEdit = () => {
    const target = editTarget();
    return target?.kind === "session" ? target.item : null;
  };

  const showError = (reason: unknown) => {
    if (disposed) return;
    if (errorClearTimer) clearTimeout(errorClearTimer);
    error.set(reason instanceof Error ? reason.message : String(reason));
    errorClearTimer = setTimeout(() => { if (!disposed) error.set(EMPTY); }, 6000);
  };
  const commandId = (prefix: string) => prefix + "-" + Date.now() + "-" + Math.random().toString(36).slice(2);
  const persist = (key: string, value: string) => {
    // Keep preference writes ordered so an older resize cannot win a race.
    touchedPreferences.add(key);
    const scheduled = pendingPreferences.has(key);
    pendingPreferences.set(key, value);
    if (scheduled) return;
    persistChain = persistChain.then(async () => {
      const latest = pendingPreferences.get(key)!;
      pendingPreferences.delete(key);
      await setPreference(key, latest);
    }).catch(showError);
  };
  const sidebarAnimator = createDrawerAnimator(sidebarOpen);
  let inspectorAnimator!: DrawerAnimator;
  const inspector = createInspector(persist, (nextOpen) => inspectorAnimator.prepare(nextOpen));
  const { inspectorOpen, inspectorProject, selectFileProject } = inspector;
  inspectorAnimator = createDrawerAnimator(inspectorOpen);
  const fileProject = computed(() => projectIndex().get(inspectorProject()));
  const setSidebarOpen = (open: boolean) => {
    if (sidebarOpen() === open) return;
    sidebarAnimator.prepare(open);
    sidebarOpen.set(open);
    persist("sidebarOpen", String(open));
  };
  const resetSidebarWidth = () => {
    sidebarWidth.set(undefined);
    const fallback = Math.round(panelSizes(windowSize().width, sidebarOpen(), inspectorOpen()).sidebar);
    persist("sidebarWidth", String(fallback));
  };
  const resetInspectorWidth = () => {
    inspectorWidth.set(undefined);
    const fallback = Math.round(panelSizes(windowSize().width, sidebarOpen(), inspectorOpen()).inspector);
    persist("inspectorWidth", String(fallback));
  };
  const sizes = computed(() => panelSizes(windowSize().width, sidebarOpen(), inspectorOpen(), sidebarWidth(), inspectorWidth()));
  const confirmation = signal<ConfirmationTarget | null>(null);
  const confirmDelete = (session: Session) => confirmation.set({ kind: "delete", session });
  const confirmRemove = (project: Project) => confirmation.set({ kind: "remove-project", project });
  const saveExpanded = (value: Set<string>) => {
    expanded.set(value);
    persist("expandedProjects", JSON.stringify([...value]));
  };
  const saveDraft = (sessionId: string, value: string) => {
    if (selectedSession() === sessionId) draft.set(value);
    drafts.update((current) => ({ ...current, [sessionId]: value }));
  };
  const saveAttachments = (sessionId: string, value: Attachment[]) => {
    attachmentDrafts.update((current) => ({ ...current, [sessionId]: value }));
  };
  const sessionAvailable = (sessionId: string) => sessionId === DRAFT_HOME_SESSION_ID
    || state().sessions.some((session) => session.id === sessionId && !session.archived);
  const mergeAttachments = (existing: Attachment[], incoming: Attachment[]) => {
    const merged = [...new Map([...existing, ...incoming].map((attachment) => [attachment.id, attachment])).values()];
    if (merged.reduce((total, attachment) => total + attachment.size, 0) > MAX_TOTAL_ATTACHMENT_BYTES) throw new Error(t("workspace.error.attachmentTotal"));
    return merged;
  };
  const addAttachments = async () => {
    const id = selectedSession();
    if (!id || disposed || pickingSession() || selected()?.archived || busy() || configurationBusy()) return;
    pickingSession.set(id);
    try {
      const picked = await pickAttachments(attachmentDrafts()[id] ?? []);
      if (disposed || !sessionAvailable(id)) return;
      saveAttachments(id, mergeAttachments(attachmentDrafts()[id] ?? [], picked));
    } catch (reason) {
      if (!disposed && selectedSession() === id) showError(reason);
    } finally {
      if (!disposed && pickingSession() === id) pickingSession.set(EMPTY);
    }
  };
  const pasteAttachmentFiles = async (paste: PasteEvent, pasteMaxSize: number) => {
    const id = selectedSession();
    if (!id || disposed || pickingSession() || selected()?.archived || busy() || configurationBusy()) return;
    pickingSession.set(id);
    error.set(EMPTY);
    try {
      const existing = attachmentDrafts()[id] ?? [];
      const pasted = await pasteAttachments(existing, paste, pasteMaxSize);
      if (disposed || !sessionAvailable(id)) return;
      saveAttachments(id, mergeAttachments(existing, pasted));
    } catch (reason) {
      if (!disposed && selectedSession() === id) showError(reason);
    } finally {
      if (!disposed && pickingSession() === id) pickingSession.set(EMPTY);
    }
  };
  const removeAttachment = (attachmentId: string) => {
    const id = selectedSession();
    if (!id || selected()?.archived || busy() || pickingAttachments()) return;
    saveAttachments(id, (attachmentDrafts()[id] ?? []).filter((attachment) => attachment.id !== attachmentId));
  };
  const saveSelectedDraft = () => {
    const id = selectedSession();
    if (id) drafts.update((current) => ({ ...current, [id]: draft() }));
  };
  const acceptCatalog = (next: AgentCatalog) => {
    seedPrewarmedCatalogs(next);
    catalog.set(next);
  };
  const loadCatalog = async (refresh = false) => {
    const request = ++catalogRequest;
    try {
      const next = await (refresh ? refreshAgents() : agentCatalog());
      if (!disposed && request === catalogRequest) acceptCatalog(next);
    } catch (reason) {
      if (!disposed && request === catalogRequest) showError(reason);
    }
  };
  const chooseSession = (id: string) => {
    const session = state().sessions.find((item) => item.id === id) ?? (pendingSession()?.id === id ? pendingSession()! : undefined);
    if (!session) return;
    saveSelectedDraft();
    archivedView.set(session.archived);
    scrollLatestOnRefresh = true;
    followingLatest.set(true);
    selectedSession.set(id);
    selectedProject.set(session.projectId);
    selectFileProject(session.projectId);
    invalidateMessageRequests();
    page.set(null);
    draft.set(drafts()[id] ?? EMPTY);
    persist("selectedSession", id);
    void refresh(false);
  };

  // Coalesce watcher notifications into one reader and discard stale message pages.
  const refresh = (readOverview = true, readMessages = true): Promise<void> => {
    if (workbenchRefreshTimer) {
      clearTimeout(workbenchRefreshTimer);
      workbenchRefreshTimer = undefined;
      readOverview = true;
      readMessages ||= workbenchMessagesPending;
      workbenchMessagesPending = false;
    }
    refreshQueued = true;
    overviewQueued ||= readOverview;
    messagesQueued ||= readMessages;
    if (refreshTask) return refreshTask;
    refreshTask = (async () => {
      while (refreshQueued && !disposed) {
        refreshQueued = false;
        const needsOverview = overviewQueued;
        const needsMessages = messagesQueued;
        overviewQueued = false;
        messagesQueued = false;
        try {
          const requestedVersion = refreshVersion;
          const next = needsOverview ? await overview() : state();
          if (disposed) return;
          if (refreshVersion !== requestedVersion) { refreshQueued = true; overviewQueued ||= needsOverview; messagesQueued ||= needsMessages; continue; }
          batch(() => {
            if (needsOverview) state.set(reconcileOverview(state(), next));
            if (pendingSession() && next.sessions.some((item) => item.id === pendingSession()!.id)) pendingSession.set(null);
          });
          const id = selectedSession();
          const session = next.sessions.find((item) => item.id === id && item.archived === archivedView());
          if (!session) {
            if (id === DRAFT_HOME_SESSION_ID && pendingSession()?.id === id) {
              page.set(null);
              error.set(next.error || EMPTY);
              continue;
            }
            batch(() => {
              if (id) {
                selectedSession.set(EMPTY);
                persist("selectedSession", EMPTY);
              }
              page.set(null);
              error.set(next.error || EMPTY);
            });
            continue;
          }
          if (!needsMessages && page()?.sessionId === id && page()?.runtimeId === next.runtimeId) {
            error.set(next.error || EMPTY);
            continue;
          }
          const version = refreshVersion;
          const ensureCurrent = () => {
            if (disposed || selectedSession() !== id || refreshVersion !== version) throw STALE_REFRESH;
          };
          const incoming = await messages(id);
          ensureCurrent();
          const visible = page();
          const current = visible?.runtimeId === incoming.runtimeId && visible.sessionId === id ? visible : null;
          const readOlder = async (before: number) => {
            ensureCurrent();
            const older = await messages(id, before);
            ensureCurrent();
            if (older.runtimeId !== incoming.runtimeId || older.sessionId !== id) throw new Error(t("workspace.error.historyChanged"));
            return older;
          };
          let result = await fillLatestGap(incoming, current, readOlder);
          ensureCurrent();
          const received = new Set(result.items.map((item) => item.sequence));
          const pendingActivity = current?.items.some((item) => !received.has(item.sequence) && item.turnId === result.activeTurnId
            && item.role === "tool" && ["running", "queued", "pending", "dispatching", "input-available"].includes(item.toolStatus));
          const now = Date.now();
          const includeRunning = now - lastActivityRefresh >= 500;
          result = await refreshCachedActivity(result, current, readOlder, includeRunning);
          ensureCurrent();
          if (pendingActivity && includeRunning) lastActivityRefresh = now;
          if (pendingActivity && !includeRunning && !activityRefreshTimer) {
            activityRefreshTimer = setTimeout(() => {
              activityRefreshTimer = undefined;
              if (!disposed && selectedSession() === id && refreshVersion === version) void refresh(false);
            }, Math.max(1, 500 - (now - lastActivityRefresh)));
          }
          if (disposed) return;
          if (selectedSession() === id && refreshVersion === version && result.runtimeId === next.runtimeId && result.sessionId === id) {
            const previous = page();
            batch(() => {
              page.set(latestWindow(result, previous));
              error.set(next.error || EMPTY);
            });
            if (scrollLatestOnRefresh && followingLatest()) {
              setTimeout(() => {
                if (!disposed && selectedSession() === id && refreshVersion === version && followingLatest()) messageList()?.scrollToEnd({ animated: false });
              }, 0);
            }
            scrollLatestOnRefresh = false;
          } else { refreshQueued = true; messagesQueued = true; }
        } catch (reason) {
          if (reason === STALE_REFRESH) { refreshQueued = true; messagesQueued = true; continue; }
          showError(reason);
        }
      }
    })().finally(() => {
      refreshTask = undefined;
      if (refreshQueued && !disposed) void refresh(false);
    });
    return refreshTask;
  };
  const scheduleWorkbenchRefresh = (readMessages: boolean) => {
    workbenchMessagesPending ||= readMessages;
    if (disposed || workbenchRefreshTimer) return;
    workbenchRefreshTimer = setTimeout(() => {
      workbenchRefreshTimer = undefined;
      const needsMessages = workbenchMessagesPending;
      workbenchMessagesPending = false;
      if (!disposed) void refresh(true, needsMessages);
    }, 16);
  };

  effect(() => {
    let stop: (() => void) | undefined;
    initialize().then(async (initial) => {
      if (disposed) return;
      batch(() => { state.set(initial); ready.set(true); });
      let lastStamp: ChangeStamp = { runtimeId: initial.runtimeId, sequence: initial.sequence, workspaceSequence: initial.workspaceSequence, catalogSequence: 0, globalSequence: 0, sessionSequences: [] };
      try { lastStamp = { ...await Promise.resolve(changeStamp()), runtimeId: initial.runtimeId, workspaceSequence: initial.workspaceSequence }; } catch {}
      if (disposed) return;
      stop = watch((stamp) => {
        if (disposed) return;
        const workspaceChanged = hasWorkbenchChange(stamp, lastStamp);
        const catalogChanged = hasWorkbenchChange(stamp, lastStamp, "catalog");
        const sessionChanged = hasWorkbenchChange(stamp, lastStamp, { sessionId: selectedSession() });
        lastStamp = stamp;
        if (workspaceChanged) scheduleWorkbenchRefresh(sessionChanged);
        if (catalogChanged) void loadCatalog();
      }, "all");
      void loadCatalog();
      const startupLanguageRevision = languageRevision();
      const saved = await preferences().catch((reason) => { showError(reason); return []; });
      if (disposed) return;
      const values = new Map(saved.map(({ key, value }) => [key, value]));
      const storedWidth = Number(values.get("sidebarWidth"));
      const storedInspector = Number(values.get("inspectorWidth"));
      let ids: unknown;
      try { ids = JSON.parse(values.get("expandedProjects") || "[]"); } catch {}
      const storedSession = values.get("selectedSession") || EMPTY;
      const current = state();
      const initialSession = current.sessions.find((item) => item.id === storedSession && !item.archived)
        ?? current.sessions.reduce<Session | undefined>((latest, item) => !item.archived && !item.collaborationRootId
          && (!latest || item.updatedAt > latest.updatedAt) ? item : latest, undefined);
      batch(() => {
        if (shouldApplyStartupLanguage(startupLanguageRevision, touchedPreferences.has(LANGUAGE_PREFERENCE))) applyLanguage(values.get(LANGUAGE_PREFERENCE));
        languageReady.set(true);
        if (!touchedPreferences.has("sidebarWidth") && sidebarWidth() == null && storedWidth >= SIDEBAR.min && storedWidth <= SIDEBAR.max) sidebarWidth.set(storedWidth);
        if (!touchedPreferences.has("inspectorWidth") && inspectorWidth() == null && storedInspector >= INSPECTOR.min && storedInspector <= INSPECTOR.max) inspectorWidth.set(storedInspector);
        if (!touchedPreferences.has("sidebarOpen")) sidebarOpen.set(values.get("sidebarOpen") !== "false");
        if (!touchedPreferences.has("inspectorOpen") && inspector.panel() === "menu") inspectorOpen.set(values.has("inspectorOpen") ? values.get("inspectorOpen") !== "false" : windowSize().width >= DESKTOP_WIDTH);
        if (!touchedPreferences.has("expandedProjects") && Array.isArray(ids)) expanded.set(new Set(ids.filter((id): id is string => typeof id === "string")));
        if (!touchedPreferences.has("selectedSession") && !selectedSession() && !selectedProject() && !inspectorProject()) {
          inspectorProject.set(initialSession?.projectId ?? current.projects[0]?.id ?? EMPTY);
          if (initialSession) {
            selectedSession.set(initialSession.id);
            selectedProject.set(initialSession.projectId);
            draft.set(drafts()[initialSession.id] ?? EMPTY);
            if (storedSession !== initialSession.id) persist("selectedSession", initialSession.id);
          } else {
            const session = {
              id: DRAFT_HOME_SESSION_ID, projectId: EMPTY, title: t("workspace.newSession"), ...sessionDefaults(catalog()),
              reasoningEffort: "", executionMode: "native", status: "idle", createdAt: Date.now(), updatedAt: Date.now(), archived: false,
            };
            pendingSession.set(session);
            selectedSession.set(session.id);
            selectedProject.set(EMPTY);
            selectFileProject(EMPTY);
          }
        }
        if (!settingsOpen()) {
          applyTheme(readTheme(values));
          const appearance = values.get("appearance");
          if (appearance === "light" || appearance === "dark" || appearance === "system") setColorScheme(appearance);
        }
      });
      await refresh(false);
    }).catch((reason) => { if (!disposed) showError(reason); });
    return () => {
      disposed = true;
      if (errorClearTimer) clearTimeout(errorClearTimer);
      if (activityRefreshTimer) clearTimeout(activityRefreshTimer);
      if (workbenchRefreshTimer) clearTimeout(workbenchRefreshTimer);
      stop?.();
    };
  });

  const act = async (action: () => Promise<unknown>) => {
    if (!ready() || busy()) return;
    busy.set(true);
    error.set(EMPTY);
    try {
      await action();
      await refresh();
    } catch (reason) {
      showError(reason);
    } finally {
      if (!disposed) busy.set(false);
    }
  };
  const addProjectFromPicker = () => act(async () => {
    const path = await chooseDirectory();
    if (!path) return;
    const project = await addProject(path);
    selectedProject.set(project.id);
    selectFileProject(project.id);
    saveExpanded(new Set([...expanded(), project.id]));
  });
  const newSession = (projectId = EMPTY) => act(async () => {
    saveSelectedDraft();
    const session = await createSession(projectId);
    pendingSession.set(session);
    selectedProject.set(projectId);
    selectFileProject(projectId);
    selectedSession.set(session.id);
    archivedView.set(false);
    scrollLatestOnRefresh = true;
    followingLatest.set(true);
    draft.set(drafts()[session.id] ?? EMPTY);
    invalidateMessageRequests();
    page.set(null);
    persist("selectedSession", session.id);
    if (projectId) saveExpanded(new Set([...expanded(), projectId]));
  });
  const loadOlderMessages = async () => {
    const current = page();
    const cursor = current?.nextBefore;
    if (!current || cursor == null || olderLoading()) return;
    const id = selectedSession();
    const version = refreshVersion;
    olderLoading.set(true);
    try {
      const result = await messages(id, cursor);
      if (!disposed && selectedSession() === id && refreshVersion === version && result.runtimeId === current.runtimeId && result.sessionId === id) {
        const visible = page();
        if (visible && visible.items[0]?.sequence === current.items[0]?.sequence) page.set({ ...olderWindow(visible, result), atLatest: followingLatest() });
      }
    } catch (reason) {
      if (!disposed && selectedSession() === id && refreshVersion === version) showError(reason);
    } finally {
      if (refreshVersion === version) olderLoading.set(false);
    }
  };
  const returnToLatest = () => {
    scrollLatestOnRefresh = true;
    followingLatest.set(true);
    olderLoading.set(false);
    const current = page();
    if (current && !current.atLatest) page.set({ ...current, atLatest: true });
    messageList()?.scrollToEnd({ animated: false });
    void refresh(false);
  };
  const setFollowingLatest = (following: boolean) => {
    const changed = followingLatest() !== following;
    if (changed) followingLatest.set(following);
    const current = page();
    if (!current || current.atLatest === following) return;
    page.set({ ...current, atLatest: following });
    if (following && changed) void refresh(false);
  };
  const archiveOrRestore = (session: Session) => {
    if (isActive(session.status)) return;
    void act(async () => {
      await archiveSession(session.id, !session.archived);
      if (!session.archived && selectedSession() === session.id) {
        saveSelectedDraft();
        selectedSession.set(EMPTY);
        page.set(null);
        persist("selectedSession", EMPTY);
      }
    });
  };
  const remove = async (target: ConfirmationTarget) => {
    const projectId = target.kind === "remove-project" ? target.project.id : undefined;
    const ids = new Set(target.kind === "delete" ? [target.session.id, ...state().sessions.filter((item) => item.collaborationRootId === target.session.id).map((item) => item.id)]
      : state().sessions.filter((item) => item.projectId === projectId).map((item) => item.id));
    const removed = target.kind === "delete" ? await deleteSession(target.session.id) : await removeProject(target.project.id);
    if (!removed) throw new Error(t("workspace.error.deleteFailed"));
    drafts.update((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !ids.has(id))));
    attachmentDrafts.update((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !ids.has(id))));
    queued.update((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !ids.has(id))));
    pausedQueues.update((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !ids.has(id))));
    pendingCommands.update((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !ids.has(id))));
    if (ids.has(selectedSession())) {
      selectedSession.set(EMPTY);
      pendingSession.set(null);
      draft.set(EMPTY);
      page.set(null);
      persist("selectedSession", EMPTY);
    }
    if (projectId) {
      const remaining = state().projects.find((item) => item.id !== projectId)?.id ?? EMPTY;
      if (selectedProject() === projectId) selectedProject.set(remaining);
      if (inspectorProject() === projectId) selectFileProject(remaining);
      saveExpanded(new Set([...expanded()].filter((id) => id !== projectId)));
    }
    await refresh();
  };
  const openProjectFolderInShell = (projectId: string) => act(async () => { await openProjectFolder(projectId); });
  const openProjectEdit = (project: Project) => editTarget.set({ kind: "project", item: project });
  const openSessionRename = (session: Session) => editTarget.set({ kind: "session", item: session });
  const configureSelectedSession = async (backend: string, model: string, permissionMode: string, reasoningEffort = "", sessionMode?: string): Promise<boolean> => {
    let session = selected();
    if (!ready() || busy() || configurationBusy() || !session || session.archived) return false;
    configurationBusy.set(true);
    try {
      if (session.id === DRAFT_HOME_SESSION_ID) session = await materializeHomeSession();
      await configureSession(session.id, backend, model, permissionMode, reasoningEffort, sessionMode);
      await refresh();
      return true;
    } catch (reason) {
      if (!disposed && selectedSession() === session.id) showError(reason);
      return false;
    } finally {
      if (!disposed) configurationBusy.set(false);
    }
  };
  const materializeHomeSession = async () => {
    const session = await createSession(EMPTY);
    pendingSession.set(session);
    selectedSession.set(session.id);
    selectedProject.set(EMPTY);
    selectFileProject(EMPTY);
    saveDraft(session.id, draft());
    saveAttachments(session.id, attachmentDrafts()[DRAFT_HOME_SESSION_ID] ?? []);
    saveDraft(DRAFT_HOME_SESSION_ID, EMPTY);
    saveAttachments(DRAFT_HOME_SESSION_ID, []);
    archivedView.set(false);
    persist("selectedSession", session.id);
    invalidateMessageRequests();
    page.set(null);
    await refresh(true);
    return session;
  };
  const send = () => act(async () => {
    let id = selectedSession();
    const text = draft();
    let session = selected();
    let files = attachmentDrafts()[id] ?? [];
    const attachmentsKey = JSON.stringify(files);
    if (!id || session?.archived || (!text.trim() && !files.length) || pickingAttachments() || page()?.activeTurnId || isActive(session?.status ?? "")) return;
    if (id === DRAFT_HOME_SESSION_ID) {
      session = await materializeHomeSession();
      id = session.id;
      files = attachmentDrafts()[id] ?? [];
    }
    const pending = pendingCommands()[id] ?? [];
    const current = pending.find((entry) => entry.text === text && entry.attachmentsKey === attachmentsKey) ?? { commandId: commandId("ui"), text, attachmentsKey, files };
    pendingCommands.update((commands) => ({ ...commands, [id]: pending.some((entry) => entry.commandId === current.commandId) ? pending : [...pending, current] }));
    await startTurn(id, current.commandId, text, current.files);
    pendingCommands.update((commands) => ({ ...commands, [id]: (commands[id] ?? []).filter((entry) => entry.commandId !== current.commandId) }));
    if ((drafts()[id] ?? EMPTY) === text && JSON.stringify(attachmentDrafts()[id] ?? []) === attachmentsKey) {
      batch(() => { saveDraft(id, EMPTY); saveAttachments(id, []); });
    }
    if (selectedSession() === id && drafts()[id] === EMPTY) {
      scrollLatestOnRefresh = true;
      invalidateMessageRequests();
    }
  });
  const queueMessage = () => {
    const id = selectedSession();
    const text = draft();
    const files = attachmentDrafts()[id] ?? [];
    if (!id || (!text.trim() && !files.length) || pickingAttachments() || selected()?.archived || !isActive(selected()?.status ?? "")) return;
    batch(() => {
      queued.update((current) => ({ ...current, [id]: [...(current[id] ?? []), { id: commandId("queued"), text, attachments: files, status: "queued" }] }));
      saveDraft(id, EMPTY);
      saveAttachments(id, []);
    });
  };
  const editQueued = (message: { id: string; text: string; attachments?: Attachment[] }) => {
    const owner = Object.entries(queued()).find(([, messages]) => messages.some((item) => item.id === message.id));
    if (!owner) return;
    const [id] = owner;
    const current = drafts()[id] ?? EMPTY;
    const next = current && current !== message.text ? current + "\n\n" + message.text : current || message.text;
    try {
      const files = mergeAttachments(attachmentDrafts()[id] ?? [], message.attachments ?? []);
      batch(() => {
        saveDraft(id, next);
        saveAttachments(id, files);
        queued.update((messages) => ({ ...messages, [id]: (messages[id] ?? []).filter((item) => item.id !== message.id) }));
      });
    } catch (reason) { showError(reason); }
  };
  const removeQueued = (messageId: string) => {
    const owner = Object.entries(queued()).find(([, messages]) => messages.some((item) => item.id === messageId));
    if (!owner) return;
    const [id] = owner;
    queued.update((messages) => ({ ...messages, [id]: (messages[id] ?? []).filter((item) => item.id !== messageId) }));
  };
  const retryQueued = (messageId: string) => {
    const owner = Object.entries(queued()).find(([, messages]) => messages.some((item) => item.id === messageId));
    if (!owner) return;
    const [id] = owner;
    queued.update((messages) => ({ ...messages, [id]: (messages[id] ?? []).map((item) => item.id === messageId && item.status === "failed" ? { ...item, status: "queued", error: "" } : item) }));
  };
  const resumeQueued = () => {
    const id = selectedSession();
    if (!id || selected()?.archived) return;
    pausedQueues.update((current) => ({ ...current, [id]: false }));
  };
  const cancelActiveTurn = () => act(async () => {
    const current = page();
    if (!current?.activeTurnId || current.sessionId !== selectedSession()) return;
    pausedQueues.update((queues) => ({ ...queues, [current.sessionId]: true }));
    await cancelTurn(current.sessionId, current.activeTurnId);
    await refresh();
  });
  const runQueued = async (id: string, item: QueuedMessage) => {
    if (queueTask || disposed) return;
    const session = state().sessions.find((entry) => entry.id === id);
    if (!id || selectedSession() !== id || page()?.sessionId !== id || page()?.activeTurnId || !session || session.archived || isActive(session.status) || pausedQueues()[id] || item.status !== "queued") return;
    queueTask = true;
    const command = item.commandId ?? commandId("queue");
    queued.update((current) => ({ ...current, [id]: (current[id] ?? []).map((entry) => entry.id === item.id ? { ...entry, commandId: command, status: "sending", error: "" } : entry) }));
    busy.set(true);
    error.set(EMPTY);
    try {
      const currentSession = state().sessions.find((entry) => entry.id === id);
      if (!currentSession || currentSession.archived || selectedSession() !== id || page()?.sessionId !== id || page()?.activeTurnId || isActive(currentSession.status)) throw new Error(t("workspace.error.stateChanged"));
      await startTurn(id, command, item.text, item.attachments ?? []);
      queued.update((current) => ({ ...current, [id]: (current[id] ?? []).filter((entry) => entry.id !== item.id) }));
      if (selectedSession() === id) {
        scrollLatestOnRefresh = true;
        invalidateMessageRequests();
      }
      await refresh();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      queued.update((current) => ({ ...current, [id]: (current[id] ?? []).map((entry) => entry.id === item.id ? { ...entry, commandId: command, status: "failed", error: message } : entry) }));
      if (selectedSession() === id) showError(reason);
    } finally {
      queueTask = false;
      if (!disposed) busy.set(false);
    }
  };
  const waitForTurnToStop = async (id: string) => {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      await refresh();
      const current = page();
      if (current?.sessionId === id && !current.activeTurnId && !isActive(state().sessions.find((entry) => entry.id === id)?.status ?? "")) return;
      await new Promise<void>((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(t("workspace.error.stillStopping"));
  };
  const sendQueuedNow = async (messageId: string) => {
    if (queueTask || disposed) return;
    const id = selectedSession();
    const item = queued()[id]?.find((entry) => entry.id === messageId);
    const session = state().sessions.find((entry) => entry.id === id);
    if (!id || !item || item.status === "sending" || !session || session.archived) return;
    queueTask = true;
    busy.set(true);
    error.set(EMPTY);
    const command = item.commandId ?? commandId("queue");
    queued.update((current) => ({ ...current, [id]: (current[id] ?? []).map((entry) => entry.id === messageId ? { ...entry, commandId: command, status: "sending", error: "" } : entry) }));
    try {
      const activeTurnId = page()?.sessionId === id ? page()?.activeTurnId : null;
      if (activeTurnId) {
        const cancelled = await cancelTurn(id, activeTurnId);
        if (!cancelled) throw new Error(t("workspace.error.stopFailed"));
        await waitForTurnToStop(id);
      } else {
        await refresh();
      }
      const currentSession = state().sessions.find((entry) => entry.id === id);
      if (!currentSession || currentSession.archived || selectedSession() !== id || page()?.sessionId !== id || page()?.activeTurnId || isActive(currentSession.status)) {
        throw new Error(t("workspace.error.stillProcessing"));
      }
      await startTurn(id, command, item.text, item.attachments ?? []);
      queued.update((current) => ({ ...current, [id]: (current[id] ?? []).filter((entry) => entry.id !== messageId) }));
      if (selectedSession() === id) {
        scrollLatestOnRefresh = true;
        invalidateMessageRequests();
      }
      await refresh();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      queued.update((current) => ({ ...current, [id]: (current[id] ?? []).map((entry) => entry.id === messageId ? { ...entry, commandId: command, status: "failed", error: message } : entry) }));
      if (selectedSession() === id) showError(reason);
    } finally {
      queueTask = false;
      if (!disposed) busy.set(false);
    }
  };
  effect(() => {
    const id = selectedSession();
    const currentPage = page();
    const item = queued()[id]?.[0];
    if (!id || currentPage?.sessionId !== id || currentPage.activeTurnId || !item || item.status !== "queued" || selected()?.archived || pausedQueues()[id] || busy()) return;
    queueMicrotask(() => { void runQueued(id, item); });
  });

  return {
    state, projects, sessions, selected, currentProject, currentProjectId, selectedSession, selectedProject, expanded, languageReady,
    inspector, fileProject, sizes, sidebarOpen, setSidebarOpen, sidebarWidth, inspectorWidth,
    sidebarAnimator, inspectorAnimator, resetSidebarWidth, resetInspectorWidth, persist, search, searchOpen, archivedView,
    selectFileProject, saveExpanded, chooseSession, newSession, archiveOrRestore, addProjectFromPicker,
    openProjectFolderInShell, openProjectEdit, openSessionRename, editTarget, sessionEdit, projectEdit, confirmation,
    confirmDelete, confirmRemove, remove, settingsOpen, catalog, acceptCatalog, configureSelectedSession,
    page, olderLoading, followingLatest, setFollowingLatest, loadOlderMessages, returnToLatest, messageList, draft, saveDraft, send,
    attachments, pickingAttachments, addAttachments, pasteAttachmentFiles, removeAttachment,
    queued: () => queued()[selectedSession()] ?? [], queuePaused: () => pausedQueues()[selectedSession()] ?? false,
    queueMessage, editQueued, removeQueued, retryQueued, resumeQueued, cancelActiveTurn, sendQueuedNow,
    busy, configurationBusy, error, act, refresh,
  };
}
