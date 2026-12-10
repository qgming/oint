import {
  ChartColumn,
  ChevronRight,
  FolderOpen,
  FolderPlus,
  LoaderCircle,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Search,
  Settings,
  TerminalSquare,
  X,
} from "lucide-react";
import { motion } from "motion/react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/renderer/components/ui/button";
import { Input } from "@/renderer/components/ui/input";
import { Toaster } from "@/renderer/components/ui/sonner";
import { TooltipProvider } from "@/renderer/components/ui/tooltip";
import {
  instantTransition,
  MotionProvider,
  sidebarOverlayTransition,
  useMotionPreference,
} from "@/renderer/lib/motion";
import { UILocaleProvider } from "@/renderer/lib/ui-locale";
import { DEFAULT_PERMISSION_MODE } from "@/shared/permissions";
import type { ThemeMode } from "@/shared/themes";
import {
  backendCommandCatalogIdentity,
  backendOptionsCatalogIdentity,
  type WorkbenchApi,
  type WorkbenchProject,
  type WorkbenchSession,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import { AgentIcon } from "./AgentIcon";
import { SidebarUpdate, useAppUpdates } from "./AppUpdates";
import { readWorkbenchAppearance, rememberWorkbenchAppearance } from "./appearance";
import {
  preloadBackendCommands,
  syncBackendCommands,
  updateBackendCommands,
} from "./BackendCommands";
import { preloadBackendOptions, syncBackendOptions, updateBackendOptions } from "./BackendOptions";
import { Conversation, type ConversationDraft } from "./Conversation";
import { Modal } from "./Modal";
import { ProjectDialog } from "./ProjectDialog";
import { ProjectFolder } from "./ProjectFolder";
import {
  afterWorkspacePaint,
  flushRendererPerformance,
  recordRendererPerformance,
} from "./performance";
import { ResizableSidebar } from "./ResizableSidebar";
import { type InspectorSurface, type InspectorTab, RightSidebar } from "./RightSidebar";
import { SessionHistory } from "./SessionHistory";
import { SessionStatus } from "./SessionStatus";
import { SettingsDialog } from "./SettingsDialog";
import { emptyProjectSessions, indexProjectSessions, isSidebarSession } from "./sessionGroups";
import { isActive, strings } from "./strings";
import {
  type InspectorSelection,
  inspectorSelectionId,
  nativeAgents,
  SubagentNavigationContext,
} from "./subagents";
import { UsageStatsDialog } from "./UsageStats";
import { useWorkbenchTheme } from "./useWorkbenchTheme";
import { WindowControls } from "./WindowControls";
import { WorkspaceStartup } from "./WorkspaceStartup";
import "./workbench.css";

const MemoizedConversation = memo(Conversation);

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readSelection(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function recentSession(sessions: WorkbenchSession[], projectId: string | null) {
  return sessions.reduce<WorkbenchSession | undefined>((latest, item) => {
    if (!isSidebarSession(item)) return latest;
    if (!latest) return item;
    const inProject = item.projectId === projectId;
    const latestInProject = latest.projectId === projectId;
    return (inProject && !latestInProject) ||
      (inProject === latestInProject && item.updatedAt > latest.updatedAt)
      ? item
      : latest;
  }, undefined);
}

function readExpandedProjects() {
  try {
    const saved: unknown = JSON.parse(readSelection("oint.workbench.expandedProjects") ?? "[]");
    return new Set<string>(
      Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : [],
    );
  } catch {
    return new Set<string>();
  }
}

type Confirmation =
  | { kind: "rename"; session: WorkbenchSession }
  | { kind: "delete"; session: WorkbenchSession }
  | { kind: "remove-project"; project: WorkbenchProject };

type ProjectEditor = { kind: "add" } | { kind: "edit"; project: WorkbenchProject };

function Workspace({
  api,
  snapshot,
  themeMode,
}: {
  api: WorkbenchApi;
  snapshot: WorkbenchSnapshot;
  themeMode: ThemeMode;
}) {
  const text = strings(snapshot.settings.language);
  const update = useAppUpdates(api);
  const reducedMotion = useMotionPreference();
  const contentHeader = useRef<HTMLDivElement>(null);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    readSelection("oint.workbench.session"),
  );
  // A freshly created session renders immediately even before the host snapshot
  // that contains it arrives; otherwise the selection effect falls back to an
  // older conversation and the new one never opens.
  const [pendingSession, setPendingSession] = useState<WorkbenchSession | null>(null);
  const [projectId, setProjectId] = useState<string | null>(() =>
    readSelection("oint.workbench.project"),
  );
  const [sidebar, setSidebar] = useState(true);
  const showSidebarButton = useRef<HTMLButtonElement>(null);
  const hideSidebarButton = useRef<HTMLButtonElement>(null);
  const restoreSidebarFocus = useRef(false);
  const setSidebarOpen = useCallback((open: boolean) => {
    restoreSidebarFocus.current = !!document.activeElement?.closest(
      ".wb-sidebar-shell, .wb-sidebar-frame, .wb-sidebar-toggle, .wb-sidebar-scrim, .wb-menu-content",
    );
    if (!open) setOpenMenu(null);
    setSidebar(open);
  }, []);
  const [query, setQuery] = useState("");
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const projectSessions = useMemo(
    () => indexProjectSessions(snapshot.sessions, normalizedQuery),
    [snapshot.sessions, normalizedQuery],
  );
  const [searchOpen, setSearchOpen] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const [expandedProjects, setExpandedProjects] = useState(readExpandedProjects);
  useEffect(() => {
    try {
      localStorage.setItem(
        "oint.workbench.expandedProjects",
        JSON.stringify([...expandedProjects]),
      );
    } catch {
      /* Folder preferences are optional when storage is unavailable. */
    }
  }, [expandedProjects]);
  const [settings, setSettings] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [projectEditor, setProjectEditor] = useState<ProjectEditor | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [rename, setRename] = useState("");
  const renameInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [confirmationError, setConfirmationError] = useState("");
  const [error, setError] = useState("");
  const [drafts, setDrafts] = useState<Record<string, ConversationDraft>>({});
  const session =
    snapshot.sessions.find((item) => item.id === selectedId && item.archivedAt === undefined) ??
    (pendingSession?.id === selectedId && !snapshot.sessions.some((item) => item.id === selectedId)
      ? pendingSession
      : undefined) ??
    recentSession(snapshot.sessions, projectId);
  const activeSessionId = session?.id ?? null;
  const sessionSwitch = useRef<{ id: string; started: number } | undefined>(undefined);
  const visibleMessages = useMemo(
    () => (api.performanceEnabled ? (session?.messages.length ?? 0) : 0),
    [api.performanceEnabled, session],
  );
  useLayoutEffect(() => {
    const pending = sessionSwitch.current;
    if (!api.performanceEnabled || !pending || pending.id !== activeSessionId) return;
    return afterWorkspacePaint(() => {
      if (sessionSwitch.current !== pending) return;
      sessionSwitch.current = undefined;
      recordRendererPerformance(api, {
        name: "renderer.session.switch_paint",
        durationMs: performance.now() - pending.started,
        dimensions: { messages: visibleMessages },
      });
    });
  }, [api, activeSessionId, visibleMessages]);
  const sidebarSessionId =
    session?.teamLeadSessionId ??
    (session?.teamRole === "teammate"
      ? (snapshot.teams.find((team) => team.id === session.teamId)?.leadSessionId ??
        activeSessionId)
      : activeSessionId);
  const project =
    snapshot.projects.find((item) => item.id === (session?.projectId ?? projectId)) ??
    snapshot.projects[0];
  const activeProjectId = project?.id ?? null;
  const checkingAgents = snapshot.backends.some(
    (backend) => backend.detecting && snapshot.settings.backends[backend.id].enabled !== false,
  );
  // Conversations that finished while the user was elsewhere in the workspace.
  const [unread, setUnread] = useState<ReadonlySet<string>>(() => new Set());
  const previousStatuses = useRef<Map<string, WorkbenchSession["status"]>>(new Map());
  useEffect(() => {
    const previous = previousStatuses.current;
    const next = new Map<string, WorkbenchSession["status"]>();
    const finished: string[] = [];
    for (const item of snapshot.sessions) {
      if (item.archivedAt !== undefined) continue;
      next.set(item.id, item.status);
      const before = previous.get(item.id);
      if (before && isActive(before) && !isActive(item.status) && item.id !== activeSessionId)
        finished.push(item.id);
    }
    previousStatuses.current = next;
    if (finished.length === 0) return;
    setUnread((current) => {
      const updated = new Set(current);
      for (const id of finished) updated.add(id);
      return updated;
    });
  }, [snapshot.sessions, activeSessionId]);
  useEffect(() => {
    if (!activeSessionId) return;
    setUnread((current) => {
      if (!current.has(activeSessionId)) return current;
      const updated = new Set(current);
      updated.delete(activeSessionId);
      return updated;
    });
  }, [activeSessionId]);
  const [inspectorOpen, setInspectorOpen] = useState(() => {
    const saved = readSelection("oint.workbench.inspectorOpen");
    return saved === null ? window.innerWidth >= 1100 : saved === "true";
  });
  const inspectorToggle = useRef<HTMLButtonElement>(null);
  const [inspectorViews, setInspectorViews] = useState<
    Record<
      string,
      {
        tab: InspectorTab;
        surfaces: InspectorSurface[];
        selection: InspectorSelection | null;
        opened: InspectorSelection[];
      }
    >
  >({});
  const inspectorOwnerId = activeSessionId ?? "";
  const inspectorView = inspectorViews[inspectorOwnerId];
  const inspectorTab = inspectorView?.tab ?? "menu";
  const inspectorSelection = inspectorView?.selection ?? null;
  const inspect = useCallback(
    (selection: InspectorSelection | null) => {
      const owner =
        selection?.kind === "native"
          ? snapshot.sessions.find((item) => item.id === selection.sessionId)
          : undefined;
      const entry =
        owner && selection?.kind === "native"
          ? nativeAgents(owner).find(
              (item) =>
                item.id === selection.toolId ||
                item.tools.some((tool) => tool.id === selection.toolId),
            )
          : undefined;
      const target =
        entry && selection?.kind === "native" ? { ...selection, toolId: entry.id } : selection;
      setInspectorViews((views) => {
        const opened = views[inspectorOwnerId]?.opened ?? [];
        const surfaces = views[inspectorOwnerId]?.surfaces ?? [];
        return {
          ...views,
          [inspectorOwnerId]: {
            tab: "agents",
            surfaces: !target && !surfaces.includes("agents") ? [...surfaces, "agents"] : surfaces,
            selection: target,
            opened:
              target &&
              !opened.some((item) => inspectorSelectionId(item) === inspectorSelectionId(target))
                ? [...opened, target]
                : opened,
          },
        };
      });
      setInspectorOpen(true);
    },
    [inspectorOwnerId, snapshot.sessions],
  );
  const closeInspector = useCallback(() => {
    if (document.activeElement?.closest(".wb-inspector-frame, .wb-inspector-scrim"))
      inspectorToggle.current?.focus();
    setInspectorOpen(false);
  }, []);
  const openDiff = useCallback(() => {
    setInspectorViews((views) => {
      const view = views[inspectorOwnerId] ?? {
        tab: "menu",
        surfaces: [],
        selection: null,
        opened: [],
      };
      return {
        ...views,
        [inspectorOwnerId]: {
          ...view,
          tab: "diff",
          surfaces: view.surfaces.includes("diff") ? view.surfaces : [...view.surfaces, "diff"],
        },
      };
    });
    setInspectorOpen(true);
  }, [inspectorOwnerId]);
  const openGit = useCallback(() => {
    setInspectorViews((views) => {
      const view = views[inspectorOwnerId] ?? {
        tab: "menu",
        surfaces: [],
        selection: null,
        opened: [],
      };
      return {
        ...views,
        [inspectorOwnerId]: {
          ...view,
          tab: "git",
          surfaces: view.surfaces.includes("git") ? view.surfaces : [...view.surfaces, "git"],
        },
      };
    });
    setInspectorOpen(true);
  }, [inspectorOwnerId]);
  const openTeam = useCallback((ownerId: string) => {
    setInspectorViews((views) => {
      const view = views[ownerId] ?? { tab: "menu", surfaces: [], selection: null, opened: [] };
      return {
        ...views,
        [ownerId]: {
          ...view,
          tab: "team",
          surfaces: view.surfaces.includes("team") ? view.surfaces : [...view.surfaces, "team"],
        },
      };
    });
    setInspectorOpen(true);
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem("oint.workbench.inspectorOpen", String(inspectorOpen));
    } catch {
      /* Optional layout preference. */
    }
  }, [inspectorOpen]);
  useEffect(() => {
    const preferred =
      session?.pendingConfiguration?.backend ??
      session?.backend ??
      snapshot.settings.defaultBackend;
    const enabled = snapshot.backends.filter(
      (backend) =>
        backend.available &&
        backend.path &&
        snapshot.settings.backends[backend.id].enabled !== false,
    );
    const backend =
      enabled.find((item) => item.id === preferred) ?? (!session?.id ? enabled[0] : undefined);
    if (!backend) return;
    // Warm only the current CLI. Switching agents loads that agent on demand,
    // without launching every integration while the workspace is opening.
    void preloadBackendOptions(
      api,
      backend.id,
      session?.cwd && session.cwd !== project?.path ? session.id : project?.id,
      backendOptionsCatalogIdentity(backend, session?.cwd ?? project?.path),
    );
    if (project?.id)
      void preloadBackendCommands(
        api,
        backend.id,
        session?.id ?? project?.id,
        backendCommandCatalogIdentity(backend, session?.cwd ?? project?.path),
      );
  }, [
    api,
    project?.id,
    project?.path,
    session?.id,
    session?.cwd,
    session?.backend,
    session?.pendingConfiguration?.backend,
    snapshot.backends,
    snapshot.settings.backends,
    snapshot.settings.defaultBackend,
  ]);
  const reportError = useCallback((reason: unknown) => setError(errorMessage(reason)), []);
  const saveDraft = useCallback((id: string, draft: ConversationDraft, recover = false) => {
    setDrafts((previous) => {
      if (recover) {
        const current = previous[id];
        return {
          ...previous,
          [id]: {
            text:
              current?.text && draft.text && current.text !== draft.text
                ? `${draft.text}\n\n${current.text}`
                : current?.text || draft.text,
            attachments: [
              ...new Map(
                [...(current?.attachments ?? []), ...draft.attachments].map((item) => [
                  item.id,
                  item,
                ]),
              ).values(),
            ],
          },
        };
      }
      if (previous[id]?.text === draft.text && previous[id]?.attachments === draft.attachments)
        return previous;
      return { ...previous, [id]: draft };
    });
  }, []);

  useEffect(() => {
    if (searchOpen && sidebar) searchInput.current?.focus();
    else if (restoreSidebarFocus.current)
      (sidebar ? hideSidebarButton : showSidebarButton).current?.focus();
    restoreSidebarFocus.current = false;
  }, [searchOpen, sidebar]);

  useEffect(() => {
    if (selectedId !== activeSessionId) setSelectedId(activeSessionId);
    if (projectId !== activeProjectId) setProjectId(activeProjectId);
    try {
      if (activeSessionId) localStorage.setItem("oint.workbench.session", activeSessionId);
      else localStorage.removeItem("oint.workbench.session");
      if (activeProjectId) localStorage.setItem("oint.workbench.project", activeProjectId);
      else localStorage.removeItem("oint.workbench.project");
    } catch {
      /* UI selection is optional when storage is unavailable. */
    }
  }, [selectedId, projectId, activeSessionId, activeProjectId]);

  useEffect(() => {
    if (pendingSession && snapshot.sessions.some((item) => item.id === pendingSession.id))
      setPendingSession(null);
  }, [pendingSession, snapshot.sessions]);

  const openProject = useCallback(() => {
    setOpenMenu(null);
    setProjectEditor({ kind: "add" });
  }, []);
  const editProject = useCallback((project: WorkbenchProject) => {
    setOpenMenu(null);
    setProjectEditor({ kind: "edit", project });
  }, []);

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (settings || usageOpen || confirmation || projectEditor) return;
      if (event.key === ",") {
        event.preventDefault();
        setSettings(true);
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [settings, usageOpen, confirmation, projectEditor]);

  const select = useCallback(
    (id: string, createdProjectId?: string) => {
      if (api.performanceEnabled && id !== activeSessionId)
        sessionSwitch.current = { id, started: performance.now() };
      const selected = snapshot.sessions.find((item) => item.id === id);
      const selectedProjectId = selected?.projectId ?? createdProjectId;
      setSelectedId(id);
      if (selectedProjectId) {
        setProjectId(selectedProjectId);
        if (createdProjectId) {
          setExpandedProjects((previous) => new Set(previous).add(selectedProjectId));
        }
      }
      if (window.innerWidth < 720) setSidebarOpen(false);
    },
    [api, activeSessionId, snapshot.sessions, setSidebarOpen],
  );
  const creatingSession = useRef(false);
  const newSession = useCallback(
    async (createdProjectId?: string) => {
      if (creatingSession.current) return;
      const target = createdProjectId ?? projectId ?? snapshot.projects[0]?.id;
      if (!target) return;
      const preferred = snapshot.settings.defaultBackend;
      const backend =
        (preferred
          ? snapshot.backends.find(
              (item) =>
                item.id === preferred &&
                item.available &&
                snapshot.settings.backends[item.id].enabled !== false,
            )
          : undefined
        )?.id ??
        snapshot.backends.find(
          (item) => item.available && snapshot.settings.backends[item.id].enabled !== false,
        )?.id;
      if (!backend) {
        if (checkingAgents) {
          setError(text.agentsStillChecking);
          return;
        }
        setError(text.noAgents);
        setSettings(true);
        return;
      }
      const defaults = snapshot.settings.backends[backend];
      creatingSession.current = true;
      try {
        const created = await api.createSession({
          projectId: target,
          backend,
          model: defaults.model.trim(),
          permissionMode: snapshot.settings.defaultPermissionMode ?? DEFAULT_PERMISSION_MODE,
          ...(backend === "opencode" ? { agent: defaults.agent ?? "" } : {}),
        });
        setPendingSession(created);
        select(created.id, created.projectId);
        setError("");
      } catch (reason) {
        reportError(reason);
      } finally {
        creatingSession.current = false;
      }
    },
    [
      api,
      checkingAgents,
      projectId,
      reportError,
      select,
      snapshot.backends,
      snapshot.projects,
      snapshot.settings.backends,
      snapshot.settings.defaultBackend,
      snapshot.settings.defaultPermissionMode,
      text.noAgents,
      text.agentsStillChecking,
    ],
  );
  const toggleProject = useCallback((id: string, open: boolean) => {
    setExpandedProjects((previous) => {
      if (previous.has(id) === open) return previous;
      const next = new Set(previous);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const renameSession = useCallback((session: WorkbenchSession) => {
    setRename(session.title);
    setConfirmationError("");
    setConfirmation({ kind: "rename", session });
  }, []);
  const deleteSession = useCallback((session: WorkbenchSession) => {
    setConfirmationError("");
    setConfirmation({ kind: "delete", session });
  }, []);
  const archiving = useRef(new Set<string>());
  const archiveSession = useCallback(
    async (session: WorkbenchSession) => {
      if (archiving.current.has(session.id)) return;
      archiving.current.add(session.id);
      setOpenMenu(null);
      const notification = toast.loading(text.archiving);
      try {
        await api.archiveSession(session.id);
        toast.success(text.sessionArchived, { id: notification, duration: 2500 });
      } catch (reason) {
        toast.error(errorMessage(reason), { id: notification });
      } finally {
        archiving.current.delete(session.id);
      }
    },
    [api, text.archiving, text.sessionArchived],
  );
  const removeProject = useCallback((project: WorkbenchProject) => {
    setConfirmationError("");
    setConfirmation({ kind: "remove-project", project });
  }, []);
  const openFolder = useCallback(
    (path: string) => void api.openPath(path).catch(reportError),
    [api, reportError],
  );

  async function confirm() {
    if (!confirmation) return;
    setBusy(true);
    setConfirmationError("");
    try {
      if (confirmation.kind === "rename")
        await api.renameSession(confirmation.session.id, rename.trim());
      else if (confirmation.kind === "delete") await api.deleteSession(confirmation.session.id);
      else await api.removeProject(confirmation.project.id);
      setConfirmation(null);
    } catch (reason) {
      setConfirmationError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <TooltipProvider delay={450}>
      <SubagentNavigationContext value={inspect}>
        <div className={`wb-app ${sidebar ? "has-sidebar" : ""}`}>
          <div className="wb-layout">
            <motion.div
              className="wb-sidebar-overlay"
              initial={false}
              animate={{ opacity: sidebar ? 1 : 0 }}
              transition={reducedMotion ? instantTransition : sidebarOverlayTransition}
              aria-hidden={!sidebar}
              inert={!sidebar}
            >
              <Button
                variant="unstyled"
                size="unstyled"
                type="button"
                className="wb-sidebar-scrim"
                aria-label={text.hideSidebar}
                onClick={() => setSidebarOpen(false)}
              />
            </motion.div>
            <ResizableSidebar
              open={sidebar}
              onOpenChange={setSidebarOpen}
              keyboardEnabled={!settings && !confirmation && !projectEditor}
              text={text}
            >
              <aside className="wb-sidebar" aria-label={text.projects}>
                <header className="wb-sidebar-header">
                  <Button
                    variant="unstyled"
                    size="unstyled"
                    type="button"
                    className="wb-icon-button wb-sidebar-toggle"
                    ref={hideSidebarButton}
                    aria-label={text.hideSidebar}
                    title={text.hideSidebar}
                    onClick={() => setSidebarOpen(false)}
                  >
                    <PanelLeftClose size={16} />
                  </Button>
                  <div className="wb-brand">
                    <strong>Oint</strong>
                  </div>
                  <Button
                    variant="unstyled"
                    size="unstyled"
                    type="button"
                    className="wb-icon-button"
                    aria-label={text.searchSessions}
                    title={text.searchSessions}
                    aria-expanded={searchOpen}
                    onClick={() => setSearchOpen((previous) => !previous)}
                  >
                    <Search size={16} />
                  </Button>
                  <Button
                    variant="unstyled"
                    size="unstyled"
                    type="button"
                    className="wb-icon-button wb-open-project"
                    aria-label={text.openProject}
                    title={text.openProject}
                    onClick={openProject}
                  >
                    <FolderPlus size={16} />
                  </Button>
                </header>
                {(searchOpen || query) && (
                  <label className="wb-search" htmlFor="workbench-search">
                    <Search size={14} />
                    <Input
                      id="workbench-search"
                      ref={searchInput}
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      placeholder={text.searchSessions}
                      aria-label={text.searchSessions}
                    />
                    {query && (
                      <Button
                        variant="unstyled"
                        size="unstyled"
                        type="button"
                        className="wb-icon-button"
                        aria-label={text.close}
                        onClick={() => setQuery("")}
                      >
                        <X size={12} />
                      </Button>
                    )}
                  </label>
                )}
                <nav className="wb-project-list" aria-label={text.projects}>
                  <section className="wb-workspaces" aria-label={text.workspaces}>
                    <h2 className="wb-sidebar-section-title">{text.workspaces}</h2>
                    {snapshot.projects.map((item) => (
                      <ProjectFolder
                        key={item.id}
                        project={item}
                        sessions={projectSessions.get(item.id) ?? emptyProjectSessions}
                        unread={unread}
                        current={project?.id === item.id}
                        collapsed={!normalizedQuery && !expandedProjects.has(item.id)}
                        searching={Boolean(normalizedQuery)}
                        selectedId={sidebarSessionId}
                        menu={openMenu}
                        text={text}
                        language={snapshot.settings.language}
                        onToggle={toggleProject}
                        onSelect={select}
                        onMenuChange={setOpenMenu}
                        onNewSession={newSession}
                        onRename={renameSession}
                        onArchive={archiveSession}
                        onDelete={deleteSession}
                        onOpenFolder={openFolder}
                        onEdit={editProject}
                        onRemove={removeProject}
                      />
                    ))}
                    {snapshot.projects.length === 0 && (
                      <Button
                        variant="unstyled"
                        size="unstyled"
                        type="button"
                        className="wb-sidebar-open"
                        onClick={openProject}
                      >
                        <FolderOpen size={19} />
                        <span>{text.openProject}</span>
                      </Button>
                    )}
                  </section>
                  <SessionHistory
                    sessions={snapshot.sessions}
                    projects={snapshot.projects}
                    query={normalizedQuery}
                    selectedId={sidebarSessionId}
                    unread={unread}
                    menu={openMenu}
                    text={text}
                    language={snapshot.settings.language}
                    onSelect={select}
                    onMenuChange={setOpenMenu}
                    onRename={renameSession}
                    onArchive={archiveSession}
                    onDelete={deleteSession}
                  />
                </nav>
                {checkingAgents && (
                  <p className="wb-backend-discovery" role="status">
                    <LoaderCircle size={13} className="wb-spinning" aria-hidden="true" />
                    {text.checkingAgents}
                  </p>
                )}
                <footer className="wb-sidebar-footer">
                  <Button
                    variant="unstyled"
                    size="unstyled"
                    type="button"
                    className="wb-icon-button wb-settings-trigger"
                    aria-label={text.settings}
                    title={text.settings}
                    onClick={() => setSettings(true)}
                  >
                    <Settings size={16} />
                  </Button>
                  <Button
                    variant="unstyled"
                    size="unstyled"
                    type="button"
                    className="wb-icon-button"
                    aria-label={text.usageStats}
                    title={text.usageStats}
                    onClick={() => setUsageOpen(true)}
                  >
                    <ChartColumn size={16} />
                  </Button>
                  <SidebarUpdate api={api} state={update} text={text} />
                </footer>
              </aside>
            </ResizableSidebar>
            <main className="wb-main" data-inspector-open={inspectorOpen}>
              <div className="wb-titlebar-anchor" ref={contentHeader} />
              <div className="wb-conversation-pane">
                <header className="wb-content-header">
                  {!sidebar && (
                    <Button
                      variant="unstyled"
                      size="unstyled"
                      type="button"
                      className="wb-icon-button wb-sidebar-toggle"
                      ref={showSidebarButton}
                      aria-label={text.showSidebar}
                      title={text.showSidebar}
                      onClick={() => setSidebarOpen(true)}
                    >
                      <PanelLeftOpen size={16} />
                    </Button>
                  )}
                  <div className="wb-breadcrumb">
                    <span>{project?.name ?? "Oint"}</span>
                    {session && (
                      <>
                        <ChevronRight size={13} />
                        <strong title={session.title}>{session.title}</strong>
                      </>
                    )}
                  </div>
                  {session && (
                    <SessionStatus
                      key={session.id}
                      anchorRef={contentHeader}
                      session={session}
                      api={api}
                      snapshot={snapshot}
                      text={text}
                      onOpen={() => {
                        // On narrow overlays, make room for the status panel before opening it.
                        if (
                          inspectorOpen &&
                          (contentHeader.current?.getBoundingClientRect().right ?? 0) < 304
                        )
                          setInspectorOpen(false);
                      }}
                      reportError={reportError}
                      onInspect={inspect}
                      onOpenDiff={openDiff}
                      onOpenGit={openGit}
                      onOpenTeam={() => openTeam(inspectorOwnerId)}
                    />
                  )}
                </header>
                {error && (
                  <div className="wb-error-banner" role="alert">
                    <span>{error}</span>
                    <Button
                      variant="unstyled"
                      size="unstyled"
                      type="button"
                      className="wb-icon-button"
                      aria-label={text.dismiss}
                      onClick={() => setError("")}
                    >
                      <X size={15} />
                    </Button>
                  </div>
                )}
                <div className="wb-content-body">
                  {session ? (
                    <MemoizedConversation
                      key={session.id}
                      session={session}
                      snapshot={snapshot}
                      text={text}
                      api={api}
                      onSelect={select}
                      reportError={reportError}
                      initialDraft={drafts[session.id]}
                      onDraftChange={saveDraft}
                    />
                  ) : !project ? (
                    <div className="wb-workspace-empty">
                      <div className="wb-empty-symbol">
                        <TerminalSquare size={30} />
                      </div>
                      <h1>{text.emptyTitle}</h1>
                      <p>{text.emptyDescription}</p>
                      <div className="wb-empty-actions">
                        <Button
                          variant="unstyled"
                          size="unstyled"
                          type="button"
                          className="wb-button wb-button-primary"
                          onClick={openProject}
                        >
                          <FolderOpen size={16} />
                          {text.openProject}
                        </Button>
                      </div>
                      <div className="wb-empty-backends">
                        {snapshot.backends.map((backend) => (
                          <span key={backend.id}>
                            <AgentIcon backend={backend.id} size={18} />
                            {backend.label}
                          </span>
                        ))}
                      </div>
                      {!checkingAgents &&
                        !snapshot.backends.some((backend) => backend.available) && (
                          <div className="wb-empty-notice">
                            <p>{text.noAgents}</p>
                            <Button
                              variant="unstyled"
                              size="unstyled"
                              type="button"
                              className="wb-text-button"
                              onClick={() => setSettings(true)}
                            >
                              {text.backendSettings}
                              <ChevronRight size={14} />
                            </Button>
                          </div>
                        )}
                    </div>
                  ) : null}
                </div>
              </div>
              <RightSidebar
                open={inspectorOpen}
                drafts={drafts}
                onDraftChange={saveDraft}
                tab={inspectorTab}
                selection={inspectorSelection}
                opened={inspectorView?.opened ?? []}
                surfaces={inspectorView?.surfaces ?? []}
                session={session}
                project={project}
                snapshot={snapshot}
                api={api}
                text={text}
                onClose={closeInspector}
                onTabChange={(tab) =>
                  setInspectorViews((views) => ({
                    ...views,
                    [inspectorOwnerId]: {
                      tab,
                      surfaces:
                        tab === "menu"
                          ? (views[inspectorOwnerId]?.surfaces ?? [])
                          : Array.from(
                              new Set([...(views[inspectorOwnerId]?.surfaces ?? []), tab]),
                            ),
                      selection: tab === "agents" ? null : inspectorSelection,
                      opened: views[inspectorOwnerId]?.opened ?? [],
                    },
                  }))
                }
                onCloseSurface={(surface) =>
                  setInspectorViews((views) => {
                    const view = views[inspectorOwnerId];
                    if (!view) return views;
                    return {
                      ...views,
                      [inspectorOwnerId]: {
                        ...view,
                        surfaces: view.surfaces.filter((item) => item !== surface),
                        tab:
                          view.tab === surface && (surface !== "agents" || !view.selection)
                            ? "menu"
                            : view.tab,
                      },
                    };
                  })
                }
                onCloseDetail={(target) =>
                  setInspectorViews((views) => {
                    const view = views[inspectorOwnerId];
                    if (!view) return views;
                    const id = inspectorSelectionId(target);
                    return {
                      ...views,
                      [inspectorOwnerId]: {
                        ...view,
                        opened: view.opened.filter((item) => inspectorSelectionId(item) !== id),
                        tab:
                          view.tab === "agents" &&
                          view.selection &&
                          inspectorSelectionId(view.selection) === id
                            ? "menu"
                            : view.tab,
                        selection:
                          view.selection && inspectorSelectionId(view.selection) === id
                            ? null
                            : view.selection,
                      },
                    };
                  })
                }
                onInspect={inspect}
                onSelect={select}
                onSelectTeamMember={(id) => {
                  select(id);
                  openTeam(id);
                }}
                reportError={reportError}
              />
              <div className="wb-titlebar-actions">
                <Button
                  variant="unstyled"
                  size="unstyled"
                  type="button"
                  ref={inspectorToggle}
                  className="wb-icon-button wb-inspector-toggle"
                  aria-controls="workbench-inspector"
                  aria-expanded={inspectorOpen}
                  aria-label={inspectorOpen ? text.hideInspector : text.showInspector}
                  title={inspectorOpen ? text.hideInspector : text.showInspector}
                  onClick={() => (inspectorOpen ? closeInspector() : setInspectorOpen(true))}
                >
                  {inspectorOpen ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
                </Button>
                <WindowControls api={api} text={text} onError={reportError} />
              </div>
            </main>
          </div>
          {usageOpen && (
            <UsageStatsDialog
              api={api}
              text={text}
              language={snapshot.settings.language}
              onClose={() => setUsageOpen(false)}
            />
          )}
          {settings && (
            <SettingsDialog
              themeMode={themeMode}
              update={update}
              settings={snapshot.settings}
              backends={snapshot.backends}
              sessions={snapshot.sessions}
              projects={snapshot.projects}
              onDeleteSession={deleteSession}
              api={api}
              projectId={project?.id}
              onClose={() => setSettings(false)}
            />
          )}
          {projectEditor && (
            <ProjectDialog
              api={api}
              text={text}
              project={projectEditor.kind === "edit" ? projectEditor.project : undefined}
              onSaved={(saved) => {
                setProjectEditor(null);
                if (projectEditor.kind === "add") setProjectId(saved.id);
              }}
              onClose={() => setProjectEditor(null)}
            />
          )}
          {confirmation && (
            <Modal
              title={
                confirmation.kind === "rename"
                  ? text.rename
                  : confirmation.kind === "delete"
                    ? text.delete
                    : text.removeProject
              }
              closeLabel={text.close}
              initialFocus={confirmation.kind === "rename" ? renameInput : undefined}
              onClose={() => {
                if (!busy) setConfirmation(null);
              }}
            >
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void confirm();
                }}
              >
                <div className="wb-modal-body">
                  {confirmation.kind === "rename" ? (
                    <label className="wb-field" htmlFor="rename-session">
                      <span>{text.sessionTitle}</span>
                      <Input
                        id="rename-session"
                        ref={renameInput}
                        value={rename}
                        onChange={(event) => setRename(event.target.value)}
                        required
                        maxLength={200}
                      />
                    </label>
                  ) : (
                    <>
                      <p>
                        {confirmation.kind === "delete"
                          ? text.deleteDescription
                          : text.removeProjectDescription}
                      </p>
                      <p className="wb-confirm-name">
                        {confirmation.kind === "delete"
                          ? confirmation.session.title
                          : confirmation.project.name}
                      </p>
                    </>
                  )}
                  {confirmationError && (
                    <p className="wb-error-text" role="alert">
                      {confirmationError}
                    </p>
                  )}
                </div>
                <footer className="wb-modal-footer">
                  <Button
                    variant="unstyled"
                    size="unstyled"
                    type="button"
                    className="wb-button"
                    disabled={busy}
                    onClick={() => setConfirmation(null)}
                  >
                    {text.cancel}
                  </Button>
                  <Button
                    variant="unstyled"
                    size="unstyled"
                    type="submit"
                    className={`wb-button ${confirmation.kind === "rename" ? "wb-button-primary" : "wb-button-danger"}`}
                    disabled={busy || (confirmation.kind === "rename" && !rename.trim())}
                  >
                    {busy
                      ? text.saving
                      : confirmation.kind === "rename"
                        ? text.save
                        : confirmation.kind === "delete"
                          ? text.confirmDelete
                          : text.confirmRemove}
                  </Button>
                </footer>
              </form>
            </Modal>
          )}
        </div>
      </SubagentNavigationContext>
    </TooltipProvider>
  );
}

export function WorkbenchApp({ api = window.oint }: { api?: WorkbenchApi }) {
  const [snapshot, setSnapshot] = useState<WorkbenchSnapshot | null>(null);
  const [appearance] = useState(readWorkbenchAppearance);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const { theme, language, themeStyles } = snapshot?.settings ?? appearance;
  const themeMode = useWorkbenchTheme({ theme, themeStyles });
  const lightStyle = themeStyles?.light;
  const darkStyle = themeStyles?.dark;
  const initialized = snapshot !== null;
  const firstReceive = useRef(false);
  const firstPaint = useRef(false);
  useLayoutEffect(() => {
    if (!api?.performanceEnabled || !initialized || firstPaint.current) return;
    return afterWorkspacePaint(() => {
      if (firstPaint.current) return;
      firstPaint.current = true;
      recordRendererPerformance(api, {
        name: "renderer.workspace.first_paint",
        durationMs: performance.now(),
      });
    });
  }, [api, initialized]);
  useLayoutEffect(() => {
    document.documentElement.lang = language;
    if (initialized)
      rememberWorkbenchAppearance({
        theme,
        language,
        themeStyles: { light: lightStyle, dark: darkStyle },
      });
  }, [initialized, theme, language, lightStyle, darkStyle]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: An explicit retry renews the subscription and initial snapshot request.
  useEffect(() => {
    let active = true;
    let received = false;
    let revision = -1;
    setError("");
    const receive = (incoming: WorkbenchSnapshot) => {
      if (!active || incoming.revision < revision) return;
      received = true;
      revision = incoming.revision;
      if (api.performanceEnabled && !firstReceive.current) {
        firstReceive.current = true;
        recordRendererPerformance(api, {
          name: "renderer.snapshot.first_receive",
          durationMs: performance.now(),
          dimensions: {
            sessions: incoming.sessions.length,
            messages: incoming.sessions.reduce(
              (count, session) => count + session.messages.length,
              0,
            ),
          },
        });
      }
      syncBackendCommands(api, incoming);
      syncBackendOptions(api, incoming);
      setSnapshot(incoming);
      setError("");
    };
    if (!api?.snapshot || !api?.subscribe) {
      setError("请在 Oint 桌面应用中打开工作台。 / Open the workspace in the Oint desktop app.");
      return;
    }
    const unsubscribe = api.subscribe(receive);
    const unsubscribeCommands = api.subscribeBackendCommands((update) =>
      updateBackendCommands(api, update),
    );
    const unsubscribeOptions = api.subscribeBackendOptions?.((update) =>
      updateBackendOptions(api, update),
    );
    const flushPerformance = () => flushRendererPerformance(api);
    if (api.performanceEnabled) window.addEventListener("pagehide", flushPerformance);
    void api
      .snapshot()
      .then(receive)
      .catch((reason) => {
        if (active && !received) setError(errorMessage(reason));
      });
    return () => {
      active = false;
      unsubscribe();
      unsubscribeCommands();
      unsubscribeOptions?.();
      window.removeEventListener("pagehide", flushPerformance);
      flushPerformance();
    };
  }, [api, attempt]);
  if (snapshot)
    return (
      <UILocaleProvider language={snapshot.settings.language}>
        <MotionProvider>
          <Workspace api={api} snapshot={snapshot} themeMode={themeMode} />
          <Toaster
            theme={snapshot.settings.theme}
            containerAriaLabel={strings(snapshot.settings.language).notifications}
          />
        </MotionProvider>
      </UILocaleProvider>
    );
  return (
    <WorkspaceStartup
      api={api}
      text={strings(language)}
      error={error}
      onRetry={() => setAttempt((previous) => previous + 1)}
      onError={(reason) => setError(errorMessage(reason))}
    />
  );
}
