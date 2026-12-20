import { Button, Input, Menu, MenuItem } from "nsh/base";
import { cleanup, effect, Picker, Scroll, signal, Text, View, type InputRef, type ViewRef } from "nsh";
import { MENU } from "../design/controls";
import { Icon, ProjectIcon, PROJECT_ICON_CATEGORIES, PROJECT_ICONS, type ProjectIconCategory } from "../design/icons";
import { ModalDialog as EditDialogFrame } from "../design/modal-dialog";
import { renameSession, updateProject, type Project, type Session } from "../workbench";
import { Hint } from "../design/hint";

/**
 * Controlled selection: return null to close. Drafts are captured on opening or
 * changing the entity ID, not on background refreshes of the same entity.
 * onClose must clear that selection. It runs on cancellation and after a
 * successful save, before onSaved; neither callback runs for a failed write.
 * User dismissal is blocked while saving. Externally closing/replacing a dialog
 * cannot cancel an in-flight write, but its stale result will not close a newer
 * dialog or invoke its callbacks. Mount inside the existing Window.
 */
export interface ProjectEditDialogProps {
  project: () => Project | null;
  onClose: () => void;
  onSaved?: (project: Project) => void;
  /** Optional persistence seam; defaults to the existing workbench function. */
  updateProject?: typeof updateProject;
}

/** Same controlled-selection/callback lifecycle as ProjectEditDialogProps. */
export interface SessionRenameDialogProps {
  session: () => Session | null;
  onClose: () => void;
  onSaved?: (session: Session) => void;
  /** Optional persistence seam; defaults to the existing workbench function. */
  renameSession?: typeof renameSession;
}

export type ConfirmationTarget =
  | { kind: "delete"; session: Session }
  | { kind: "remove-project"; project: Project };

export interface ConfirmationDialogProps {
  confirmation: () => ConfirmationTarget | null;
  onConfirm: (target: ConfirmationTarget) => Promise<void>;
  onClose: () => void;
  onConfirmed?: (target: ConfirmationTarget) => void;
}

const COPY = {
  editProject: "编辑项目",
  projectName: "显示名称",
  projectNamePlaceholder: "为项目起个名字",
  projectAvatar: "项目头像",
  chooseProjectIcon: "选择项目头像",
  changeProjectIcon: "更换项目头像",
  externalProjectIcon: "选择外部图片",
  resetProjectIcon: "恢复文字头像",
  rename: "重命名会话",
  sessionTitle: "会话名称",
  delete: "删除会话",
  removeProject: "移除项目",
  deleteDescription: "永久删除此会话和消息记录。项目文件和原生 CLI 历史会保留。",
  removeProjectDescription: "永久删除 Oint 中此项目的所有会话，包括已归档的会话。项目文件和原生 CLI 历史会保留。重新添加项目无法恢复这些记录。",
  confirmDelete: "确认删除",
  confirmRemove: "确认移除",
  cancel: "取消",
  close: "关闭",
  save: "保存",
  saving: "正在保存…",
} as const;

const INPUT = "h-[35px] min-w-0 rounded-md border border-input bg-background px-2.5 text-xs text-foreground focus:border-ring/60 disabled:opacity-50";
const EMOJI_TAB = "min-h-8 flex-row items-center justify-center gap-1 rounded-md bg-muted-surface px-2 text-[11px] text-muted-foreground hover:bg-accent dark:hover:bg-muted/50 selected:bg-accent dark:selected:bg-muted/60 selected:text-foreground focus-visible:ring-1 focus-visible:ring-ring/60";
function confirmationKey(target: ConfirmationTarget): string {
  return target.kind === "delete" ? `delete:${target.session.id}` : `remove-project:${target.project.id}`;
}

/** A per-opening write lock and generation guard, shared by all three dialogs. */
function dialogState<T>(read: () => T | null, key: (target: T) => string, resetDraft?: (target: T) => void) {
  const target = signal<T | null>(null);
  const saving = signal(false);
  const error = signal("");
  let activeKey: string | null = null;
  let generation = 0;
  let disposed = false;

  effect(() => {
    const next = read();
    const nextKey = next ? key(next) : null;
    if (nextKey === activeKey) return;
    activeKey = nextKey;
    generation += 1;
    saving.set(false);
    error.set("");
    target.set(next);
    if (next) resetDraft?.(next);
  });
  cleanup(() => {
    disposed = true;
    generation += 1;
  });

  async function submit<R>(write: (selected: T) => Promise<R>, onSaved: (saved: R) => void) {
    const selected = target();
    const current = read();
    if (disposed || saving() || !selected || !current || key(current) !== key(selected)) return;
    const request = generation;
    const selectedKey = key(selected);
    const isCurrent = () => {
      const next = read();
      return !disposed && generation === request && next != null && key(next) === selectedKey;
    };
    saving.set(true);
    error.set("");
    try {
      const saved = await write(selected);
      if (isCurrent()) onSaved(saved);
    } catch (reason) {
      if (isCurrent()) error.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (isCurrent()) saving.set(false);
    }
  }

  return { target, saving, error, submit };
}

/** Edits display name/icon only; the fixed directory is never sent as a write. */
export function ProjectEditDialog(props: ProjectEditDialogProps) {
  const name = signal("");
  const icon = signal("folder");
  const iconMenuOpen = signal(false);
  const picking = signal(false);
  const iconCategory = signal<ProjectIconCategory>("常用");
  let imagePickVersion = 0;
  let nameInput: InputRef | undefined;
  let composing = false;
  const state = dialogState(props.project, (project) => project.id, (project) => {
    imagePickVersion += 1;
    picking.set(false);
    name.set(project.name);
    icon.set(project.icon);
    iconMenuOpen.set(false);
    composing = false;
    nameInput?.focus();
    nameInput?.setSelection(0, project.name.length);
  });
  cleanup(() => { imagePickVersion += 1; });
  const locked = () => state.saving() || picking();
  const dirty = () => name().trim() !== state.target()?.name || icon() !== state.target()?.icon;
  const canSave = () => !!name().trim() && dirty() && !picking();
  const pickImage = async () => {
    const target = state.target();
    if (!target || locked()) return;
    const request = ++imagePickVersion;
    const current = () => imagePickVersion === request && state.target()?.id === target.id;
    picking.set(true);
    state.error.set("");
    try {
      const [image] = await Picker.pickImages({ multiple: false, maxDimension: 1024, quality: 0.9, format: "compatible" });
      if (!current() || !image) return;
      if (!image.file.size || image.file.size > 10 * 1024 * 1024) throw new Error("请选择 10 MiB 以内的项目图片");
      if (!["image/png", "image/jpeg", "image/gif", "image/webp"].includes(image.file.type)) throw new Error("请选择 PNG、JPEG、GIF 或 WebP 图片");
      const encoded = Buffer.from(await image.file.arrayBuffer()).toString("base64");
      if (current()) icon.set(`data:${image.file.type};base64,${encoded}`);
    } catch (error) {
      if (current()) state.error.set(error instanceof Error ? error.message : String(error));
    } finally {
      if (current()) picking.set(false);
    }
  };
  const save = () => {
    if (!canSave() || composing) return;
    const nextName = name().trim();
    const nextIcon = icon();
    void state.submit((project) => (props.updateProject ?? updateProject)(project.id, nextName, nextIcon), (saved) => {
      props.onClose();
      props.onSaved?.(saved);
    });
  };

  return (
    <EditDialogFrame
      testID="project-edit-dialog"
      open={() => state.target() != null}
      title={() => COPY.editProject}
      state={{ saving: locked, error: state.error }}
      onClose={props.onClose}
      onOpen={() => { nameInput?.focus(); nameInput?.setSelection(0, name().length); }}
      confirmLabel={() => COPY.save}
      confirmDisabled={() => !canSave()}
      onConfirm={save}
    >
      <View class="self-center items-center gap-2 pb-1">
        <Text class="text-xs font-medium">{COPY.projectAvatar}</Text>
          <Menu
            open={iconMenuOpen() && !locked() && state.target() != null}
            presentation="popover"
            popupClass={`${MENU} w-[304px] gap-1 p-2`}
            onOpenChange={({ open }) => iconMenuOpen.set(open && !locked())}
            trigger={<Button
              testID="project-edit-icon"
              class="relative h-16 w-16 shrink-0 items-center justify-center rounded-[14px] focus-visible:ring-1 focus-visible:ring-ring/60 disabled:opacity-50"
              accessibilityLabel={icon() === "folder" ? COPY.chooseProjectIcon : COPY.changeProjectIcon}
              tooltip={<Hint text={icon() === "folder" ? COPY.chooseProjectIcon : COPY.changeProjectIcon} />}
              disabled={locked()}
            >
              <ProjectIcon icon={icon()} name={name()} projectId={state.target()?.id} size={64} />
              <View accessibilityElementsHidden class="absolute -bottom-1 -right-1 h-5 w-5 items-center justify-center rounded-md border border-border bg-sidebar"><Icon name="pencil" size={11} /></View>
            </Button>}
          >
            <View testID="project-edit-emoji-categories" class="flex-row flex-wrap gap-1 pb-1">
              {PROJECT_ICON_CATEGORIES.map((category) => <Button testID={`project-edit-emoji-category-${category}`} accessibilityLabel={category} selected={iconCategory() === category}
                class={EMOJI_TAB} onPress={() => iconCategory.set(category)}><Text class="text-base">{PROJECT_ICONS.find((item) => item.category === category)?.emoji}</Text><Text>{category}</Text></Button>)}
            </View>
            <Scroll class="max-h-[276px]" contentClass="flex-row flex-wrap gap-1.5 p-1">
              {PROJECT_ICONS.filter((item) => item.category === iconCategory()).map((item) => <MenuItem
                testID={`project-edit-icon-${item.id}`} role="menuitemradio" checked={icon() === item.id}
                class={`h-[60px] w-[60px] items-center justify-center rounded-lg focus:bg-accent hover:bg-accent ${icon() === item.id ? "bg-accent" : ""}`}
                accessibilityLabel={item.label} tooltip={<Hint text={item.label} />} disabled={locked()}
                onSelect={() => { if (!locked()) { icon.set(item.id); state.error.set(""); iconMenuOpen.set(false); } }}
              ><ProjectIcon icon={item.id} name={name()} projectId={state.target()?.id} size={52} /></MenuItem>)}
            </Scroll>
            <View class="mt-1 flex-row gap-2">
            <Button testID="project-edit-external-icon" class="min-h-10 min-w-0 flex-1 flex-row items-center justify-center gap-2 rounded-lg bg-muted/40 px-2 text-xs hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring/60 disabled:opacity-40"
              disabled={locked()} onPress={() => { iconMenuOpen.set(false); void pickImage(); }}><Icon name="image" size={16} /><Text>{COPY.externalProjectIcon}</Text></Button>
            {icon() !== "folder" && <Button testID="project-edit-reset-icon"
              class="min-h-10 min-w-0 flex-1 flex-row items-center justify-center gap-2 rounded-lg bg-muted/40 px-2 text-xs text-muted-foreground hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring/60 disabled:opacity-40"
              disabled={locked()} onPress={() => { icon.set("folder"); state.error.set(""); iconMenuOpen.set(false); }}><Icon name="rotateCcw" size={16} /><Text>{COPY.resetProjectIcon}</Text></Button>}
            </View>
          </Menu>
      </View>
      <View class="min-w-0 gap-2">
        <Text class="text-xs font-medium">{COPY.projectName}</Text>
        <Input
          ref={(value) => { nameInput = value; }}
          testID="project-edit-name"
          class={INPUT}
          accessibilityLabel={COPY.projectName}
          autoFocus
          selectTextOnFocus
          autoComplete="off"
          autoCorrect={false}
          maxLength={160}
          submitBehavior="submit"
          placeholder={COPY.projectNamePlaceholder}
          value={name()}
          disabled={locked()}
          onChange={({ value }) => { name.set(value); state.error.set(""); }}
          onCompositionChange={({ composing: value }) => { composing = value; }}
          onSubmit={save}
        />
      </View>
    </EditDialogFrame>
  );
}

export function SessionRenameDialog(props: SessionRenameDialogProps) {
  const title = signal("");
  let titleInput: InputRef | undefined;
  let composing = false;
  const state = dialogState(props.session, (session) => session.id, (session) => {
    title.set(session.title);
    composing = false;
    titleInput?.focus();
    titleInput?.setSelection(0, session.title.length);
  });
  const canSave = () => !!title().trim() && title().trim() !== state.target()?.title;
  const save = () => {
    if (!canSave() || composing) return;
    const nextTitle = title().trim();
    void state.submit((session) => (props.renameSession ?? renameSession)(session.id, nextTitle), (saved) => {
      props.onClose();
      props.onSaved?.(saved);
    });
  };
  return (
    <EditDialogFrame
      testID="session-rename-dialog"
      open={() => state.target() != null}
      title={() => COPY.rename}
      state={state}
      onClose={props.onClose}
      onOpen={() => { titleInput?.focus(); titleInput?.setSelection(0, title().length); }}
      confirmLabel={() => COPY.save}
      confirmDisabled={() => !canSave()}
      onConfirm={save}
    >
      <View class="gap-2">
        <Text class="text-xs font-medium">{COPY.sessionTitle}</Text>
        <Input
          ref={(value) => { titleInput = value; }}
          testID="session-rename-title"
          class={INPUT}
          accessibilityLabel={COPY.sessionTitle}
          autoFocus
          selectTextOnFocus
          autoComplete="off"
          autoCorrect={false}
          maxLength={200}
          submitBehavior="submit"
          value={title()}
          disabled={state.saving()}
          onChange={({ value }) => { title.set(value); state.error.set(""); }}
          onCompositionChange={({ composing: value }) => { composing = value; }}
          onSubmit={save}
        />
      </View>
    </EditDialogFrame>
  );
}

/** Callback-only shell: this does not add a delete or remove backend endpoint. */
export function ConfirmationDialog(props: ConfirmationDialogProps) {
  let cancelButton: ViewRef | undefined;
  const state = dialogState(props.confirmation, confirmationKey, () => cancelButton?.focus());
  const isDelete = () => state.target()?.kind === "delete";
  const description = () => isDelete() ? COPY.deleteDescription : COPY.removeProjectDescription;
  const targetName = () => {
    const target = state.target();
    return target?.kind === "delete" ? target.session.title : target?.project.name ?? "";
  };
  const confirm = () => {
    void state.submit(async (target) => {
      await props.onConfirm(target);
      return target;
    }, (target) => {
      props.onClose();
      props.onConfirmed?.(target);
    });
  };
  return (
    <EditDialogFrame
      testID="confirmation-dialog"
      open={() => state.target() != null}
      title={() => isDelete() ? COPY.delete : COPY.removeProject}
      description={() => `${description()}\n${targetName()}`}
      state={state}
      destructive
      onClose={props.onClose}
      onOpen={() => cancelButton?.focus()}
      cancelRef={(value) => { cancelButton = value; }}
      confirmLabel={() => isDelete() ? COPY.confirmDelete : COPY.confirmRemove}
      onConfirm={confirm}
    >
      <Text class="text-xs leading-relaxed">{description()}</Text>
      <Text testID="confirmation-target-name" class="text-sm font-semibold">{targetName()}</Text>
    </EditDialogFrame>
  );
}
