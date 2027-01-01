import type { Backend } from "../workbench";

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
