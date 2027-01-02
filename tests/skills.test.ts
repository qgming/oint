import { expect, open, test } from "nsh/test";
import { createProjectAndSession, fakeWorkbench, openApp } from "./workbench";

function seedUserSkill(model: ReturnType<typeof fakeWorkbench>["model"]) {
  model.skills.push({ id: "skill-3", name: "release-checklist", description: "Check release readiness", builtin: false, enabled: true, files: ["SKILL.md", "references/guide.md", "scripts/check.ts"] });
  model.skillBodies.set("skill-3", "# Release checklist\n\nReview **version**, notes, and CI status.\n\n- Check the build\n- Run the tests\n\n[Supporting guide](references/guide.md)");
}

async function openSkillDetails(options: { builtin?: boolean; readError?: string; width?: number } = {}) {
  const fake = fakeWorkbench();
  seedUserSkill(fake.model);
  if (options.builtin) fake.model.preferences.set("testSkillId", "builtin-domain-modeling");
  if (options.readError) {
    const original = fake.modules["oint-workbench"]["Workbench.readSkill"];
    let failed = false;
    fake.modules["oint-workbench"]["Workbench.readSkill"] = async (id: string, path?: string | null) => {
      if (!failed) { failed = true; throw new Error(options.readError); }
      return original(id, path);
    };
  }
  const app = await open("./fixtures/skill-details.tsx", {
    width: options.width ?? 1080, height: 740, platform: "windows", modules: fake.modules,
  });
  await app.waitFor("id:skill-details-page");
  return { app, model: fake.model, changed: fake.changed };
}

test("skills settings only list skills, toggles stay independent, and cards open a separate detail window", async () => {
  const { app, model } = await openApp();
  await app.press("id:navigation-settings");
  await app.press("id:settings-tab-skills");
  await app.waitFor("id:skill-card-builtin-grilling");
  expect(app.shows("id:skill-card-builtin-domain-modeling")).toBe(true);
  expect(app.shows("id:skills-library-hero")).toBe(false);
  expect(app.shows("id:skill-create")).toBe(false);
  expect(app.shows("id:skill-import")).toBe(false);
  await app.press("id:skill-toggle-builtin-grilling");
  await app.waitFor("text:已停用 grilling");
  expect(model.skillMutations).toContain("disable");
  expect(app.window("skill-details").state()).toBe(null);
  await app.press("id:skill-card-builtin-domain-modeling");
  await app.waitFor("id:skill-details-page");
  expect(app.windowIds()).toContain("skill-details");
  expect(app.window("skill-details").state()?.mode).toBe("normal");
  await app.window("skill-details").pressClose();
  await app.waitUntil(() => app.window("skill-details").state() === null);
  expect(app.window("settings").state()).not.toBe(null);
});

test("skill details render asynchronously with a compact directory tree and formatted Markdown", async () => {
  const { app, model } = await openSkillDetails({ width: 720 });
  await app.waitFor("id:skill-document-markdown");
  await app.waitFor("text:Release checklist");
  expect(model.skillReads).toContainEqual({ id: "skill-3", path: "SKILL.md" });
  expect(app.layout("id:skill-workspace")!.height).toBeGreaterThan(400);
  expect(app.layout("id:skill-file-list")!.width).toBeLessThan(221);
  expect(app.layout("id:skill-document")!.width).toBeGreaterThan(400);
  expect(app.spanStyle("text:Release checklist").fontSize).toBeGreaterThan(app.spanStyle("text:Check the build").fontSize);
  expect(app.shows("text:# Release checklist")).toBe(false);
  expect(app.shows("id:skill-directory-references")).toBe(true);
  expect(app.shows("id:skill-file-references-guide-md")).toBe(true);
  expect(app.accessibility("id:skill-file-tree")?.role).toBe("tree");
  expect(app.accessibility("role:treeitem[guide.md]")?.level).toBe(2);
  await app.press("id:skill-directory-references");
  expect(app.shows("id:skill-file-references-guide-md")).toBe(false);
  await app.press("id:skill-directory-references");
  await app.press("id:skill-file-references-guide-md");
  await app.waitUntil(() => model.skillReads.some((read) => read.path === "references/guide.md"));
  await app.waitFor("text:Supporting material.");
  expect(app.texts("id:skill-current-file")).toEqual(["references/guide.md"]);
  expect(app.shows("id:skill-edit")).toBe(false);
  await app.press("id:skill-file-scripts-check-ts");
  await app.waitFor("id:skill-document-text");
  expect(app.texts("id:skill-document-text").join("")).toContain("# scripts/check.ts");
  expect(app.shows("id:skill-edit")).toBe(false);
  await app.press("id:skill-file-SKILL-md");
  await app.waitFor("text:Release checklist");
  expect(app.shows("id:skill-edit")).toBe(true);
});

test("skill tree keyboard selection reveals files without reading them until activation", async () => {
  const { app, model } = await openSkillDetails({ width: 720 });
  await app.waitFor("id:skill-file-tree");
  expect(app.accessibility("id:skill-file-tree")?.role).toBe("tree");
  await app.press("id:skill-file-SKILL-md");
  await app.keyboard.press("end");
  expect(app.accessibility("role:treeitem[check.ts]")?.selected).toBe(true);
  expect(model.skillReads).toEqual([{ id: "skill-3", path: "SKILL.md" }]);
  await app.keyboard.press("enter");
  await app.waitUntil(() => model.skillReads.some((read) => read.path === "scripts/check.ts"));
  expect(app.texts("id:skill-current-file")).toEqual(["scripts/check.ts"]);
  expect(app.shows("id:skill-document-text")).toBe(true);
  expect(app.accessibility("role:treeitem[check.ts]")?.selected).toBe(true);
});

test("user skill edits can be cancelled or saved, and deletion closes its detail page", async () => {
  const { app, model } = await openSkillDetails();
  await app.waitFor("id:skill-edit");
  const original = model.skillBodies.get("skill-3");
  await app.press("id:skill-edit");
  await app.waitFor("id:skill-editor");
  await app.clear("id:skill-content");
  await app.type("id:skill-content", "This draft should be cancelled.");
  await app.press("id:skill-file-references-guide-md");
  expect(app.texts("id:skill-current-file")).toEqual(["SKILL.md"]);
  await app.press("id:skill-cancel-edit");
  expect(model.skillMutations).not.toContain("update");
  expect(model.skillBodies.get("skill-3")).toBe(original);
  await app.press("id:skill-edit");
  await app.clear("id:skill-content");
  await app.type("id:skill-content", "# Updated release checklist\n\nReview CI and tests.");
  await app.press("id:skill-save");
  await app.waitFor("text:已保存 release-checklist");
  await app.waitFor("text:Updated release checklist");
  expect(model.skillMutations).toContain("update");
  expect(model.skillBodies.get("skill-3")).toBe("# Updated release checklist\n\nReview CI and tests.");
  expect(model.skills.find((skill) => skill.id === "skill-3")?.files).toContain("references/guide.md");
  await app.press("id:skill-delete");
  await app.press("id:skill-delete-confirm");
  await app.waitFor("id:skill-fixture-closed");
  expect(model.skillMutations).toContain("delete");
  expect(model.skills.some((skill) => skill.id === "skill-3")).toBe(false);
});

test("skill deletion stays locked through writes and remains open with retry after failure", async () => {
  const fake = fakeWorkbench();
  seedUserSkill(fake.model);
  const originalDelete = fake.modules["oint-workbench"]["Workbench.deleteSkill"];
  let writes = 0;
  let finish!: (value: boolean) => void;
  fake.modules["oint-workbench"]["Workbench.deleteSkill"] = async (id: string) => {
    writes += 1;
    if (writes === 1) throw new Error("delete failed");
    return new Promise<boolean>((resolve) => { finish = resolve; }).then(() => originalDelete(id));
  };
  const app = await open("./fixtures/skill-details.tsx", {
    width: 1080, height: 740, platform: "windows", modules: fake.modules,
  });
  await app.waitFor("id:skill-delete");
  await app.press("id:skill-delete");
  await app.press("id:skill-delete-confirm");
  await app.waitFor("id:skill-delete-dialog-error");
  expect(app.shows("id:skill-delete-dialog")).toBe(true);
  expect(app.enabled("id:skill-delete-confirm")).toBe(true);
  expect(app.texts()).toContain("delete failed");

  await app.press("id:skill-delete-confirm");
  await app.waitUntil(() => writes === 2);
  expect(app.shows("id:skill-delete-dialog")).toBe(true);
  expect(app.enabled("id:skill-delete-confirm")).toBe(false);
  expect(app.enabled("id:skill-delete-cancel")).toBe(false);
  await app.keyboard.press("escape");
  expect(app.shows("id:skill-delete-dialog")).toBe(true);
  expect(writes).toBe(2);
  finish(true);
  await app.waitFor("id:skill-fixture-closed");
  expect(fake.model.skillMutations).toContain("delete");
});

test("closing or switching a skill with unsaved edits asks before discarding the draft", async () => {
  const { app, model } = await openApp(seedUserSkill);
  await app.press("id:navigation-settings");
  await app.press("id:settings-tab-skills");
  await app.waitFor("id:skill-card-skill-3");
  await app.press("id:skill-card-skill-3");
  await app.waitFor("id:skill-edit");
  await app.press("id:skill-edit");
  await app.clear("id:skill-content");
  await app.type("id:skill-content", "Keep this unsaved draft.");
  await app.window("skill-details").pressClose();
  await app.waitFor("id:skill-discard-dialog");
  expect(app.window("skill-details").state()).not.toBe(null);
  await app.press("id:skill-keep-editing");
  expect(app.value("id:skill-content")).toBe("Keep this unsaved draft.");
  await app.press("id:skill-card-builtin-domain-modeling");
  await app.waitFor("id:skill-discard-dialog");
  await app.press("id:skill-discard");
  await app.waitFor("text:Identify domain concepts and record decisions.");
  expect(model.skillMutations).not.toContain("update");
  await app.window("skill-details").pressClose();
  await app.waitUntil(() => app.window("skill-details").state() === null);
});

test("built-in skill documents and companion files are readable without creation or editing actions", async () => {
  const { app } = await openSkillDetails({ builtin: true });
  await app.waitFor("text:Identify domain concepts and record decisions.");
  expect(app.shows("id:skill-copy")).toBe(false);
  expect(app.shows("id:skill-create")).toBe(false);
  expect(app.shows("id:skill-edit")).toBe(false);
  expect(app.shows("id:skill-delete")).toBe(false);
  expect(app.shows("id:skill-file-assets-adr-template-md")).toBe(true);
  await app.press("id:skill-file-assets-adr-template-md");
  await app.waitFor("text:Supporting material.");
  expect(app.shows("id:skill-document-markdown")).toBe(true);
});

test("skill details refresh after Agent changes without overwriting an active draft", async () => {
  const { app, model, changed } = await openSkillDetails();
  await app.waitFor("id:skill-edit");
  model.skillBodies.set("skill-3", "# Agent revision\n\nUpdated by the agent.");
  changed("catalog");
  await app.waitFor("text:Agent revision");
  await app.press("id:skill-edit");
  await app.clear("id:skill-content");
  await app.type("id:skill-content", "Keep this local draft.");
  model.skillBodies.set("skill-3", "# Latest Agent revision\n\nUpdated again.");
  changed("catalog");
  expect(app.value("id:skill-content")).toBe("Keep this local draft.");
  await app.press("id:skill-cancel-edit");
  await app.waitFor("text:Latest Agent revision");
  expect(model.skillMutations).not.toContain("update");
});

test("skill read failures remain visible and can be retried", async () => {
  const { app } = await openSkillDetails({ readError: "fixture skill read failed" });
  await app.waitFor("text:fixture skill read failed");
  await app.press("id:skill-details-retry");
  await app.waitFor("text:Release checklist");
  expect(app.shows("id:skill-details-error")).toBe(false);
});

test("enabled global skills appear in the slash menu and fill the draft without sending", async () => {
  const { app, model } = await openApp((model) => {
    model.skills.unshift({ id: "alpha-user", name: "alpha-user", description: "A user skill", builtin: false, enabled: true, files: ["SKILL.md"] });
    model.commandCatalogs.set("pi", { commands: [{ name: "review", description: "Review changes", argumentHint: "", insertText: "/review", source: "extension" }], supported: true, notice: "CLI supplied commands" });
  });
  await createProjectAndSession(app);
  await app.type("id:message-input", "/");
  await app.waitFor("id:slash-command-grilling");
  await app.waitFor("id:slash-command-alpha-user");
  await app.waitFor("id:slash-command-review");
  expect(app.layout("id:slash-command-grilling")!.y).toBeLessThan(app.layout("id:slash-command-alpha-user")!.y);
  expect(app.layout("id:slash-command-alpha-user")!.y).toBeLessThan(app.layout("id:slash-command-review")!.y);
  await app.press("id:slash-command-grilling");
  expect(app.value("id:message-input")).toBe("/grilling ");
  expect(model.startRequests).toHaveLength(0);
});
