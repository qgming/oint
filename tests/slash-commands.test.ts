import { expect, test } from "nsh/test";
import type { CliCommand, CommandCatalog } from "../src/workbench";
import { createProjectAndSession, openApp } from "./workbench";

function command(name: string, argumentHint = "", insertText = "/" + name): CliCommand {
  return { name, description: "CLI command: " + name, argumentHint, insertText, source: "extension" };
}
function catalog(...commands: CliCommand[]): CommandCatalog {
  return { commands, supported: true, notice: "CLI supplied commands" };
}

test("slash command clicks fill the draft without sending and reuse a loaded directory", async () => {
  const { app, model } = await openApp((model) => model.commandCatalogs.set("pi", catalog(command("review"), command("deploy"))));
  await createProjectAndSession(app);
  expect(model.commandRequests).toHaveLength(0);
  await app.type("id:message-input", "/rev");
  await app.waitFor("id:slash-command-review");
  expect(app.shows("id:slash-command-deploy")).toBe(false);
  await app.press("id:slash-command-review");
  expect(app.value("id:message-input")).toBe("/review ");
  expect(app.shows("id:slash-command-menu")).toBe(false);
  expect(model.startRequests).toHaveLength(0);
  await app.clear("id:message-input");
  await app.type("id:message-input", "/");
  await app.waitFor("id:slash-command-deploy");
  expect(model.commandRequests).toHaveLength(1);
  expect(model.commandRequests[0]).toMatchObject({ sessionId: "session-2", backend: "pi", refresh: false });
});

test("slash commands execute only through the explicit action and current CLI turn path", async () => {
  const { app, model } = await openApp((model) => model.commandCatalogs.set("pi", catalog(command("review"))));
  await createProjectAndSession(app);
  await app.type("id:message-input", "/rev");
  await app.waitFor("id:slash-command-review");
  await app.waitUntil(() => app.enabled("id:slash-command-execute"));
  await app.press("id:slash-command-execute");
  await app.waitFor("text:fixture: /review");
  expect(model.startRequests).toHaveLength(1);
  expect(model.startRequests[0]).toMatchObject({ sessionId: "session-2", text: "/review" });
});

test("slash commands with argument hints fill first and preserve typed parameters", async () => {
  const { app, model } = await openApp((model) => model.commandCatalogs.set("pi", catalog(command("review", "<file>"))));
  await createProjectAndSession(app);
  await app.type("id:message-input", "/r");
  await app.waitFor("id:slash-command-review");
  expect(app.enabled("id:slash-command-execute")).toBe(false);
  await app.press("id:slash-command-review");
  await app.type("id:message-input", "src/main.rs");
  await app.submit("id:message-input");
  await app.waitUntil(() => model.startRequests.length === 1);
  expect(model.startRequests[0].text).toBe("/review src/main.rs");
});

test("Codex slash menu inserts and sends the native skill syntax instead of a TUI command", async () => {
  const { app, model } = await openApp((model) => {
    model.catalog.backends.find((backend) => backend.id === "codex")!.available = true;
    model.catalog.defaultBackend = "codex";
    model.commandCatalogs.set("codex", catalog(command("review", "", "$review")));
  });
  await createProjectAndSession(app);
  await app.type("id:message-input", "/rev");
  await app.waitFor("id:slash-command-review");
  await app.press("id:slash-command-review");
  expect(app.value("id:message-input")).toBe("$review ");
  expect(app.shows("id:slash-command-menu")).toBe(false);
  await app.type("id:message-input", "changes");
  await app.submit("id:message-input");
  await app.waitUntil(() => model.startRequests.length === 1);
  expect(model.commandRequests[0].backend).toBe("codex");
  expect(model.startRequests[0].text).toBe("$review changes");
});

test("slash keyboard navigation keeps the input editable and Tab and Enter only fill", async () => {
  const { app, model } = await openApp((model) => model.commandCatalogs.set("pi", catalog(command("review"), command("deploy"))));
  await createProjectAndSession(app);
  await app.type("id:message-input", "/");
  await app.waitFor("id:slash-command-deploy");
  await app.keyboard.press("down");
  await app.type("id:message-input", "rev");
  await app.waitUntil(() => !app.shows("id:slash-command-deploy"));
  await app.keyboard.press("tab");
  expect(app.value("id:message-input")).toBe("/review ");
  expect(model.startRequests).toHaveLength(0);
  await app.clear("id:message-input");
  await app.type("id:message-input", "/dep");
  await app.waitFor("id:slash-command-deploy");
  await app.submit("id:message-input");
  expect(app.value("id:message-input")).toBe("/deploy ");
  expect(model.startRequests).toHaveLength(0);
});

test("slash menus respect composition, Escape, paths and ordinary prompt text", async () => {
  const { app, model } = await openApp((model) => model.commandCatalogs.set("pi", catalog(command("review"))));
  await createProjectAndSession(app);
  await app.type("id:message-input", "/");
  await app.waitFor("id:slash-command-review");
  await app.compose("id:message-input", "zhong");
  expect(app.shows("id:slash-command-menu")).toBe(false);
  await app.compose("id:message-input", "");
  await app.waitFor("id:slash-command-review");
  await app.keyboard.press("escape");
  expect(app.shows("id:slash-command-menu")).toBe(false);
  expect(app.value("id:message-input")).toBe("/");
  for (const text of ["read /path/to/file", "//server/path", "/usr/local"]) {
    await app.clear("id:message-input");
    await app.type("id:message-input", text);
    expect(app.shows("id:slash-command-menu")).toBe(false);
  }
  expect(model.startRequests).toHaveLength(0);
});

test("an active turn can fill and queue a command but cannot execute it immediately", async () => {
  const { app, model } = await openApp((model) => {
    model.turnBehavior = "wait";
    model.commandCatalogs.set("pi", catalog(command("review")));
  });
  await createProjectAndSession(app);
  await app.type("id:message-input", "ongoing work");
  await app.submit("id:message-input");
  await app.waitFor("id:cancel-turn");
  await app.type("id:message-input", "/rev");
  await app.waitFor("id:slash-command-review");
  expect(app.enabled("id:slash-command-execute")).toBe(false);
  await app.press("id:slash-command-review");
  await app.type("id:message-input", "later");
  await app.submit("id:message-input");
  await app.waitFor("id:queued-messages");
  expect(app.texts()).toContain("/review later");
  expect(model.startRequests).toHaveLength(1);
});

test("failed slash directories expose a retry without sending or showing stale commands", async () => {
  const { app, model } = await openApp((model) => {
    model.commandError = "CLI command read failed";
    model.commandCatalogs.set("pi", catalog(command("review")));
  });
  await createProjectAndSession(app);
  await app.type("id:message-input", "/");
  await app.waitFor("text:CLI command read failed");
  expect(app.shows("id:slash-command-review")).toBe(false);
  model.commandError = "";
  await app.press("id:slash-command-refresh");
  await app.waitFor("id:slash-command-review");
  expect(model.commandRequests.at(-1)?.refresh).toBe(true);
  expect(model.startRequests).toHaveLength(0);
});

test("a failed manual refresh removes commands already shown and blocks execution", async () => {
  const { app, model } = await openApp((model) => model.commandCatalogs.set("pi", catalog(command("review"))));
  await createProjectAndSession(app);
  await app.type("id:message-input", "/rev");
  await app.waitFor("id:slash-command-review");
  model.commandError = "Refresh failed";
  await app.press("id:slash-command-refresh");
  await app.waitFor("text:Refresh failed");
  expect(app.shows("id:slash-command-review")).toBe(false);
  expect(app.enabled("id:slash-command-execute")).toBe(false);
  await app.submit("id:message-input");
  expect(model.startRequests).toHaveLength(0);
  expect(app.value("id:message-input")).toBe("/rev");
});

test("CLI catalog notifications replace same-name command metadata without a refresh loop", async () => {
  const { app, model, changed } = await openApp((model) => model.commandCatalogs.set("pi", catalog(command("review"))));
  await createProjectAndSession(app);
  await app.type("id:message-input", "/");
  await app.waitFor("text:CLI command: review");
  model.commandCatalogs.set("pi", catalog({ ...command("review"), description: "Updated CLI review" }));
  changed("catalog");
  await app.waitFor("text:Updated CLI review");
  expect(app.texts()).not.toContain("CLI command: review");
  const reads = model.commandRequests.length;
  await app.wait(200);
  expect(model.commandRequests).toHaveLength(reads);
});

test("switching the selected CLI replaces slash commands and keeps the native invocation", async () => {
  const { app, model } = await openApp((model) => {
    Object.assign(model.catalog.backends.find((backend) => backend.id === "codex")!, { available: true, defaultModel: "codex-model" });
    model.catalog.defaultBackend = "pi";
    model.modelCatalogs.set("codex", { models: [{ id: "codex-model", label: "Codex model", description: "", aliases: [], reasoningEfforts: [], defaultReasoningEffort: "" }], defaultModel: "codex-model", defaultReasoningEffort: "" });
    model.commandCatalogs.set("pi", catalog(command("old-pi")));
    model.commandCatalogs.set("codex", catalog(command("new-codex", "", "$new-codex")));
  });
  await createProjectAndSession(app);
  await app.type("id:message-input", "/");
  await app.waitFor("id:slash-command-old-pi");
  await app.press("id:session-model");
  await app.press("id:session-backend-choice-codex");
  await app.waitUntil(() => app.enabled("id:model-choice-codex-model"));
  await app.press("id:model-choice-codex-model");
  await app.waitUntil(() => model.overview.sessions[0].backend === "codex");
  await app.waitFor("id:slash-command-new-codex");
  expect(app.shows("id:slash-command-old-pi")).toBe(false);
  expect(app.shows("id:slash-command-new-codex")).toBe(true);
  await app.press("id:slash-command-new-codex");
  expect(app.value("id:message-input")).toBe("$new-codex ");
  expect(model.startRequests).toHaveLength(0);
});
