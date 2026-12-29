import { batch, effect, signal, Text, View } from "nsh";
import { Input, Select, Switch } from "nsh/base";
import { FIELD, MENU, MENU_ITEM } from "../design/controls";
import { Icon } from "../design/icons";
import { ModalDialog } from "../design/modal-dialog";
import { t } from "../i18n";
import {
  addKanbanModule,
  addKanbanStage,
  createKanbanBoard,
  gitInitRepository,
  gitProbe,
  updateKanbanModule,
  type AgentCatalog,
  type KanbanBoard,
  type KanbanModule,
  type Project,
  type Session,
} from "../workbench";

const SWITCH_CLASS = "h-5 w-9 shrink-0 rounded-full p-0.5";
const SWITCH_TRACK = "h-5 w-9 rounded-full bg-muted checked:bg-primary-fill";
const SWITCH_THUMB = "h-4 w-4 rounded-full bg-background checked:bg-primary-foreground shadow-sm";

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

export function CreateSessionKanbanDialog(props: {
  open: () => boolean;
  session: () => Session | null | undefined;
  project: () => Project | null | undefined;
  onClose(): void;
  onCreated(board: KanbanBoard): void;
}) {
  const title = signal("");
  const description = signal("");
  const autoFlow = signal(true);
  const saving = signal(false);
  const error = signal("");
  const gitInitOpen = signal(false);
  const gitInitSaving = signal(false);
  const gitInitError = signal("");

  effect(() => {
    if (!props.open()) return;
    const s = props.session();
    queueMicrotask(() => {
      if (!props.open()) return;
      batch(() => {
        title.set(s?.title && s.title !== t("workspace.newSession") ? s.title : "");
        description.set("");
        autoFlow.set(true);
        error.set("");
        gitInitOpen.set(false);
        gitInitError.set("");
      });
    });
  });

  const finalizeCreate = async () => {
    const s = props.session();
    if (!s?.id || !s.projectId) return;
    saving.set(true);
    error.set("");
    try {
      const board = await createKanbanBoard(s.id, title().trim(), description().trim(), autoFlow());
      gitInitOpen.set(false);
      props.onClose();
      props.onCreated(board);
    } catch (reason) {
      error.set(errorMessage(reason));
    } finally {
      saving.set(false);
    }
  };

  const handleConfirm = async () => {
    const s = props.session();
    if (!s?.id || !s.projectId || saving()) return;
    saving.set(true);
    error.set("");
    try {
      const probe = await gitProbe(s.projectId);
      if (!probe.isGitRepo || probe.unborn) {
        saving.set(false);
        gitInitError.set("");
        gitInitOpen.set(true);
        return;
      }
      const board = await createKanbanBoard(s.id, title().trim(), description().trim(), autoFlow());
      props.onClose();
      props.onCreated(board);
    } catch (reason) {
      error.set(errorMessage(reason));
    } finally {
      saving.set(false);
    }
  };

  const handleGitInitConfirm = async () => {
    const pid = props.session()?.projectId;
    if (!pid || gitInitSaving()) return;
    gitInitSaving.set(true);
    gitInitError.set("");
    try {
      await gitInitRepository(pid, true);
      gitInitOpen.set(false);
      await finalizeCreate();
    } catch (reason) {
      gitInitError.set(errorMessage(reason));
    } finally {
      gitInitSaving.set(false);
    }
  };

  const handleGitInitSkip = async () => {
    if (gitInitSaving()) return;
    gitInitOpen.set(false);
    await finalizeCreate();
  };

  return (
    <>
      <ModalDialog
        open={() => props.open() && !gitInitOpen()}
        testID="kanban-create-dialog"
        title={() => t("kanban.dialog.createTitle")}
        description={() => t("kanban.dialog.createDescription")}
        state={{ saving, error }}
        onClose={props.onClose}
        confirmLabel={() => t("kanban.dialog.createConfirm")}
        confirmDisabled={() => !props.session()?.projectId}
        onConfirm={() => { void handleConfirm(); }}
      >
        <View class="gap-1.5">
          <Text class="text-xs font-medium">{t("kanban.dialog.title")}</Text>
          <Input
            testID="kanban-create-title"
            class={FIELD}
            placeholder={t("kanban.dialog.titlePlaceholder")}
            value={title()}
            onChange={({ value }) => title.set(value)}
            onSubmit={() => { void handleConfirm(); }}
          />
        </View>
        <View class="gap-1.5">
          <Text class="text-xs font-medium">{t("kanban.dialog.description")}</Text>
          <Input
            testID="kanban-create-description"
            class={`${FIELD} h-20 py-2`}
            multiline
            placeholder={t("kanban.dialog.descriptionPlaceholder")}
            value={description()}
            onChange={({ value }) => description.set(value)}
          />
        </View>
        <View class="flex-row items-center gap-3 rounded-lg border border-border bg-muted/20 p-3">
          <View class="min-w-0 flex-1 gap-0.5">
            <Text class="text-xs font-medium">{t("kanban.dialog.autoFlow")}</Text>
            <Text class="text-[11px] leading-4 text-muted-foreground">{t("kanban.dialog.autoFlowHint")}</Text>
          </View>
          <Switch
            testID="kanban-create-autoflow"
            checked={autoFlow()}
            class={SWITCH_CLASS}
            trackClass={SWITCH_TRACK}
            thumbClass={SWITCH_THUMB}
            onChange={({ checked }) => autoFlow.set(checked)}
          />
        </View>
      </ModalDialog>

      <ModalDialog
        open={gitInitOpen}
        testID="kanban-git-init-dialog"
        title={() => t("kanban.dialog.gitInitTitle")}
        description={() => t("kanban.dialog.gitInitDescription")}
        state={{ saving: gitInitSaving, error: gitInitError }}
        onClose={() => { void handleGitInitSkip(); }}
        cancelLabel={t("kanban.dialog.gitInitSkip")}
        confirmLabel={() => t("kanban.dialog.gitInitConfirm")}
        onConfirm={() => { void handleGitInitConfirm(); }}
      >
        <View class="gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3">
          <View class="flex-row items-center gap-2">
            <Icon name="git" size={16} class="text-amber-600 dark:text-amber-400" />
            <Text class="text-xs font-medium text-foreground">{props.project()?.name ?? ""}</Text>
          </View>
          <Text class="text-xs leading-5 text-muted-foreground">{t("kanban.dialog.gitInitDescription")}</Text>
        </View>
      </ModalDialog>
    </>
  );
}

export function AddStageDialog(props: {
  open: () => boolean;
  boardId: string;
  onClose(): void;
  onUpdated(board: KanbanBoard): void;
}) {
  const title = signal("");
  const summary = signal("");
  const checkCommand = signal("");
  const pauseGate = signal(false);
  const saving = signal(false);
  const error = signal("");

  effect(() => {
    if (!props.open()) return;
    queueMicrotask(() => {
      if (!props.open()) return;
      batch(() => {
        title.set("");
        summary.set("");
        checkCommand.set("");
        pauseGate.set(false);
        error.set("");
      });
    });
  });

  const handleConfirm = async () => {
    if (!title().trim() || saving()) return;
    saving.set(true);
    error.set("");
    try {
      const board = await addKanbanStage(props.boardId, title().trim(), summary().trim(), checkCommand().trim(), pauseGate());
      props.onUpdated(board);
      props.onClose();
    } catch (reason) {
      error.set(errorMessage(reason));
    } finally {
      saving.set(false);
    }
  };

  return (
    <ModalDialog
      open={props.open}
      testID="kanban-add-stage-dialog"
      title={() => t("kanban.dialog.addStageTitle")}
      state={{ saving, error }}
      onClose={props.onClose}
      confirmLabel={() => t("kanban.dialog.save")}
      confirmDisabled={() => !title().trim()}
      onConfirm={() => { void handleConfirm(); }}
    >
      <View class="gap-1.5">
        <Text class="text-xs font-medium">{t("kanban.dialog.stageTitle")}</Text>
        <Input testID="kanban-stage-title" class={FIELD} placeholder={t("kanban.dialog.stageTitlePlaceholder")} value={title()} onChange={({ value }) => title.set(value)} />
      </View>
      <View class="gap-1.5">
        <Text class="text-xs font-medium">{t("kanban.dialog.stageSummary")}</Text>
        <Input testID="kanban-stage-summary" class={FIELD} placeholder={t("kanban.dialog.stageSummaryPlaceholder")} value={summary()} onChange={({ value }) => summary.set(value)} />
      </View>
      <View class="gap-1.5">
        <Text class="text-xs font-medium">{t("kanban.dialog.stageCheckCommand")}</Text>
        <Input testID="kanban-stage-check" autoCorrect={false} class={`${FIELD} font-mono text-xs`} placeholder={t("kanban.dialog.stageCheckPlaceholder")} value={checkCommand()} onChange={({ value }) => checkCommand.set(value)} />
      </View>
      <View class="flex-row items-center gap-3 rounded-lg border border-border bg-muted/20 p-3">
        <Text class="min-w-0 flex-1 text-xs">{t("kanban.dialog.stagePauseGate")}</Text>
        <Switch testID="kanban-stage-pause-gate" checked={pauseGate()} class={SWITCH_CLASS} trackClass={SWITCH_TRACK} thumbClass={SWITCH_THUMB} onChange={({ checked }) => pauseGate.set(checked)} />
      </View>
    </ModalDialog>
  );
}

export function ModuleEditorDialog(props: {
  open: () => boolean;
  boardId: string;
  stageId: () => string;
  editing: () => KanbanModule | null;
  catalog: AgentCatalog;
  onClose(): void;
  onUpdated(board: KanbanBoard): void;
}) {
  const title = signal("");
  const prompt = signal("");
  const cli = signal("");
  const workspace = signal("worktree");
  const saving = signal(false);
  const error = signal("");

  const availableBackends = () => {
    const enabled = props.catalog.backends.filter((b) => b.enabled);
    return enabled.length > 0 ? enabled : props.catalog.backends;
  };

  effect(() => {
    if (!props.open()) return;
    const mod = props.editing();
    queueMicrotask(() => {
      if (!props.open()) return;
      batch(() => {
        title.set(mod?.title ?? "");
        prompt.set(mod?.prompt ?? "");
        cli.set(mod?.cli || props.catalog.defaultBackend || availableBackends()[0]?.id || "claude");
        workspace.set(mod ? (mod.readonly ? "readonly" : mod.workspace || "worktree") : "worktree");
        error.set("");
      });
    });
  });

  const handleConfirm = async () => {
    if (!title().trim() || saving()) return;
    saving.set(true);
    error.set("");
    const ws = workspace();
    const readonly = ws === "readonly";
    const workspaceMode = readonly ? "shared" : ws;
    try {
      const mod = props.editing();
      const board = mod
        ? await updateKanbanModule(props.boardId, mod.id, title().trim(), prompt().trim(), cli(), null, workspaceMode, readonly)
        : await addKanbanModule(props.boardId, props.stageId(), title().trim(), prompt().trim(), cli(), null, workspaceMode, readonly, []);
      props.onUpdated(board);
      props.onClose();
    } catch (reason) {
      error.set(errorMessage(reason));
    } finally {
      saving.set(false);
    }
  };

  const cliLabel = () => availableBackends().find((b) => b.id === cli())?.label ?? cli();
  const workspaceLabel = () => workspace() === "worktree"
    ? t("kanban.dialog.workspaceWorktree")
    : workspace() === "readonly"
      ? t("kanban.dialog.workspaceReadonly")
      : t("kanban.dialog.workspaceShared");

  return (
    <ModalDialog
      open={props.open}
      testID="kanban-module-dialog"
      title={() => props.editing() ? t("kanban.dialog.editModuleTitle") : t("kanban.dialog.addModuleTitle")}
      state={{ saving, error }}
      onClose={props.onClose}
      confirmLabel={() => t("kanban.dialog.save")}
      confirmDisabled={() => !title().trim()}
      onConfirm={() => { void handleConfirm(); }}
    >
      <View class="gap-1.5">
        <Text class="text-xs font-medium">{t("kanban.dialog.moduleTitle")}</Text>
        <Input testID="kanban-module-title" class={FIELD} placeholder={t("kanban.dialog.moduleTitlePlaceholder")} value={title()} onChange={({ value }) => title.set(value)} />
      </View>
      <View class="gap-1.5">
        <Text class="text-xs font-medium">{t("kanban.dialog.modulePrompt")}</Text>
        <Input testID="kanban-module-prompt" class={`${FIELD} h-24 py-2`} multiline placeholder={t("kanban.dialog.modulePromptPlaceholder")} value={prompt()} onChange={({ value }) => prompt.set(value)} />
      </View>
      <View class="flex-row gap-3">
        <View class="min-w-0 flex-1 gap-1.5">
          <Text class="text-xs font-medium">{t("kanban.dialog.moduleCli")}</Text>
          <Select
            testID="kanban-module-cli"
            accessibilityLabel={t("kanban.dialog.moduleCli")}
            value={cli()}
            items={availableBackends().map((b) => ({ value: b.id, title: b.label }))}
            onChange={({ value }) => { if (value) cli.set(value); }}
            trigger={
              <View class={`${FIELD} flex-row items-center gap-2`}>
                <Text class="min-w-0 flex-1 truncate text-[13px]">{cliLabel()}</Text>
                <Icon name="chevronDown" size={14} class="text-muted-foreground" />
              </View>
            }
            popupClass={MENU}
            itemClass={MENU_ITEM}
          />
        </View>
        <View class="min-w-0 flex-1 gap-1.5">
          <Text class="text-xs font-medium">{t("kanban.dialog.moduleWorkspace")}</Text>
          <Select
            testID="kanban-module-workspace"
            accessibilityLabel={t("kanban.dialog.moduleWorkspace")}
            value={workspace()}
            items={[
              { value: "worktree", title: t("kanban.dialog.workspaceWorktree") },
              { value: "shared", title: t("kanban.dialog.workspaceShared") },
              { value: "readonly", title: t("kanban.dialog.workspaceReadonly") },
            ]}
            onChange={({ value }) => { if (value) workspace.set(value); }}
            trigger={
              <View class={`${FIELD} flex-row items-center gap-2`}>
                <Text class="min-w-0 flex-1 truncate text-[13px]">{workspaceLabel()}</Text>
                <Icon name="chevronDown" size={14} class="text-muted-foreground" />
              </View>
            }
            popupClass={MENU}
            itemClass={MENU_ITEM}
          />
        </View>
      </View>
    </ModalDialog>
  );
}
