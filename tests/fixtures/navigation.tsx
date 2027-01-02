import { mount, signal, View } from "nsh";
import { Button } from "nsh/base";
import type { Project, Session } from "../../src/workbench";
import { NavigationSidebar } from "../../src/navigation/navigation-sidebar";
import { StatusDot } from "../../src/design/status-dot";

const project: Project = { id: "fixture-project", name: "Fixture project", path: "C:/fixture/project", icon: "folder" };
const originalSession: Session = { id: "fixture-session", projectId: project.id, title: "Fixture session", backend: "fixture", model: "", reasoningEffort: "", permissionMode: "ask-for-approval", sessionMode: "default", executionMode: "native", status: "running", createdAt: Date.now(), updatedAt: Date.now(), archived: false };

function NavigationFixture() {
  const status = signal("running");
  const notice = signal<"completed" | "attention" | "failed" | undefined>(undefined);
  const selected = signal<string | null>(null);
  const archived = signal(false);
  const action = signal("");
  const onArchive = () => archived.set(!archived());
  const sessions = () => [{ ...originalSession, status: status(), archived: archived() }];
  return <View class="h-full w-full">
    <View class="h-8 flex-row gap-1">
      <Button testID="set-running" class="h-6 w-6" onPress={() => status.set("running")}>R</Button>
      <Button testID="close-context-menu-outside" class="h-6 w-6" onPress={() => action.set("outside")}>O</Button>
      <Button testID="set-completed" class="h-6 w-6" onPress={() => status.set("idle")}>C</Button>
      <Button testID="set-failed" class="h-6 w-6" onPress={() => status.set("failed")}>F</Button>
      <Button testID="set-attention" class="h-6 w-6" onPress={() => status.set("awaitingApproval")}>A</Button>
      <Button testID="set-notice-completed" class="h-6 w-6" onPress={() => notice.set("completed")}>NC</Button>
      <Button testID="set-notice-attention" class="h-6 w-6" onPress={() => notice.set("attention")}>NA</Button>
      <Button testID="set-notice-failed" class="h-6 w-6" onPress={() => notice.set("failed")}>NF</Button>
      <Button testID="clear-selection" class="h-6 w-6" onPress={() => selected.set(null)}>X</Button>
      <Button testID="fixture-action" class="h-6 w-24">{action()}</Button>
      <StatusDot testID="persistent-agent-status" status="completed" />
    </View>
    <NavigationSidebar
      projects={[project]} sessions={sessions()} selectedProjectId={project.id} selectedSessionId={selected()} expandedProjectIds={new Set([project.id])}
      onOpenProjectBoard={() => action.set("project-board")} projectBoardActive={action() === "project-board"} projectBoardNotice={notice()}
      sideSessionNotices={notice() ? { [originalSession.id]: notice()! } : {}} onOpenSideConversation={(parentId) => action.set("side:" + parentId)}
      sessionNotices={notice() ? { [originalSession.id]: notice()! } : {}} updateHint={{ version: "0.1.7", status: "downloading" }}
      onCollapse={() => {}} onAddProject={() => {}} onNewSession={(projectId) => action.set(projectId ? `new-session:${projectId}` : "new-session:home")} onEditProject={() => action.set("project-edit")} onBrowseProject={() => action.set("project-browse")}
      onRemoveProject={() => {}} onOpenProjectFolder={() => {}} onOpenSettings={() => {}} onSelectProject={() => {}}
      onSelectSession={selected.set} onAcknowledgeSession={() => notice.set(undefined)} onRenameSession={() => action.set("session-rename")} onArchiveSession={onArchive} onDeleteSession={() => {}} onUpdatePress={() => {}}
    />
  </View>;
}

mount(() => <NavigationFixture />);
