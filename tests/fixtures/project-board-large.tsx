import { computed, mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { createProjectBoardPage, ProjectBoardPage } from "../../src/kanban/project-board-page";
import { ProjectBoardView } from "../../src/kanban/project-board-view";
import type { AgentCatalog, BoardAction, BoardTask, Project, ProjectBoard } from "../../src/workbench";

const catalog: AgentCatalog = { backends: [], defaultBackend: "", defaultPermissionMode: "ask-for-approval", executionMode: "native" };
const projects: Project[] = Array.from({ length: 600 }, (_, index) => ({ id: `project-${index}`, name: `Project ${index}`, path: `C:/fixture/${index}`, icon: "folder" }));
function task(index: number, statusId = "backlog"): BoardTask {
  return { id: `task-${index}`, number: index + 1, statusId, title: index % 3 === 0 ? `Match card ${index} with a longer title that wraps onto two or three lines` : `Card ${index}`,
    description: "", priority: "none", agent: "", deadline: index % 5 === 0 ? "2027-12-31" : "", tags: index % 2 === 0 ? ["first", "second", "third"] : [],
    runStatus: "idle", runMessage: "", worktreePath: "", targetBranch: "", mergedCommit: "", activities: [] };
}
const initial: ProjectBoard = {
  projectId: projects[0]!.id,
  lanes: [
    { id: "backlog", kind: "backlog", title: "Backlog", hidden: false, autoStart: false, color: "#888888" },
    { id: "todo", kind: "todo", title: "Todo", hidden: false, autoStart: false, color: "#4488cc" },
    { id: "completed", kind: "completed", title: "Completed", hidden: false, autoStart: false, color: "#448844" },
  ],
  tasks: [...Array.from({ length: 600 }, (_, index) => task(index)),
    { ...task(600, "todo"), title: "Match target" }, { ...task(601, "todo"), title: "Hidden successor" }, { ...task(602, "todo"), title: "Match later" }],
};

mount(() => {
  const mode = signal<"board" | "picker" | "selector">("board");
  const board = signal(initial);
  const selected = signal("");
  const action = signal("");
  const page = createProjectBoardPage({
    active: () => mode() === "picker", projects: () => projects, sessions: () => [], catalog: () => catalog, projectId: () => "",
    selectProject: (id) => action.set(`project:${id}`), revision: () => 0, watchProjectBoard: () => () => {},
  });
  const selectorPage = { ...page, project: computed(() => projects[0]), active: () => true };
  const change = async (input: BoardAction) => {
    action.set(JSON.stringify(input));
    if (input.action === "move_task") board.update((saved) => {
      const moving = saved.tasks.find((item) => item.id === input.taskId)!;
      const remaining = saved.tasks.filter((item) => item.id !== moving.id);
      const before = input.beforeTaskId ? remaining.findIndex((item) => item.id === input.beforeTaskId) : -1;
      remaining.splice(before < 0 ? remaining.length : before, 0, { ...moving, statusId: input.statusId });
      return { ...saved, tasks: remaining };
    });
    return board();
  };
  const update = (index: number) => board.update((saved) => ({ ...saved, tasks: saved.tasks.map((item) => item.id === `task-${index}` ? { ...item, title: `Updated card ${index}` } : item) }));
  const selectionLabel = computed(() => `selected:${selected()}`);
  return <View class="h-full w-full">
    <View class="h-8 shrink-0 flex-row gap-2">
      <Button testID="board-large-update-visible" onPress={() => update(0)}>Update</Button>
      <Button testID="board-large-update-hidden" onPress={() => update(599)}>Hidden</Button>
      <Button testID="board-large-picker" onPress={() => mode.set("picker")}>Projects</Button>
      <Button testID="board-large-selector" onPress={() => mode.set("selector")}>Selector</Button>
    </View>
    <Text testID="board-large-action" class="h-6 shrink-0">{action()}</Text>
    <Text testID="board-large-selected" class="h-6 shrink-0">{selectionLabel()}</Text>
    {mode() === "board" ? <ProjectBoardView board={board()} catalog={catalog} selectedTaskId={selected()} onSelectTask={selected.set} onAction={change} />
      : <ProjectBoardPage page={mode() === "picker" ? page : selectorPage} sidebarOpen showSidebar={() => {}} />}
  </View>;
});
