import { batch, cleanup, effect, signal } from "nsh";
import { magpieModels, type Backend } from "../workbench";

export function usesMagpie(agent?: Backend) {
  return agent?.id === "antigravity" && agent.launchMode === "magpie";
}

export function activeModel(agent: Backend | undefined, model: string) {
  if (agent?.id !== "antigravity") return model;
  return model.startsWith("magpie/") === usesMagpie(agent) ? model : "";
}

export function modelLabel(id: string) {
  return id.startsWith("magpie/") ? id.slice(7) : id;
}

export function useMagpieModels(source: () => Backend | undefined) {
  const ids = signal<string[]>([]);
  const pending = signal(false);
  const error = signal("");
  let generation = 0;
  cleanup(() => { generation++; });
  const refresh = async () => {
    const request = ++generation;
    pending.set(true);
    error.set("");
    try {
      const models = await magpieModels();
      if (request === generation) ids.set(models);
    } catch (reason) {
      if (request === generation) {
        ids.set([]);
        error.set(reason instanceof Error ? reason.message : String(reason));
      }
    } finally {
      if (request === generation) pending.set(false);
    }
  };
  effect(() => {
    const agent = source();
    const ready = usesMagpie(agent) && agent?.available && agent.enabled;
    const token = ++generation;
    queueMicrotask(() => {
      if (token !== generation) return;
      batch(() => {
        ids.set([]);
        pending.set(false);
        error.set("");
      });
      if (ready) void refresh();
    });
  });
  return { ids, pending, error, refresh };
}
