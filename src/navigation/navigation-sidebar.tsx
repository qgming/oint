import { computed, effect, List, Scroll, signal, Text, View } from "nsh";
import { Button, Collapsible, TitleBar } from "nsh/base";
import { AgentIcon, Icon, ProjectIcon } from "../design/icons";
import { COLLAPSIBLE_SPRING } from "../design/motion";
import { groupSortedHistory, sessionStatus, visibleSessions } from "./navigation";
import type { Project, Session } from "../workbench";

import { FOCUS, IconButton, ICON_BUTTON } from "../design/controls";
import { ActionMenu } from "../design/action-menu";
import { Hint } from "../design/hint";
import { StatusDot } from "../design/status-dot";
import { navigationActivity, sessionIndicator, sessionNoticeLabel, type SessionNotice, type SessionNotices } from "./notices";
import { t } from "../i18n";

const ROW_ACTION = "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100";
const EMPTY_TEXT = "text-[11px] text-muted-foreground";
const NAV_HOVER = "hover:bg-hover hover:text-foreground focus-visible:bg-hover focus-visible:text-foreground";
const NAV_ROW_HOVER = "hover:bg-hover focus-within:bg-hover";
const NAV_ENTRY = "mb-1 h-[30px] w-full flex-row items-center gap-2 rounded-[10px] pl-2 pr-2 text-left text-[13px] " + FOCUS;
const SECTION_BUTTON = "flex h-7 w-full flex-row items-center justify-between rounded-md px-1.5 text-left text-[11px] leading-[18px] text-muted-foreground " + NAV_HOVER + " " + FOCUS;

interface SessionActions {
  onSelectSession(sessionId: string): void;
  onAcknowledgeSession?(sessionId: string): void;
  onOpenSideConversation?(parentId: string): void;
  /** Open the host's rename dialog; this component does not write the title. */
  onRenameSession(session: Session): void;
  onDeleteSession(session: Session): void;
  onArchiveSession(session: Session): void;
}

export interface NavigationSidebarProps extends SessionActions {
  open?: boolean;
  projects: readonly Project[];
  sessions: readonly Session[];
  activity?: ReturnType<typeof navigationActivity>;
  selectedProjectId?: string | null;
  selectedSessionId?: string | null;
  sessionNotices?: SessionNotices;
  sideSessionNotices?: SessionNotices;
  projectBoardActive?: boolean;
  projectBoardNotice?: SessionNotice;
  onOpenProjectBoard?(): void;
  updateHint?: { version: string; status?: "idle" | "current" | "available" | "checking" | "downloading" | "installing" | "readyOnQuit" | "error" };
  onUpdatePress?(): void;
  searchOpen?: boolean;
  expandedProjectIds?: ReadonlySet<string>;
  settingsOpen?: boolean;
  archivedView?: boolean;
  onSearchOpenChange?(open: boolean): void;
  onExpandedProjectsChange?(projectIds: ReadonlySet<string>): void;
  /** A project heading selects the project and toggles its session group. */
  onSelectProject?(projectId: string): void;
  onCollapse(): void;
  onAddProject(): void;
  onNewSession(projectId: string): void;
  onEditProject(project: Project): void;
  onBrowseProject(projectId: string): void;
  onRemoveProject(project: Project): void;
  /** Open the project in the system file manager, using its workbench ID. */
  onOpenProjectFolder(projectId: string): void;
  onOpenSettings(): void;
  hiddenSessionIds?: ReadonlySet<string>;
}

export function NavigationSidebar(props: NavigationSidebarProps) {
  const localExpanded = signal<ReadonlySet<string>>(new Set());
  const localProjectsOpen = signal(true);
  const localCollapsedHistory = signal<ReadonlySet<string>>(new Set());
  // Cells are recycled by List. Menu ownership belongs to the stable row id,
  // never to a signal initialized inside one of those cells.
  const menuId = signal<string | null>(null);
  const changeMenu = (id: string, open: boolean) => {
    if (open) menuId.set(id);
    else if (menuId() === id) menuId.set(null);
  };
  const today = signal(new Date().setHours(0, 0, 0, 0));
  const searchOpen = () => props.searchOpen ?? false;
  const expandedIds = () => props.expandedProjectIds ?? localExpanded();
  const sessions = computed(() => visibleSessions(props.sessions, "", props.archivedView ?? false, props.projects, props.hiddenSessionIds));
  const byProject = computed(() => {
    const index = new Map<string, Session[]>();
    for (const session of sessions()) {
      const rows = index.get(session.projectId);
      if (rows) rows.push(session);
      else index.set(session.projectId, [session]);
    }
    return index;
  });
  const projectNames = computed(() => new Map(props.projects.map((project) => [project.id, project.name])));
  const history = computed(() => groupSortedHistory(sessions(), today()));
  const activity = computed(() => props.activity ?? navigationActivity(props.sessions));
  const projectsOpen = () => localProjectsOpen();
  const historyOpen = (id: string) => !localCollapsedHistory().has(id);

  // Keep history headings correct over midnight, including local DST changes.
  effect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const scheduleNext = () => {
      const now = new Date();
      const tomorrow = new Date(now);
      tomorrow.setHours(24, 0, 0, 0);
      timer = setTimeout(() => {
        today.set(new Date().setHours(0, 0, 0, 0));
        scheduleNext();
      }, Math.max(1, tomorrow.getTime() - now.getTime()));
    };
    scheduleNext();
    return () => clearTimeout(timer);
  });

  const openSearch = () => {
    props.onSearchOpenChange?.(!searchOpen());
  };
  const toggleProject = (projectId: string) => {
    props.onSelectProject?.(projectId);
    const next = new Set(expandedIds());
    if (next.has(projectId)) next.delete(projectId);
    else next.add(projectId);
    localExpanded.set(next);
    props.onExpandedProjectsChange?.(next);
  };
  const toggleProjects = () => {
    localProjectsOpen.set(!localProjectsOpen());
  };
  const toggleHistory = (id: string) => {
    const next = new Set(localCollapsedHistory());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    localCollapsedHistory.set(next);
  };

  const visible = () => props.open ?? true;

  return (
    <View testID={visible() ? "navigation-sidebar" : undefined} role="navigation" accessibilityLabel={t("navigation.projectsLabel")} class="min-h-0 min-w-0 flex-1 bg-sidebar text-sidebar-foreground">
      <TitleBar class="relative h-11 shrink-0"><View class="min-w-0 flex-1 flex-row items-center gap-0.5 px-2 pl-10">
        <Text role="header" accessibilityLevel={1} class="min-w-0 flex-1 px-1 text-sm font-medium line-clamp-1">Oint</Text>
        <IconButton testID={visible() ? "navigation-search-toggle" : ""} label={t("navigation.searchSessions")} icon="search" expanded={searchOpen()} onPress={openSearch} />
        <IconButton testID={visible() ? "navigation-add-project" : ""} label={t("navigation.addProject")} icon="folderPlus" onPress={props.onAddProject} />
      </View><View class="absolute left-2 top-2"><IconButton testID={visible() ? "navigation-collapse" : ""} label={t("navigation.collapseSidebar")} icon="panelLeftClose" onPress={props.onCollapse} /></View></TitleBar>

      <Scroll testID="navigation-scroll" class="min-h-0 flex-1" contentClass="px-2 pt-0 pb-6">
        <Button testID="navigation-new-session" class={NAV_ENTRY + " bg-transparent text-foreground " + NAV_HOVER} accessibilityLabel={t("navigation.newSession")} onPress={() => props.onNewSession("")}>
          <Icon name="squarePen" size={17} /><Text>{t("navigation.newSession")}</Text>
        </Button>
        {props.onOpenProjectBoard && (
          <Button
            testID="navigation-project-board"
            class={NAV_ENTRY + (props.projectBoardActive ? " bg-accent text-accent-foreground" : " text-foreground " + NAV_HOVER)}
            selected={props.projectBoardActive ?? false}
            accessibilityState={{ current: props.projectBoardActive ? "page" : false }}
            accessibilityLabel={t("projectBoardShell.title")}
            accessibilityDescription={props.projectBoardNotice ? sessionNoticeLabel(props.projectBoardNotice) : undefined}
            onPress={props.onOpenProjectBoard}
          >
            <Icon name="kanban" size={17} />
            <Text class="min-w-0 flex-1 line-clamp-1">{t("projectBoardShell.title")}</Text>
            {props.projectBoardNotice && <StatusDot testID="navigation-project-board-notice" status={props.projectBoardNotice} size={7} />}
          </Button>
        )}
        <View class="shrink-0 gap-0.5">
          <Collapsible open={projectsOpen()} reveal revealSpring={COLLAPSIBLE_SPRING} class="w-full" content={<View testID="navigation-projects-content" class="gap-0.5">
          <List each={props.projects} keyExtractor={(project) => project.id} viewport="parent" estimatedItemSize={32} contentClass="gap-0.5">
            {(row) => <Each of={[row().id]}>{() => {
              const project = () => row();
              const expanded = () => expandedIds().has(project().id);
              const projectSessions = () => byProject().get(project().id) ?? [];
              return (
                <Collapsible
                  open={expanded()}
                  reveal
                  revealSpring={COLLAPSIBLE_SPRING}
                  class="w-full"
                  content={
                    <View testID={`navigation-project-sessions-${project().id}`} class="ml-4 gap-0.5 pt-0.5 pb-1">
                      <NavigationSessionList rows={projectSessions()} sidebar={props} activity={activity()} location="project" menuId={menuId()} onMenuChange={changeMenu} />
                      {projectSessions().length === 0 && <Text class={`${EMPTY_TEXT} ml-7 mt-1 mb-2`}>{t("navigation.noSessions")}</Text>}
                    </View>
                  }
                >
                  <ActionMenu open={menuId() === `project:${project().id}:menu`} onOpenChange={(open) => changeMenu(`project:${project().id}:menu`, open)} contextTrigger={(menu) => (
                    <View class={`group h-[30px] shrink-0 flex-row items-center gap-px rounded-[10px] pr-1 ${NAV_ROW_HOVER}`}>
                      <Button testID={`navigation-project-${project().id}`} class={`h-full min-w-0 flex-1 flex-row items-center rounded-[10px] text-left text-[13px] font-medium group-hover:text-foreground group-focus-within:text-foreground ${FOCUS} ${props.selectedProjectId === project().id ? "text-foreground" : "text-muted-foreground"}`} accessibilityLabel={project().name} accessibilityDescription={project().path} tooltip={<Hint text={project().path} />} expanded={expanded()} onPress={() => toggleProject(project().id)}>
                        <View class="h-5 w-7 shrink-0 items-center justify-center">
                          <ProjectIcon icon={project().icon} name={project().name} projectId={project().id} size={20} />
                        </View>
                        <Text class="min-w-0 flex-1 pr-1 line-clamp-1">{project().name}</Text>
                      </Button>
                      <Button testID={`navigation-new-session-${project().id}`} class={`${ICON_BUTTON} ${ROW_ACTION} h-[25px] w-[22px]`} accessibilityLabel={t("navigation.newSessionFor", { name: project().name })} tooltip={<Hint text={t("navigation.newSession")} />} onPress={() => props.onNewSession(project().id)}>
                        <Icon name="squarePen" size={14} />
                      </Button>
                      {menu}
                    </View>
                  )} trigger={
                    <Button testID={`navigation-project-menu-${project().id}`} class={`${ICON_BUTTON} ${ROW_ACTION} h-[25px] w-[23px]`} accessibilityLabel={t("navigation.projectActions", { name: project().name })} tooltip={<Hint text={t("navigation.projectActionsShort")} />}>
                      <Icon name="more" size={15} />
                    </Button>
                  } items={[
                    { testID: "project-browse", label: t("navigation.browseProject"), icon: "folder", onSelect: () => props.onBrowseProject(project().id) },
                    { testID: "project-edit", label: t("navigation.editProject"), icon: "squarePen", onSelect: () => props.onEditProject(project()) },
                    { testID: "project-open-folder", label: t("navigation.openProjectFolder"), icon: "folderOpen", onSelect: () => props.onOpenProjectFolder(project().id) },
                    { testID: "project-remove", label: t("navigation.removeProject"), icon: "trash", destructive: true, disabled: activity().projectIds.has(project().id), onSelect: () => props.onRemoveProject(project()) },
                  ]} />
                </Collapsible>
              );
            }}</Each>}
          </List>
          </View>}>
            <Button testID="navigation-projects-toggle" class={SECTION_BUTTON} accessibilityLabel={t("navigation.projectsLabel")} expanded={projectsOpen()} onPress={toggleProjects}>
              <Text>{t("navigation.projects")}</Text><Icon name={projectsOpen() ? "chevronDown" : "chevronRight"} size={13} />
            </Button>
          </Collapsible>
        </View>

        <View accessibilityLabel={t("navigation.byTime")} class="mt-4 shrink-0 gap-3">
          <Each of={history()} key={(group) => group.id}>
            {(group) => (
              <Collapsible open={historyOpen(group().id)} reveal revealSpring={COLLAPSIBLE_SPRING} class="w-full" content={
                <NavigationSessionList rows={group().sessions} sidebar={props} activity={activity()} location="history" projectNames={projectNames()} menuId={menuId()} onMenuChange={changeMenu} />
              }>
                <Button testID={`navigation-history-${group().id}-toggle`} class={SECTION_BUTTON} accessibilityLabel={group().label} expanded={historyOpen(group().id)} onPress={() => toggleHistory(group().id)}>
                  <Text>{group().label}</Text><Icon name={historyOpen(group().id) ? "chevronDown" : "chevronRight"} size={13} />
                </Button>
              </Collapsible>
            )}
          </Each>
          {history().length === 0 && <Text testID="navigation-history-empty" class={`${EMPTY_TEXT} mx-1.5 mt-1 mb-2`}>{t("navigation.noSessions")}</Text>}
        </View>
      </Scroll>

      <View testID="navigation-footer" class="shrink-0 flex-row items-center gap-1 p-2">
        <Button testID="navigation-settings" class={`h-8 min-w-0 flex-1 flex-row items-center gap-2 rounded-lg px-2 text-left text-xs ${FOCUS} ${props.settingsOpen ? "bg-accent text-accent-foreground" : "text-muted-foreground " + NAV_HOVER}`} selected={props.settingsOpen ?? false} accessibilityLabel={t("navigation.settings")} tooltip={<Hint text={t("navigation.settings")} />} onPress={props.onOpenSettings}>
          <Icon name="settings" size={16} /><Text>{t("navigation.settings")}</Text>
        </Button>
        {props.updateHint && <Button testID="navigation-update-hint" class={"h-7 max-w-[150px] shrink-0 flex-row items-center justify-center gap-1.5 rounded-lg border border-border bg-card px-2 text-[11px] text-foreground disabled:opacity-70 " + NAV_HOVER + " " + FOCUS} accessibilityLabel={updateLabel(props.updateHint)} disabled={props.updateHint.status === "checking" || props.updateHint.status === "downloading" || props.updateHint.status === "installing"} onPress={props.onUpdatePress}>
          <View testID="navigation-update-icon"><Icon name={props.updateHint.status === "downloading" || props.updateHint.status === "installing" || props.updateHint.status === "checking" ? "loader" : props.updateHint.status === "readyOnQuit" ? "check" : "download"} size={13} class={props.updateHint.status === "downloading" || props.updateHint.status === "installing" || props.updateHint.status === "checking" ? "animate-spin motion-reduce:animate-none" : ""} /></View>
          <Text testID="navigation-update-label" class="min-w-0 line-clamp-1">{updateLabel(props.updateHint)}</Text>
        </Button>}
      </View>
    </View>
  );
}

function updateLabel(update: NonNullable<NavigationSidebarProps["updateHint"]>) {
  if (update.status === "checking") return t("navigation.update.checking");
  if (update.status === "downloading") return t("navigation.update.downloading");
  if (update.status === "installing") return t("navigation.update.installing");
  if (update.status === "readyOnQuit") return t("navigation.update.restart");
  if (update.status === "error") return t("navigation.update.retry");
  return t("navigation.update.available", { version: update.version });
}

function NavigationSessionList(props: {
  rows: readonly Session[];
  sidebar: NavigationSidebarProps;
  activity: ReturnType<typeof navigationActivity>;
  projectNames?: ReadonlyMap<string, string>;
  location: "project" | "history";
  menuId: string | null;
  onMenuChange(id: string, open: boolean): void;
}) {
  return <List each={props.rows} keyExtractor={(session) => session.id} viewport="parent" estimatedItemSize={30} contentClass="gap-0.5">
    {(row) => <Each of={[row().id]}>{() => {
      const session = () => row();
      const menuKey = () => `${props.location}:${row().id}`;
      return <NavigationSessionRow session={session()} active={props.activity.sessionIds.has(row().id)}
        selected={props.sidebar.selectedSessionId === row().id} notice={props.sidebar.sessionNotices?.[row().id]} sideNotice={props.sidebar.sideSessionNotices?.[row().id]}
        projectName={props.projectNames?.get(session().projectId)} location={props.location}
        menuOpen={props.menuId === menuKey()} onMenuOpenChange={(open) => props.onMenuChange(menuKey(), open)}
        onSelectSession={props.sidebar.onSelectSession} onAcknowledgeSession={props.sidebar.onAcknowledgeSession}
        onOpenSideConversation={props.sidebar.onOpenSideConversation} onRenameSession={props.sidebar.onRenameSession}
        onArchiveSession={props.sidebar.onArchiveSession} onDeleteSession={props.sidebar.onDeleteSession} />;
    }}</Each>}
  </List>;
}

function NavigationSessionRow(props: SessionActions & {
  session: Session;
  active: boolean;
  selected: boolean;
  notice?: SessionNotice;
  sideNotice?: SessionNotice;
  projectName?: string;
  menuOpen: boolean;
  onMenuOpenChange(open: boolean): void;
  location: "project" | "history";
}) {
  const active = () => props.active;
  const notice = () => props.selected ? undefined : props.notice;
  const indicator = () => sessionIndicator(props.session.status, notice(), props.selected);
  const description = () => [props.projectName, sessionStatus(props.session.status), notice() ? sessionNoticeLabel(notice()!) : undefined].filter(Boolean).join(" · ");
  const rowId = () => `navigation-${props.location}-session-${props.session.id}`;
  return (
    <ActionMenu open={props.menuOpen} onOpenChange={props.onMenuOpenChange} contextTrigger={(menu) => (
      <View testID={`${rowId()}-row`} class={`group h-[30px] shrink-0 flex-row items-center rounded-[10px] ${props.selected ? "bg-accent" : NAV_ROW_HOVER}`}>
        <Button testID={rowId()} class={`h-full min-w-0 flex-1 flex-row items-center gap-1.5 rounded-[10px] pl-2 pr-1 text-left text-xs ${FOCUS} ${props.selected ? "text-accent-foreground" : "text-muted-foreground group-hover:text-foreground group-focus-within:text-foreground"}`} selected={props.selected} accessibilityState={{ current: props.selected ? "page" : false }} accessibilityLabel={props.session.title} accessibilityDescription={description()} tooltip={<Hint text={[props.projectName, props.session.title].filter(Boolean).join(" · ")} />} onPress={() => { props.onSelectSession(props.session.id); props.onAcknowledgeSession?.(props.session.id); }}>
          <AgentIcon backend={props.session.backend} size={15} />
          <Text class="min-w-0 flex-1 line-clamp-1">{props.session.title}</Text>
        </Button>
        {props.sideNotice && props.onOpenSideConversation && (
          <Button
            testID={rowId() + "-side-notice"}
            class={ICON_BUTTON + " relative h-[25px] w-[25px]"}
            accessibilityLabel={t("projectBoardShell.sideConversation")}
            accessibilityDescription={sessionNoticeLabel(props.sideNotice)}
            tooltip={<Hint text={t("projectBoardShell.sideConversation")} />}
            onPress={() => props.onOpenSideConversation?.(props.session.id)}
          >
            <Icon name="messageSquare" size={14} />
            <StatusDot status={props.sideNotice} size={6} class="absolute right-0.5 top-0.5" />
          </Button>
        )}
        {menu}
      </View>
    )} trigger={
      <Button testID={`${rowId()}-menu`} class={`${ICON_BUTTON} h-[25px] w-[25px] mr-1 ${indicator() || props.menuOpen ? "" : ROW_ACTION}`} accessibilityLabel={t("navigation.sessionActions", { title: props.session.title })} accessibilityDescription={description()} tooltip={<Hint text={t("navigation.sessionActionsShort")} />}>
        {indicator() && !props.menuOpen && <View testID={`${rowId()}-indicator`} class="h-[15px] w-[15px] items-center justify-center group-hover:hidden group-focus-within:hidden">
          {indicator() === "loading" ? <View testID={`${rowId()}-loading`}><Icon name="loader" size={15} class="animate-spin motion-reduce:animate-none" /></View> : <StatusDot testID={`${rowId()}-notice`} status={indicator()!} size={7} />}
        </View>}
        <Icon name="more" size={15} class={indicator() && !props.menuOpen ? "hidden group-hover:flex group-focus-within:flex" : ""} />
      </Button>
    } items={[
      { testID: `${rowId()}-rename`, label: t("navigation.renameSession"), icon: "squarePen", onSelect: () => props.onRenameSession(props.session) },
      { testID: `${rowId()}-archive`, label: props.session.archived ? t("navigation.restoreSession") : t("navigation.archiveSession"), icon: props.session.archived ? "restore" : "archive", disabled: active(), tooltip: active() ? t("navigation.stopFirst") : undefined, onSelect: () => props.onArchiveSession(props.session) },
      { testID: `${rowId()}-delete`, label: t("navigation.deleteSession"), icon: "trash", destructive: true, disabled: active(), onSelect: () => props.onDeleteSession(props.session) },
    ]} />
  );
}
