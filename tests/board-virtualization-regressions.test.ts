import { expect, open, test, type LayoutTreeNode } from "nsh/test";
import { moveForDrop } from "../src/kanban/project-board-view";
import type { BoardTask, ProjectBoard } from "../src/workbench";

function count(nodes: LayoutTreeNode[], prefix: string): number {
  return nodes.reduce((total, node) => total + Number(node.testID?.startsWith(prefix) ?? false) + count(node.children ?? [], prefix), 0);
}

function shownIds(nodes: LayoutTreeNode[], prefix: string): string[] {
  return nodes.flatMap((node) => [...(node.testID?.startsWith(prefix) && !node.hidden && !node.clipped ? [node.testID] : []), ...shownIds(node.children, prefix)]);
}

test("600 variable-height cards bound native cells and single-card layout and measurement work", async () => {
  const app = await open("./fixtures/project-board-large.tsx", { platform: "windows", width: 1024, height: 680 });
  await app.waitFor("id:project-board-task-task-0");
  const mounted = count(app.layoutTree(), "project-board-task-task-");
  expect(mounted > 3 && mounted < 55).toBe(true);
  const before = app.workCounts();
  await app.press("id:board-large-update-visible");
  await app.waitFor("text:Updated card 0");
  const after = app.workCounts();
  expect(after.textMeasures - before.textMeasures < 8).toBe(true);
  expect(after.layouts - before.layouts < 200).toBe(true);
  expect(after.mountItems - before.mountItems < 180).toBe(true);
  expect(after.ops - before.ops < 180).toBe(true);
  expect(after.commits - before.commits < 12).toBe(true);
  const hiddenBefore = app.workCounts();
  await app.press("id:board-large-update-hidden");
  const hiddenAfter = app.workCounts();
  expect(hiddenAfter.textMeasures - hiddenBefore.textMeasures).toBe(0);
  expect(hiddenAfter.layouts - hiddenBefore.layouts < 80).toBe(true);
  expect(hiddenAfter.mountItems - hiddenBefore.mountItems < 40).toBe(true);
  expect(hiddenAfter.ops - hiddenBefore.ops < 50).toBe(true);
  expect(hiddenAfter.commits - hiddenBefore.commits < 6).toBe(true);
  const delta = (a: typeof before, b: typeof before) => Object.fromEntries(Object.keys(a).map((key) => [key, b[key as keyof typeof b] - a[key as keyof typeof a]]));
  console.log("[NSH_BOARD_WORK] " + JSON.stringify({ mounted, update: delta(before, after), hidden: delta(hiddenBefore, hiddenAfter) }));
});

test("600-card scrolling preserves selection and filtering, then drops after the true unfiltered successor", async () => {
  const app = await open("./fixtures/project-board-large.tsx", { platform: "windows", width: 1024, height: 680 });
  await app.press("id:project-board-task-task-0");
  await app.scroll("id:project-board-lane-scroll-backlog", 1_200);
  expect(count(app.layoutTree(), "project-board-task-task-") < 55).toBe(true);
  expect(app.texts()).toContain("selected:task-0");
  await app.type("id:project-board-search", "Match");
  expect(count(app.layoutTree(), "project-board-task-task-") < 55).toBe(true);
  await app.scroll("id:project-board-lane-scroll-backlog", -1_600);
  await app.waitFor("id:project-board-task-task-0");
  expect(app.accessibility("id:project-board-task-task-0")?.selected).toBe(true);
  const source = app.layout("id:project-board-task-task-0")!;
  const target = app.layout("id:project-board-task-task-600")!;
  await app.drag("id:project-board-task-task-0", { x: target.x + target.width / 2 - (source.x + source.width / 2), y: target.y + target.height - 8 - (source.y + source.height / 2) });
  expect(app.texts()).toContain(JSON.stringify({ action: "move_task", taskId: "task-0", statusId: "todo", beforeTaskId: "task-601" }));
  expect(app.accessibility("id:project-board-task-task-0")?.selected).toBe(true);
  await app.clear("id:project-board-search");
  expect(count(app.layoutTree(), "project-board-task-task-") < 55).toBe(true);
});

test("600-project board picker mounts only viewport rows and selects a recycled project's real ID", async () => {
  const app = await open("./fixtures/project-board-large.tsx", { platform: "windows", width: 860, height: 600 });
  await app.press("id:board-large-picker");
  await app.waitFor("id:project-board-pick-project-0");
  expect(count(app.layoutTree(), "project-board-pick-") < 60).toBe(true);
  await app.scroll("id:project-board-picker", 1_200);
  const tree = app.layoutTree();
  expect(count(tree, "project-board-pick-") < 60).toBe(true);
  const recycled = shownIds(tree, "project-board-pick-")[0]!;
  expect(recycled).not.toBe("project-board-pick-project-0");
  await app.press("id:" + recycled);
  expect(app.texts()).toContain("project:" + recycled.slice("project-board-pick-".length));
});

test("600-project selector uses native virtualized keyboard navigation", async () => {
  const app = await open("./fixtures/project-board-large.tsx", { platform: "windows", width: 860, height: 600 });
  await app.press("id:board-large-selector");
  await app.press("id:project-board-selector");
  expect(count(app.layoutTree(), "project-board-option-") < 60).toBe(true);
  await app.keyboard.press("end");
  await app.waitFor("id:project-board-option-project-599");
  await app.keyboard.press("enter");
  expect(app.texts()).toContain("project:project-599");
});

test("dragged source and target recycling never transfer drag identity or insertion state to another card", async () => {
  const app = await open("./fixtures/project-board-large.tsx", { platform: "windows", width: 1024, height: 680 });
  await app.dragAndHold("id:project-board-task-task-600", "id:project-board-task-task-1");
  expect(count(app.layoutTree(), "project-board-drop-edge-")).toBe(1);
  await app.scroll("id:project-board-lane-scroll-backlog", 800);
  expect(app.shows("id:project-board-drop-edge-task-1")).toBe(false);
  expect(count(app.layoutTree(), "project-board-drop-edge-") <= 1).toBe(true);
  await app.drop();
  const moved = JSON.parse(app.texts("id:board-large-action")[0]!);
  expect(moved).toMatchObject({ action: "move_task", taskId: "task-600", statusId: "backlog" });
  expect(moved.beforeTaskId).not.toBe("task-1");
  expect(count(app.layoutTree(), "project-board-drop-edge-")).toBe(0);

  await app.scroll("id:project-board-lane-scroll-backlog", -1_200);
  await app.dragAndHold("id:project-board-task-task-0", "id:project-board-task-task-602");
  await app.scroll("id:project-board-lane-scroll-backlog", 1_800);
  await app.drop();
  // The native list may retain its dragged source or cancel when it leaves.
  // Either way it must never drag the unrelated item now occupying its cell.
  const result = JSON.parse(app.texts("id:board-large-action")[0]!);
  expect(["task-600", "task-0"]).toContain(result.taskId);
  expect(count(app.layoutTree(), "project-board-drop-edge-")).toBe(0);
});

test("drop actions use the complete lane order and Completed only confirms actual lane transitions", () => {
  const lanes = ["backlog", "completed"].map((id) => ({ id, kind: id, title: id, color: "#888888", hidden: false, autoStart: false }));
  const tasks = [
    { id: "source", statusId: "backlog" }, { id: "visible", statusId: "completed" },
    { id: "filtered-out", statusId: "completed" }, { id: "later", statusId: "completed" },
  ] as BoardTask[];
  const board: ProjectBoard = { projectId: "project", lanes, tasks };
  const completed = lanes[1]!;
  expect(moveForDrop(board, { projectId: "other", taskId: "source" }, completed)).toBeNull();
  expect(moveForDrop(board, { projectId: "project", taskId: "source" }, completed, "visible", true)).toEqual({ action: "complete_task", taskId: "source" });
  expect(moveForDrop(board, { projectId: "project", taskId: "later" }, completed, "visible", true)).toEqual({ action: "move_task", taskId: "later", statusId: "completed", beforeTaskId: "filtered-out" });
  expect(moveForDrop(board, { projectId: "project", taskId: "visible" }, completed, "filtered-out")).toBeNull();
});
