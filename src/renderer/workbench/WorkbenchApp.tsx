import {
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  LoaderCircle,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Settings2,
  TerminalSquare,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/renderer/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/renderer/components/ui/dropdown-menu";
import { Input } from "@/renderer/components/ui/input";
import { Toaster } from "@/renderer/components/ui/sonner";
import { TooltipProvider } from "@/renderer/components/ui/tooltip";
import { UILocaleProvider } from "@/renderer/lib/ui-locale";
import {
  BACKEND_LABELS,
  backendCatalogIdentity,
  type WorkbenchApi,
  type WorkbenchProject,
  type WorkbenchSession,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import { AgentIcon } from "./AgentIcon";
import { preloadBackendOptions } from "./BackendOptions";
import { Conversation, type ConversationDraft } from "./Conversation";
import { Modal } from "./Modal";
import { NewSessionDialog } from "./NewSessionDialog";
import { SettingsDialog } from "./SettingsDialog";
import { isActive, strings } from "./strings";
import { WindowControls } from "./WindowControls";
import "./workbench.css";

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

type Confirmation =
  | { kind: "rename"; session: WorkbenchSession }
  | { kind: "delete"; session: WorkbenchSession }
  | { kind: "remove-project"; project: WorkbenchProject };

function Workspace({ api, snapshot }: { api: WorkbenchApi; snapshot: WorkbenchSnapshot }) {
  const text = strings(snapshot.settings.language);
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    readSelection("oint.workbench.session"),
  );
  const [projectId, setProjectId] = useState<string | null>(() =>
    readSelection("oint.workbench.project"),
  );
  const [sidebar, setSidebar] = useState(true);
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [settings, setSettings] = useState(false);
  const [newSessionProject, setNewSessionProject] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [rename, setRename] = useState("");
  const renameInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [confirmationError, setConfirmationError] = useState("");
  const [error, setError] = useState("");
  const [drafts, setDrafts] = useState<Record<string, ConversationDraft>>({});
  const session = snapshot.sessions.find((item) => item.id === selectedId);
  const project =
    snapshot.projects.find((item) => item.id === (session?.projectId ?? projectId)) ??
    snapshot.projects[0];
  useEffect(() => {
    for (const backend of snapshot.backends)
      if (backend.available && backend.path)
        void preloadBackendOptions(api, backend.id, project?.id, backendCatalogIdentity(backend));
  }, [api, project?.id, snapshot.backends]);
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
  }, [searchOpen, sidebar]);

  useEffect(() => {
    try {
      if (selectedId) localStorage.setItem("oint.workbench.session", selectedId);
      else localStorage.removeItem("oint.workbench.session");
      if (projectId) localStorage.setItem("oint.workbench.project", projectId);
    } catch {
      /* UI selection is optional when storage is unavailable. */
    }
  }, [selectedId, projectId]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () =>
      document.documentElement.classList.toggle(
        "dark",
        snapshot.settings.theme === "dark" ||
          (snapshot.settings.theme === "system" && media.matches),
      );
    apply();
    media.addEventListener("change", apply);
    document.documentElement.lang = snapshot.settings.language;
    return () => media.removeEventListener("change", apply);
  }, [snapshot.settings.theme, snapshot.settings.language]);

  const openProject = useCallback(async () => {
    try {
      const added = await api.pickProject();
      if (added) {
        setProjectId(added.id);
        setSelectedId(null);
        setNewSessionProject(added.id);
      }
    } catch (reason) {
      reportError(reason);
    }
  }, [api, reportError]);

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (settings || confirmation || newSessionProject !== null) return;
      if (event.key.toLowerCase() === "n") {
        event.preventDefault();
        if (project) setNewSessionProject(project.id);
        else void openProject();
      }
      if (event.key === ",") {
        event.preventDefault();
        setSettings(true);
      }
      if (event.key.toLowerCase() === "b") {
        event.preventDefault();
        setSidebar((previous) => !previous);
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [project, openProject, settings, confirmation, newSessionProject]);

  function select(id: string) {
    const selected = snapshot.sessions.find((item) => item.id === id);
    setSelectedId(id);
    if (selected) {
      setProjectId(selected.projectId);
      setCollapsed((previous) => {
        const next = new Set(previous);
        next.delete(selected.projectId);
        return next;
      });
    }
    if (window.innerWidth < 720) setSidebar(false);
  }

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

  function sessionButton(item: WorkbenchSession) {
    return (
      <div
        key={item.id}
        data-session-actions={item.id}
        className={`wb-session-row ${item.parentSessionId ? "is-child" : ""} ${item.id === selectedId ? "is-selected" : ""}`}
      >
        <Button
          variant="unstyled"
          size="unstyled"
          type="button"
          data-session-id={item.id}
          className={`wb-session-item ${item.id === selectedId ? "is-selected" : ""}`}
          onClick={() => select(item.id)}
          title={`${BACKEND_LABELS[item.backend]} · ${item.title}`}
          aria-current={item.id === selectedId ? "page" : undefined}
        >
          <AgentIcon backend={item.backend} size={15} />
          <span>{item.title}</span>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger
            className="wb-icon-button wb-session-actions-trigger"
            aria-label={`${text.sessionOptions}: ${item.title}`}
            data-session-actions-trigger={item.id}
          >
            <MoreHorizontal size={15} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="wb-menu-content">
            <DropdownMenuItem
              onClick={() => {
                setRename(item.title);
                setConfirmationError("");
                setConfirmation({ kind: "rename", session: item });
              }}
            >
              {text.rename}
            </DropdownMenuItem>
            <DropdownMenuItem
              variant="destructive"
              disabled={isActive(item.status)}
              title={isActive(item.status) ? text.activeSession : undefined}
              onClick={() => {
                setConfirmationError("");
                setConfirmation({ kind: "delete", session: item });
              }}
            >
              {text.delete}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );
  }

  return (
    <TooltipProvider delay={450}>
      <div className={`wb-app ${sidebar ? "has-sidebar" : ""}`}>
        <div className="wb-layout">
          {sidebar && (
            <>
              <Button
                variant="unstyled"
                size="unstyled"
                type="button"
                className="wb-sidebar-scrim"
                aria-label={text.hideSidebar}
                onClick={() => setSidebar(false)}
              />
              <aside className="wb-sidebar" aria-label={text.projects}>
                <header className="wb-sidebar-header">
                  <div className="wb-brand">
                    <img src="./oint-logo.png" alt="" draggable={false} />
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
                    className="wb-icon-button wb-sidebar-toggle"
                    aria-label={text.hideSidebar}
                    title={text.hideSidebar}
                    onClick={() => setSidebar(false)}
                  >
                    <PanelLeftClose size={16} />
                  </Button>
                </header>
                <div className="wb-sidebar-actions">
                  <Button
                    variant="unstyled"
                    size="unstyled"
                    type="button"
                    className="wb-new-session"
                    aria-label={text.newSession}
                    onClick={() =>
                      project ? setNewSessionProject(project.id) : void openProject()
                    }
                  >
                    <Plus size={17} />
                    {text.newSession}
                    <kbd>Ctrl N</kbd>
                  </Button>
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
                </div>
                <div className="wb-sidebar-section-title">
                  <span>{text.projects}</span>
                  <Button
                    variant="unstyled"
                    size="unstyled"
                    type="button"
                    className="wb-icon-button"
                    aria-label={text.openProject}
                    title={text.openProject}
                    onClick={() => void openProject()}
                  >
                    <FolderOpen size={16} />
                  </Button>
                </div>
                <nav className="wb-project-list" aria-label={text.projects}>
                  {snapshot.projects.map((item) => {
                    const projectSessions = snapshot.sessions.filter(
                      (candidate) => candidate.projectId === item.id,
                    );
                    const matches = projectSessions.filter((candidate) =>
                      candidate.title
                        .toLocaleLowerCase()
                        .includes(query.trim().toLocaleLowerCase()),
                    );
                    const roots = matches
                      .filter(
                        (candidate) =>
                          !candidate.parentSessionId ||
                          !matches.some((parent) => parent.id === candidate.parentSessionId),
                      )
                      .sort((a, b) => b.updatedAt - a.updatedAt);
                    const projectActive = projectSessions.some((candidate) =>
                      isActive(candidate.status),
                    );
                    const isCollapsed = !query && collapsed.has(item.id);
                    return (
                      <section
                        className={`wb-project-group ${isCollapsed ? "is-collapsed" : ""}`}
                        key={item.id}
                      >
                        <div
                          className={`wb-project-heading ${project?.id === item.id ? "is-current" : ""}`}
                        >
                          <Button
                            variant="unstyled"
                            size="unstyled"
                            type="button"
                            className="wb-icon-button wb-collapse-project"
                            aria-label={item.name}
                            aria-expanded={!isCollapsed}
                            onClick={() =>
                              setCollapsed((previous) => {
                                const next = new Set(previous);
                                if (next.has(item.id)) next.delete(item.id);
                                else next.add(item.id);
                                return next;
                              })
                            }
                          >
                            {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                          </Button>
                          <Button
                            variant="unstyled"
                            size="unstyled"
                            type="button"
                            className="wb-project-select"
                            data-project-id={item.id}
                            title={item.path}
                            onClick={() => {
                              setProjectId(item.id);
                              setSelectedId(null);
                            }}
                          >
                            <span>{item.name}</span>
                          </Button>
                          <Button
                            variant="unstyled"
                            size="unstyled"
                            type="button"
                            className="wb-icon-button wb-project-add"
                            aria-label={`${text.newSession}: ${item.name}`}
                            onClick={() => setNewSessionProject(item.id)}
                          >
                            <Plus size={14} />
                          </Button>
                          <DropdownMenu>
                            <DropdownMenuTrigger
                              className="wb-icon-button"
                              aria-label={`${text.projectOptions}: ${item.name}`}
                            >
                              <MoreHorizontal size={15} />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="wb-menu-content">
                              <DropdownMenuItem
                                onClick={() => void api.openPath(item.path).catch(reportError)}
                              >
                                <FolderOpen size={14} />
                                {text.openFolder}
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                variant="destructive"
                                disabled={projectActive}
                                title={projectActive ? text.stopBeforeRemove : undefined}
                                onClick={() => {
                                  setConfirmationError("");
                                  setConfirmation({ kind: "remove-project", project: item });
                                }}
                              >
                                <X size={14} />
                                {text.removeProject}
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                        {!isCollapsed && (
                          <div className="wb-project-sessions">
                            {roots.flatMap((root) => [
                              sessionButton(root),
                              ...matches
                                .filter((child) => child.parentSessionId === root.id)
                                .sort((a, b) => a.createdAt - b.createdAt)
                                .map(sessionButton),
                            ])}
                            {matches.length === 0 && (
                              <p className="wb-sidebar-empty">
                                {query ? text.noMatches : text.noSessions}
                              </p>
                            )}
                          </div>
                        )}
                      </section>
                    );
                  })}
                  {snapshot.projects.length === 0 && (
                    <Button
                      variant="unstyled"
                      size="unstyled"
                      type="button"
                      className="wb-sidebar-open"
                      onClick={() => void openProject()}
                    >
                      <FolderOpen size={19} />
                      <span>{text.openProject}</span>
                    </Button>
                  )}
                </nav>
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
                    <Settings2 size={16} />
                  </Button>
                </footer>
              </aside>
            </>
          )}
          <main className="wb-main">
            <header className="wb-content-header">
              {!sidebar && (
                <Button
                  variant="unstyled"
                  size="unstyled"
                  type="button"
                  className="wb-icon-button wb-sidebar-toggle"
                  aria-label={text.showSidebar}
                  title={text.showSidebar}
                  onClick={() => setSidebar(true)}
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
              <WindowControls api={api} text={text} onError={reportError} />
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
            {session ? (
              <Conversation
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
            ) : (
              <div className="wb-workspace-empty">
                <div className="wb-empty-symbol">
                  {project ? <FolderOpen size={30} /> : <TerminalSquare size={30} />}
                </div>
                <h1>{project?.name ?? text.emptyTitle}</h1>
                <p>{project ? text.selectSession : text.emptyDescription}</p>
                {project && (
                  <Button
                    variant="unstyled"
                    size="unstyled"
                    type="button"
                    className="wb-project-path"
                    onClick={() => void api.openPath(project.path).catch(reportError)}
                    title={text.openFolder}
                  >
                    {project.path}
                    <ArrowUpRight size={13} />
                  </Button>
                )}
                <div className="wb-empty-actions">
                  <Button
                    variant="unstyled"
                    size="unstyled"
                    type="button"
                    className="wb-button wb-button-primary"
                    onClick={() =>
                      project ? setNewSessionProject(project.id) : void openProject()
                    }
                  >
                    {project ? <Plus size={16} /> : <FolderOpen size={16} />}
                    {project ? text.newSession : text.openProject}
                  </Button>
                  {project && (
                    <Button
                      variant="unstyled"
                      size="unstyled"
                      type="button"
                      className="wb-button"
                      onClick={() => void openProject()}
                    >
                      <FolderOpen size={16} />
                      {text.openProject}
                    </Button>
                  )}
                </div>
                <div className="wb-empty-backends">
                  {snapshot.backends.map((backend) => (
                    <span key={backend.id}>
                      <AgentIcon backend={backend.id} size={18} />
                      {backend.label}
                    </span>
                  ))}
                </div>
                {!snapshot.backends.some((backend) => backend.available) && (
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
            )}
          </main>
        </div>
        {settings && (
          <SettingsDialog
            settings={snapshot.settings}
            backends={snapshot.backends}
            api={api}
            projectId={project?.id}
            onClose={() => setSettings(false)}
          />
        )}
        {newSessionProject !== null && !settings && (
          <NewSessionDialog
            snapshot={snapshot}
            initialProjectId={newSessionProject}
            text={text}
            api={api}
            onCreated={(id) => {
              setNewSessionProject(null);
              select(id);
            }}
            onClose={() => setNewSessionProject(null)}
            onSettings={() => {
              setNewSessionProject(null);
              setSettings(true);
            }}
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
    </TooltipProvider>
  );
}

export function WorkbenchApp({ api = window.oint }: { api?: WorkbenchApi }) {
  const [snapshot, setSnapshot] = useState<WorkbenchSnapshot | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: An explicit retry renews the subscription and initial snapshot request.
  useEffect(() => {
    let active = true;
    setError("");
    const receive = (incoming: WorkbenchSnapshot) => {
      if (active)
        setSnapshot((current) =>
          !current || incoming.revision >= current.revision ? incoming : current,
        );
    };
    if (!api?.snapshot || !api?.subscribe) {
      setError("请在 Oint 桌面应用中打开工作台。 / Open the workspace in the Oint desktop app.");
      return;
    }
    const unsubscribe = api.subscribe(receive);
    void api
      .snapshot()
      .then(receive)
      .catch((reason) => {
        if (active) setError(errorMessage(reason));
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [api, attempt]);
  if (snapshot)
    return (
      <UILocaleProvider language={snapshot.settings.language}>
        <Workspace api={api} snapshot={snapshot} />
        <Toaster
          theme={snapshot.settings.theme}
          containerAriaLabel={strings(snapshot.settings.language).notifications}
        />
      </UILocaleProvider>
    );
  const text = strings("zh-CN");
  return (
    <div className="wb-app wb-loading-screen">
      {error ? (
        <>
          <TerminalSquare size={30} />
          <h1>{text.connectionFailed}</h1>
          <p role="alert">{error}</p>
          <Button
            variant="unstyled"
            size="unstyled"
            type="button"
            className="wb-button"
            onClick={() => setAttempt((previous) => previous + 1)}
          >
            {text.retry}
          </Button>
        </>
      ) : (
        <>
          <LoaderCircle size={24} className="wb-spinning" />
          <p>{text.loading}</p>
        </>
      )}
    </div>
  );
}
