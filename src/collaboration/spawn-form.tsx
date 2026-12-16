import { signal, Text, View } from "nsh";
import { Button, Input, Select } from "nsh/base";
import { useBackendModels } from "../agents/models";
import { backendLabel } from "../configuration";
import { FIELD, MENU, MENU_ITEM, PRIMARY_BUTTON, QUIET_BUTTON } from "../design/controls";
import { AgentIcon, Icon } from "../design/icons";
import type { AgentCatalog, Session } from "../workbench";
import type { CollaborationCopy } from "./copy";

export type DelegationWorkspace = "shared" | "worktree";
export interface SpawnConfiguration { backend: string; model: string; reasoningEffort: string; name: string; task: string; workspace: DelegationWorkspace }

export function SpawnForm(props: {
  session: Session; catalog?: AgentCatalog | null; team: boolean; text: CollaborationCopy; disabled: boolean;
  onCancel(): void; onSubmit(input: SpawnConfiguration): Promise<boolean>;
}) {
  const backend = signal(props.session.backend);
  const model = signal("");
  const effort = signal("");
  const workspace = signal<DelegationWorkspace>("shared");
  const name = signal("");
  const task = signal("");
  const configured = () => props.catalog?.backends.find((item) => item.id === backend());
  const available = () => !!configured()?.available && !!configured()?.enabled;
  const models = useBackendModels(() => available() ? {
    projectId: props.session.projectId, backend: backend(), model: backend() === props.session.backend ? props.session.model : "",
    identity: configured()?.executablePath + "/" + configured()?.launchMode + "/" + configured()?.magpieExecutable,
  } : undefined);
  const efforts = () => models.catalog().models.find((item) => item.id === model())?.reasoningEfforts ?? [];
  const submit = async () => {
    if (!task().trim() || !available() || props.disabled) return;
    const accepted = await props.onSubmit({ backend: backend(), model: model(), reasoningEffort: effort(), name: name().trim(), task: task().trim(), workspace: workspace() });
    if (accepted) props.onCancel();
  };
  return <View testID={props.team ? "team-spawn-form" : "delegate-form"} class="shrink-0 gap-3 border-b border-border bg-muted/20 p-3">
    <Text class="text-xs font-medium">{props.team ? props.text.createMember : props.text.delegate}</Text>
    <View class="flex-row gap-2">
      <Select testID="collaboration-backend" accessibilityLabel={props.text.backend} value={backend()} disabled={props.disabled} class="min-w-0 flex-1"
        items={(props.catalog?.backends ?? []).map((item) => ({ value: item.id, title: backendLabel(item.id), disabled: !item.enabled || !item.available }))}
        onChange={({ value }) => { if (value) { backend.set(value); model.set(""); effort.set(""); } }} popupClass={MENU} itemClass={MENU_ITEM}
        trigger={<View class={`${FIELD} flex-row items-center gap-2 text-xs`}><AgentIcon backend={backend()} size={15} /><Text class="min-w-0 flex-1 line-clamp-1">{backendLabel(backend())}</Text><Icon name="chevronDown" size={12} /></View>} />
      <Select testID="collaboration-model" accessibilityLabel={props.text.model} value={model()} disabled={props.disabled || models.pending() || !available()} class="min-w-0 flex-1"
        items={models.catalog().models.map((item) => ({ value: item.id, title: item.label || item.id }))}
        onChange={({ value }) => { model.set(value === models.catalog().defaultModel ? "" : value ?? ""); effort.set(""); }} popupClass={MENU} itemClass={MENU_ITEM}
        trigger={<View class={`${FIELD} flex-row items-center gap-1 text-xs`}><Text class="min-w-0 flex-1 line-clamp-1">{models.catalog().models.find((item) => item.id === model())?.label || model() || models.catalog().models.find((item) => item.id === models.catalog().defaultModel)?.label || models.catalog().defaultModel || ""}</Text><Icon name="chevronDown" size={12} /></View>} />
    </View>
    {efforts().length > 0 && <Select testID="collaboration-effort" accessibilityLabel={props.text.effort} value={effort()} disabled={props.disabled}
      items={[{ value: "", title: props.text.defaultEffort }, ...efforts().map((value) => ({ value, title: value }))]} onChange={({ value }) => effort.set(value ?? "")}
      popupClass={MENU} itemClass={MENU_ITEM} trigger={<View class={`${FIELD} flex-row items-center gap-2 text-xs`}><Text class="flex-1">{effort() || props.text.defaultEffort}</Text><Icon name="chevronDown" size={12} /></View>} />}
    <View class="gap-1.5"><Text class="text-[11px] text-muted-foreground">{props.text.workspace}</Text><Select testID="collaboration-workspace" accessibilityLabel={props.text.workspace} value={workspace()} disabled={props.disabled}
      items={[{ value: "shared", title: props.text.sharedWorkspace }, { value: "worktree", title: props.text.isolatedWorkspace }]}
      onChange={({ value }) => workspace.set((value as DelegationWorkspace | null) ?? "shared")} popupClass={MENU} itemClass={MENU_ITEM}
      trigger={<View class={`${FIELD} flex-row items-center gap-2 text-xs`}><Text class="min-w-0 flex-1 line-clamp-1">{workspace() === "worktree" ? props.text.isolatedWorkspace : props.text.sharedWorkspace}</Text><Icon name="chevronDown" size={12} /></View>} />
      <Text class="text-[11px] leading-4 text-muted-foreground">{workspace() === "worktree" ? props.text.worktreeHint : props.text.sharedWorkspace}</Text></View>
    {!!models.error() && <Text role="alert" class="text-xs leading-5 text-destructive">{models.error()}</Text>}
    {!available() && <Text class="text-xs leading-5 text-muted-foreground">{props.text.cliUnavailable}</Text>}
    {props.team && <Input testID="team-member-name" accessibilityLabel={props.text.name} class={`${FIELD} text-xs`} value={name()} placeholder={props.text.namePlaceholder} disabled={props.disabled} onChange={({ value }) => name.set(value)} />}
    <Input testID="collaboration-task" accessibilityLabel={props.team ? props.text.prompt : props.text.task} class="min-h-20 max-h-40 rounded-md border border-input bg-background px-2 py-2 text-xs leading-5" multiline
      value={task()} placeholder={props.team ? props.text.promptPlaceholder : props.text.taskPlaceholder} disabled={props.disabled} onChange={({ value }) => task.set(value)} />
    <Text class="text-[11px] leading-5 text-muted-foreground">{props.text.unifiedPermission}</Text>
    <View class="flex-row items-center justify-end gap-2"><Button testID="collaboration-spawn-cancel" class={QUIET_BUTTON} disabled={props.disabled} onPress={props.onCancel}>{props.text.cancel}</Button><Button testID="collaboration-spawn-submit" class={PRIMARY_BUTTON} disabled={props.disabled || !available() || !task().trim()} onPress={() => { void submit(); }}>{props.team ? props.text.createMember : props.text.delegate}</Button></View>
  </View>;
}
