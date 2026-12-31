import { batch, computed, effect, lifecycle, linkedSignal, untracked } from "nsh";
import { gitSource } from "../../git-source";
import {
  gitCommit, gitInitRepository, gitPatch, gitStage, gitStageAll,
  type GitOverview,
} from "../../workbench";
import { changeRows, type ChangeRow } from "./changes";

export function createGitView(project: () => string, grouped: () => boolean, laidOut: () => boolean) {
  const projectId = computed(project);
  const visible = computed(() => laidOut() && lifecycle() !== "background");
  const activeProject = computed(() => visible() ? projectId() : "");
  const projectState = <T>(initial: T) => linkedSignal(() => { projectId(); return initial; });
  const summary = projectState<GitOverview | null>(null);
  const selected = projectState<ChangeRow | null>(null);
  const patch = projectState("");
  const actionError = projectState("");
  const readError = projectState("");
  const error = computed(() => actionError() || readError());
  const refreshing = linkedSignal(() => !!activeProject());
  const running = linkedSignal(() => { activeProject(); return false; });
  const patching = linkedSignal(() => { activeProject(); return false; });
  const busy = computed(() => refreshing() || running() || patching());
  const initializing = projectState(false);
  const commitMessage = projectState("");
  const amend = projectState(false);
  const rows = computed(() => changeRows(summary()?.files ?? [], grouped(), summary()?.committed ?? []));
  let request = 0;
  let patchRequest = 0;
  effect(() => {
    projectId();
    return () => { request++; patchRequest++; };
  });

  async function write(id: string, action: () => Promise<GitOverview>, accept?: () => void) {
    const token = ++request;
    actionError.set("");
    running.set(true);
    try {
      await gitSource.write(id, action);
      if (token === request) accept?.();
    } catch (reason) {
      if (token === request) actionError.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (token === request) running.set(false);
    }
  }
  function back() {
    patchRequest += 1;
    selected.set(null);
    patch.set("");
    actionError.set("");
    readError.set("");
    patching.set(false);
    refreshing.set(false);
  }
  async function preview(row: ChangeRow, silent = false) {
    const text = !row.stats?.binary && !row.file.conflicted;
    if (!silent || !text) back();
    selected.set(row);
    if (!text) return;
    const token = ++patchRequest;
    patching.set(!silent);
    try {
      const result = await gitPatch(projectId(), row.file.path, row.mode);
      if (token === patchRequest) patch.set(result);
    } catch (reason) {
      if (token === patchRequest) actionError.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (token === patchRequest) patching.set(false);
    }
  }
  function receive(next: GitOverview | null, message: string) {
    const manual = refreshing();
    refreshing.set(false);
    readError.set(message);
    if (!next) return;
    summary.set(next);
    const row = selected();
    if (!row) return;
    const current = rows().find((item) => item.file.path === row.file.path && item.mode === row.mode);
    if (current) void preview(current, !manual && !!patch() && !actionError());
    else back();
  }
  function refresh() {
    const id = projectId();
    if (!id || busy()) return;
    actionError.set("");
    readError.set("");
    refreshing.set(true);
    gitSource.refresh(id);
  }
  function stage(row: ChangeRow) {
    const id = projectId();
    if (!id || busy() || row.mode === "committed" || row.file.conflicted || !grouped()) return;
    void write(id, () => gitStage(id, row.file.path, row.mode !== "staged"));
  }
  function stageAll(value: boolean) {
    const id = projectId();
    if (!id || busy() || !grouped()) return;
    void write(id, () => gitStageAll(id, value));
  }
  function commit() {
    const id = projectId();
    const msg = commitMessage().trim();
    if (!id || busy() || !msg) return;
    void write(id, () => gitCommit(id, msg, amend()), () => {
      commitMessage.set("");
      amend.set(false);
    });
  }
  async function initRepository() {
    const id = projectId();
    if (!id || busy() || initializing()) return;
    const token = ++request;
    initializing.set(true);
    actionError.set("");
    readError.set("");
    try {
      await gitInitRepository(id, false);
      if (token === request) refreshing.set(true);
      gitSource.refresh(id, true);
    } catch (reason) {
      if (token === request) actionError.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (token === request) initializing.set(false);
    }
  }
  effect(() => {
    const id = activeProject();
    if (!id) return;
    return untracked(() => gitSource.subscribe(id, (next, message) => batch(() => receive(next, message))));
  });
  return {
    summary, rows, selected, patch, error, busy, initializing, commitMessage, amend,
    back, preview, refresh, stage, stageAll, commit, initRepository, setError: actionError.set,
  };
}
