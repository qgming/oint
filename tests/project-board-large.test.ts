import { expect, test } from "nsh/test";
import { createProjectAndSession, openApp } from "./workbench";

const count = 500;
const lane = "id:project-board-lane-scroll-backlog";
const card = (number: number) => `id:project-board-task-bulk-${number}`;

async function openLargeBoard() {
  const fixture = await openApp();
  const { app, model, changed } = fixture;
  await createProjectAndSession(app);
  await app.press("id:navigation-project-board");
  await app.waitFor("id:project-board-view-project-1");
  const board = model.boards.get("project-1")!;
  board.tasks = Array.from({ length: count }, (_, index) => {
    const number = index + 1;
    return {
      id: `bulk-${number}`, number, title: `Card ${number}`, statusId: "backlog",
      description: number === count - 2 ? "Bridge" : "", tags: number === count ? ["bridge"] : [],
      priority: "none", agent: "pi", verification: "", deadline: "", runStatus: "idle", runMessage: "",
      worktreePath: "", targetBranch: "", mergedCommit: "", activities: [],
    };
  });
  const before = app.workCounts();
  changed("board", board.projectId);
  await app.waitFor(card(1));
  return { ...fixture, board, before };
}

test("large board lanes measure only nearby cards and keep selection and drafts across recycling", async () => {
  const { app, board, changed, before } = await openLargeBoard();
  // Every title is unique: eager layout would measure at least one text per card.
  expect(app.workCounts().textMeasures - before.textMeasures).toBeLessThan(count / 2);
  expect(app.shows(card(count))).toBe(false);
  await app.wheel(lane, { y: 100_000 });
  await app.waitFor(card(count));
  await app.waitFor("id:project-board-append-backlog");
  expect(app.shows(card(1))).toBe(false);
  expect(app.workCounts().textMeasures - before.textMeasures).toBeLessThan(count / 2);
  expect(app.accessibility(card(count))?.label).toContain("bridge");
  await app.press(card(count));
  await app.waitFor("id:project-task-edit");
  await app.wheel(lane, { y: -100_000 });
  await app.waitFor(card(1));
  expect(app.accessibility(card(1))?.selected).toBe(false);
  expect(app.accessibility(card(count))?.selected).toBe(true);
  await app.type("id:project-board-search", "bridge");
  await app.waitFor(card(count));
  expect(app.accessibility(card(count))?.selected).toBe(true);
  expect(app.accessibility(card(count - 2))?.selected).toBe(false);

  await app.press("id:project-task-edit");
  await app.waitFor("id:project-task-dialog");
  await app.type("id:project-task-title", " draft");
  board.tasks[count - 1]!.title = "Updated remotely";
  changed("board", board.projectId);
  await app.waitUntil(() => app.texts().includes("Updated remotely"));
  expect(app.value("id:project-task-title")).toBe(`Card ${count} draft`);
  expect(app.shows("id:project-task-dialog")).toBe(true);
  await app.type("id:project-task-title", "!");
  expect(app.value("id:project-task-title")).toBe(`Card ${count} draft!`);
  await app.press("id:project-task-dialog-cancel");
  await app.waitFor("id:project-task-dialog", { state: "gone" });
  expect(app.accessibility(card(count))?.label).toContain("Updated remotely");
  expect(app.accessibility(card(count))?.selected).toBe(true);
});

test("a filtered drop uses the unfiltered successor and empty lanes still offer append", async () => {
  const { app, model } = await openLargeBoard();
  await app.type("id:project-board-search", "bridge");
  await app.waitFor(card(count));
  expect(app.shows(card(count - 1))).toBe(false);
  const source = app.layout(card(count))!;
  const anchor = app.layout(card(count - 2))!;
  await app.drag(card(count), { x: 0, y: anchor.y + anchor.height - 8 - (source.y + source.height / 2) });
  expect(model.boardActions.at(-1)).toMatchObject({
    action: "move_task", taskId: `bulk-${count}`, statusId: "backlog", beforeTaskId: `bulk-${count - 1}`,
  });
  await app.type("id:project-board-search", "-missing");
  await app.waitFor(lane + " >> text:没有匹配的任务");
  await app.press("id:project-board-append-backlog");
  await app.waitFor("id:project-task-dialog");
  await app.press("id:project-task-dialog-cancel");
  await app.clear("id:project-board-search");
  await app.waitFor(card(1));
  expect(app.shows("id:project-board-append-todo")).toBe(true);
});
