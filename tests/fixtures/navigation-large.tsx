import { computed, mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { NavigationSidebar } from "../../src/navigation/navigation-sidebar";
import { SessionSearchModal } from "../../src/navigation/session-search-modal";
import type { Project, Session } from "../../src/workbench";

const projects: Project[] = Array.from({ length: 600 }, (_, index) => ({
  id: `project-${index}`, name: `Project ${index}`, path: `C:/fixture/project-${index}`, icon: "folder",
}));
const now = Date.now();
const initial: Session[] = Array.from({ length: 600 }, (_, index) => ({
  id: `session-${index}`, projectId: projects[0]!.id, title: `Session ${index}`, backend: "fixture", model: "", reasoningEffort: "",
  permissionMode: "ask-for-approval", sessionMode: "default", executionMode: "native", status: "idle", createdAt: now, updatedAt: now - index, archived: false,
}));

mount(() => {
  const sessions = signal(initial);
  const selected = signal<string | null>(null);
  const expanded = signal<ReadonlySet<string>>(new Set([projects[0]!.id]));
  const search = signal(false);
  const action = signal("");
  const oneProject = signal(false);
  const visibleProjects = computed(() => oneProject() ? projects.slice(0, 1) : projects);
  const update = (index: number) => sessions.update((saved) => saved.map((session, position) => position === index ? { ...session, title: `Updated ${index}`, status: "running" } : session));
  return <View class="h-full w-full">
    <View class="h-8 shrink-0 flex-row gap-2">
      <Button testID="navigation-large-update-visible" onPress={() => update(0)}>Update</Button>
      <Button testID="navigation-large-update-hidden" onPress={() => update(599)}>Hidden</Button>
      <Button testID="navigation-large-one-project" onPress={() => oneProject.set(true)}>One project</Button>
    </View>
    <Text testID="navigation-large-action" class="h-6 shrink-0">{action()}</Text>
    <NavigationSidebar projects={visibleProjects()} sessions={sessions()} selectedSessionId={selected()} expandedProjectIds={expanded()}
      onExpandedProjectsChange={expanded.set} onSelectSession={(id) => { selected.set(id); action.set(`selected:${id}`); }}
      searchOpen={search()} onSearchOpenChange={search.set} onCollapse={() => {}} onAddProject={() => {}} onNewSession={() => {}}
      onEditProject={(project) => action.set(`project:${project.id}`)} onBrowseProject={() => {}} onRemoveProject={() => {}}
      onOpenProjectFolder={() => {}} onOpenSettings={() => {}} onRenameSession={(session) => action.set(`rename:${session.id}`)}
      onArchiveSession={() => {}} onDeleteSession={() => {}} />
    <SessionSearchModal open={search} sessions={sessions} projects={visibleProjects} selectedSessionId={selected}
      onSelectSession={(id) => { selected.set(id); action.set(`selected:${id}`); }} onClose={() => search.set(false)} />
  </View>;
});
