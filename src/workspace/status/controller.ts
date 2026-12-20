import { cleanup, computed, effect, signal, untracked } from "nsh";
import { collaborationState, gitOverview, type GitOverview, type Session } from "../../workbench";
import type { CollaborationState } from "../../collaboration/types";

export function createStatusView(open: () => boolean, session: () => Session) {
  const git = signal<GitOverview | null>(null);
  const group = signal<CollaborationState | null>(null);
  const gitError = signal("");
  const groupError = signal("");
  const loading = signal(false);
  const sessionId = computed(() => open() ? session().id : "");
  const projectId = computed(() => open() ? session().projectId : "");
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => { generation++; if (timer) clearTimeout(timer); });
  effect(() => {
    const visible = open();
    if (!visible) return;
    const currentSessionId = sessionId();
    const currentProjectId = projectId();
    const token = ++generation;
    let active = true;
    async function refresh() {
      if (!active) return;
      loading.set(true);
      await Promise.all([
        gitOverview(currentProjectId).then(
          (value) => { if (active && token === generation) { git.set(value); gitError.set(""); } },
          (error) => { if (active && token === generation) { git.set(null); gitError.set(String(error)); } },
        ),
        collaborationState(currentSessionId).then(
          (value) => { if (active && token === generation) { group.set(value); groupError.set(""); } },
          (error) => { if (active && token === generation) { group.set(null); groupError.set(String(error)); } },
        ),
      ]);
      if (!active || token !== generation) return;
      loading.set(false);
      timer = setTimeout(() => { void refresh(); }, 2_000);
    }
    untracked(() => { git.set(null); group.set(null); gitError.set(""); groupError.set(""); });
    void refresh();
    return () => { active = false; generation++; if (timer) clearTimeout(timer); timer = undefined; };
  });
  const changes = () => {
    const stats = (git()?.files ?? []).map((file) => file.combined ?? file.staged ?? file.changes).filter((item) => item != null);
    return { added: stats.reduce((sum, item) => sum + item.added, 0), removed: stats.reduce((sum, item) => sum + item.removed, 0) };
  };
  return { git, group, gitError, groupError, loading, changes };
}
