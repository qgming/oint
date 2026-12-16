import { List, mount, signal, Text, View } from "nsh";
import { Button, ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { Window } from "nsh/desktop";
import { NavigationSidebar } from "./src/navigation/navigation-sidebar";
import { ConversationComposer } from "./src/conversation/conversation-composer";
import { ApprovalPanel } from "./src/conversation/approval-panel";
import { ConversationMessageRow } from "./src/conversation/message-row";
import { conversationRows } from "./src/conversation/conversation-rows";
import { InspectorPanel } from "./src/inspector/inspector-panel";
import { ConfirmationDialog, ProjectEditDialog, SessionRenameDialog } from "./src/navigation/edit-dialogs";
import { SettingsDialog } from "./src/settings/settings-dialog";
import { QUIET_BUTTON } from "./src/design/controls";
import { Icon } from "./src/design/icons";
import { SIDEBAR, INSPECTOR, TITLE_HEIGHT } from "./src/design/layout";
import { Welcome, WorkbenchHeader } from "./src/workspace/header";
import { createWorkspace } from "./src/workspace/controller";
import { parseCollaborationState } from "./src/collaboration/types";
import {
  agentCatalog, answerApproval, archiveSession, backendVersion, cancelTurn, configureBackend, preferences,
  refreshAgents, renameSession, setDefaults, setPreference, updateProject,
} from "./src/workbench";

function App() {
  const processOpen = signal(true);
  const {
    state, selected, currentProject, currentProjectId, selectedSession, selectedProject, expanded,
    inspector, fileProject, sizes, sidebarOpen, sidebarWidth, inspectorWidth, persist, search, searchOpen, archivedView,
    selectFileProject, saveExpanded, setArchivedView, chooseSession, newSession, archiveOrRestore, addProjectFromPicker,
    openProjectFolderInShell, openProjectEdit, openSessionRename, editTarget, sessionEdit, projectEdit, confirmation,
    confirmDelete, confirmRemove, remove, settingsOpen, catalog, acceptCatalog, configureSelectedSession,
    page, olderLoading, followingLatest, loadOlderMessages, returnToLatest, messageList, draft, saveDraft, send,
    queued, queueMessage, editQueued, removeQueued, queuePaused, retryQueued, resumeQueued, cancelActiveTurn,
    busy, configurationBusy, error, act, refresh,
  } = createWorkspace();
  const {
    inspectorOpen, setInspectorOpen, panel, surfaces, showSurface, openProjectFiles,
    directory, preview, fileBusy, fileError, openFiles, selectFile,
  } = inspector;

  return <Window id="main" title="Oint" titleBar={{ style: "hidden", height: TITLE_HEIGHT, controlsOffset: { x: 8, y: 3 } }}>
    <View class="flex-1 bg-background text-foreground">
      <ResizablePanelGroup axis="horizontal" class="min-h-0 flex-1" testID="workbench-panels" handleClass="w-px bg-border group-hover:bg-muted-foreground/50 group-active:bg-primary" handleAccessibilityLabel="调整工作台面板宽度">
        <ResizablePanel size={sizes().sidebar} minSize={SIDEBAR.min} maxSize={sizes().sidebarMax} fixed visible={sidebarOpen()} onResize={({ size }) => {
          sidebarWidth.set(Math.round(size));
          persist("sidebarWidth", String(Math.round(size)));
        }} class="min-h-0 min-w-0 bg-sidebar">
          <NavigationSidebar
            projects={state().projects}
            sessions={state().sessions}
            selectedProjectId={currentProjectId()}
            selectedSessionId={selectedSession()}
            searchQuery={search()}
            searchOpen={searchOpen()}
            expandedProjectIds={expanded()}
            settingsOpen={settingsOpen()}
            archivedView={archivedView()}
            onSearchQueryChange={(value) => search.set(value)}
            onSearchOpenChange={(value) => searchOpen.set(value)}
            onExpandedProjectsChange={(value) => saveExpanded(new Set(value))}
            onArchivedViewChange={setArchivedView}
            onSelectProject={(id) => { selectedProject.set(id); selectFileProject(id); }}
            onSelectSession={chooseSession}
            onRenameSession={openSessionRename}
            onArchiveSession={archiveOrRestore}
            onCollapse={() => { sidebarOpen.set(false); persist("sidebarOpen", "false"); }}
            onAddProject={addProjectFromPicker}
            onNewSession={(id) => { void newSession(id); }}
            onEditProject={openProjectEdit}
            onOpenProjectFolder={openProjectFolderInShell}
            onOpenSettings={() => settingsOpen.set(true)}
            onDeleteSession={confirmDelete}
            onRemoveProject={confirmRemove}
            onBrowseProject={openProjectFiles}
          />
        </ResizablePanel>

        <ResizablePanel class="min-w-0">
          <View class="relative min-h-0 flex-1">
            <WorkbenchHeader projectName={currentProject()?.name} session={selected()} status={page()?.lastStatus}
              sidebarOpen={sidebarOpen()} inspectorOpen={inspectorOpen()}
              showSidebar={() => { sidebarOpen.set(true); persist("sidebarOpen", "true"); }}
              showInspector={() => setInspectorOpen(true)}
              statusActions={{ project: currentProject(), onOpenWorkspace: () => { if (currentProject()) void openProjectFolderInShell(currentProject()!.id); },
                onOpenDiff: () => { if (currentProject()) selectFileProject(currentProject()!.id); showSurface("diff"); },
                onOpenGit: () => { if (currentProject()) selectFileProject(currentProject()!.id); showSurface("git"); },
                onOpenAgents: inspector.inspectAgent, onOpenTeam: () => showSurface("team") }} />
            {!selected() ? <Welcome catalog={catalog()} onAdd={addProjectFromPicker} /> : <>
              <List each={conversationRows(page()?.items ?? [], page()?.activeTurnId, page()?.collaborationState ? parseCollaborationState(page()!.collaborationState!) : null, selectedSession())} keyExtractor={(row) => row.key} ref={(value) => messageList.set(value)} testID="message-list" class="min-h-0 flex-1" contentClass="gap-2 py-5" initialScrollAtEnd maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 0 }} loadMoreAtStartThreshold={0.25}
                onLoadMoreAtStart={() => { if (page()?.nextBefore != null && !olderLoading()) void loadOlderMessages(); }}
                onScroll={({ offset, contentSize, size }) => { followingLatest.set(contentSize.height - size.height - offset.y <= 48); }}
                header={() => <View class="items-center">{page()?.nextBefore != null && <Button testID="older-messages" class={`${QUIET_BUTTON} my-2 text-muted-foreground`} disabled={olderLoading()} onPress={() => { void loadOlderMessages(); }}>{olderLoading() ? "读取中…" : "加载更早的消息"}</Button>}</View>}
                empty={() => <View class="flex-1 items-center justify-center px-6">
                  <Text class="mb-2 text-lg font-medium">准备好开始了</Text>
                  <Text class="text-center text-sm text-muted-foreground">描述你的任务，Agent 会在这个项目中工作。</Text>
                </View>}>
                {(row) => <ConversationMessageRow row={row()} projectId={currentProjectId()} projectPath={currentProject()?.path} collaboration={page()?.collaborationState ? parseCollaborationState(page()!.collaborationState!) : null} onInspectAgent={inspector.inspectAgent} />}
              </List>
              {page() && (!page()!.atLatest || !followingLatest()) && <Button testID="latest-messages" class="absolute bottom-[172px] left-1/2 z-10 h-9 w-9 -translate-x-1/2 items-center justify-center rounded-full border border-border bg-card text-foreground shadow-md hover:bg-accent" accessibilityLabel="回到最新消息" tooltip="回到最新消息" onPress={returnToLatest}><Icon name="arrowDown" size={17} /></Button>}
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
                sending={busy()}
                active={!!page()?.activeTurnId}
                configuring={busy() || configurationBusy()}
                error={error() || page()?.error || ""}
                queued={queued()}
                queuePaused={queuePaused()}
                onChange={(value) => saveDraft(selectedSession(), value)}
                onSend={send}
                onQueue={queueMessage}
                onEditQueued={editQueued}
                onRemoveQueued={removeQueued}
                onRetryQueued={retryQueued}
                onResumeQueued={resumeQueued}
                onCancel={cancelActiveTurn}
                onConfigure={configureSelectedSession}
              />
            </>}
          </View>
        </ResizablePanel>

        <ResizablePanel size={sizes().inspector} minSize={INSPECTOR.min} maxSize={sizes().inspectorMax} fixed visible={inspectorOpen()} onResize={({ size }) => {
          inspectorWidth.set(Math.round(size));
          persist("inspectorWidth", String(Math.round(size)));
        }} class="min-h-0 min-w-0 bg-background">
          <InspectorPanel
            open={inspectorOpen}
            panel={panel}
            surfaces={surfaces}
            onOpenChange={setInspectorOpen}
            onPanelChange={inspector.selectPanel}
            onSurfacesChange={surfaces.set}
            project={fileProject}
            projects={() => state().projects}
            session={selected}
            catalog={catalog}
            sessions={() => state().sessions}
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
        </ResizablePanel>
      </ResizablePanelGroup>

      {!!error() && <View class="absolute bottom-[172px] left-1/2 z-10 max-w-3/4 -translate-x-1/2 rounded-lg border border-destructive/40 bg-background px-4 py-2 shadow-lg" accessibilityLiveRegion="polite"><Text class="text-sm text-destructive">{error()}</Text></View>}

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
        actions={{ agentCatalog, backendVersion, refreshAgents, configureBackend, setDefaults, preferences, setPreference }}
        catalog={catalog()}
        onCatalogChange={acceptCatalog}
        sessions={state().sessions}
        projects={state().projects}
        onDeleteSession={confirmDelete}
        onRestoreSession={async (id) => { await archiveSession(id, false); await refresh(); }}
        onOpenSession={(id) => { settingsOpen.set(false); chooseSession(id); }}
        version="0.1.0"
      />
      <ConfirmationDialog confirmation={confirmation} onConfirm={remove} onClose={() => confirmation.set(null)} />
    </View>
  </Window>;
}

mount(() => <App />);
