import { expect, open, test, type LayoutTreeNode } from "nsh/test";
import { fakeWorkbench } from "./workbench";

async function largeNavigation() {
  const { model, modules } = fakeWorkbench();
  const bridge = modules["oint-workbench"];
  const project = await bridge["Workbench.addProject"]("C:/fixture/project");
  const template = await bridge["Workbench.createSession"](project.id);
  const now = Date.now();
  model.overview.sessions = Array.from({ length: 500 }, (_, i) => ({
    ...template, id: `large-${i}`, title: `Result ${i}`, updatedAt: now + 500 - i,
  }));
  for (let i = 1; i <= 400; i++) {
    model.overview.projects.push({ ...project, id: `other-${i}`, name: `Other ${i}`, path: `C:/fixture/other-${i}` });
  }
  const app = await open("../App.tsx", { platform: "windows", width: 1180, height: 780, modules });
  await app.waitFor("id:message-input");
  return { app, model };
}

function mountedRows(nodes: LayoutTreeNode[]): number {
  const row = /^(?:navigation-(?:history|project)-session-large-\d+-row|navigation-project-other-\d+|session-search-item-large-\d+)$/;
  return nodes.reduce((count, node) => count + Number(row.test(node.testID ?? "")) + mountedRows(node.children), 0);
}

test("large project and history sections share one scroll and recycle interactive rows", async () => {
  const { app } = await largeNavigation();
  const scroll = "id:navigation-scroll";
  const project = "id:navigation-project-project-1";
  await app.press(project);
  const session = "id:navigation-project-session-large-8";
  await app.waitFor(session);
  expect(mountedRows(app.layoutTree()) < 200).toBe(true);
  await app.press(session);
  expect(app.accessibility(session)?.selected).toBe(true);
  await app.press(project);
  expect(app.shows(session)).toBe(false);

  await app.press("id:navigation-projects-toggle");
  const history = "id:navigation-history-today-toggle";
  await app.waitFor(history);
  expect(mountedRows(app.layoutTree()) < 200).toBe(true);
  await app.press(history);
  expect(app.shows("id:navigation-history-session-large-0")).toBe(false);
  await app.press(history);
  await app.waitFor("id:navigation-history-session-large-0");
  await app.waitFor("id:navigation-history-session-large-8");
  expect(app.accessibility("id:navigation-history-session-large-8")?.selected).toBe(true);
  await app.wheel(scroll, { y: 16000 });
  const last = "id:navigation-history-session-large-499";
  await app.waitFor(last);
  await app.rightClick(last);
  expect(app.enabled(last + "-rename")).toBe(true);
  await app.keyboard.press("escape");
  await app.press(last);
  expect(app.accessibility(last)?.selected).toBe(true);

  await app.wheel(scroll, { y: -16000 });
  await app.press(history);
  expect(app.shows("id:navigation-history-session-large-0")).toBe(false);
  await app.press(history);
  await app.waitFor("id:navigation-history-session-large-0");
  await app.press("id:navigation-projects-toggle");
  // Scroll to the end of the long project section without jumping past it into history.
  const lastProject = "id:navigation-project-other-400";
  for (let step = 0; step < 40 && !app.shows(lastProject); step += 1) {
    await app.wheel(scroll, { y: 500 });
  }
  await app.waitFor(lastProject);
  await app.rightClick(lastProject);
  expect(app.enabled("id:project-edit")).toBe(true);
});

test("search arrows reveal offscreen highlights, reset on query change and submit the highlighted session", async () => {
  const { app, model } = await largeNavigation();
  const input = "id:session-search-input";
  const first = "id:session-search-item-large-0";
  const last = "id:session-search-item-large-499";
  await app.press("id:navigation-search-toggle");
  await app.type(input, "Res");
  await app.waitFor(first);
  expect(mountedRows(app.layoutTree()) < 200).toBe(true);
  await app.keyboard.press("up");
  await app.waitFor(last);
  expect(app.accessibility(last)?.selected).toBe(true);
  await app.keyboard.press("down");
  await app.waitFor(first);
  expect(app.accessibility(first)?.selected).toBe(true);
  await app.keyboard.press("up");
  await app.press("id:session-search-clear");
  await app.type(input, "Result");
  await app.waitFor(first);
  expect(app.accessibility(first)?.selected).toBe(true);
  await app.keyboard.press("up");
  await app.waitFor(last);
  await app.submit(input);
  await app.waitUntil(() => model.uiPreferences.get("selectedSession") === "large-499");
  expect(app.shows("id:session-search-modal")).toBe(false);
});
