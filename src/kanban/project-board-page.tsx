import { batch, cleanup, computed, effect, List, resource, Scroll, signal, Text, untracked, View, type KeyEvent } from "nsh";
import { Button, Menu, Select, TitleBar } from "nsh/base";
import { SideConversation } from "../conversation/side-conversation";
import { ConversationFiles } from "../conversation/timeline/markdown-view";
import { ActionMenuItem } from "../design/action-menu";
import { FOCUS, IconButton, MENU, MENU_ITEM, OUTLINE_BUTTON, ROW } from "../design/controls";
import { Hint } from "../design/hint";
import { Icon, ProjectIcon } from "../design/icons";
import { ModalDialog } from "../design/modal-dialog";
import { StatusDot } from "../design/status-dot";
import { t } from "../i18n";
import { reuseRows, sameItems, sameRecord } from "../records";
import { createInspector } from "../inspector/controller";
import { InspectorEmptyState } from "../inspector/empty-state";
import { FilesSurface } from "../inspector/files-surface";
import { GitSurface } from "../inspector/git/git-surface";
import { sessionNoticeLabel, type SessionNotice } from "../navigation/notices";
import {
  gitInitRepository, openBoardConversation, openProjectFolder, projectBoard, projectBoardAction,
  type AgentCatalog, type BoardAction, type Project, type ProjectBoard, type Session,
} from "../workbench";
import { activeRun, completionLabel, ProjectBoardDetail, ProjectTaskDialog } from "./project-board-detail";
import { ProjectBoardView } from "./project-board-view";

const PANEL_CHOICES = ["chat", "task", "git", "files"] as const;
const PANEL_ICONS = { menu: "squareMenu", chat: "messageSquare", task: "listChecks", git: "git", files: "inspectorFiles" } as const;
type PanelSurface = typeof PANEL_CHOICES[number];
type ChatTarget = { projectId: string; taskId?: string; sessionId?: string | null; create: boolean };
type Confirmation = { title: string; description: string; destructive?: boolean; confirm(): Promise<void>; finish?(): void };

interface BoardOptions {
  active(): boolean;
  projects(): readonly Project[];
  sessions(): readonly Session[];
  catalog(): AgentCatalog;
  projectId(): string;
  selectProject(id: string): void;
  watchProjectBoard(projectId: () => string | undefined, listener: (stamp: import("../workbench").ChangeStamp) => void): () => void;
  onWillTogglePanel?(open: boolean): void;
  onAddProject?(): void;
}

function message(reason: unknown) {
  return reason instanceof Error ? reason.message : String(reason);
}

export function createProjectBoardPage(options: BoardOptions) {
  const project = computed(() => options.projects().find((item) => item.id === options.projectId()));
  const projectId = computed(() => project()?.id);
  const loaded = signal<ProjectBoard>();
  const board = computed(() => loaded()?.projectId === projectId() ? loaded() : undefined);
  const loadError = signal("");
  const panelOpen = signal(false);
  const panelView = signal<PanelSurface | "menu">("menu");
  const taskId = signal("");
  const task = computed(() => board()?.tasks.find((item) => item.id === taskId()));
  // Keep the original edit baseline outside the live card and inspector. A
  // refresh can replace either while the user is still composing a patch.
  const editing = signal<ReturnType<typeof task>>();
  const chat = signal<ChatTarget>();
  const renderedSession = signal<{ target: ChatTarget; id: string }>();
  const panelVisible = () => options.active() && panelOpen();
  const viewedTaskId = () => panelVisible() && panelView() === "task" && !chat() ? task()?.id : undefined;
  const viewedSessionId = () => {
    const current = renderedSession();
    if (!panelVisible() || !current || current.target !== chat() || current.target.projectId !== projectId()) return;
    if (current.target.taskId ? panelView() === "task" && current.target.taskId === task()?.id : panelView() === "chat") return current.id;
  };
  const taskScope = signal(false);
  const worktree = computed(() => {
    const current = project();
    const selected = task();
    if (!current || !selected?.worktreePath || ["merging", "merged"].includes(selected.runStatus)) return;
    return { ...current, id: `board-task:${current.id}:${selected.id}`, path: selected.worktreePath, name: `#${selected.number} ${selected.title}` };
  });
  const boardAgent = () => options.sessions().find((item) => item.id === board()?.sessionId)?.backend;
  const scope = () => taskScope() && worktree() || project();
  const chatProject = () => (chat()?.taskId ? worktree() : undefined) ?? project();
  const confirmation = signal<Confirmation>();
  let request = 0;
  let disposed = false;
  let observedProjectId = projectId();
  let loadedProjectId: string | undefined;
  let wasActive = false;
  let internalProjectId: string | undefined;
  cleanup(() => { disposed = true; request++; confirmation()?.finish?.(); });

  const setPanelOpen = (open: boolean) => {
    if (panelOpen() === open) return;
    options.onWillTogglePanel?.(open);
    panelOpen.set(open);
  };
  const closePanel = () => setPanelOpen(false);
  const togglePanel = () => { if (project()) setPanelOpen(!panelOpen()); };
  const showPanel = (view: PanelSurface | "menu", target?: ChatTarget) => batch(() => {
    panelView.set(view);
    chat.set(target);
    setPanelOpen(true);
  });
  const back = () => showPanel(panelView() === "task" && chat()?.taskId ? "task" : "menu");
  const onKeyDown = (event: KeyEvent) => {
    if (event.key === "Escape" && !event.isComposing && !event.defaultPrevented && !confirmation() && !editing()) closePanel();
  };
  const clearSelection = () => {
    request++;
    closePanel();
    panelView.set("menu");
    chat.set(undefined);
    taskId.set("");
    editing.set(undefined);
    taskScope.set(false);
    loaded.set(undefined);
    loadError.set("");
    confirmation()?.finish?.();
    confirmation.set(undefined);
  };
  const selectProject = (id: string) => {
    if (id === projectId()) return;
    batch(() => {
      clearSelection();
      internalProjectId = id;
      options.selectProject(id);
    });
  };
  const accept = (result: ProjectBoard) => batch(() => {
    const previous = untracked(board);
    if (previous?.projectId === result.projectId) {
      result.lanes = reuseRows(previous.lanes, result.lanes, (lane) => lane.id);
      result.tasks = reuseRows(previous.tasks, result.tasks, (task) => task.id, (saved, next) => {
        if (sameItems(saved.tags, next.tags)) next.tags = saved.tags;
        next.activities = reuseRows(saved.activities, next.activities, (entry) => entry.id);
        return sameRecord(saved, next);
      });
    }
    if (!previous || !sameRecord(previous, result)) loaded.set(result);
    if (editing() && !task()) editing.set(undefined);
    loadError.set("");
  });
  let reading = false;
  let pending = false;
  const refresh = async () => {
    pending = true;
    if (reading) return;
    reading = true;
    try {
      while (pending && !disposed && options.active()) {
        pending = false;
        const id = projectId();
        if (!id) break;
        const token = ++request;
        try {
          const result = await projectBoard(id);
          if (!disposed && token === request && projectId() === id) accept(result);
        } catch (reason) {
          if (!disposed && token === request && projectId() === id) loadError.set(message(reason));
        }
      }
    } finally { reading = false; }
  };
  effect(() => options.watchProjectBoard(projectId, () => {
    if (options.active()) void refresh();
  }));
  effect(() => {
    const selectedProjectId = projectId();
    const active = options.active();
    if (selectedProjectId !== observedProjectId) {
      observedProjectId = selectedProjectId;
      const wasInternalSelection = !!selectedProjectId && selectedProjectId === internalProjectId;
      internalProjectId = undefined;
      if (!wasInternalSelection) untracked(clearSelection);
    }
    if (!selectedProjectId) { untracked(clearSelection); return; }
    if (!active) {
      wasActive = false;
      return;
    }
    if (!wasActive || loadedProjectId !== selectedProjectId) {
      wasActive = true;
      loadedProjectId = selectedProjectId;
      void refresh();
    }
  });
  const submit = async (input: BoardAction) => {
    const id = board()?.projectId;
    if (!id) throw new Error(t("inspector.git.selectProject"));
    const result = await projectBoardAction(id, input);
    if (!disposed && id === projectId()) {
      request++;
      accept(result);
      if (reading) pending = true;
    }
    return result;
  };
  const onAction = async (input: BoardAction) => {
    if (input.action !== "complete_task") return submit(input);
    const current = board();
    const selected = current?.tasks.find((item) => item.id === input.taskId);
    if (!current || !selected) throw new Error(t("boardPage.noTask"));
    if (selected.verification || activeRun(selected.runStatus)) throw new Error(t("boardPage.waitOrStop"));
    if (selected.runStatus === "merging") throw new Error(t("boardPage.merging"));
    return new Promise<ProjectBoard>((resolve) => {
      confirmation.set({
        title: completionLabel(selected),
        description: selected.worktreePath ? t("boardPage.mergeTask", { title: selected.title }) : t("boardPage.completeTask", { title: selected.title }),
        confirm: async () => {
          if (projectId() !== current.projectId) return;
          const latest = board()?.tasks.find((item) => item.id === selected.id);
          if (!latest || latest.runStatus !== selected.runStatus || latest.worktreePath !== selected.worktreePath) {
            throw new Error(t("boardPage.taskChanged"));
          }
          await submit(input);
        },
        finish: () => resolve(board() ?? current),
      });
    });
  };
  const openTask = (id: string, selected: string, sessionId?: string | null) => batch(() => {
    selectProject(id);
    taskId.set(selected);
    taskScope.set(true);
    showPanel("task", sessionId ? { projectId: id, taskId: selected, sessionId, create: false } : undefined);
  });
  const openChat = (id: string, sessionId?: string | null) => batch(() => {
    selectProject(id);
    taskScope.set(false);
    showPanel("chat", { projectId: id, sessionId, create: false });
  });
  const startChat = (selected?: string) => {
    const id = projectId();
    if (!id) return;
    batch(() => {
      taskScope.set(!!selected);
      showPanel(selected ? "task" : "chat", { projectId: id, taskId: selected, create: true });
    });
  };
  const openSurface = (surface: PanelSurface) => {
    if (!project()) return;
    if (surface === "chat") startChat();
    else if (surface === "task") {
      const selected = task();
      if (selected) openTask(options.projectId(), selected.id);
    } else showPanel(surface);
  };
  const onInitGit = () => new Promise<void>((finish) => {
    const current = project();
    if (!current) { finish(); return; }
    confirmation.set({
      title: t("projectBoard.task.initGit"), description: t("boardPage.initGit", { path: current.path }), finish,
      confirm: async () => { await gitInitRepository(current.id, true); },
    });
  });
  const deleteTask = () => {
    const selected = task();
    const id = projectId();
    if (!selected) return;
    confirmation.set({
      title: t("projectBoard.task.delete"), description: t("boardPage.deleteTask", { title: selected.title }), destructive: true,
      confirm: async () => {
        if (projectId() !== id) return;
        await onAction({ action: "delete_task", taskId: selected.id, confirmed: true });
        if (projectId() === id && taskId() === selected.id) batch(() => {
          taskId.set("");
          taskScope.set(false);
          chat.set(undefined);
          closePanel();
          panelView.set("menu");
        });
      },
    });
  };
  return {
    ...options, project, selectProject, board, boardAgent, loadError, refresh, task, taskScope, worktree, scope, chatProject,
    viewedTaskId, viewedSessionId, renderedSession, editing,
    panelOpen, panelView, togglePanel, closePanel, openSurface, back, onKeyDown, openTask, openChat, startChat, chat, onAction, onInitGit, deleteTask, confirmation,
  };
}

type Page = ReturnType<typeof createProjectBoardPage>;

function BoardConfirmation(props: { page: Page; dialog: Confirmation }) {
  const saving = signal(false);
  const error = signal("");
  const close = () => { props.dialog.finish?.(); props.page.confirmation.set(undefined); };
  const confirm = async () => {
    if (saving()) return;
    saving.set(true);
    error.set("");
    try { await props.dialog.confirm(); close(); }
    catch (reason) { error.set(message(reason)); }
    finally { saving.set(false); }
  };
  return <ModalDialog testID="project-board-confirm" open={() => true} state={{ saving, error }} destructive={props.dialog.destructive}
    title={() => props.dialog.title} description={() => props.dialog.description} confirmLabel={() => props.dialog.title}
    onClose={close} onConfirm={() => { void confirm(); }}>
    <Text class="text-[13px] leading-5 text-muted-foreground">{props.dialog.description}</Text>
  </ModalDialog>;
}

function ProjectPicker(props: { page: Page }) {
  const page = props.page;
  return <Scroll testID="project-board-picker" class="min-h-0 flex-1" contentClass="grow items-center justify-center p-6">
    <View class="w-full max-w-[420px] gap-2">
      <Text role="header" class="mb-2 px-2 text-base font-semibold">{t("boardPage.choose")}</Text>
      <List each={page.projects()} keyExtractor={(project) => project.id} viewport="parent" estimatedItemSize={54} contentClass="gap-2">
        {(row) => <Each of={[row().id]}>{() => {
          const item = () => row();
          return <Button testID={`project-board-pick-${item().id}`} class={ROW + " gap-3 py-2"} onPress={() => page.selectProject(item().id)}>
          <ProjectIcon icon={item().icon} projectId={item().id} name={item().name} size={26} />
          <View class="min-w-0 flex-1 gap-1">
            <Text class="truncate text-[13px] font-medium">{item().name}</Text>
            <Text class="truncate text-xs text-muted-foreground">{item().path}</Text>
          </View>
          <Icon name="chevronRight" size={14} class="text-muted-foreground" />
        </Button>;
        }}</Each>}
      </List>
      {!page.projects().length && <Text class="px-2 text-xs text-muted-foreground">{t("boardPage.noProjects")}</Text>}
      {page.onAddProject && <Button testID="project-board-add-project" class={ROW + " text-muted-foreground"} onPress={page.onAddProject}>
        <Icon name="folderPlus" size={16} /><Text>{t("workspace.empty.addProject")}</Text>
      </Button>}
    </View>
  </Scroll>;
}

export function ProjectBoardPage(props: { page: Page; sidebarOpen: boolean; showSidebar(): void }) {
  const page = props.page;
  const projectOptions = computed(() => page.projects().map((project) => ({ value: project.id, title: project.name })));
  return <View testID="project-board-page" onKeyDown={page.onKeyDown} class={page.active() ? "min-h-0 min-w-0 flex-1 flex-col bg-sidebar" : "hidden"}>
    <TitleBar testID="project-board-toolbar" class="h-11 shrink-0 bg-sidebar">
      <View class="min-h-0 min-w-0 flex-1 flex-row items-center gap-2 px-2">
      {page.active() && !props.sidebarOpen && <IconButton testID="toggle-sidebar" icon="panelLeftOpen" label={t("workspace.header.expandSidebar")} onPress={props.showSidebar} />}
      <If when={page.project()} else={<Text role="header" class="px-2 text-sm font-semibold">{t("boardPage.title")}</Text>}>
        {(current) => <Select testID="project-board-selector" presentation="popover" placement="bottom" align="start" offset={6} popupClass={MENU}
          items={projectOptions()} value={current().id} itemClass={MENU_ITEM} listClass="max-h-80" accessibilityLabel={t("boardPage.choose")}
          onChange={({ value }) => { if (value) page.selectProject(value); }}
          renderItem={(item) => <View testID={`project-board-option-${item.value}`} class="min-w-0 flex-1 flex-row items-center gap-2.5" tooltip={<Hint text={page.projects()[item.index]?.path} />}>
            <Icon name="folder" size={15} /><Text class="min-w-0 flex-1 truncate">{item.title}</Text>
          </View>}
          trigger={<View class={ROW + " min-w-0 max-w-[240px] " + FOCUS}>
            <ProjectIcon icon={current().icon} name={current().name} projectId={current().id} size={17} />
            <Text class="min-w-0 flex-1 truncate text-[13px] font-medium">{current().name}</Text>
            <Icon name="chevronDown" size={13} class="text-muted-foreground" />
          </View>} />}
      </If>
      <View class="min-w-0 flex-1" />
      {page.project() && <IconButton testID="project-board-toggle-inspector"
        icon={page.panelOpen() ? "panelRightClose" : "panelRightOpen"}
        label={page.panelOpen() ? t("inspector.collapse") : t("workspace.header.expandInspector")}
        expanded={page.panelOpen()} onPress={page.togglePanel} />}
      </View>
    </TitleBar>
    <View testID="project-board-surface" class="ml-[5px] mr-[2.5px] mt-0 mb-[5px] min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border border-r-0 bg-background">
    {!page.project() ? <ProjectPicker page={page} /> : <>
      {!!page.loadError() && <View class="mx-3 flex-row items-center gap-2 rounded-lg bg-destructive/10 px-3 py-1.5">
        <Text role="alert" class="min-w-0 flex-1 text-xs text-destructive">{page.loadError()}</Text>
        <IconButton testID="project-board-retry" icon="refresh" label={t("conversation.model.retry")} onPress={() => { void page.refresh(); }} />
      </View>}
      {!page.board() && !page.loadError() && <InspectorEmptyState icon="loader" message={t("boardPage.loading")} />}
      <Each of={page.board() ? [page.board()!] : []} key={(item) => item.projectId}>
        {(board) => <ProjectBoardView board={board()} catalog={page.catalog()} defaultAgent={page.boardAgent()} selectedTaskId={page.task()?.id}
          onSelectTask={(id) => page.openTask(board().projectId, id)} onAction={page.onAction} onInitGit={page.onInitGit} />}
      </Each>
    </>}
    </View>
    <If when={page.confirmation()}>{(dialog) => <BoardConfirmation page={page} dialog={dialog()} />}</If>
    <If when={page.editing()}>{(initial) => <ProjectTaskDialog board={page.board()!} task={initial()} catalog={page.catalog()}
      statusId={initial().statusId} open={() => true} onAction={page.onAction} onClose={() => page.editing.set(undefined)} />}</If>
  </View>;
}

function BoardConversation(props: { page: Page; target: ChatTarget }) {
  const { page, target } = props;
  const existing = computed(() => page.sessions().find((item) => item.projectId === target.projectId
    && item.ownerKind === (target.taskId ? "task" : "board") && item.ownerId === (target.taskId || target.projectId)
    && (!target.sessionId || target.sessionId === item.id)));
  const create = signal(target.create && !existing());
  const opened = resource(create, () => openBoardConversation(target.projectId, target.taskId));
  const session = () => existing() ?? opened();
  let disposed = false;
  effect(() => {
    const id = session()?.id;
    queueMicrotask(() => {
      if (!disposed && page.chat() === target) page.renderedSession.set(id ? { target, id } : undefined);
    });
  });
  cleanup(() => {
    disposed = true;
    if (page.renderedSession()?.target === target) page.renderedSession.set(undefined);
  });
  return <If when={session()} else={<InspectorEmptyState icon="messageSquare" liveRegion="polite"
    message={opened.error() ? message(opened.error()) : opened.loading() ? t("boardPage.loading") : t("boardPage.noChat")}>
    {!opened.loading() && <Button testID="project-board-open-chat" class={OUTLINE_BUTTON}
      onPress={() => { if (create()) opened.refetch(); else create.set(true); }}>
      {opened.error() ? t("conversation.model.retry") : t("boardPage.openChat")}
    </Button>}
  </InspectorEmptyState>}>
    {(current) => <SideConversation session={current()} catalog={page.catalog()} project={page.chatProject()} onEscape={page.closePanel}
      readOnly={!!target.taskId && !!page.task()?.verification}
      onOpenFiles={() => page.openSurface("files")} onOpenGit={() => page.openSurface("git")} />}
  </If>;
}

function BoardFiles(props: { project: Project; files: ReturnType<typeof createInspector> }) {
  const files = props.files;
  files.openProjectFiles(props.project.id);
  return <FilesSurface inspector={{
    project: () => props.project, directory: files.directory, preview: files.preview, fileBusy: files.fileBusy, fileError: files.fileError,
    onOpenDirectory: files.openFiles, onOpenFile: files.selectFile, onClearPreview: files.clearPreview,
    onOpenInExplorer: (id) => { void openProjectFolder(id).catch((reason) => files.fileError.set(message(reason))); },
  }} />;
}

export function ProjectBoardPanel(props: { page: Page; chatNotice?: SessionNotice }) {
  const page = props.page;
  const files = createInspector(() => {}, undefined, { initialOpen: false });
  const conversationFiles = {
    root: () => page.chatProject()?.path ?? "",
    open(path: string, line?: number) {
      const current = page.chatProject();
      if (!current) return;
      batch(() => {
        page.taskScope.set(current.id === page.worktree()?.id);
        files.openProjectFile(current.id, path, line);
        page.openSurface("files");
      });
    },
  };
  const taskChat = () => page.panelView() === "task" && !!page.chat()?.taskId;
  const browsing = () => page.panelView() === "files" || page.panelView() === "git";
  const inMenu = () => page.panelView() === "menu";
  const heading = () => {
    const view = page.panelView();
    if (view === "menu") return t("boardPage.sidebar");
    if (taskChat()) return t("projectBoard.task.conversation");
    return t(`boardPage.${view}`);
  };
  return <View testID="project-board-panel" onKeyDown={page.onKeyDown} class="min-h-0 min-w-0 flex-1 flex-col bg-sidebar text-foreground">
    <TitleBar testID="project-board-panel-toolbar" class="h-11 shrink-0 bg-sidebar">
      <View class="min-h-0 min-w-0 flex-1 flex-row items-center gap-2 px-2">
      {!inMenu() && <IconButton testID="project-board-panel-back" icon="arrowLeft"
        label={taskChat() ? t("boardPage.task") : t("boardPage.backToSidebar")}
        onPress={page.back} />}
      <Icon name={taskChat() ? "messageSquare" : PANEL_ICONS[page.panelView()]} size={15} class="text-muted-foreground" />
      <Text role="header" class="min-w-0 shrink-0 text-xs font-medium">{heading()}</Text>
      {taskChat() && <Text class="min-w-0 flex-1 truncate text-xs text-muted-foreground">{page.task()?.title}</Text>}
      {browsing() && !!page.worktree() && <Menu presentation="popover" placement="bottom" align="start" offset={6} popupClass={MENU}
        trigger={<Button testID="project-board-scope" class={ROW + " min-w-0 flex-1 text-xs"} accessibilityLabel={t("boardPage.scope")}>
          <Text class="min-w-0 flex-1 truncate">{page.scope()?.name}</Text><Icon name="chevronDown" size={13} />
        </Button>}>
        <ActionMenuItem testID="project-board-scope-project" presentation={{ label: page.project()!.name, icon: "folder", checked: !page.taskScope(), radio: true }}
          tooltip={page.project()?.path} onSelect={() => page.taskScope.set(false)} />
        <ActionMenuItem testID="project-board-scope-worktree" presentation={{ label: page.worktree()!.name, icon: "gitBranch", checked: page.taskScope(), radio: true }}
          tooltip={page.worktree()?.path} onSelect={() => page.taskScope.set(true)} />
      </Menu>}
      <View class="min-w-0 flex-1" />
      </View>
    </TitleBar>
    <View testID="project-board-panel-surface" class="ml-[2.5px] mr-[5px] mt-0 mb-[5px] min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-background">
    {inMenu() ? <Scroll testID="project-board-panel-menu" class="min-h-0 min-w-0 flex-1" contentClass="grow items-center justify-start px-6 pt-6 pb-2">
      <View class="mx-auto w-full max-w-[440px] gap-3">
        <Each of={PANEL_CHOICES} key={(choice) => choice}>{(choice) => {
          const notice = () => choice() === "chat" ? props.chatNotice : undefined;
          const disabled = () => choice() === "task" && !page.task();
          return <Button testID={`project-board-choose-${choice()}`}
            disabled={disabled()}
            accessibilityDescription={notice() ? sessionNoticeLabel(notice()!) : undefined}
            tooltip={<Hint text={disabled() ? t("boardPage.noTask") : undefined} />}
            class={"min-h-10 w-full flex-row items-center gap-3 rounded-xl border border-border bg-panel-surface px-[9px] py-[9px] text-left text-foreground hover:bg-hover focus-visible:bg-hover disabled:opacity-50 " + FOCUS}
            onPress={() => page.openSurface(choice())}>
            <Icon name={PANEL_ICONS[choice()]} size={18} />
            <Text class="flex-1 text-[13px]">{t(`boardPage.${choice()}`)}</Text>
            <If when={notice()}>{(status) => <StatusDot testID="project-board-chat-notice" status={status()} />}</If>
            <Icon name="chevronRight" size={14} class="text-muted-foreground" />
          </Button>;
        }}</Each>
      </View>
    </Scroll> : <>{browsing() ? <Each of={page.scope() ? [page.scope()!] : []} key={(item) => `${page.panelView()}:${item.id}`}>
      {(current) => page.panelView() === "git" ? <GitSurface project={current()} readOnly={current().id === page.worktree()?.id} /> : <BoardFiles project={current()} files={files} />}
    </Each> : page.panelView() === "task" && !page.task() ? <InspectorEmptyState icon="listChecks" message={page.board() ? t("boardPage.noTask") : t("boardPage.loading")} />
      : page.chat() ? <ConversationFiles.Provider value={conversationFiles}>
        <Each of={[page.chat()!]}>{(target) => <BoardConversation page={page} target={target()} />}</Each>
      </ConversationFiles.Provider>
      : <Each of={page.task() ? [page.task()!] : []} key={(task) => task.id}>{(task) => <ProjectBoardDetail board={page.board()!} task={task()} catalog={page.catalog()}
        onAction={page.onAction} onInitGit={page.onInitGit} onOpenConversation={() => page.startChat(task().id)} onEditTask={() => page.editing.set(task())} onDeleteTask={page.deleteTask} />}</Each>}
    </>}
    </View>
  </View>;
}
