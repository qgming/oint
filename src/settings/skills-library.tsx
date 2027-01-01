import { batch, cleanup, effect, linkedSignal, openUrl, resource, Scroll, signal, Text, View } from "nsh";
import { Button, Dialog, Input, Switch, TextView } from "nsh/base";
import { watch, type SkillView } from "../workbench";
import { Icon } from "../design/icons";
import { WindowPage } from "../design/modal-dialog";
import { DANGER_BUTTON, FIELD, OUTLINE_BUTTON, PRIMARY_BUTTON, QUIET_BUTTON } from "../design/controls";
import { TOGGLE, TOGGLE_THUMB, TOGGLE_TRACK, message } from "./fields";
import type { SettingsDialogActions } from "./settings-dialog";
import { t } from "../i18n";

export type SkillActions = Pick<SettingsDialogActions,
  "listSkills" | "readSkill" | "importSkill" | "createSkill" | "copySkill" | "updateSkill" | "deleteSkill" | "setSkillEnabled">;

interface SkillsLibraryProps {
  actions: SkillActions;
  active: boolean;
  onOpenSkillDetails?: (skillId: string) => void;
}

export function SkillsLibrary(props: SkillsLibraryProps) {
  const catalogTick = signal(0);
  const busy = signal("");
  const actionError = signal("");
  const status = signal("");
  let disposed = false;

  const loaded = resource(() => (props.active ? catalogTick() : null), async () => {
    const next = await props.actions.listSkills();
    return [...next].sort((a, b) => Number(b.builtin) - Number(a.builtin) || a.name.localeCompare(b.name));
  });
  const items = () => loaded() ?? [];
  const error = () => actionError() || (loaded.loading() || loaded.error() === undefined ? "" : message(loaded.error()));
  const stop = watch(() => { if (props.active) catalogTick.update((n) => n + 1); }, "catalog", false);
  cleanup(() => { disposed = true; stop(); });

  const toggle = async (skill: SkillView) => {
    if (busy()) return;
    const previous = skill.enabled;
    loaded.mutate(items().map((entry) => entry.id === skill.id ? { ...entry, enabled: !previous } : entry));
    busy.set(skill.id);
    actionError.set("");
    status.set("");
    try {
      const updated = await props.actions.setSkillEnabled(skill.id, !previous);
      if (disposed) return;
      loaded.mutate(items().map((entry) => entry.id === updated.id ? updated : entry));
      status.set(t(updated.enabled ? "settings.skills.enabled" : "settings.skills.disabled", { name: updated.name }));
    } catch (reason) {
      if (!disposed) {
        loaded.mutate(items().map((entry) => entry.id === skill.id ? { ...entry, enabled: previous } : entry));
        actionError.set(message(reason));
      }
    } finally {
      if (!disposed) busy.set("");
    }
  };

  return <View testID="skills-library" class="gap-5">
    {!!error() && <Text testID="skills-error" role="alert" class="rounded-md bg-destructive/10 px-3 py-2 text-sm leading-5 text-destructive">{error()}</Text>}
    {!!status() && <Text testID="skills-status" accessibilityLiveRegion="polite" class="text-sm leading-5 text-muted-foreground">{status()}</Text>}
    {loaded.loading() && items().length === 0 ? <Text testID="skills-loading" class="py-3 text-sm text-muted-foreground">{t("settings.skills.loading")}</Text> : <>
      <SkillGroup title={t("settings.skills.builtin")} skills={items().filter((skill) => skill.builtin)} busy={busy()} onView={(skill) => props.onOpenSkillDetails?.(skill.id)} onToggle={toggle} emptyText={t("settings.skills.empty")} />
      <SkillGroup title={t("settings.skills.yours")} skills={items().filter((skill) => !skill.builtin)} busy={busy()} onView={(skill) => props.onOpenSkillDetails?.(skill.id)} onToggle={toggle} emptyText={t("settings.skills.emptyUser")} />
    </>}
  </View>;
}

function SkillGroup(props: { title: string; skills: SkillView[]; busy: string; onView(skill: SkillView): void; onToggle(skill: SkillView): void; emptyText: string }) {
  return <View class="gap-2">
    <Text class="text-sm text-muted-foreground">{props.title}</Text>
    <View class="gap-2.5">
      {props.skills.length ? props.skills.map((skill) => <View testID={"skill-card-" + skill.id} role="button" focusable accessibilityLabel={t("settings.skills.selectLabel", { name: skill.name })} onPress={() => props.onView(skill)} class="flex-row items-center gap-4 rounded-xl bg-card px-4 py-4 hover:bg-hover focus-visible:ring-1 focus-visible:ring-ring/60">
        <View class="min-w-0 flex-1 gap-1"><Text class="text-sm font-medium">{skill.name}</Text><Text class="text-sm leading-5 text-muted-foreground line-clamp-2">{skill.description}</Text></View>
        <View onTouchStart={(event) => event.stopPropagation()}>
          <Switch testID={"skill-toggle-" + skill.id} accessibilityLabel={t(skill.enabled ? "settings.skills.disableLabel" : "settings.skills.enableLabel", { name: skill.name })} checked={skill.enabled} disabled={!!props.busy} class={TOGGLE} trackClass={TOGGLE_TRACK} thumbClass={TOGGLE_THUMB} onChange={() => props.onToggle(skill)} />
        </View>
      </View>) : <Text class="py-2 text-sm leading-6 text-muted-foreground">{props.emptyText}</Text>}
    </View>
  </View>;
}

interface SkillFileEntry { path: string; label: string; directory: boolean; depth: number; }

function fileEntries(files: string[]): SkillFileEntry[] {
  const entries = new Map<string, SkillFileEntry>();
  for (const file of ["SKILL.md", ...files]) {
    const parts = file.replace(/\\/g, "/").split("/").filter(Boolean);
    parts.forEach((label, index) => {
      const path = parts.slice(0, index + 1).join("/");
      if (!entries.has(path)) entries.set(path, { path, label, directory: index < parts.length - 1, depth: index });
    });
  }
  const children = (parent: string): SkillFileEntry[] => [...entries.values()]
    .filter((entry) => entry.path.split("/").slice(0, -1).join("/") === parent)
    .sort((a, b) => a.path === "SKILL.md" ? -1 : b.path === "SKILL.md" ? 1 : Number(b.directory) - Number(a.directory) || a.label.localeCompare(b.label));
  const flatten = (parent: string): SkillFileEntry[] => children(parent).flatMap((entry) => [entry, ...(entry.directory ? flatten(entry.path) : [])]);
  return flatten("");
}

export interface SkillDetailsPageProps {
  skillId: string;
  actions: SkillActions;
  onBack?: () => void;
  onClose?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onBusyChange?: (busy: boolean) => void;
}

export function SkillDetailsPage(props: SkillDetailsPageProps) {
  const filePath = linkedSignal(() => {
    props.skillId;
    return "SKILL.md";
  });
  const busy = signal(false);
  const actionError = linkedSignal(() => { props.skillId; return ""; });
  const status = linkedSignal(() => { props.skillId; return ""; });
  const editing = linkedSignal(() => { props.skillId; return false; });
  const name = signal("");
  const description = signal("");
  const draft = signal("");
  const deleteOpen = linkedSignal(() => { props.skillId; return false; });
  const collapsed = linkedSignal(() => { props.skillId; return [] as string[]; });
  let disposed = false;
  let pendingRefresh = false;

  const loaded = resource(() => [props.skillId, filePath()] as const, async ([id, nextPath]) => {
    const result = await props.actions.readSkill(id, nextPath);
    return { forId: id, skill: result.skill, content: result.content, path: result.path || "SKILL.md" };
  });
  const doc = () => {
    const value = loaded();
    return value && value.forId === props.skillId ? value : undefined;
  };
  const skill = () => doc()?.skill;
  const content = () => doc()?.content ?? "";
  const path = () => doc()?.path ?? "SKILL.md";
  const loading = () => loaded.loading() || (!doc() && loaded.error() === undefined);
  const error = () => actionError() || (loaded.loading() || loaded.error() === undefined ? "" : message(loaded.error()));
  const reloadCurrent = () => {
    actionError.set("");
    if (filePath() !== path()) filePath.set(path());
    else loaded.refetch();
  };

  effect(() => {
    const current = skill();
    const dirty = editing() && !!current && (name() !== current.name || description() !== current.description || draft() !== content());
    queueMicrotask(() => { if (!disposed) props.onDirtyChange?.(dirty); });
  });
  effect(() => {
    const value = busy();
    queueMicrotask(() => { if (!disposed) props.onBusyChange?.(value); });
  });
  const stop = watch(() => {
    if (editing() || busy()) { pendingRefresh = true; return; }
    reloadCurrent();
  }, "catalog", false);
  cleanup(() => { disposed = true; stop(); props.onDirtyChange?.(false); props.onBusyChange?.(false); });

  const cancelEdit = () => {
    editing.set(false);
    if (pendingRefresh) { pendingRefresh = false; reloadCurrent(); }
  };
  const beginEdit = () => {
    const current = skill();
    if (!current || current.builtin || path() !== "SKILL.md" || busy() || loading()) return;
    batch(() => { name.set(current.name); description.set(current.description); draft.set(content()); editing.set(true); status.set(""); });
  };
  const save = async () => {
    const current = skill();
    if (!current || !name().trim() || !description().trim() || !draft().trim() || busy()) return;
    busy.set(true);
    actionError.set("");
    status.set("");
    const savedDraft = draft();
    try {
      const updated = await props.actions.updateSkill(current.id, name().trim(), description().trim(), savedDraft);
      if (disposed) return;
      pendingRefresh = false;
      batch(() => {
        if (filePath() !== "SKILL.md") filePath.set("SKILL.md");
        loaded.mutate({ forId: updated.id, skill: updated, content: savedDraft, path: "SKILL.md" });
        editing.set(false);
        status.set(t("settings.skills.saved", { name: updated.name }));
      });
      loaded.refetch();
    } catch (reason) {
      if (!disposed) actionError.set(message(reason));
    } finally {
      if (!disposed) busy.set(false);
    }
  };
  const toggle = async () => {
    const current = skill();
    if (!current || busy()) return;
    busy.set(true);
    actionError.set("");
    try {
      const updated = await props.actions.setSkillEnabled(current.id, !current.enabled);
      if (!disposed) {
        const currentDoc = doc();
        if (currentDoc) loaded.mutate({ ...currentDoc, skill: updated });
      }
    } catch (reason) {
      if (!disposed) actionError.set(message(reason));
    } finally {
      if (!disposed) busy.set(false);
    }
  };
  const remove = async () => {
    const current = skill();
    if (!current || busy()) return;
    busy.set(true);
    actionError.set("");
    try {
      if (!await props.actions.deleteSkill(current.id)) throw new Error(t("settings.skills.deleteFailed"));
      if (disposed) return;
      deleteOpen.set(false);
      props.onClose?.();
    } catch (reason) {
      if (!disposed) actionError.set(message(reason));
    } finally {
      if (!disposed) busy.set(false);
    }
  };
  const selectFile = (nextPath: string) => {
    if (editing() || busy() || nextPath === path()) return;
    status.set("");
    actionError.set("");
    if (filePath() === nextPath) loaded.refetch();
    else filePath.set(nextPath);
  };
  const toggleDirectory = (directory: string) => collapsed.update((current) => current.includes(directory) ? current.filter((entry) => entry !== directory) : [...current, directory]);
  const visibleFiles = () => fileEntries(skill()?.files ?? []).filter((entry) => !collapsed().some((directory) => entry.path.startsWith(directory + "/")));
  const markdown = () => /\.(?:md|markdown|mdown)$/i.test(path());
  const followLink = (url: string) => {
    if (/^https?:\/\//i.test(url)) { void openUrl(url); return; }
    if (!url || url.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(url)) return;
    let link: string;
    try { link = decodeURIComponent(url.split(/[?#]/)[0]); } catch { return; }
    const parts = link.startsWith("/") ? [] : path().split("/").slice(0, -1);
    for (const part of link.replace(/\\/g, "/").split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") { if (!parts.length) return; parts.pop(); }
      else parts.push(part);
    }
    const target = parts.join("/");
    if ((skill()?.files ?? []).some((file) => file.replace(/\\/g, "/") === target)) selectFile(target);
  };

  return <WindowPage testID="skill-details-page" title={skill()?.name ?? t("settings.skills.details")} windowControls>
    {!!error() && <View class="shrink-0 flex-row items-center gap-3 border-b border-border bg-destructive/10 px-4 py-2"><Text testID="skill-details-error" role="alert" class="min-w-0 flex-1 text-sm leading-5 text-destructive">{error()}</Text><Button testID="skill-details-retry" class={QUIET_BUTTON + " text-sm"} disabled={busy()} onPress={reloadCurrent}>{t("settings.reload")}</Button></View>}
    {loading() && !skill() ? <Text testID="skill-details-loading" class="p-4 text-sm text-muted-foreground">{t("settings.skills.loading")}</Text> : skill() && <View testID="skill-workspace" class="min-h-0 min-w-0 flex-1 flex-row overflow-hidden">
      <Scroll testID="skill-file-list" class="min-h-0 w-[208px] shrink-0 border-r border-border bg-sidebar" contentClass="gap-0.5 p-2">
        {visibleFiles().map((entry) => <Button testID={(entry.directory ? "skill-directory-" : "skill-file-") + entry.path.replace(/[^a-zA-Z0-9_-]/g, "-")} selected={!entry.directory && path() === entry.path} expanded={entry.directory ? !collapsed().includes(entry.path) : undefined} disabled={!entry.directory && (editing() || busy())} accessibilityLabel={entry.path} class="min-h-8 flex-row items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] text-muted-foreground hover:bg-hover focus-visible:bg-hover selected:bg-accent selected:text-accent-foreground disabled:opacity-50" style={{ paddingLeft: 8 + entry.depth * 14 }} onPress={() => entry.directory ? toggleDirectory(entry.path) : selectFile(entry.path)}>
          {entry.directory ? <Icon name={collapsed().includes(entry.path) ? "chevronRight" : "chevronDown"} size={13} /> : <View class="w-[13px]" />}
          <Text class="min-w-0 flex-1 truncate">{entry.label}</Text>
        </Button>)}
      </Scroll>
      <View class="min-h-0 min-w-0 flex-1">
        <View testID="skill-document-toolbar" class="min-h-11 shrink-0 flex-row items-center gap-2 border-b border-border px-4 py-1.5">
          <Text testID="skill-current-file" class="min-w-0 flex-1 truncate text-sm font-medium">{path()}</Text>
          {!!status() && <Text testID="skill-details-status" accessibilityLiveRegion="polite" class="text-sm text-muted-foreground">{status()}</Text>}
          {editing() ? <><Button testID="skill-cancel-edit" class={QUIET_BUTTON + " text-sm"} disabled={busy()} onPress={cancelEdit}>{t("settings.skills.cancel")}</Button><Button testID="skill-save" class={PRIMARY_BUTTON + " text-sm"} disabled={!name().trim() || !description().trim() || !draft().trim() || busy()} busy={busy()} onPress={() => { void save(); }}>{t("settings.skills.save")}</Button></> : <>
            {path() === "SKILL.md" && !skill()!.builtin && <Button testID="skill-edit" class={OUTLINE_BUTTON + " text-sm"} disabled={busy() || loading()} onPress={beginEdit}>{t("settings.skills.edit")}</Button>}
            {!skill()!.builtin && <Button testID="skill-delete" class={QUIET_BUTTON + " text-sm text-destructive"} disabled={busy()} onPress={() => deleteOpen.set(true)}>{t("settings.skills.delete")}</Button>}
            <Switch testID="skill-details-toggle" accessibilityLabel={t(skill()!.enabled ? "settings.skills.disableLabel" : "settings.skills.enableLabel", { name: skill()!.name })} checked={skill()!.enabled} disabled={busy()} class={TOGGLE} trackClass={TOGGLE_TRACK} thumbClass={TOGGLE_THUMB} onChange={() => { void toggle(); }} />
          </>}
        </View>
        {editing() ? <Scroll testID="skill-editor" class="min-h-0 flex-1" contentClass="gap-4 p-4">
          <View class="flex-row flex-wrap gap-3"><View class="min-w-40 flex-1 gap-1.5"><Text class="text-sm font-medium">{t("settings.skills.name")}</Text><Input testID="skill-name" class={FIELD} readonly={busy()} autoCorrect={false} value={name()} onChange={({ value }) => name.set(value)} /></View><View class="min-w-52 flex-[2] gap-1.5"><Text class="text-sm font-medium">{t("settings.skills.summary")}</Text><Input testID="skill-description" class={FIELD} readonly={busy()} value={description()} onChange={({ value }) => description.set(value)} /></View></View>
          <Input testID="skill-content" class="min-h-80 rounded-md border border-input bg-background px-3 py-2 font-mono text-sm leading-6 focus-visible:ring-1 focus-visible:ring-ring/60" multiline readonly={busy()} autoCorrect={false} autoCapitalize="none" value={draft()} onChange={({ value }) => draft.set(value)} />
        </Scroll> : <Scroll testID="skill-document" class="min-h-0 min-w-0 flex-1" contentClass="px-5 py-4">
          {loading() ? <Text class="text-sm text-muted-foreground">{t("settings.skills.loading")}</Text> : markdown() ? <TextView testID="skill-document-markdown" markdown={content()} selectable onLinkPress={({ url }) => followLink(url)} class="text-sm leading-7" classes={{ root: "gap-3", heading1: "text-2xl font-semibold", heading2: "text-xl font-semibold", heading3: "text-base font-semibold", code: "rounded bg-muted px-1 font-mono", codeBlock: "rounded-md bg-muted p-3 font-mono text-sm", list: "gap-1.5 pl-5", link: "text-link underline" }} /> : <View selectable><Text testID="skill-document-text" class="font-mono text-sm leading-6">{content()}</Text></View>}
        </Scroll>}
      </View>
    </View>}
    <Dialog testID="skill-delete-dialog" open={deleteOpen()} accessibilityLabel={t("settings.skills.deleteTitle")} onOpenChange={({ open }) => { if (!open && !busy()) deleteOpen.set(false); }} class="m-auto w-[92%] max-w-[420px] gap-4 rounded-xl border border-border bg-popover p-5 text-popover-foreground shadow-xl" backdropClass="bg-black/30">
      <View class="gap-2"><Text role="header" class="text-base font-semibold">{t("settings.skills.deleteTitle")}</Text><Text class="text-sm leading-6 text-muted-foreground">{t("settings.skills.deleteHint", { name: skill()?.name ?? "" })}</Text></View>
      {!!error() && <Text role="alert" class="text-sm text-destructive">{error()}</Text>}
      <View class="flex-row justify-end gap-2"><Button class={QUIET_BUTTON + " text-sm"} disabled={busy()} onPress={() => deleteOpen.set(false)}>{t("settings.skills.cancel")}</Button><Button testID="skill-delete-confirm" class={DANGER_BUTTON + " text-sm"} disabled={busy()} onPress={() => { void remove(); }}>{t("settings.skills.delete")}</Button></View>
    </Dialog>
  </WindowPage>;
}
