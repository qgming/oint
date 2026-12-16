import { signal } from "nsh";
import { activeModel, modelLabel, usesMagpie } from "../../agents/antigravity";
import { useBackendModels } from "../../agents/models";
import { backendLabel } from "../../configuration";
import type { AgentCatalog, ModelCatalog, Session } from "../../workbench";

export interface ModelPickerProps {
  session: Session;
  catalog: AgentCatalog;
  disabled: boolean;
  saving: boolean;
  error: string;
  onConfigure(backend: string, model: string, permission: string, reasoningEffort?: string): Promise<boolean>;
}

export function reasoningEffortLabel(value: string) {
  const labels: Record<string, string> = { off: "Off", none: "None", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "XHigh", max: "Max", ultra: "Ultra" };
  return labels[value] ?? value;
}

export function findModel(catalog: ModelCatalog, id: string) {
  return catalog.models.find((item) => item.id === id || item.aliases.includes(id));
}

export function useModelPicker(props: ModelPickerProps) {
  const open = signal(false);
  const browsing = signal(props.session.backend);
  const query = signal("");
  const same = () => browsing() === props.session.backend;
  const agent = () => props.catalog.backends.find((item) => item.id === browsing());
  const available = () => !!agent()?.available && !!agent()?.enabled;
  const magpie = () => usesMagpie(agent());
  const selection = () => activeModel(agent(), same() ? props.session.model : "");
  const native = useBackendModels(() => {
    const backend = agent();
    return backend?.available && backend.enabled ? {
      projectId: props.session.projectId,
      backend: backend.id,
      model: selection(),
      identity: JSON.stringify([backend.executablePath, backend.configuredPath, backend.defaultModel, backend.launchMode, backend.magpieExecutable]),
    } : undefined;
  });
  const ready = () => native.loaded() && native.loadedSource()?.backend === browsing() && native.loadedSource()?.projectId === props.session.projectId;
  const options = (): ModelCatalog => ready() ? native.catalog() : { models: [], defaultModel: "", defaultReasoningEffort: "" };
  const currentId = () => selection() || options().defaultModel;
  const currentModel = () => findModel(options(), currentId());
  const currentEffort = () => !magpie() && same() && selection() === props.session.model ? props.session.reasoningEffort : "";
  const efforts = () => currentModel()?.reasoningEfforts ?? [];
  const defaultEffort = () => currentModel()?.defaultReasoningEffort || (currentModel()?.id === options().defaultModel ? options().defaultReasoningEffort : "");
  const blocked = () => props.disabled || props.saving || !available() || !ready();
  const items = () => {
    const models = options().models.map((item) => ({ id: item.id, label: item.label || item.id, description: item.description, disabled: false }));
    if (selection() && !currentModel()) models.unshift({ id: selection(), label: modelLabel(selection()) + "（不可用）", description: "当前会话模型未出现在 CLI 返回的目录中", disabled: true });
    const search = query().trim().toLocaleLowerCase();
    return models.filter((item) => !search || (item.label + " " + item.id).toLocaleLowerCase().includes(search));
  };
  const chosen = (id: string) => id === (currentModel()?.id ?? currentId());
  const triggerLabel = () => {
    const backend = props.catalog.backends.find((item) => item.id === props.session.backend);
    const selected = activeModel(backend, props.session.model);
    const loaded = native.loadedSource();
    const catalog = loaded?.backend === props.session.backend && loaded.projectId === props.session.projectId ? native.catalog() : undefined;
    const id = selected || catalog?.defaultModel || "";
    return (catalog && findModel(catalog, id)?.label) || modelLabel(id) || backendLabel(props.session.backend);
  };
  const setOpen = (value: boolean) => {
    if (value) { browsing.set(props.session.backend); query.set(""); }
    open.set(value);
  };
  const browse = (backend: string) => { browsing.set(backend); query.set(""); };
  const choose = async (patch: { model?: string; effort?: string; permission?: string }) => {
    if (patch.permission !== undefined) {
      if (props.disabled || props.saving) return;
      if (await props.onConfigure(props.session.backend, props.session.model, patch.permission, props.session.reasoningEffort)) setOpen(false);
      return;
    }
    if (blocked()) return;
    const model = patch.model !== undefined ? (patch.model === options().defaultModel ? "" : patch.model) : selection();
    const effort = patch.model !== undefined ? "" : patch.effort ?? currentEffort();
    if (await props.onConfigure(browsing(), model, patch.permission ?? props.session.permissionMode, effort)) setOpen(false);
  };
  return { open, setOpen, browsing, browse, query, agent, available, magpie, native, ready, options, selection, currentModel, currentEffort, efforts, defaultEffort, blocked, items, chosen, triggerLabel, choose };
}
