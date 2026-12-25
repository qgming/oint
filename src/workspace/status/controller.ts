import { batch, cleanup, computed, effect, signal } from "nsh";
import { collaborationState, gitOverview, persistentStatus, resolveProgress, type GitOverview, type PersistentStatus, type Session } from "../../workbench";
import { reconcileCollaborationState, type CollaborationState } from "../../collaboration/types";

const STATUS_POLL_MS = 2_500;

export function createStatusView(open: () => boolean, session: () => Session) {
  const git = signal<GitOverview | null>(null);
  const group = signal<CollaborationState | null>(null);
  const persistent = signal<PersistentStatus | null>(null);
  const resolving = signal(false);
  const resolutionError = signal("");
  const gitError = signal("");
  const groupError = signal("");
  const loaded = signal(false);
  const sessionId = computed(() => open() ? session().id : "");
  const projectId = computed(() => open() ? session().projectId : "");
  let lastSessionId = "";
  let lastProjectId = "";
  let generation = 0;
  let progressVersion = 0;
  async function selectProgress(source: "todos" | "checkpoint") {
    if (!open() || resolving() || !persistent()?.checkpointConflict || sessionId() !== lastSessionId) return;
    const token = generation;
    resolving.set(true);
    resolutionError.set("");
    try {
      const resolved = await resolveProgress(sessionId(), source);
      if (token !== generation) return;
      progressVersion++;
      persistent.set(resolved);
    } catch (error) {
      if (token === generation) resolutionError.set(String(error));
    } finally {
      if (token === generation) resolving.set(false);
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => { generation++; if (timer) clearTimeout(timer); });
  effect(() => {
    const visible = open();
    if (!visible) return;
    const currentSessionId = sessionId();
    const currentProjectId = projectId();
    const sessionChanged = currentSessionId !== lastSessionId;
    const projectChanged = currentProjectId !== lastProjectId;
    lastSessionId = currentSessionId;
    lastProjectId = currentProjectId;
    const token = ++generation;
    let active = true;
    async function refresh() {
      if (!active || token !== generation) return;
      const version = progressVersion;
      await Promise.all([
        gitOverview(currentProjectId).then(
          (value) => { if (active && token === generation) batch(() => { git.set(value); gitError.set(""); }); },
          (error) => { if (active && token === generation) gitError.set(String(error)); },
        ),
        collaborationState(currentSessionId).then(
          (value) => {
            if (!active || token !== generation) return;
            batch(() => {
              group.set(reconcileCollaborationState(group(), value));
              groupError.set("");
            });
          },
          (error) => { if (active && token === generation) groupError.set(String(error)); },
        ),
        persistentStatus(currentSessionId).then(
          (value) => { if (active && token === generation && version === progressVersion) persistent.set(value); },
          () => {},
        ),
      ]);
      if (!active || token !== generation) return;
      loaded.set(true);
      timer = setTimeout(() => { timer = undefined; void refresh(); }, STATUS_POLL_MS);
    }
    queueMicrotask(() => {
      if (!active || token !== generation) return;
      resolving.set(false);
      resolutionError.set("");
      if (sessionChanged || projectChanged) {
        batch(() => {
          if (projectChanged) { git.set(null); gitError.set(""); }
          if (sessionChanged) { group.set(null); persistent.set(null); groupError.set(""); }
          loaded.set(false);
        });
      }
      void refresh();
    });
    return () => { active = false; generation++; if (timer) clearTimeout(timer); timer = undefined; };
  });
  const changes = () => {
    const stats = (git()?.files ?? []).map((file) => file.combined ?? file.staged ?? file.changes).filter((item) => item != null);
    return { added: stats.reduce((sum, item) => sum + item.added, 0), removed: stats.reduce((sum, item) => sum + item.removed, 0) };
  };
  return { git, group, persistent, resolving, resolutionError, selectProgress, gitError, groupError, loaded, changes };
}
