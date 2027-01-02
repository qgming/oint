import { appInfo, batch, cleanup, computed, effect, keymap, List, mount, signal, Text, View, type ScrollEvent } from "nsh";
import { Window } from "nsh/desktop";
import { Button, Dialog } from "nsh/base";
import { NavigationSidebar } from "./src/navigation/navigation-sidebar";
import { ConversationComposer } from "./src/conversation/conversation-composer";
import { ApprovalPanel } from "./src/conversation/approval-panel";
import { ConversationMessageRow } from "./src/conversation/message-row";
import { ConversationFiles } from "./src/conversation/timeline/markdown-view";
import { createConversationRows, displayedSessionError } from "./src/conversation/conversation-rows";
import { InspectorPanel } from "./src/inspector/inspector-panel";
import { createSideSession } from "./src/inspector/side-session";
import { currentLanguage, t } from "./src/i18n";
import { ConfirmationDialog, ProjectEditDialog, SessionRenameDialog } from "./src/navigation/edit-dialogs";
import { SessionSearchModal } from "./src/navigation/session-search-modal";
import { SettingsDialog } from "./src/settings/settings-dialog";
import { SkillDetailsPage } from "./src/settings/skills-library";
import { BuiltinToolDetailsPage, type BuiltinToolId } from "./src/settings/builtin-tools";
import { AnimatedWorkbenchPanels, createDrawerAnimator } from "./src/design/animated-panels";
import { FOCUS, OUTLINE_BUTTON, QUIET_BUTTON } from "./src/design/controls";
import { Icon } from "./src/design/icons";
import { SIDEBAR, INSPECTOR, TITLE_HEIGHT } from "./src/design/layout";
import { scrollerButtonStyle } from "./src/design/motion";
import { imageLightboxOpen } from "./src/design/image-lightbox-state";
import { ImageLightbox } from "./src/design/image-lightbox";
import { DrawingBoard } from "./src/conversation/drawing-board";
import { drawingBoardOpen } from "./src/conversation/drawing-board-state";
import { EmptySessionPrompt, WorkbenchHeader, type ResolvedWorkspaceTab } from "./src/workspace/header";
import { EmptyWorkspaceScreen } from "./src/workspace/empty-workspace";
import { ManagedAgentDetailTab, NativeAgentDetailTab } from "./src/workspace/agent-detail-tab";
import { descendantNativeAgents } from "./src/collaboration/types";
import { createProjectBoardPage, ProjectBoardPage, ProjectBoardPanel } from "./src/kanban/project-board-page";
import { createWorkspace } from "./src/workspace/controller";
import {
  agentCatalog, answerApproval, archiveSession, backendVersion, builtinToolDefinition, configureBackend, messages, preferences,
  refreshAgents, renameSession, removeSearchCredential, searchCredentialConfigured, setDefaults, setPreference, setSearchCredential, skills, readSkill, importSkill, createSkill, copySkill, updateSkill, deleteSkill, setSkillEnabled, updateProject, watch, type Message,
} from "./src/workbench";
import { Hint } from "./src/design/hint";
import { AppErrorBoundary } from "./src/design/app-error-boundary";
import { createNavNoticeRegistry, createOwnedNoticeRegistry } from "./src/navigation/notices";
import { createUpdateController } from "./src/settings/update-controller";

const EMPTY_MESSAGES: Message[] = [];

function App() {
  let lastMessageScroll: ScrollEvent | undefined;
  let draggingMessages = false;
  let momentumMessages = false;
  let messageScrollIntentUntil = 0;
  const {
    state, projects, sessions, primarySessions, activity, projectIndex, sessionIndex, selected, currentProject, currentProjectId, selectedSession, selectedProject, expanded, languageReady,
    boardActive, boardProjectId, selectBoardProject,
    tabs, activeTabId, activeTab, selectTab, closeTab,
    openAgentDetailTab, openNativeAgentTab,
    inspector, fileProject, panelLayout, sidebarOpen, setSidebarOpen, sidebarWidth,
    sidebarAnimator, inspectorAnimator, resetSidebarWidth, resizeInspector, persist, searchOpen, archivedView,
    navigationSections, setProjectSectionOpen, setHistoryGroupOpen,
    selectFileProject, saveExpanded, chooseSession, newSession, archiveOrRestore, addProjectFromPicker,
    openProjectFolderInShell, openProjectEdit, openSessionRename, editTarget, sessionEdit, projectEdit, confirmation,
    confirmDelete, confirmRemove, remove, settingsOpen, catalog, acceptCatalog, configureSelectedSession,
    page, olderLoading, followingLatest, setFollowingLatest, loadOlderMessages, returnToLatest, messageList, draft, saveDraft, send,
    attachments, attachmentDrafts, saveAttachments, pickingAttachments, addAttachments, addImageAttachments, addDrawingAttachment, pasteAttachmentFiles, removeAttachment,
    queued, queueMessage, editQueued, removeQueued, queuePaused, retryQueued, resumeQueued, cancelActiveTurn, sendQueuedNow,
    busy, configurationBusy, error, act, refresh,
  } = createWorkspace();
  const appUpdater = createUpdateController({
    development: appInfo().development,
    hasActiveWork: () => busy() || sessions().some((session) => ["running", "awaitingApproval"].includes(session.status)),
  });
  const expandedAgentTasks = new Map<string, Set<string>>();
  const noticeRevision = signal(0);
  const sessionNoticeRegistry = createNavNoticeRegistry({
    async readLastStatus(id) {
      const runtimeId = state().runtimeId;
      const result = await messages(id, 0);
      if (result.runtimeId !== runtimeId || state().runtimeId !== runtimeId || result.sessionId !== id || result.activeTurnId) return;
      return result.lastStatus ?? (result.error ? "failed" : undefined);
    },
    onChange: () => noticeRevision.update((value) => value + 1),
  });
  cleanup(sessionNoticeRegistry.reset);
  const sessionStatusOpen = signal(false);
  const skillDetailsId = signal("");
  const skillDetailsDirty = signal(false);
  const skillDetailsBusy = signal(false);
  const pendingSkillDetails = signal<string | null>(null);
  const toolDetailsId = signal<BuiltinToolId | "">("");
  const sessionNotices = computed(() => {
    noticeRevision();
    return sessionNoticeRegistry.update(primarySessions(), boardActive() ? undefined : selectedSession());
  });
  const updateHint = computed(() => {
    const update = appUpdater.update();
    return update ? { version: update.version, status: appUpdater.status() } : undefined;
  });
  const acknowledgeSession = (id: string) => {
    sessionNoticeRegistry.acknowledge(id);
    noticeRevision.update((value) => value + 1);
  };
  cleanup(appUpdater.dispose);
  // Wait for the saved language before the startup update check so release
  // notes are requested in the language the app shows.
  effect(() => { if (languageReady()) appUpdater.start(); });
  const {
    inspectorOpen, setInspectorOpen, panel, surfaces, showSurface,
    directory, preview, fileBusy, fileError, openFiles, selectFile,
  } = inspector;
  const side = createSideSession({ parent: selected, sessions, refresh: () => refresh(true, false) });
  const viewedSideSession = signal<string>();
  const boardVisited = signal(false);
  const board = createProjectBoardPage({
    active: boardActive,
    projects,
    sessions,
    catalog,
    projectId: boardProjectId,
    selectProject: selectBoardProject,
    watchProjectBoard: (projectId, listener) => watch(listener, { projectId: () => projectId() ?? "" }, false),
    onWillTogglePanel: (open) => boardAnimator.prepare(open),
    onAddProject: () => { void addProjectFromPicker(); },
  });
  const rightOpen = () => boardActive() ? board.panelOpen() : inspectorOpen();
  const sizes = computed(() => panelLayout(rightOpen()));
  const boardAnimator = createDrawerAnimator(board.panelOpen, "right", () => sizes().inspector);
  const rightAnimator = {
    mounted: () => inspectorAnimator.mounted() || boardAnimator.mounted(),
    visible: () => (boardActive() ? boardAnimator : inspectorAnimator).visible(),
    prepare: (open: boolean) => (boardActive() ? boardAnimator : inspectorAnimator).prepare(open),
    style: () => (boardActive() ? boardAnimator : inspectorAnimator).style(),
  };
  const ownedNoticeRegistry = createOwnedNoticeRegistry();
  const ownedNotices = computed(() => ownedNoticeRegistry.update(state(), {
    sideSessionId: !boardActive() && inspectorOpen() && panel() === "side-session" && viewedSideSession() === side.session()?.id
      ? viewedSideSession() : undefined,
    boardSessionId: board.viewedSessionId(),
    boardProjectId: boardActive() ? boardProjectId() : undefined,
    taskId: board.viewedTaskId(),
  }));
  const openProjectBoard = () => batch(() => {
    const notice = ownedNotices().board;
    if (notice?.taskId) board.openTask(notice.projectId, notice.taskId, notice.sessionId);
    else if (notice) board.openChat(notice.projectId, notice.sessionId);
    else if (!boardVisited() && !boardProjectId() && projectIndex().has(currentProjectId())) board.selectProject(currentProjectId());
    boardVisited.set(true);
    boardActive.set(true);
  });
  const openSideConversation = (parentId: string) => batch(() => {
    chooseSession(parentId);
    showSurface("side-session");
  });
  const toggleRightPanel = () => {
    if (boardActive()) board.togglePanel();
    else setInspectorOpen(!inspectorOpen());
  };
  const openProjectFiles = (projectId: string) => batch(() => {
    boardActive.set(false);
    inspector.openProjectFiles(projectId);
  });
  const openProjectGit = (projectId: string) => {
    boardActive.set(false);
    selectFileProject(projectId);
    showSurface("git");
  };
  const conversationFiles = {
    root: () => currentProject()?.path ?? "",
    open(path: string, line?: number) {
      const project = currentProject();
      if (project) inspector.openProjectFile(project.id, path, line);
    },
  };
  const resetMessageScroll = () => {
    lastMessageScroll = undefined;
    draggingMessages = false;
    momentumMessages = false;
    messageScrollIntentUntil = 0;
  };
  effect(() => { selectedSession(); resetMessageScroll(); });

  const imageModalOpen = () => imageLightboxOpen() || drawingBoardOpen();
  const modalOpen = () => imageModalOpen() || settingsOpen() || !!skillDetailsId() || !!toolDetailsId() || searchOpen() || confirmation() || editTarget();
  const showSettings = () => {
    settingsOpen.set(true);
    Window.get("settings")?.show();
    Window.get("settings")?.focus();
  };
  const showSkillDetails = (id: string) => {
    const current = Window.get("skill-details");
    if (id !== skillDetailsId() && (skillDetailsBusy() || skillDetailsDirty())) {
      if (!skillDetailsBusy()) pendingSkillDetails.set(id);
      current?.show();
      current?.focus();
      return;
    }
    skillDetailsId.set(id);
    if (id) {
      Window.get("skill-details")?.show();
      Window.get("skill-details")?.focus();
    }
  };
  // Ctrl+B / Cmd+B toggles the left navigation sidebar; Ctrl+Shift+B / Cmd+Shift+B toggles the right inspector.
  keymap.bind("mod+b", () => {
    if (modalOpen()) return;
    setSidebarOpen(!sidebarOpen());
  }, { when: "notEditing" });
  keymap.bind("mod+shift+b", () => {
    if (modalOpen()) return;
    toggleRightPanel();
  }, { when: "notEditing" });
  keymap.bind("mod+n", () => {
    if (modalOpen()) return;
    void newSession(boardActive() ? boardProjectId() : currentProjectId());
  }, { when: "notEditing" });
  keymap.bind("mod+shift+k", () => {
    if (modalOpen()) return;
    openProjectBoard();
  }, { when: "notEditing" });
  keymap.bind("mod+o", () => {
    if (modalOpen()) return;
    void addProjectFromPicker();
  }, { when: "notEditing" });
  keymap.bind("mod+shift+f", () => {
    if (imageModalOpen() || settingsOpen() || skillDetailsId() || toolDetailsId() || confirmation() || editTarget()) return;
    searchOpen.set(!searchOpen());
  }, { when: "notEditing" });
  keymap.bind("mod+k", () => {
    if (imageModalOpen() || settingsOpen() || skillDetailsId() || toolDetailsId() || confirmation() || editTarget()) return;
    searchOpen.set(!searchOpen());
  }, { when: "notEditing" });
  keymap.bind("mod+,", () => {
    if (imageModalOpen() || skillDetailsId() || toolDetailsId() || confirmation() || editTarget()) return;
    showSettings();
  }, { when: "notEditing" });

  const resolvedTabs = computed<ResolvedWorkspaceTab[]>(() => {
    const currentTabs = tabs();
    const active = activeTabId();
    const sessionMap = sessionIndex();
    const projectMap = projectIndex();
    const needsCollab = currentTabs.some((tab) => tab.kind === "agent-detail" || tab.kind === "native-agent");
    const collab = needsCollab ? (page()?.collaborationState ?? null) : null;
    return currentTabs.map((tab): ResolvedWorkspaceTab => {
      if (tab.kind === "session") {
        const s = sessionMap.get(tab.sessionId) ?? (selected()?.id === tab.sessionId ? selected() : undefined);
        const p = s?.projectId ? projectMap.get(s.projectId) : undefined;
        const title = s?.title || t("workspace.newSession");
        return {
          id: tab.id,
          title,
          tooltip: p ? `${p.name} · ${title}` : title,
          backend: s?.backend || catalog().defaultBackend || "claude",
          status: s?.status,
          active: tab.id === active,
        };
      }
      if (tab.kind === "pending-session") {
        const p = tab.projectId ? projectMap.get(tab.projectId) : undefined;
        const title = t("workspace.newSession");
        return {
          id: tab.id,
          title,
          tooltip: p ? `${p.name} · ${title}` : title,
          backend: selected()?.backend || catalog().defaultBackend || "claude",
          active: tab.id === active,
        };
      }
      if (tab.kind === "agent-detail") {
        const liveAgent = collab?.agents.find((item) => item.id === tab.agentId);
        let liveTaskStatus: string | undefined;
        if (collab?.tasks.length) {
          for (let i = collab.tasks.length - 1; i >= 0; i -= 1) {
            if (collab.tasks[i]!.childSessionId === tab.agentId) {
              liveTaskStatus = collab.tasks[i]!.status;
              break;
            }
          }
        }
        return {
          id: tab.id,
          title: tab.name,
          backend: tab.backend,
          status: liveTaskStatus ?? liveAgent?.status ?? sessions().find((session) => session.id === tab.agentId)?.status ?? tab.status ?? "idle",
          showStatusDot: true,
          active: tab.id === active,
        };
      }
      const liveNative = descendantNativeAgents(collab, tab.ownerSessionId)
        .find((item) => item.id === tab.agentId && item.backend === tab.backend);
      return {
        id: tab.id,
        title: tab.name,
        backend: tab.backend,
        status: liveNative?.status ?? tab.status ?? "idle",
        showStatusDot: true,
        active: tab.id === active,
      };
    });
  });

  const activeSessionTab = computed(() => {
    const tab = activeTab();
    return (tab?.kind === "session" || tab?.kind === "pending-session") ? selected() : undefined;
  });
  const activeAgentDetailTab = computed(() => {
    const tab = activeTab();
    return tab?.kind === "agent-detail" ? tab : undefined;
  });
  const activeNativeAgentTab = computed(() => {
    const tab = activeTab();
    return tab?.kind === "native-agent" ? tab : undefined;
  });
  const headerSession = computed(() => {
    const tab = activeTab();
    if (!tab) return undefined;
    if (tab.kind === "session" || tab.kind === "pending-session" || tab.kind === "agent-detail" || tab.kind === "native-agent") {
      return selected();
    }
    return undefined;
  });
  const inspectAgent = (agentId?: string) => {
    if (agentId) {
      const matched = collaboration()?.agents.find((item) => item.id === agentId);
      if (matched) {
        openAgentDetailTab(matched);
        return;
      }
    }
    inspector.inspectAgent(agentId);
  };

  const collaborationState = computed(() => page()?.collaborationState);
  const collaboration = computed(() => collaborationState() ?? null);
  const messageItems = computed(() => page()?.items ?? EMPTY_MESSAGES);
  const activeTurnId = computed(() => page()?.activeTurnId);
  const buildRows = createConversationRows();
  const rows = computed(() => buildRows(messageItems(), activeTurnId(), collaboration(), selectedSession()));
  const sessionPage = () => {
    const current = page();
    return current && current.sessionId === activeSessionTab()?.id ? current : null;
  };
  const displayedError = computed(() => {
    const current = sessionPage();
    return current?.error ? displayedSessionError(current, rows()) : "";
  });
  const composerError = () => error() || (displayedError() ? "" : sessionPage()?.error ?? "");
  const showLatestButton = () => Boolean(page() && !followingLatest());

  return <Window id="main" title="Oint" titleBar={{ style: "hidden", height: TITLE_HEIGHT, controlsOffset: { x: 8, y: imageLightboxOpen() || drawingBoardOpen() ? 12 : 3 }, controls: imageLightboxOpen() || drawingBoardOpen() ? "app" : "system" }}>
    <View class="min-w-0 flex-1 bg-background text-foreground">
      <ConversationFiles.Provider value={conversationFiles}>
      <AnimatedWorkbenchPanels
        sidebarOpen={sidebarOpen()}
        sidebarSize={sizes().sidebar}
        sidebarMin={SIDEBAR.min}
        sidebarMax={sizes().sidebarMax}
        sidebarAnimator={sidebarAnimator}
        onSidebarResize={(size, commit) => {
          const rounded = Math.round(size);
          sidebarWidth.set(rounded);
          if (commit) persist("sidebarWidth", String(rounded));
        }}
        onSidebarReset={() => resetSidebarWidth(rightOpen())}
        sidebar={
          <NavigationSidebar
            open={sidebarOpen()}
            projects={projects()}
            sessions={primarySessions()}
            activity={activity()}
            selectedProjectId={boardActive() ? boardProjectId() : currentProjectId()}
            selectedSessionId={boardActive() ? undefined : selectedSession()}
            searchOpen={searchOpen()}
            expandedProjectIds={expanded()}
            projectSectionOpen={navigationSections().projectsOpen}
            collapsedHistoryGroupIds={navigationSections().collapsedHistoryGroupIds}
            settingsOpen={settingsOpen()}
            archivedView={archivedView()}
            sessionNotices={sessionNotices()}
            projectBoardActive={boardActive()}
            projectBoardNotice={ownedNotices().board?.tone}
            sideSessionNotices={ownedNotices().side}
            onOpenProjectBoard={openProjectBoard}
            onOpenSideConversation={openSideConversation}
            updateHint={updateHint()}
            onUpdatePress={() => { if (appUpdater.status() === "readyOnQuit") showSettings(); else if (appUpdater.update()) void appUpdater.download(); }}
            onAcknowledgeSession={acknowledgeSession}
            onSearchOpenChange={(value) => searchOpen.set(value)}
            onExpandedProjectsChange={(value) => saveExpanded(new Set(value))}
            onProjectSectionOpenChange={setProjectSectionOpen}
            onHistoryGroupOpenChange={setHistoryGroupOpen}
            onSelectProject={(id) => { selectedProject.set(id); selectFileProject(id); }}
            onSelectSession={chooseSession}
            onRenameSession={openSessionRename}
            onArchiveSession={archiveOrRestore}
            onCollapse={() => setSidebarOpen(false)}
            onAddProject={addProjectFromPicker}
            onNewSession={(id) => { void newSession(id); }}
            onEditProject={openProjectEdit}
            onOpenProjectFolder={openProjectFolderInShell}
            onOpenSettings={showSettings}
            onDeleteSession={confirmDelete}
            onRemoveProject={confirmRemove}
            onBrowseProject={openProjectFiles}
          />
        }
        inspectorOpen={rightOpen()}
        inspectorSize={sizes().inspector}
        inspectorMin={INSPECTOR.min}
        inspectorMax={sizes().inspectorMax}
        inspectorAnimator={rightAnimator}
        onInspectorResize={resizeInspector}
        onInspectorReset={() => resizeInspector()}
        inspector={
          <View testID="right-panel-frame" class="min-h-0 flex-1 bg-sidebar">
          <If when={rightAnimator.mounted()}>
          <View class={boardActive() ? "hidden" : "min-h-0 flex-1"}>
          <InspectorPanel
            open={() => !boardActive() && inspectorOpen()}
            panel={panel}
            surfaces={surfaces}
            onOpenChange={setInspectorOpen}
            onPanelChange={inspector.selectPanel}
            onSurfacesChange={surfaces.set}
            project={fileProject}
            projects={() => projects()}
            session={selected}
            catalog={catalog}
            sessions={() => sessions()}
            language={currentLanguage}
            selectedAgentId={inspector.selectedAgentId}
            agentSelectionVersion={inspector.agentSelectionVersion}
            onSelectSession={chooseSession}
            directory={directory}
            preview={preview}
            fileBusy={fileBusy}
            fileError={fileError}
            onOpenDirectory={openFiles}
            onOpenFile={selectFile}
            onOpenInExplorer={(projectId) => { void openProjectFolderInShell(projectId); }}
            onClearPreview={inspector.clearPreview}
            onOpenAgentTab={openAgentDetailTab}
            onOpenNativeAgentTab={openNativeAgentTab}
            sideSession={side.session}
            sideNotice={() => ownedNotices().side[selectedSession()]}
            sideBusy={side.busy}
            sideError={side.error}
            onOpenSideConversation={side.open}
            onOpenSideFiles={openProjectFiles}
            onOpenSideGit={openProjectGit}
            onViewedSideSession={viewedSideSession.set}
          />
          </View>
          </If>
          <If when={boardAnimator.mounted()}>
            <View class={boardActive() ? "min-h-0 flex-1" : "hidden"}>
          <ProjectBoardPanel page={board} chatNotice={ownedNotices().boardChat} />
            </View>
          </If>
          </View>
        }
      >
        <If when={boardVisited()}>
          <ProjectBoardPage page={board}
            sidebarOpen={sidebarOpen()} showSidebar={() => setSidebarOpen(true)} />
        </If>
        <View class={boardActive() ? "hidden" : "relative min-h-0 min-w-0 flex-1 flex-col bg-sidebar"}>
          <WorkbenchHeader
                tabs={resolvedTabs()}
                onSelectTab={selectTab}
                onCloseTab={closeTab}
                session={headerSession()}
                statusOpen={sessionStatusOpen}
                sidebarOpen={sidebarOpen()}
                inspectorOpen={inspectorOpen()}
                showSidebar={() => setSidebarOpen(true)}
                showInspector={() => setInspectorOpen(true)}
                statusActions={{ progressPage: page,
                  onOpenAgents: inspectAgent, onOpenTeam: () => showSurface("team") }} />
          <View testID="workspace-surface" class="min-h-0 min-w-0 flex-1 overflow-hidden rounded-xl border border-border border-r-0 bg-background ml-[5px] mr-[2.5px] mt-0 mb-[5px]">

          <If when={!activeTab()}>
            <EmptyWorkspaceScreen
              onNewSession={() => { void newSession(currentProjectId()); }}
              onAddProject={() => { void addProjectFromPicker(); }}
              onSearchSessions={() => { searchOpen.set(true); }}
              onToggleSidebar={() => setSidebarOpen(!sidebarOpen())}
              onToggleInspector={toggleRightPanel}
              onOpenSettings={showSettings}
            />
          </If>


          <If when={!!activeAgentDetailTab()}>
            <ManagedAgentDetailTab
              parentSession={sessions().find((s) => s.id === activeAgentDetailTab()!.parentSessionId) ?? selected()}
              agentId={activeAgentDetailTab()!.agentId}
              agentName={activeAgentDetailTab()!.name}
              backend={activeAgentDetailTab()!.backend}
              sessions={sessions()}
              catalog={catalog()}
              projects={projects()}
              language={currentLanguage()}
              expandedTasksByAgent={expandedAgentTasks}
              attachmentDrafts={attachmentDrafts()}
              onAttachmentsChange={saveAttachments}
              onAddDrawing={addDrawingAttachment}
              onOpenFiles={openProjectFiles}
              onOpenGit={openProjectGit}
              onInspectAgent={inspectAgent}
              onRefresh={() => { void refresh(true, false); }}
            />
          </If>

          <If when={!!activeNativeAgentTab()}>
            <NativeAgentDetailTab
              ownerSession={sessions().find((s) => s.id === activeNativeAgentTab()!.ownerSessionId) ?? selected()}
              backend={activeNativeAgentTab()!.backend}
              agentId={activeNativeAgentTab()!.agentId}
              agentName={activeNativeAgentTab()!.name}
              language={currentLanguage()}
              onInspectAgent={inspectAgent}
            />
          </If>

          <If when={!!activeSessionTab()}>
            <View testID="conversation-canvas" class="relative min-h-0 min-w-0 flex-1 bg-background">
              <List each={rows()} keyExtractor={(row) => row.key} ref={(value) => messageList.set(value)} testID="message-list" class="min-h-0 min-w-0 flex-1" contentClass="gap-6 pt-6 pb-8" initialScrollAtEnd maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 48 }} loadMoreAtStartThreshold={0.25}
                onLoadMoreAtStart={() => { if (page()?.nextBefore != null && !olderLoading()) void loadOlderMessages(); }}
                onScrollDragStart={() => { draggingMessages = true; }}
                onScrollDragEnd={() => { draggingMessages = false; }}
                onMomentumStart={() => { momentumMessages = true; }}
                onMomentumEnd={() => { momentumMessages = false; }}
                onWheel={({ delta, modifiers }) => { if (delta.y && !modifiers.control && !modifiers.shift) messageScrollIntentUntil = Date.now() + 500; }}
                onKeyDown={({ key, defaultPrevented, isComposing }) => {
                  if (!defaultPrevented && !isComposing && ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(key)) messageScrollIntentUntil = Date.now() + 500;
                }}
                onScrollEnd={() => { draggingMessages = false; momentumMessages = false; messageScrollIntentUntil = 0; }}
                onScroll={(event) => {
                  const { offset, contentSize, size } = event;
                  const previous = lastMessageScroll;
                  lastMessageScroll = event;
                  const offsetChanged = !previous || Math.abs(offset.y - previous.offset.y) > 0.5;
                  const stableLayout = previous && Math.abs(contentSize.height - previous.contentSize.height) <= 0.5
                    && Math.abs(contentSize.width - previous.contentSize.width) <= 0.5
                    && Math.abs(size.height - previous.size.height) <= 0.5 && Math.abs(size.width - previous.size.width) <= 0.5;
                  if (offsetChanged && (draggingMessages || momentumMessages || Date.now() <= messageScrollIntentUntil || stableLayout)) {
                    setFollowingLatest(contentSize.height - size.height - offset.y <= 48);
                  }
                }}
                header={() => <View class="items-center">{page()?.nextBefore != null && <Button testID="older-messages" class={`${QUIET_BUTTON} my-2 text-muted-foreground`} disabled={olderLoading()} onPress={() => { setFollowingLatest(false); void loadOlderMessages(); }}>{olderLoading() ? t("conversation.olderLoading") : t("conversation.loadOlder")}</Button>}</View>}
                empty={() => <EmptySessionPrompt catalog={catalog()} projectName={currentProject()?.name} />} >
                {(row) => <ConversationMessageRow row={row()} sessionId={selectedSession()} projectId={currentProjectId()} projectPath={currentProject()?.path} collaboration={collaboration()} onInspectAgent={inspectAgent} />}
              </List>
              <View
                class="absolute bottom-4 left-1/2 z-10 -translate-x-1/2"
                style={scrollerButtonStyle(showLatestButton())}
                accessibilityElementsHidden={!showLatestButton()}
                importantForAccessibility={showLatestButton() ? "auto" : "no-hide-descendants"}
              >
                <Button
                  testID={showLatestButton() ? "latest-messages" : undefined}
                  class={`h-8 w-8 items-center justify-center rounded-full border border-border bg-popover text-foreground shadow-sm transition-colors hover:bg-hover ${FOCUS}`}
                  accessibilityLabel={t("conversation.scrollLatest")}
                  tooltip={<Hint text={t("conversation.scrollLatest")} />}
                  onPress={() => { resetMessageScroll(); returnToLatest(); }}
                >
                  <Icon name="arrowDown" size={15} />
                </Button>
              </View>
            </View>
            {!!page()?.approvals.length && <ApprovalPanel backend={activeSessionTab()!.backend} approvals={page()!.approvals} disabled={busy()}
              onAnswer={(request, answer) => {
                const current = page();
                if (!current || current.sessionId !== selectedSession()) return;
                const pending = current.approvals.some((item) => item.id === request.id
                  && item.sessionId === request.sessionId && item.turnId === request.turnId);
                if (pending) void act(() => answerApproval(request.sessionId, request.id, request.turnId, answer));
              }} />}
            <ConversationComposer
              session={activeSessionTab()!}
              project={currentProject()}
              page={page()}
              catalog={catalog()}
              value={draft()}
              attachments={attachments()}
              pickingAttachments={pickingAttachments()}
              sending={busy()}
              active={!!page()?.activeTurnId}
              configuring={busy() || configurationBusy()}
              error={composerError()}
              queued={queued()}
              queuePaused={queuePaused()}
              onOpenFiles={openProjectFiles}
              onOpenGit={openProjectGit}
              onChange={(value) => saveDraft(selectedSession(), value)}
              onAttach={() => { void addAttachments(); }}
              onAttachImages={() => { void addImageAttachments(); }}
              onAddDrawing={addDrawingAttachment}
              onPasteAttachments={pasteAttachmentFiles}
              onRemoveAttachment={removeAttachment}
              onSend={send}
              onQueue={queueMessage}
              onEditQueued={editQueued}
              onRemoveQueued={removeQueued}
              onRetryQueued={retryQueued}
              onSendQueuedNow={sendQueuedNow}
              onResumeQueued={resumeQueued}
              onCancel={cancelActiveTurn}
              onConfigure={configureSelectedSession}
            />
          </If>
          </View>
        </View>
      </AnimatedWorkbenchPanels>
      </ConversationFiles.Provider>

      {!!error() && <View class="absolute bottom-24 left-1/2 z-10 max-w-3/4 -translate-x-1/2 rounded-lg border border-destructive/40 bg-background px-4 py-2 shadow-lg" accessibilityLiveRegion="polite"><Text class="text-sm text-destructive">{error()}</Text></View>}

      <ProjectEditDialog
        project={projectEdit}
        onClose={() => editTarget.set(null)}
        onSaved={() => { void refresh(); }}
        updateProject={updateProject}
      />
      <SessionRenameDialog
        session={sessionEdit}
        onClose={() => editTarget.set(null)}
        onSaved={() => { void refresh(); }}
        renameSession={renameSession}
      />
      <SettingsDialog
        open={settingsOpen()}
        onOpenChange={settingsOpen.set}
        actions={{ agentCatalog, backendVersion, refreshAgents, configureBackend, setDefaults, preferences, setPreference, searchCredentialConfigured, setSearchCredential, removeSearchCredential, builtinToolDefinition, listSkills: skills, readSkill, importSkill, createSkill, copySkill, updateSkill, deleteSkill, setSkillEnabled }}
        catalog={catalog()}
        onCatalogChange={acceptCatalog}
        sessions={primarySessions()}
        projects={projects()}
        onDeleteSession={confirmDelete}
        onRestoreSession={async (id) => { await archiveSession(id, false); await refresh(); }}
        onOpenSession={(id) => { settingsOpen.set(false); chooseSession(id); }}
        onOpenSkillDetails={showSkillDetails}
        onOpenToolDetails={(id) => { toolDetailsId.set(id); Window.get("builtin-tool-details")?.show(); Window.get("builtin-tool-details")?.focus(); }}
        version={appInfo().version ?? undefined}
        updater={appUpdater}
      />
      <Window id="skill-details" title="技能" kind="normal" open={!!skillDetailsId()} defaultSize={{ width: 1080, height: 740 }} minSize={{ width: 720, height: 500 }} defaultPosition="parentCenter" restoreBounds titleBar={{ style: "hidden", height: 44, controls: "app" }}
        closeOnPress={false} closeOnEscape={false} onClosePress={() => showSkillDetails("")}
        onOpenChange={({ open }) => { if (!open) { skillDetailsId.set(""); pendingSkillDetails.set(null); } }}>
        <View class="h-full min-h-0 min-w-0 w-full flex-1">
          {!!skillDetailsId() && <SkillDetailsPage skillId={skillDetailsId()} actions={{ listSkills: skills, readSkill, importSkill, createSkill, copySkill, updateSkill, deleteSkill, setSkillEnabled }} onClose={() => skillDetailsId.set("")} onDirtyChange={skillDetailsDirty.set} onBusyChange={skillDetailsBusy.set} />}
          <Dialog testID="skill-discard-dialog" open={pendingSkillDetails() !== null} accessibilityLabel={t("settings.discardPrompt")}
            onOpenChange={({ open }) => { if (!open) pendingSkillDetails.set(null); }}
            class="m-auto w-[92%] max-w-[420px] gap-4 rounded-xl border border-border bg-popover p-5 text-popover-foreground shadow-xl" backdropClass="bg-black/30">
            <Text role="header" class="text-base font-semibold">{t("settings.discardPrompt")}</Text>
            <View class="flex-row justify-end gap-2">
              <Button testID="skill-keep-editing" class={QUIET_BUTTON + " text-sm"} onPress={() => pendingSkillDetails.set(null)}>{t("settings.keepEditing")}</Button>
              <Button testID="skill-discard" class={OUTLINE_BUTTON + " text-sm"} onPress={() => {
                const next = pendingSkillDetails();
                pendingSkillDetails.set(null);
                skillDetailsDirty.set(false);
                if (next !== null) skillDetailsId.set(next);
              }}>{t(pendingSkillDetails() === "" ? "settings.discardClose" : "settings.discardContinue")}</Button>
            </View>
          </Dialog>
        </View>
      </Window>
      <Window id="builtin-tool-details" title="内置工具" kind="normal" open={!!toolDetailsId()} defaultSize={{ width: 960, height: 720 }} minSize={{ width: 680, height: 500 }} defaultPosition="parentCenter" restoreBounds titleBar={{ style: "hidden", height: 44, controls: "app" }}
        onClosePress={() => toolDetailsId.set("")} onOpenChange={({ open }) => { if (!open) toolDetailsId.set(""); }}>
        {!!toolDetailsId() && <BuiltinToolDetailsPage toolId={toolDetailsId() as BuiltinToolId} actions={{ preferences, setPreference, searchCredentialConfigured, setSearchCredential, removeSearchCredential, builtinToolDefinition }} onBack={() => toolDetailsId.set("")} onClose={() => toolDetailsId.set("")} />}
      </Window>
      <SessionSearchModal
        open={searchOpen}
        sessions={primarySessions}
        projects={projects}
        selectedSessionId={() => boardActive() ? "" : selectedSession()}
        sessionNotices={sessionNotices}
        onSelectSession={chooseSession}
        onAcknowledgeSession={acknowledgeSession}
        onClose={() => searchOpen.set(false)}
      />
      <ConfirmationDialog confirmation={confirmation} onConfirm={remove} onClose={() => confirmation.set(null)} />
      <ImageLightbox />
      <DrawingBoard />
    </View>
  </Window>;
}

mount(() => <AppErrorBoundary><App /></AppErrorBoundary>);
