import {
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  GitBranch,
  LoaderCircle,
  MessageSquare,
  Minus,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Power,
  Search,
  Settings2,
  Square,
  TerminalSquare,
  X,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  BACKEND_LABELS,
  type WorkbenchApi,
  type WorkbenchProject,
  type WorkbenchSession,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import { ChangesPanel } from "./ChangesPanel";
import { Conversation, type ConversationDraft } from "./Conversation";
import { Modal } from "./Modal";
import { NewSessionDialog } from "./NewSessionDialog";
import { SettingsDialog } from "./SettingsDialog";
import { isActive, statusLabel, strings } from "./strings";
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
  const [changes, setChanges] = useState(false);
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [settings, setSettings] = useState(false);
  const [newSessionProject, setNewSessionProject] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [rename, setRename] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmationError, setConfirmationError] = useState("");
  const [error, setError] = useState("");
  const [drafts, setDrafts] = useState<Record<string, ConversationDraft>>({});
  const session = snapshot.sessions.find((item) => item.id === selectedId);
  const project =
    snapshot.projects.find((item) => item.id === (session?.projectId ?? projectId)) ??
    snapshot.projects[0];
  const reportError = useCallback((reason: unknown) => setError(errorMessage(reason)), []);
  const saveDraft = useCallback((id: string, draft: ConversationDraft) => {
    setDrafts((previous) => {
      if (previous[id]?.text === draft.text && previous[id]?.attachments === draft.attachments)
        return previous;
      return { ...previous, [id]: draft };
    });
  }, []);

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
      if (event.key === "Escape")
        document.querySelectorAll<HTMLDetailsElement>(".wb-menu[open]").forEach((menu) => {
          menu.open = false;
        });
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

  useEffect(() => {
    const closeMenus = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return;
      const target = event.target;
      document.querySelectorAll<HTMLDetailsElement>(".wb-menu[open]").forEach((menu) => {
        if (!menu.contains(target) || target.closest("button")) menu.open = false;
      });
    };
    document.addEventListener("click", closeMenus);
    return () => document.removeEventListener("click", closeMenus);
  }, []);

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
    const hasApproval = snapshot.approvals.some((approval) => approval.sessionId === item.id);
    return (
      <button
        type="button"
        key={item.id}
        data-session-id={item.id}
        className={`wb-session-item ${item.parentSessionId ? "is-child" : ""} ${item.id === selectedId ? "is-selected" : ""}`}
        onClick={() => select(item.id)}
        title={`${BACKEND_LABELS[item.backend]} · ${item.title}`}
        aria-current={item.id === selectedId ? "page" : undefined}
      >
        {item.parentSessionId ? <GitBranch size={14} /> : <MessageSquare size={14} />}
        <span>{item.title}</span>
        <small>{item.backend === "claude" ? "CC" : item.backend === "codex" ? "CX" : "Pi"}</small>
        {(isActive(item.status) || hasApproval) && (
          <span
            className={`wb-status-dot status-${hasApproval ? "waiting-approval" : item.status}`}
            title={statusLabel(item.status, snapshot.settings.language)}
          />
        )}
      </button>
    );
  }

  return (
    <div
      className={`wb-app ${sidebar ? "has-sidebar" : ""} ${changes && project ? "has-changes" : ""}`}
    >
      <header className="wb-titlebar">
        <div className="wb-brand">
          <span className="wb-logo" aria-hidden="true">
            o<span />
          </span>
          <strong>Oint</strong>
          <span className="wb-titlebar-label">{text.local}</span>
        </div>
        <div className="wb-window-controls">
          <button
            type="button"
            aria-label={text.minimize}
            onClick={() => void api.window("minimize").catch(reportError)}
          >
            <Minus size={15} />
          </button>
          <button
            type="button"
            aria-label={text.maximize}
            onClick={() => void api.window("maximize").catch(reportError)}
          >
            <Square size={12} />
          </button>
          <button
            type="button"
            className="wb-window-close"
            aria-label={text.closeWindow}
            title={text.closeToTray}
            onClick={() => void api.window("close").catch(reportError)}
          >
            <X size={16} />
          </button>
        </div>
      </header>
      <div className="wb-layout">
        {sidebar && (
          <>
            <button
              type="button"
              className="wb-sidebar-scrim"
              aria-label={text.hideSidebar}
              onClick={() => setSidebar(false)}
            />
            <aside className="wb-sidebar" aria-label={text.projects}>
              <div className="wb-sidebar-actions">
                <button
                  type="button"
                  className="wb-button wb-new-session"
                  aria-label={text.newSession}
                  onClick={() => (project ? setNewSessionProject(project.id) : void openProject())}
                >
                  <Plus size={17} />
                  {text.newSession}
                  <kbd>Ctrl N</kbd>
                </button>
                <label className="wb-search">
                  <Search size={14} />
                  <input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={text.searchSessions}
                    aria-label={text.searchSessions}
                  />
                  {query && (
                    <button
                      type="button"
                      className="wb-icon-button"
                      aria-label={text.close}
                      onClick={() => setQuery("")}
                    >
                      <X size={12} />
                    </button>
                  )}
                </label>
              </div>
              <div className="wb-sidebar-section-title">
                <span>{text.projects}</span>
                <button
                  type="button"
                  className="wb-icon-button"
                  aria-label={text.openProject}
                  title={text.openProject}
                  onClick={() => void openProject()}
                >
                  <FolderOpen size={16} />
                </button>
              </div>
              <nav className="wb-project-list" aria-label={text.projects}>
                {snapshot.projects.map((item) => {
                  const projectSessions = snapshot.sessions.filter(
                    (candidate) => candidate.projectId === item.id,
                  );
                  const matches = projectSessions.filter((candidate) =>
                    candidate.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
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
                    <section className="wb-project-group" key={item.id}>
                      <div
                        className={`wb-project-heading ${project?.id === item.id ? "is-current" : ""}`}
                      >
                        <button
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
                        </button>
                        <button
                          type="button"
                          className="wb-project-select"
                          data-project-id={item.id}
                          title={item.path}
                          onClick={() => {
                            setProjectId(item.id);
                            setSelectedId(null);
                          }}
                        >
                          <Folder size={15} />
                          <span>{item.name}</span>
                        </button>
                        <button
                          type="button"
                          className="wb-icon-button wb-project-add"
                          aria-label={`${text.newSession}: ${item.name}`}
                          onClick={() => setNewSessionProject(item.id)}
                        >
                          <Plus size={14} />
                        </button>
                        <details className="wb-menu">
                          <summary
                            className="wb-icon-button"
                            aria-label={`${text.projectOptions}: ${item.name}`}
                          >
                            <MoreHorizontal size={15} />
                          </summary>
                          <div className="wb-menu-items">
                            <button
                              type="button"
                              onClick={() => void api.openPath(item.path).catch(reportError)}
                            >
                              <FolderOpen size={14} />
                              {text.openFolder}
                            </button>
                            <button
                              type="button"
                              className="wb-danger-text"
                              disabled={projectActive}
                              title={projectActive ? text.stopBeforeRemove : undefined}
                              onClick={() => {
                                setConfirmationError("");
                                setConfirmation({ kind: "remove-project", project: item });
                              }}
                            >
                              <X size={14} />
                              {text.removeProject}
                            </button>
                          </div>
                        </details>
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
                  <button
                    type="button"
                    className="wb-sidebar-open"
                    onClick={() => void openProject()}
                  >
                    <FolderOpen size={19} />
                    <span>{text.openProject}</span>
                  </button>
                )}
              </nav>
              <footer className="wb-sidebar-footer">
                <div className="wb-connections">
                  {snapshot.backends.map((backend) => (
                    <button
                      type="button"
                      key={backend.id}
                      title={`${backend.label}: ${backend.available ? text.installed : text.unavailable}${backend.version ? ` · ${backend.version}` : ""}`}
                      onClick={() => setSettings(true)}
                    >
                      <span
                        className={`wb-connection-dot ${backend.available ? "is-available" : ""}`}
                      />
                      {backend.id === "claude" ? "Claude" : backend.label}
                    </button>
                  ))}
                </div>
                <div className="wb-sidebar-bottom">
                  <button
                    type="button"
                    className="wb-text-button"
                    onClick={() => setSettings(true)}
                  >
                    <Settings2 size={16} />
                    {text.settings}
                  </button>
                  <button
                    type="button"
                    className="wb-icon-button"
                    aria-label={text.quit}
                    title={text.quit}
                    onClick={() => void api.window("quit").catch(reportError)}
                  >
                    <Power size={15} />
                  </button>
                </div>
              </footer>
            </aside>
          </>
        )}
        <main className="wb-main">
          <header className="wb-content-header">
            <button
              type="button"
              className="wb-icon-button wb-sidebar-toggle"
              aria-label={sidebar ? text.hideSidebar : text.showSidebar}
              title={sidebar ? text.hideSidebar : text.showSidebar}
              onClick={() => setSidebar((previous) => !previous)}
            >
              {sidebar ? <PanelLeftClose size={18} /> : <PanelLeftOpen size={18} />}
            </button>
            <div className="wb-breadcrumb">
              <span>{project?.name ?? "Oint"}</span>
              {session && (
                <>
                  <ChevronRight size={13} />
                  <strong title={session.title}>{session.title}</strong>
                </>
              )}
            </div>
            <div className="wb-header-actions">
              {session && (
                <span className={`wb-status status-${session.status}`}>
                  <span className="wb-status-dot" />
                  {statusLabel(session.status, snapshot.settings.language)}
                </span>
              )}
              {project && (
                <button
                  type="button"
                  className={`wb-button wb-button-small ${changes ? "is-active" : ""}`}
                  onClick={() => setChanges((previous) => !previous)}
                  aria-pressed={changes}
                >
                  <GitBranch size={15} />
                  {text.changes}
                </button>
              )}
              {session && (
                <details className="wb-menu">
                  <summary className="wb-icon-button" aria-label={text.sessionOptions}>
                    <MoreHorizontal size={18} />
                  </summary>
                  <div className="wb-menu-items">
                    <button
                      type="button"
                      onClick={() => {
                        setRename(session.title);
                        setConfirmationError("");
                        setConfirmation({ kind: "rename", session });
                      }}
                    >
                      {text.rename}
                    </button>
                    <button
                      type="button"
                      className="wb-danger-text"
                      disabled={isActive(session.status)}
                      title={isActive(session.status) ? text.activeSession : undefined}
                      onClick={() => {
                        setConfirmationError("");
                        setConfirmation({ kind: "delete", session });
                      }}
                    >
                      {text.delete}
                    </button>
                  </div>
                </details>
              )}
            </div>
          </header>
          {error && (
            <div className="wb-error-banner" role="alert">
              <span>{error}</span>
              <button
                type="button"
                className="wb-icon-button"
                aria-label={text.dismiss}
                onClick={() => setError("")}
              >
                <X size={15} />
              </button>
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
              <p className="wb-eyebrow">OINT / WORKSPACE</p>
              <h1>{project?.name ?? text.emptyTitle}</h1>
              <p>{project ? text.selectSession : text.emptyDescription}</p>
              {project && (
                <button
                  type="button"
                  className="wb-project-path"
                  onClick={() => void api.openPath(project.path).catch(reportError)}
                  title={text.openFolder}
                >
                  {project.path}
                  <ArrowUpRight size={13} />
                </button>
              )}
              <div className="wb-empty-actions">
                <button
                  type="button"
                  className="wb-button wb-button-primary"
                  onClick={() => (project ? setNewSessionProject(project.id) : void openProject())}
                >
                  {project ? <Plus size={16} /> : <FolderOpen size={16} />}
                  {project ? text.newSession : text.openProject}
                </button>
                {project && (
                  <button type="button" className="wb-button" onClick={() => void openProject()}>
                    <FolderOpen size={16} />
                    {text.openProject}
                  </button>
                )}
              </div>
              <div className="wb-empty-backends">
                {snapshot.backends.map((backend) => (
                  <span key={backend.id}>
                    <span
                      className={`wb-connection-dot ${backend.available ? "is-available" : ""}`}
                    />
                    {backend.label}
                  </span>
                ))}
              </div>
              {!snapshot.backends.some((backend) => backend.available) && (
                <div className="wb-empty-notice">
                  <p>{text.noAgents}</p>
                  <button
                    type="button"
                    className="wb-text-button"
                    onClick={() => setSettings(true)}
                  >
                    {text.backendSettings}
                    <ChevronRight size={14} />
                  </button>
                </div>
              )}
            </div>
          )}
        </main>
        {changes && project && (
          <ChangesPanel
            key={project.id}
            project={project}
            api={api}
            text={text}
            onClose={() => setChanges(false)}
          />
        )}
      </div>
      {settings && (
        <SettingsDialog
          settings={snapshot.settings}
          backends={snapshot.backends}
          api={api}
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
                <label className="wb-field">
                  <span>{text.sessionTitle}</span>
                  <input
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
              <button
                type="button"
                className="wb-button"
                disabled={busy}
                onClick={() => setConfirmation(null)}
              >
                {text.cancel}
              </button>
              <button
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
              </button>
            </footer>
          </form>
        </Modal>
      )}
    </div>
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
  if (snapshot) return <Workspace api={api} snapshot={snapshot} />;
  const text = strings("zh-CN");
  return (
    <div className="wb-app wb-loading-screen">
      {error ? (
        <>
          <TerminalSquare size={30} />
          <h1>{text.connectionFailed}</h1>
          <p role="alert">{error}</p>
          <button
            type="button"
            className="wb-button"
            onClick={() => setAttempt((previous) => previous + 1)}
          >
            {text.retry}
          </button>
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
