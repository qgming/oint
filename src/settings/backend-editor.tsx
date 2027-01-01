import { cleanup, effect, resource, signal, Text, View } from "nsh";
import { Button, Input, Switch } from "nsh/base";
import { AntigravitySettings } from "./antigravity";
import { AgentIcon, Icon } from "../design/icons";
import { ICON_BUTTON, INPUT_FIELD } from "../design/controls";
import { backendLabel } from "../configuration";
import type { Backend } from "../workbench";
import type { SettingsDialogActions } from "./settings-dialog";
import { message, TOGGLE, TOGGLE_THUMB, TOGGLE_TRACK } from "./fields";
import { ModalDialog } from "../design/modal-dialog";
import { t } from "../i18n";

export function BackendEditor(props: {
  backend: () => Backend;
  resetKey: number;
  disabled: boolean;
  onSave: SettingsDialogActions["configureBackend"];
  getVersion: SettingsDialogActions["backendVersion"];
  onDirtyChanged: (dirty: boolean) => void;
}) {
  const path = signal(props.backend().configuredPath);
  const launchMode = signal(props.backend().launchMode);
  const magpieExecutable = signal(props.backend().magpieExecutable);
  const enabled = signal(props.backend().enabled);
  const editing = signal(false);
  const pending = signal(false);
  const error = signal("");
  const version = resource(() => {
    const backend = props.backend();
    return backend.enabled && backend.available ? backend : undefined;
  }, async (backend) => ({ id: backend.id, value: pureVersion(await props.getVersion(backend.id)) }),
  { initialValue: { id: props.backend().id, value: "" } });
  const versionLabel = () => {
    const current = props.backend();
    const loaded = version();
    return current.enabled && current.available && loaded.id === current.id ? loaded.value : "";
  };
  let disposed = false;
  let baseline = { path: path(), enabled: enabled(), launchMode: launchMode(), magpieExecutable: magpieExecutable(), resetKey: props.resetKey };
  const dirty = () => path() !== props.backend().configuredPath || enabled() !== props.backend().enabled || launchMode() !== props.backend().launchMode || magpieExecutable() !== props.backend().magpieExecutable;
  cleanup(() => { disposed = true; props.onDirtyChanged(false); });
  effect(() => {
    const next = props.backend();
    const resetKey = props.resetKey;
    const snapshot = { path: next.configuredPath, enabled: next.enabled, launchMode: next.launchMode, magpieExecutable: next.magpieExecutable, resetKey };
    if (
      snapshot.resetKey === baseline.resetKey
      && snapshot.path === baseline.path
      && snapshot.enabled === baseline.enabled
      && snapshot.launchMode === baseline.launchMode
      && snapshot.magpieExecutable === baseline.magpieExecutable
    ) return;
    const prev = baseline;
    baseline = snapshot;
    queueMicrotask(() => {
      if (disposed) return;
      const reset = snapshot.resetKey !== prev.resetKey;
      if (reset || path() === prev.path) path.set(snapshot.path);
      if (reset || enabled() === prev.enabled) enabled.set(snapshot.enabled);
      if (reset || launchMode() === prev.launchMode) launchMode.set(snapshot.launchMode);
      if (reset || magpieExecutable() === prev.magpieExecutable) magpieExecutable.set(snapshot.magpieExecutable);
      if (reset) error.set("");
    });
  });
  effect(() => {
    const value = dirty();
    queueMicrotask(() => { if (!disposed) props.onDirtyChanged(value); });
  });
  const edited = () => { error.set(""); };
  const save = async () => {
    if (props.disabled || pending() || !dirty()) return;
    pending.set(true);
    error.set("");
    try {
      const next = await props.onSave(props.backend().id, enabled(), path().trim(), "", launchMode(), magpieExecutable().trim());
      if (disposed) return;
      const backend = next.backends.find((item) => item.id === props.backend().id);
      if (!backend) throw new Error(t("settings.backend.notFound"));
      path.set(backend.configuredPath);
      enabled.set(backend.enabled);
      launchMode.set(backend.launchMode);
      magpieExecutable.set(backend.magpieExecutable);
      editing.set(false);
    } catch (reason) {
      if (!disposed) error.set(message(reason));
    } finally {
      if (!disposed) pending.set(false);
    }
  };
  const toggleBackend = async (checked: boolean) => {
    const previous = enabled();
    enabled.set(checked);
    edited();
    await save();
    if (error()) enabled.set(previous);
  };
  const close = () => {
    editing.set(false);
    error.set("");
    const backend = props.backend();
    path.set(backend.configuredPath);
    enabled.set(backend.enabled);
    launchMode.set(backend.launchMode);
    magpieExecutable.set(backend.magpieExecutable);
  };
  const label = () => backendLabel(props.backend().id);
  const displayPath = () => props.backend().configuredPath || props.backend().executablePath || t("settings.backend.noPath");

  return <View testID={"backend-row-" + props.backend().id} class="flex-row items-center gap-3 rounded-xl border border-border bg-panel-surface px-4 py-3">
    <AgentIcon backend={props.backend().id} size={24} />
    <View class="min-w-0 flex-1 gap-1">
      <View class="flex-row items-center gap-2">
        <Text class="shrink-0 text-[13px] font-semibold">{label()}</Text>
        <Text testID={"backend-version-" + props.backend().id} class="shrink-0 text-[11px] text-muted-foreground">{versionLabel()}</Text>
      </View>
      <Text class="line-clamp-1 text-[11px] text-muted-foreground">{displayPath()}</Text>
    </View>
    <Button testID={"edit-backend-" + props.backend().id} class={ICON_BUTTON} accessibilityLabel={t("settings.backend.configure", { name: label() })} disabled={props.disabled} onPress={() => { editing.set(true); error.set(""); }}><Icon name="settings" size={16} /></Button>
    <Switch testID={"toggle-backend-" + props.backend().id} accessibilityLabel={t("settings.backend.enable", { name: label() })} checked={enabled()} disabled={props.disabled || pending()} class={TOGGLE} trackClass={TOGGLE_TRACK} thumbClass={TOGGLE_THUMB} onChange={({ checked }) => { void toggleBackend(checked); }} />
    {!editing() && !!error() && <Text role="alert" class="text-xs text-destructive">{error()}</Text>}
    <ModalDialog open={editing} title={() => t("settings.backend.configure", { name: label() })} description={() => t("settings.backend.description", { name: label() })}
      testID={"edit-backend-dialog-" + props.backend().id} state={{ saving: pending, error }} onClose={close}
      confirmLabel={() => pending() ? t("settings.backend.saving") : t("settings.backend.save")} confirmDisabled={() => props.disabled || !dirty()}
      onConfirm={() => { void save(); }}>
      <View class="gap-2">
        <Text class="text-xs">{t("settings.backend.executablePath")}</Text>
        <Input testID={"backend-path-" + props.backend().id} accessibilityLabel={t("settings.backend.pathLabel", { name: label() })} autoCorrect={false} class={INPUT_FIELD} placeholder={t("settings.backend.optional")} disabled={props.disabled || pending()} value={path()} onChange={({ value }) => { path.set(value); edited(); }} onSubmit={() => { void save(); }} />
      </View>
      {props.backend().id === "antigravity" && <AntigravitySettings
        mode={launchMode()} path={magpieExecutable()}
        disabled={props.disabled || pending()}
        onMode={(value) => {
          launchMode.set(value);
          edited();
        }}
        onPath={(value) => { magpieExecutable.set(value); edited(); }}
        onSave={() => { void save(); }}
      />}
      {!!props.backend().error && <Text accessibilityLiveRegion="polite" class="text-xs text-destructive">{props.backend().error}</Text>}
    </ModalDialog>
  </View>;
}

function pureVersion(value: string): string {
  return value.match(/v?(\d+(?:\.\d+){1,3}(?:[-+][0-9A-Za-z.-]+)?)/)?.[1] ?? "";
}
