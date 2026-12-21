import { appInfo, cleanup, computed, effect, keymap, List, mount, signal, Text, View, type ScrollEvent } from "nsh";
import { Button } from "nsh/base";
import { Window } from "nsh/desktop";
import { NavigationSidebar } from "./src/navigation/navigation-sidebar";
import { ConversationComposer } from "./src/conversation/conversation-composer";
import { ApprovalPanel } from "./src/conversation/approval-panel";
import { ConversationMessageRow } from "./src/conversation/message-row";
import { createConversationRows, type ConversationRow } from "./src/conversation/conversation-rows";
import { InspectorPanel } from "./src/inspector/inspector-panel";
import { currentLanguage, t } from "./src/i18n";
import { ConfirmationDialog, ProjectEditDialog, SessionRenameDialog } from "./src/navigation/edit-dialogs";
import { SettingsDialog } from "./src/settings/settings-dialog";
import { AnimatedWorkbenchPanels } from "./src/design/animated-panels";
import { FOCUS, QUIET_BUTTON } from "./src/design/controls";
import { Icon } from "./src/design/icons";
import { SIDEBAR, INSPECTOR, TITLE_HEIGHT } from "./src/design/layout";
import { scrollerButtonStyle } from "./src/design/motion";
import { imageLightboxOpen } from "./src/design/image-lightbox-state";
import { EmptySessionPrompt, WorkbenchHeader } from "./src/workspace/header";
import { createWorkspace } from "./src/workspace/controller";
import { createKeyedListSource } from "./src/list-source";
import {
  agentCatalog, answerApproval, archiveSession, backendVersion, cancelTurn, configureBackend, preferences,
  refreshAgents, renameSession, removeSearchCredential, searchCredentialConfigured, setDefaults, setPreference, setSearchCredential, updateProject, type Message,
} from "./src/workbench";
import { Hint } from "./src/design/hint";
import { AppErrorBoundary } from "./src/design/app-error-boundary";
import { createNavNoticeRegistry } from "./src/navigation/notices";
import { createUpdateController } from "./src/settings/update-controller";

const EMPTY_MESSAGES: Message[] = [];

function App() {
  let lastMessageScroll: ScrollEvent | undefined;
  let draggingMessages = false;
  let momentumMessages = false;
  let messageScrollIntentUntil = 0;
  const {
    state, projects, sessions, selected, currentProject, currentProjectId, selectedSession, selectedProject, expanded, languageReady,
    inspector, fileProject, sizes, sidebarOpen, setSidebarOpen, sidebarWidth, inspectorWidth,
    sidebarAnimator, inspectorAnimator, resetSidebarWidth, resetInspectorWidth, persist, search, searchOpen, archivedView,
    selectFileProject, saveExpanded, chooseSession, newSession, archiveOrRestore, addProjectFromPicker,
    openProjectFolderInShell, openProjectEdit, openSessionRename, editTarget, sessionEdit, projectEdit, confirmation,
    confirmDelete, confirmRemove, remove, settingsOpen, catalog, acceptCatalog, configureSelectedSession,
    page, olderLoading, followingLatest, setFollowingLatest, loadOlderMessages, returnToLatest, messageList, draft, saveDraft, send,
    attachments, pickingAttachments, addAttachments, pasteAttachmentFiles, removeAttachment,
    queued, queueMessage, editQueued, removeQueued, queuePaused, retryQueued, resumeQueued, cancelActiveTurn, sendQueuedNow,
    busy, configurationBusy, error, act, refresh,
  } = createWorkspace();
  const appUpdater = createUpdateController({
    development: appInfo().development,
    hasActiveWork: () => busy() || sessions().some((session) => ["running", "awaitingApproval"].includes(session.status)),
  });
  const sessionNoticeRegistry = createNavNoticeRegistry();
  const noticeRevision = signal(0);
  const sessionStatusOpen = signal(false);
  const sessionNotices = computed(() => {
    noticeRevision();
    return sessionNoticeRegistry.update(sessions(), selectedSession());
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
    inspectorOpen, setInspectorOpen, panel, surfaces, showSurface, openProjectFiles,
    directory, preview, fileBusy, fileError, openFiles, selectFile,
  } = inspector;
  const resetMessageScroll = () => {
    lastMessageScroll = undefined;
    draggingMessages = false;
    momentumMessages = false;
    messageScrollIntentUntil = 0;
  };
  effect(() => { selectedSession(); resetMessageScroll(); });

  // Ctrl+B / Cmd+B toggles the left navigation sidebar; Ctrl+Shift+B / Cmd+Shift+B toggles the right inspector.
  keymap.bind("mod+b", () => {
    if (settingsOpen() || confirmation() || editTarget()) return;
    setSidebarOpen(!sidebarOpen());
  }, { when: "notEditing" });
  keymap.bind("mod+shift+b", () => {
    if (settingsOpen() || confirmation() || editTarget()) return;
    setInspectorOpen(!inspectorOpen());
  }, { when: "notEditing" });

  const collaborationState = computed(() => page()?.collaborationState);
  const collaboration = computed(() => collaborationState() ?? null);
  const messageItems = computed(() => page()?.items ?? EMPTY_MESSAGES);
  const activeTurnId = computed(() => page()?.activeTurnId);
  const buildRows = createConversationRows();
  const rows = computed(() => buildRows(messageItems(), activeTurnId(), collaboration(), selectedSession()));
  const snapshotRows = createKeyedListSource<ConversationRow>((row) => row.key);
  const list = computed(() => snapshotRows(rows()));
  const showLatestButton = () => Boolean(page() && !followingLatest());

  return <Window id="main" title="Oint" titleBar={{ style: "hidden", height: TITLE_HEIGHT, controlsOffset: { x: 8, y: 3 }, controls: imageLightboxOpen() ? "app" : "system" }}>
    <View class="min-w-0 flex-1 bg-background text-foreground">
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
        onSidebarReset={resetSidebarWidth}
        sidebar={
          <NavigationSidebar
            open={sidebarOpen()}
            projects={projects()}
            sessions={sessions()}
            selectedProjectId={currentProjectId()}
            selectedSessionId={selectedSession()}
            searchQuery={search()}
            searchOpen={searchOpen()}
            expandedProjectIds={expanded()}
            settingsOpen={settingsOpen()}
            archivedView={archivedView()}
            sessionNotices={sessionNotices()}
            updateHint={updateHint()}
            onUpdatePress={() => { if (appUpdater.status() === "readyOnQuit") settingsOpen.set(true); else if (appUpdater.update()) void appUpdater.download(); }}
            onAcknowledgeSession={acknowledgeSession}
            onSearchQueryChange={(value) => search.set(value)}
            onSearchOpenChange={(value) => searchOpen.set(value)}
            onExpandedProjectsChange={(value) => saveExpanded(new Set(value))}
            onSelectProject={(id) => { selectedProject.set(id); selectFileProject(id); }}
            onSelectSession={chooseSession}
            onRenameSession={openSessionRename}
            onArchiveSession={archiveOrRestore}
            onCollapse={() => setSidebarOpen(false)}
            onAddProject={addProjectFromPicker}
            onNewSession={(id) => { void newSession(id); }}
            onEditProject={openProjectEdit}
            onOpenProjectFolder={openProjectFolderInShell}
            onOpenSettings={() => settingsOpen.set(true)}
            onDeleteSession={confirmDelete}
            onRemoveProject={confirmRemove}
            onBrowseProject={openProjectFiles}
          />
        }
        inspectorOpen={inspectorOpen()}
        inspectorSize={sizes().inspector}
        inspectorMin={INSPECTOR.min}
        inspectorMax={sizes().inspectorMax}
        inspectorAnimator={inspectorAnimator}
        onInspectorResize={(size, commit) => {
          const rounded = Math.round(size);
          inspectorWidth.set(rounded);
          if (commit) persist("inspectorWidth", String(rounded));
        }}
        onInspectorReset={resetInspectorWidth}
        inspector={
          <InspectorPanel
            open={inspectorOpen}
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
            onClearPreview={() => preview.set(null)}
          />
        }
      >
        <View class="relative min-h-0 min-w-0 flex-1">
          <WorkbenchHeader projectName={currentProject()?.name} session={selected()}
            statusOpen={sessionStatusOpen}
            sidebarOpen={sidebarOpen()} inspectorOpen={inspectorOpen()}
            showSidebar={() => setSidebarOpen(true)}
            showInspector={() => setInspectorOpen(true)}
            statusActions={{ project: currentProject(), onOpenWorkspace: () => { if (currentProject()) void openProjectFolderInShell(currentProject()!.id); },
              onOpenDiff: () => { if (currentProject()) selectFileProject(currentProject()!.id); showSurface("diff"); },
              onOpenGit: () => { if (currentProject()) selectFileProject(currentProject()!.id); showSurface("git"); },
              onOpenAgents: inspector.inspectAgent, onOpenTeam: () => showSurface("team") }} />
          <If when={!!selected()} else={<View testID="empty-state" class="min-h-0 flex-1" />}>
            <View class="relative min-h-0 min-w-0 flex-1">
              <List each={list()} keyExtractor={(row) => row.key} ref={(value) => messageList.set(value)} testID="message-list" class="min-h-0 min-w-0 flex-1" contentClass="gap-6 pt-6 pb-8" initialScrollAtEnd maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 48 }} loadMoreAtStartThreshold={0.25}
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
                {(row) => <ConversationMessageRow row={row().value()} sessionId={selectedSession()} projectId={currentProjectId()} projectPath={currentProject()?.path} collaboration={collaboration()} onInspectAgent={inspector.inspectAgent} />}
              </List>
              <View
                class="absolute bottom-4 left-1/2 z-10 -translate-x-1/2"
                style={scrollerButtonStyle(showLatestButton())}
                accessibilityElementsHidden={!showLatestButton()}
                importantForAccessibility={showLatestButton() ? "auto" : "no-hide-descendants"}
              >
                <Button
                  testID={showLatestButton() ? "latest-messages" : undefined}
                  class={`h-8 w-8 items-center justify-center rounded-full border border-border bg-background text-foreground shadow-sm transition-colors hover:bg-muted ${FOCUS}`}
                  accessibilityLabel={t("conversation.scrollLatest")}
                  tooltip={<Hint text={t("conversation.scrollLatest")} />}
                  onPress={() => { resetMessageScroll(); returnToLatest(); }}
                >
                  <Icon name="arrowDown" size={15} />
                </Button>
              </View>
            </View>
            {!!page()?.approvals.length && <ApprovalPanel backend={selected()!.backend} approvals={page()!.approvals} disabled={busy()}
              onAnswer={(request, answer) => {
                const current = page();
                if (!current || current.sessionId !== selectedSession()) return;
                const pending = current.approvals.some((item) => item.id === request.id
                  && item.sessionId === request.sessionId && item.turnId === request.turnId);
                if (pending) void act(() => answerApproval(request.sessionId, request.id, request.turnId, answer));
              }} />}
            <ConversationComposer
              session={selected()!}
              catalog={catalog()}
              value={draft()}
              attachments={attachments()}
              pickingAttachments={pickingAttachments()}
              sending={busy()}
              active={!!page()?.activeTurnId}
              configuring={busy() || configurationBusy()}
              error={error() || page()?.error || ""}
              queued={queued()}
              queuePaused={queuePaused()}
              onChange={(value) => saveDraft(selectedSession(), value)}
              onAttach={() => { void addAttachments(); }}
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
      </AnimatedWorkbenchPanels>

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
        actions={{ agentCatalog, backendVersion, refreshAgents, configureBackend, setDefaults, preferences, setPreference, searchCredentialConfigured, setSearchCredential, removeSearchCredential }}
        catalog={catalog()}
        onCatalogChange={acceptCatalog}
        sessions={sessions()}
        projects={projects()}
        onDeleteSession={confirmDelete}
        onRestoreSession={async (id) => { await archiveSession(id, false); await refresh(); }}
        onOpenSession={(id) => { settingsOpen.set(false); chooseSession(id); }}
        version={appInfo().version ?? undefined}
        updater={appUpdater}
      />
      <ConfirmationDialog confirmation={confirmation} onConfirm={remove} onClose={() => confirmation.set(null)} />
    </View>
  </Window>;
}

mount(() => <AppErrorBoundary><App /></AppErrorBoundary>);
