#!/usr/bin/env node
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// Connect to an already-running Oint started with --remote-debugging-port=9333.
// No prompt is ever sent to an agent. --exercise creates and removes one empty
// conversation, preserving settings and existing project/session records.
// Prefer an isolated OINT_HOME; --quit intentionally exits this application.
const options = {
  port: 9333,
  output: ".vitest/desktop-probe",
  screenshots: true,
  exercise: false,
  close: false,
  quit: false,
  project: "",
};
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index++) {
  const arg = args[index];
  if (arg === "--port") options.port = Number(args[++index]);
  else if (arg === "--output") options.output = args[++index] ?? "";
  else if (arg === "--project") options.project = args[++index] ?? "";
  else if (arg === "--exercise") options.exercise = true;
  else if (arg === "--no-screenshots") options.screenshots = false;
  else if (arg === "--close-to-tray") options.close = true;
  else if (arg === "--quit") options.quit = true;
  else if (arg === "--help") {
    console.log(
      "node scripts/probe-desktop.mjs [--port 9333] [--output .vitest/desktop-probe] [--no-screenshots] [--exercise --project D:/repo] [--close-to-tray] [--quit]\nConnects to a running Oint. --exercise checks project/conversation/settings UI without calling a model. The last two flags leave the window hidden or quit the isolated instance.",
    );
    process.exit(0);
  } else throw new Error(`Unknown argument: ${arg}`);
}
if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535)
  throw new Error("Invalid CDP port");
if (!options.output) throw new Error("An output directory is required");
if (options.exercise && !options.project)
  throw new Error("--exercise requires --project pointing to a local directory");

const endpoint = `http://127.0.0.1:${options.port}`;
const output = path.resolve(options.output);
await mkdir(output, { recursive: true });
const pages = await (await fetch(`${endpoint}/json/list`)).json();
const page = pages.find((item) => item.type === "page" && item.title === "Oint");
if (!page?.webSocketDebuggerUrl) throw new Error(`No Oint window found at ${endpoint}`);

const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("CDP connection timed out")), 5000);
  socket.onopen = () => {
    clearTimeout(timer);
    resolve();
  };
  socket.onerror = () => {
    clearTimeout(timer);
    reject(new Error("CDP connection failed"));
  };
});
let sequence = 0;
const pending = new Map();
socket.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (!message.id) return;
  const task = pending.get(message.id);
  if (!task) return;
  clearTimeout(task.timer);
  pending.delete(message.id);
  if (message.error) task.reject(new Error(message.error.message));
  else task.resolve(message.result);
};
socket.onclose = () => {
  for (const task of pending.values()) {
    clearTimeout(task.timer);
    task.reject(new Error("CDP disconnected"));
  }
  pending.clear();
};
function call(method, params = {}, timeout = 15000) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`${method} timed out`));
    }, timeout);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const result = await call("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails)
    throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result.value;
}
async function waitFor(expression, label, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await evaluate(expression);
    if (value) return value;
    await delay(80);
  }
  throw new Error(`Timed out waiting for ${label}`);
}
async function click(selector) {
  await waitFor(`Boolean(document.querySelector(${JSON.stringify(selector)}))`, selector);
  // Let popup entry animations and catalog-driven layout updates settle before measuring.
  await delay(200);
  const point = await evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (element.disabled) throw new Error("Control is disabled");
    element.scrollIntoView({ block: "nearest" });
    const rect = element.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  })()`);
  await call("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
  await call("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...point });
  await call("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...point });
}
async function choose(selector, value) {
  await click(selector);
  const option = `.wb-choice-popup[data-open] [role=option][data-value=${JSON.stringify(value)}]`;
  await waitFor(`Boolean(document.querySelector(${JSON.stringify(option)}))`, "choice list");
  await click(option);
  await waitFor(`document.querySelector(${JSON.stringify(selector)})?.getAttribute('aria-expanded') === 'false'`, "selected choice");
}
async function setInput(selector, value, elementType = "HTMLInputElement") {
  await evaluate(
    `(() => { const input = document.querySelector(${JSON.stringify(selector)}); Object.getOwnPropertyDescriptor(${elementType}.prototype, "value").set.call(input, ${JSON.stringify(value)}); input.dispatchEvent(new Event("input", { bubbles: true })); })()`,
  );
}
async function screenshot(name) {
  if (!options.screenshots) return;
  const result = await call("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  await writeFile(path.join(output, `${name}.png`), Buffer.from(result.data, "base64"));
}
async function layout() {
  return evaluate(`(() => {
    const rect = (selector) => { const node = document.querySelector(selector); if (!node) return null; const box = node.getBoundingClientRect(); return { x: box.x, y: box.y, width: box.width, height: box.height, scrollWidth: node.scrollWidth }; };
    return { viewport: { width: innerWidth, height: innerHeight }, pageWidth: document.documentElement.scrollWidth, sidebar: rect(".wb-sidebar"), composer: rect('[data-slot="prompt-input"]'), dialogs: document.querySelectorAll("[data-slot=dialog-content]").length };
  })()`);
}

const report = {
  endpoint,
  startedAt: new Date().toISOString(),
  checks: {},
  screenshots: options.screenshots ? output : null,
};
let initialSettings;
let initialSelection;
let addedProjectId;
let createdSessionId;
try {
  await call("Page.bringToFront");
  await waitFor(
    "Boolean(window.oint?.snapshot && document.querySelector('.wb-app:not(.wb-loading-screen)'))",
    "workbench",
  );
  const initial = await evaluate("window.oint.snapshot()");
  report.checks.connection = {
    revision: initial.revision,
    projects: initial.projects.length,
    sessions: initial.sessions.length,
    backends: initial.backends.map(({ id, available, version }) => ({ id, available, version })),
  };
  report.checks.initialLayout = await layout();
  if (report.checks.initialLayout.pageWidth > report.checks.initialLayout.viewport.width)
    throw new Error("Page has horizontal overflow");
  await screenshot("01-workbench");

  if (options.exercise) {
    await call("Emulation.setFocusEmulationEnabled", { enabled: true });
    if (await evaluate("Boolean(document.querySelector('[data-slot=dialog-content]'))"))
      throw new Error("Close existing dialogs before --exercise");
    initialSettings = initial.settings;
    initialSelection = await evaluate(
      "({ session: localStorage.getItem('oint.workbench.session'), project: localStorage.getItem('oint.workbench.project') })",
    );
    const project = await evaluate(
      `window.oint.addProject(${JSON.stringify(path.resolve(options.project))})`,
    );
    await waitFor(
      `Boolean(document.querySelector(${JSON.stringify(`[data-project-id="${project.id}"]`)}))`,
      "current project markup (rebuild if unavailable)",
    );
    if (!initial.projects.some((item) => item.id === project.id)) addedProjectId = project.id;
    const backend = initial.backends.find((item) => item.available);
    if (!backend) throw new Error("No available CLI for the empty-conversation UI check");
    await click(`[data-project-id="${project.id}"] + .wb-project-add`);
    await waitFor("Boolean(document.querySelector('.wb-agent-picker'))", "new conversation dialog");
    await choose(".wb-modal .wb-choice-trigger", project.id);
    await click(`label[for="new-session-agent-${backend.id}"]`);
    await waitFor(
      "document.querySelector('.wb-modal button[type=submit]')?.disabled === false",
      "native CLI model and permission catalog",
      45_000,
    );
    await screenshot("02-new-conversation");
    await click(".wb-modal button[type=submit]");
    await waitFor(
      `!document.querySelector('.wb-modal') && Boolean(document.querySelector('[data-slot="prompt-input"]'))`,
      "created conversation",
    );
    const afterCreate = await evaluate("window.oint.snapshot()");
    const created = afterCreate.sessions.find(
      (item) => !initial.sessions.some((previous) => previous.id === item.id),
    );
    if (!created || created.messages.length)
      throw new Error("Empty conversation was not created correctly");
    createdSessionId = created.id;
    report.checks.createConversation = {
      backend: created.backend,
      permissionMode: created.permissionMode,
      messages: created.messages.length,
    };

    await click(
      `[data-session-actions="${created.id}"] [data-slot=dropdown-menu-trigger]`,
    );
    await click("[data-slot=dropdown-menu-content] [role=menuitem]:first-child");
    await waitFor("Boolean(document.querySelector('.wb-modal input'))", "rename dialog");
    const title = `Desktop probe ${Date.now()}`;
    await setInput(".wb-modal input", title);
    await click(".wb-modal button[type=submit]");
    await waitFor(
      `window.oint.snapshot().then(state => state.sessions.some(session => session.id === ${JSON.stringify(created.id)} && session.title === ${JSON.stringify(title)}))`,
      "renamed conversation",
    );
    await waitFor(
      `!document.querySelector('.wb-modal') && document.querySelector(${JSON.stringify(`[data-session-id="${created.id}"]`)})?.title.endsWith(${JSON.stringify(title)})`,
      "renamed session in sidebar",
    );
    report.checks.rename = true;

    const draft = "Desktop UI probe draft — never sent to a model.";
    await setInput('[data-slot="prompt-input"] textarea', draft, "HTMLTextAreaElement");
    const projectToggle = `[data-project-id="${project.id}"]`;
    await click(`${projectToggle} .wb-project-name`);
    await waitFor(
      `document.querySelector(${JSON.stringify(projectToggle)})?.getAttribute('aria-expanded') === 'false' && document.querySelector('[data-slot="prompt-input"] textarea')?.value === ${JSON.stringify(draft)}`,
      "folded folder with current conversation and draft preserved",
    );
    await click(`[data-project-id="${project.id}"]`);
    await waitFor(
      `document.querySelector(${JSON.stringify(projectToggle)})?.getAttribute('aria-expanded') === 'true' && document.querySelector('[data-slot="prompt-input"] textarea')?.value === ${JSON.stringify(draft)} && !document.querySelector('.wb-workspace-empty')`,
      "expanded folder with current conversation and draft preserved",
    );
    await setInput('[data-slot="prompt-input"] textarea', "", "HTMLTextAreaElement");
    report.checks.folderTogglePreservesDraft = true;

    await evaluate(
      `window.oint.saveSettings(${JSON.stringify({ ...initialSettings, theme: "light", language: "en-US" })})`,
    );
    await waitFor(
      "document.documentElement.lang === 'en-US' && !document.documentElement.classList.contains('dark')",
      "light English settings",
    );
    await click(".wb-settings-trigger");
    await waitFor("Boolean(document.querySelector('.wb-settings-body'))", "settings dialog");
    await screenshot("03-settings-light");
    await click(".wb-modal-header button");
    await evaluate(
      `window.oint.saveSettings(${JSON.stringify({ ...initialSettings, theme: "dark" })})`,
    );
    await waitFor("document.documentElement.classList.contains('dark')", "dark theme");
    await screenshot("04-conversation-dark");
    report.checks.appearance = true;

    await call("Emulation.setDeviceMetricsOverride", {
      width: 1000,
      height: 760,
      deviceScaleFactor: 1,
      mobile: false,
    });
    report.checks.compactLayout = await layout();
    if (report.checks.compactLayout.pageWidth > 1000)
      throw new Error("Compact window has horizontal overflow");
    await screenshot("05-compact-window");
    await call("Emulation.clearDeviceMetricsOverride");
  }
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
} finally {
  if (socket.readyState === WebSocket.OPEN) {
    if (options.exercise)
      await call("Emulation.setFocusEmulationEnabled", { enabled: false }).catch(() => {});
    await call("Emulation.clearDeviceMetricsOverride").catch(() => {});
    await evaluate("document.querySelector('.wb-modal-header button')?.click()").catch(
      () => {},
    );
    if (initialSelection)
      await evaluate(
        `(() => { const selected = ${JSON.stringify(initialSelection)}; const button = [...document.querySelectorAll('[data-session-id]')].find(item => item.dataset.sessionId === selected.session); button?.click(); })()`,
      ).catch(() => {});
    if (createdSessionId)
      await evaluate(`window.oint.deleteSession(${JSON.stringify(createdSessionId)})`).catch(
        (error) => {
          report.cleanupError = error.message;
        },
      );
    if (addedProjectId)
      await evaluate(`window.oint.removeProject(${JSON.stringify(addedProjectId)})`).catch(
        (error) => {
          report.cleanupError = error.message;
        },
      );
    if (initialSettings)
      await evaluate(`window.oint.saveSettings(${JSON.stringify(initialSettings)})`).catch(
        (error) => {
          report.cleanupError = error.message;
        },
      );
    if (initialSelection)
      await evaluate(
        `(() => { const selected = ${JSON.stringify(initialSelection)}; for (const key of ['session','project']) { if (selected[key]) localStorage.setItem('oint.workbench.' + key, selected[key]); else localStorage.removeItem('oint.workbench.' + key); } })()`,
      ).catch(() => {});
    if (report.cleanupError) process.exitCode = 1;
  }
}

try {
  if (!report.error && options.close) {
    await evaluate("window.oint.window('close')");
    await waitFor("document.visibilityState === 'hidden'", "hidden tray window");
    const state = await evaluate("window.oint.snapshot()");
    report.checks.closeToTray = {
      hidden: true,
      hostResponsive: typeof state.revision === "number",
    };
  }
  if (!report.error && options.quit) {
    await evaluate("window.oint.window('quit')").catch(() => {});
    let closed = false;
    for (let index = 0; index < 50; index++) {
      try {
        closed = !(await (await fetch(`${endpoint}/json/list`)).json()).some(
          (item) => item.id === page.id,
        );
      } catch {
        closed = true;
      }
      if (closed) break;
      await delay(100);
    }
    if (!closed) throw new Error("Oint did not quit");
    report.checks.quit = true;
  }
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
} finally {
  socket.close();
  report.finishedAt = new Date().toISOString();
  await writeFile(path.join(output, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
}
