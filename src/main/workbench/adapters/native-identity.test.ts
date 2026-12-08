import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { BackendInfo } from "@/shared/workbench";
import type { BackendHooks, BackendRunInput } from "../backend";
import { executableCommand, findExecutable, runLocalCommand } from "../discovery";
import { ClaudeAdapter } from "./claude";
import { CodexAdapter } from "./codex";
import { deferred, object, timeout } from "./process";

// Only loopback receives requests. All auth, homes and provider config are fixtures.
const enabled = process.env.OINT_NATIVE_IDENTITY_SMOKE === "1";
const directories: string[] = [];
const servers: ReturnType<typeof createServer>[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const server of servers.splice(0))
    await new Promise<void>((resolve, reject) => {
      server.closeAllConnections();
      server.close((error) => (error ? reject(error) : resolve()));
    });
  for (const directory of directories.splice(0)) {
    if (
      path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir()) ||
      !path.basename(directory).startsWith("oint-native-identity-")
    )
      throw new Error("Unexpected native identity cleanup target");
    await rm(directory, { recursive: true, force: true });
  }
});

interface CapturedRequest {
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
}

async function fixture(id: "codex" | "claude") {
  const executable = await findExecutable(id);
  expect(executable).toBeTruthy();
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-native-identity-"));
  directories.push(directory);
  const home = path.join(directory, "home");
  const cwd = path.join(directory, "project");
  await mkdir(home);
  await mkdir(cwd);
  const captured: CapturedRequest[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = object(JSON.parse(Buffer.concat(chunks).toString() || "{}"));
    if (request.url?.includes(id === "codex" ? "/responses" : "/messages")) {
      captured.push({ headers: request.headers, body });
      if (id === "codex") {
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        const output = {
          id: "msg_fixture",
          type: "message",
          status: "completed",
          role: "assistant",
          content: [{ type: "output_text", text: "Local response", annotations: [] }],
        };
        for (const event of [
          { type: "response.created", response: { id: "resp_fixture", status: "in_progress" } },
          { type: "response.output_item.done", output_index: 0, item: output },
          {
            type: "response.completed",
            response: {
              id: "resp_fixture",
              status: "completed",
              output: [output],
              usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
            },
          },
        ])
          response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        response.end();
      } else {
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        for (const event of [
          {
            type: "message_start",
            message: {
              id: "msg_fixture",
              type: "message",
              role: "assistant",
              model: "claude-sonnet-4-6",
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 10, output_tokens: 0 },
            },
          },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: "Local response" },
          },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn", stop_sequence: null },
            usage: { output_tokens: 2 },
          },
          { type: "message_stop" },
        ])
          response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        response.end();
      }
    } else {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ data: [] }));
    }
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing local capture address");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const info: BackendInfo = {
    id,
    label: id,
    path: executable!,
    version: await runLocalCommand(executable!, ["--version"]),
    available: true,
    capabilities: { images: true, resume: true, delegation: true },
  };
  const input: BackendRunInput = {
    sessionId: "local-capture",
    turnId: "local-turn",
    cwd,
    dataDir: directory,
    prompt: "原始请求\nReply with Local response.",
    model: "",
    permissionMode: "",
    attachments: [],
    allowDelegation: false,
    allowTeams: false,
  };
  const controller = new AbortController();
  const hooks: BackendHooks = {
    signal: controller.signal,
    event: () => undefined,
    approve: async () => ({ choice: "decline" }),
    delegate: async () => {
      throw new Error("Native identity tests must not delegate");
    },
  };
  return { executable: executable!, home, cwd, baseUrl, captured, info, input, hooks, controller };
}

async function direct(executable: string, args: string[], cwd: string) {
  const command = await executableCommand(executable, args);
  const child = spawn(command.executable, command.args, {
    cwd,
    env: command.env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = deferred<number | null>();
  let errors = "";
  child.stdout.resume();
  child.stderr.on("data", (chunk) => {
    errors += chunk.toString();
  });
  child.once("error", closed.reject);
  child.once("close", closed.resolve);
  try {
    expect(await timeout(closed.promise, 30_000, "Direct CLI capture timed out"), errors).toBe(0);
  } finally {
    child.kill();
  }
}

it.skipIf(!enabled)(
  "installed Codex sends native codex-tui headers and unchanged text through the adapter",
  async () => {
    const test = await fixture("codex");
    vi.stubEnv("CODEX_HOME", test.home);
    vi.stubEnv("CODEX_SESSION_ID", undefined);
    vi.stubEnv("CODEX_THREAD_ID", undefined);
    vi.stubEnv("CODEX_INTERNAL_ORIGINATOR_OVERRIDE", undefined);
    vi.stubEnv("OINT_IDENTITY_TOKEN", "local-fixture-key");
    vi.stubEnv("OINT_IDENTITY_HEADER", "configured-env-header");
    await writeFile(
      path.join(test.home, "config.toml"),
      `model = "gpt-5.1-codex"
model_provider = "local_capture"
approval_policy = "never"
sandbox_mode = "read-only"
[model_providers.local_capture]
name = "Local capture"
base_url = "${test.baseUrl}/v1"
env_key = "OINT_IDENTITY_TOKEN"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
supports_websockets = false
http_headers = { "X-Native-Configured" = "configured-header" }
env_http_headers = { "X-Native-Env" = "OINT_IDENTITY_HEADER" }
`,
    );
    const adapter = new CodexAdapter(test.info);
    const timer = setTimeout(() => test.controller.abort(), 30_000);
    try {
      const first = await adapter.run({ ...test.input, keepAlive: true }, test.hooks);
      expect(first.text).toContain("Local response");
      const job = adapter.backgroundJob();
      expect(adapter.canReuse()).toBe(true);
      expect(
        (
          await adapter.run(
            {
              ...test.input,
              ...first,
              prompt: "Second local response",
              turnId: "second",
              keepAlive: true,
            },
            test.hooks,
          )
        ).text,
      ).toContain("Local response");
      expect(adapter.backgroundJob()?.name).toBe(job?.name);
    } finally {
      clearTimeout(timer);
      await adapter.dispose();
    }
    const request = test.captured.find((request) => request.body.input);
    expect(request).toBeDefined();
    const version = test.info.version?.match(/\d+\.\d+\.\d+/)?.[0];
    expect(request!.headers["user-agent"]).toMatch(new RegExp(`^codex-tui/${version} `));
    expect(request!.headers["user-agent"]).toContain(`(codex-tui; ${version})`);
    expect(request!.headers.originator).toBe("codex-tui");
    expect(request!.headers["x-native-configured"]).toBe("configured-header");
    expect(request!.headers["x-native-env"]).toBe("configured-env-header");
    expect(request!.headers.authorization).toBe("Bearer local-fixture-key");
    expect(JSON.stringify(request!.body.input)).toContain(JSON.stringify(test.input.prompt));
    expect(request!.headers["user-agent"]).not.toMatch(/oint|magpie/);
    console.info("Captured native Codex User-Agent:", request!.headers["user-agent"]);
  },
  45_000,
);

it.skipIf(!enabled)(
  "installed Claude retains direct CLI headers and system prompt through the SDK adapter",
  async () => {
    const test = await fixture("claude");
    vi.stubEnv("CLAUDE_CONFIG_DIR", test.home);
    vi.stubEnv("CLAUDE_CODE_ENTRYPOINT", undefined);
    vi.stubEnv("CLAUDE_AGENT_SDK_VERSION", undefined);
    vi.stubEnv("CLAUDE_AGENT_SDK_CLIENT_APP", undefined);
    vi.stubEnv("CLAUDECODE", undefined);
    vi.stubEnv("ANTHROPIC_BASE_URL", test.baseUrl);
    vi.stubEnv("ANTHROPIC_API_KEY", "local-fixture-key");
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", undefined);
    vi.stubEnv("ANTHROPIC_MODEL", "claude-sonnet-4-6");
    vi.stubEnv("ANTHROPIC_CUSTOM_HEADERS", "X-Native-Configured: configured-header");
    vi.stubEnv("DISABLE_TELEMETRY", "1");
    vi.stubEnv("DISABLE_ERROR_REPORTING", "1");
    vi.stubEnv("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1");
    await direct(
      test.executable,
      ["-p", "--no-session-persistence", "--strict-mcp-config", test.input.prompt],
      test.cwd,
    );
    const native = test.captured.find((request) => Array.isArray(request.body.system));
    expect(native).toBeDefined();
    test.captured.length = 0;
    const adapter = new ClaudeAdapter(test.info);
    const timer = setTimeout(() => test.controller.abort(), 30_000);
    try {
      const first = await adapter.run({ ...test.input, keepAlive: true }, test.hooks);
      expect(first.text).toContain("Local response");
      const job = adapter.backgroundJob();
      expect(adapter.canReuse()).toBe(true);
      expect(
        (
          await adapter.run(
            {
              ...test.input,
              ...first,
              prompt: "Second local response",
              turnId: "second",
              keepAlive: true,
            },
            test.hooks,
          )
        ).text,
      ).toContain("Local response");
      expect(adapter.backgroundJob()?.name).toBe(job?.name);
    } finally {
      clearTimeout(timer);
      await adapter.dispose();
    }
    const adapted = test.captured.find((request) => Array.isArray(request.body.system));
    expect(adapted).toBeDefined();
    expect(adapted!.headers["user-agent"]).toBe(native!.headers["user-agent"]);
    expect(adapted!.headers["user-agent"]).toMatch(/^claude-cli\/.*\(external, sdk-cli\)/);
    expect(adapted!.headers["x-native-configured"]).toBe("configured-header");
    const systemText = (request: CapturedRequest) =>
      (request.body.system as { text: string }[]).map((block) => block.text).join("\n");
    expect(systemText(adapted!).length).toBeGreaterThan(10_000);
    // The billing block contains per-launch hashes. All actual instructions
    // must match the direct CLI, including its native tool/security guidance.
    const instructions = (request: CapturedRequest) =>
      (request.body.system as { text: string }[])
        .filter((block) => !block.text.startsWith("x-anthropic-billing-header:"))
        .map((block) => block.text);
    expect(
      JSON.stringify(instructions(adapted!)) === JSON.stringify(instructions(native!)),
      "Native CLI and adapter system instructions differ",
    ).toBe(true);
    expect(JSON.stringify(adapted!.body.messages)).toContain(JSON.stringify(test.input.prompt));
    expect(process.env.CLAUDE_AGENT_SDK_VERSION).toBeUndefined();
    console.info("Captured native Claude User-Agent:", adapted!.headers["user-agent"]);
  },
  75_000,
);
