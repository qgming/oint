import { cleanup, effect, signal, untracked } from "nsh";
import { gitOverview, gitPatch, gitStage, type GitOverview } from "../../workbench";
import { changeRows, type ChangeRow } from "./changes";

export function createGitView(project: () => string, grouped: () => boolean) {
  const summary = signal<GitOverview | null>(null);
  const selected = signal<ChangeRow | null>(null);
  const patch = signal("");
  const error = signal("");
  const busy = signal(false);
  const rows = () => changeRows(summary()?.files ?? [], grouped());
  let request = 0;
  cleanup(() => { request += 1; });

  async function run<T>(read: () => Promise<T>, accept: (value: T) => void) {
    const token = ++request;
    error.set("");
    busy.set(true);
    try {
      const result = await read();
      if (token === request) accept(result);
    } catch (reason) {
      if (token === request) error.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (token === request) busy.set(false);
    }
  }

  function back() {
    request += 1;
    selected.set(null);
    patch.set("");
    error.set("");
    busy.set(false);
  }
  function preview(row: ChangeRow) {
    back();
    selected.set(row);
    if (row.stats?.binary || row.file.conflicted) return;
    void run(() => gitPatch(project(), row.file.path, row.mode), patch.set);
  }
  function refresh() {
    const row = selected();
    const id = project();
    if (!id || busy()) return;
    void run(() => gitOverview(id), (next) => {
      summary.set(next);
      if (!row) return;
      const current = rows().find((item) => item.file.path === row.file.path && item.mode === row.mode);
      if (current) preview(current);
      else back();
    });
  }
  function stage(row: ChangeRow) {
    if (busy() || row.file.conflicted || !grouped()) return;
    void run(() => gitStage(project(), row.file.path, row.mode !== "staged"), summary.set);
  }
  let previous = "";
  effect(() => {
    const key = project() + (grouped() ? "/git" : "/diff");
    if (key === previous) return;
    previous = key;
    untracked(() => {
      back();
      summary.set(null);
      refresh();
    });
  });
  return { summary, rows, selected, patch, error, busy, back, preview, refresh, stage };
}
