import { type FSWatcher, watch } from "node:fs";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { AgentCommandCatalog, BackendId } from "@/shared/workbench";
import { directoryKey } from "./scheduler";

interface Source {
  path: string;
  directory: boolean;
}

interface WatchSpec {
  directory: string;
  recursive: boolean;
  sources: Source[];
}

function inside(parent: string, child: string) {
  const relative = path.relative(directoryKey(parent), directoryKey(child));
  return (
    !relative ||
    (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))
  );
}

/** Observe native resource locations and reported paths; the CLI still parses every command. */
export function commandSources(id: BackendId, cwd: string, catalog: AgentCommandCatalog): Source[] {
  const home = homedir();
  const config = process.env.XDG_CONFIG_HOME || path.join(home, ".config");
  const result: Source[] = [];
  const files = (root: string, names: string[]) => {
    for (const name of names) result.push({ path: path.join(root, name), directory: false });
  };
  const directories = (root: string, names: string[]) => {
    for (const name of names) result.push({ path: path.join(root, name), directory: true });
  };
  const claude = (root: string) => {
    files(root, ["settings.json", "settings.local.json", ".mcp.json"]);
    directories(root, ["commands", "skills", "plugins"]);
  };
  const pi = (root: string) => {
    files(root, ["settings.json", "mcp.json"]);
    directories(root, ["extensions", "skills", "prompts"]);
  };
  const opencode = (root: string) => {
    files(root, ["opencode.json", "opencode.jsonc"]);
    directories(root, ["command", "commands", "skill", "skills", "plugins"]);
  };
  if (id === "claude") claude(process.env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"));
  if (id === "codex") {
    const root = process.env.CODEX_HOME || path.join(home, ".codex");
    files(root, ["config.toml"]);
    directories(root, ["skills"]);
  }
  if (id === "pi") pi(process.env.PI_CODING_AGENT_DIR || path.join(home, ".pi", "agent"));
  if (id === "opencode") {
    opencode(path.join(config, "opencode"));
    if (process.env.OPENCODE_CONFIG)
      result.push({ path: path.resolve(process.env.OPENCODE_CONFIG), directory: false });
    if (process.env.OPENCODE_CONFIG_DIR) opencode(process.env.OPENCODE_CONFIG_DIR);
  }
  if (id === "antigravity") {
    files(path.join(home, ".antigravity"), ["settings.json"]);
    directories(path.join(home, ".gemini"), ["antigravity-cli/skills", "antigravity/skills"]);
  }
  directories(home, [".agents/skills"]);
  // Project resources can be inherited from parent directories, including worktrees.
  for (let directory = path.resolve(cwd); ; ) {
    directories(directory, [".agents/skills"]);
    if (id === "claude") {
      claude(path.join(directory, ".claude"));
      files(directory, [".mcp.json"]);
    }
    if (id === "codex") {
      files(path.join(directory, ".codex"), ["config.toml"]);
      directories(path.join(directory, ".codex"), ["skills"]);
    }
    if (id === "pi") pi(path.join(directory, ".pi"));
    if (id === "opencode") {
      opencode(path.join(directory, ".opencode"));
      files(directory, ["opencode.json", "opencode.jsonc"]);
    }
    if (id === "antigravity") directories(directory, [".agent/skills", ".agent/workflows"]);
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  for (const command of catalog.commands) {
    if (command.path && path.isAbsolute(command.path))
      result.push({ path: command.path, directory: false });
  }
  return [...new Map(result.map((source) => [directoryKey(source.path), source])).values()];
}

async function nearestDirectory(target: string) {
  for (let candidate = target; ; candidate = path.dirname(candidate)) {
    if (
      await stat(candidate).then(
        (value) => value.isDirectory(),
        () => false,
      )
    )
      return candidate;
    if (path.dirname(candidate) === candidate) return undefined;
  }
}

/** Watch missing resource directories from their nearest existing parent as well. */
export class CommandSourceWatcher {
  private sources: Source[] = [];
  private readonly watchers = new Map<string, { watcher: FSWatcher; spec: WatchSpec }>();
  private timer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private closed = false;

  constructor(
    private readonly changed: () => void,
    private readonly delay = 500,
  ) {}

  async update(sources: Source[]) {
    if (this.closed) return;
    this.sources = sources;
    const current = ++this.generation;
    const specs = new Map<string, WatchSpec>();
    const add = (directory: string, recursive: boolean, source: Source) => {
      const key = JSON.stringify([directoryKey(directory), recursive]);
      const spec = specs.get(key) ?? { directory, recursive, sources: [] };
      spec.sources.push(source);
      specs.set(key, spec);
    };
    await Promise.all(
      sources.map(async (source) => {
        const directory = await nearestDirectory(
          source.directory ? source.path : path.dirname(source.path),
        );
        if (!directory) return;
        const recursive = source.directory && directoryKey(directory) === directoryKey(source.path);
        add(directory, recursive, source);
        if (recursive && path.dirname(directory) !== directory)
          add(path.dirname(directory), false, source);
      }),
    );
    if (this.closed || this.generation !== current) return;
    for (const [key, existing] of this.watchers) {
      if (!specs.has(key)) {
        existing.watcher.close();
        this.watchers.delete(key);
      }
    }
    for (const [key, spec] of specs) {
      const existing = this.watchers.get(key);
      if (existing) {
        existing.spec = spec;
        continue;
      }
      try {
        const entry = {
          spec,
          watcher: watch(
            spec.directory,
            { persistent: false, recursive: spec.recursive },
            (_event, filename) => {
              const target = filename ? path.resolve(spec.directory, filename) : undefined;
              if (
                !target ||
                entry.spec.sources.some(
                  (source) =>
                    directoryKey(source.path) === directoryKey(target) ||
                    (source.directory && inside(source.path, target)) ||
                    inside(target, source.path),
                )
              )
                this.schedule();
            },
          ),
        };
        entry.watcher.on("error", () => {
          entry.watcher.close();
          if (this.watchers.get(key) === entry) this.watchers.delete(key);
          this.schedule();
        });
        this.watchers.set(key, entry);
      } catch {
        // A removed directory is picked up again through its parent watcher.
      }
    }
  }

  private schedule() {
    if (this.closed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.update(this.sources);
      this.changed();
    }, this.delay);
    this.timer.unref?.();
  }

  close() {
    this.closed = true;
    this.generation++;
    if (this.timer) clearTimeout(this.timer);
    for (const { watcher } of this.watchers.values()) watcher.close();
    this.watchers.clear();
  }
}
