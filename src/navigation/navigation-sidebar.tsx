import { computed, effect, List, Scroll, signal, Text, View, type JSX } from "nsh";
import { createKeyedListSource } from "../list-source";
import { reuseRows } from "../records";
import { Button, Collapsible, TitleBar } from "nsh/base";
import { AgentIcon, Icon, ProjectIcon } from "../design/icons";
import { COLLAPSIBLE_SPRING } from "../design/motion";
import { groupSortedHistory, sessionStatus, visibleSessions, type HistoryGroup } from "./navigation";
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
const INLINE_SESSIONS = 4;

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
  const renderSession = (session: () => Session, location: "project" | "history") => (
    <NavigationSessionRow session={session} location={location} selected={() => props.selectedSessionId === session().id}
      active={() => activity().sessionIds.has(session().id)} notice={() => props.sessionNotices?.[session().id]}
      sideNotice={() => props.sideSessionNotices?.[session().id]}
      projectName={() => location === "history" ? projectNames().get(session().projectId) : undefined}
      onSelectSession={props.onSelectSession} onAcknowledgeSession={props.onAcknowledgeSession}
      onOpenSideConversation={props.onOpenSideConversation} onRenameSession={props.onRenameSession}
      onArchiveSession={props.onArchiveSession} onDeleteSession={props.onDeleteSession} />
  );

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
        <NavigationGroups
          projects={props.projects}
          history={history()}
          projectsOpen={projectsOpen}
          projectSessions={(project) => byProject().get(project.id) ?? []}
          projectExpanded={(id) => expandedIds().has(id)}
          historyOpen={historyOpen}
          renderSession={renderSession}
          projectsHeading={() => (
            <Button testID="navigation-projects-toggle" class={SECTION_BUTTON} accessibilityLabel={t("navigation.projectsLabel")} expanded={projectsOpen()} onPress={toggleProjects}>
              <Text>{t("navigation.projects")}</Text><Icon name={projectsOpen() ? "chevronDown" : "chevronRight"} size={13} />
            </Button>
          )}
          projectHeading={(project, expanded) => (
            <ActionMenu contextTrigger={(menu) => (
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
          )}
          historyHeading={(group, expanded) => (
            <Button testID={`navigation-history-${group().id}-toggle`} class={SECTION_BUTTON} accessibilityLabel={group().label} expanded={expanded()} onPress={() => toggleHistory(group().id)}>
              <Text>{group().label}</Text><Icon name={expanded() ? "chevronDown" : "chevronRight"} size={13} />
            </Button>
          )}
        />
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

type NavigationRow =
  | { key: "projects-toggle"; kind: "projects-toggle" }
  | { key: `project:${string}`; kind: "project"; project: Project }
  | { key: `project-session:${string}`; kind: "project-session"; session: Session }
  | { key: `history:${string}`; kind: "history"; group: HistoryGroup; first: boolean }
  | { key: `history-session:${string}`; kind: "history-session"; session: Session }
  | { key: "history-empty"; kind: "history-empty" };

function NavigationGroups(props: {
  projects: readonly Project[];
  history: readonly HistoryGroup[];
  projectsOpen(): boolean;
  projectSessions(project: Project): readonly Session[];
  projectExpanded(id: string): boolean;
  historyOpen(id: string): boolean;
  renderSession(session: () => Session, location: "project" | "history"): JSX.Element;
  projectsHeading(): JSX.Element;
  projectHeading(project: () => Project, expanded: () => boolean): JSX.Element;
  historyHeading(group: () => HistoryGroup, expanded: () => boolean): JSX.Element;
}) {
  const snapshot = createKeyedListSource<NavigationRow>((row) => row.key);
  let savedRows: NavigationRow[] = [];
  const rows = computed(() => {
    const items: NavigationRow[] = [];
    items.push({ key: "projects-toggle", kind: "projects-toggle" });
    if (props.projectsOpen()) {
      for (const project of props.projects) {
        items.push({ key: `project:${project.id}`, kind: "project", project });
        if (!props.projectExpanded(project.id)) continue;
        const sessions = props.projectSessions(project);
        for (let i = INLINE_SESSIONS; i < sessions.length; i++) {
          const session = sessions[i]!;
          items.push({ key: `project-session:${session.id}`, kind: "project-session", session });
        }
      }
    }
    for (const [index, group] of props.history.entries()) {
      items.push({ key: `history:${group.id}`, kind: "history", group, first: index === 0 });
      if (!props.historyOpen(group.id)) continue;
      for (let i = INLINE_SESSIONS; i < group.sessions.length; i++) {
        const session = group.sessions[i]!;
        items.push({ key: `history-session:${session.id}`, kind: "history-session", session });
      }
    }
    if (!props.history.length) items.push({ key: "history-empty", kind: "history-empty" });
    savedRows = reuseRows(savedRows, items, (row) => row.key);
    return snapshot(savedRows);
  });

  return <List viewport="parent" each={rows()} keyExtractor={(row) => row.key} estimatedItemSize={30} contentClass="gap-0.5">
    {(item) => {
      const row = () => item().value();
      return <Each of={[row()]} key={(value) => value.key}>{(value) => {
        const current = () => value();
        if (current().kind === "projects-toggle") {
          return <View testID={props.projectsOpen() ? "navigation-projects-content" : undefined}>{props.projectsHeading()}</View>;
        }
        if (current().kind === "history-empty") {
          return <View accessibilityLabel={t("navigation.byTime")} class="mt-4">
            <Text testID="navigation-history-empty" class={`${EMPTY_TEXT} mx-1.5 mb-2`}>{t("navigation.noSessions")}</Text>
          </View>;
        }
        if (current().kind === "project-session" || current().kind === "history-session") {
          const projectSession = current().kind === "project-session";
          const session = () => (value() as Extract<NavigationRow, { kind: "project-session" | "history-session" }>).session;
          return <View class={projectSession ? "ml-4" : ""}>{props.renderSession(session, projectSession ? "project" : "history")}</View>;
        }

        if (current().kind === "project") {
          const project = () => (value() as Extract<NavigationRow, { kind: "project" }>).project;
          const expanded = () => props.projectExpanded(project().id);
          const sessions = () => props.projectSessions(project());
          const inline = () => sessions().slice(0, INLINE_SESSIONS);
          return <Collapsible open={expanded()} reveal revealSpring={COLLAPSIBLE_SPRING} class="w-full"
            content={<View testID={`navigation-project-sessions-${project().id}`} class="ml-4 gap-0.5 pt-0.5 pb-1">
              <Each of={inline()} key={(session) => session.id}>{(session) => props.renderSession(session, "project")}</Each>
              {!sessions().length && <Text class={`${EMPTY_TEXT} ml-7 mt-1 mb-2`}>{t("navigation.noSessions")}</Text>}
            </View>}>
            {props.projectHeading(project, expanded)}
          </Collapsible>;
        }

        const group = () => (value() as Extract<NavigationRow, { kind: "history" }>).group;
        const historyRow = () => value() as Extract<NavigationRow, { kind: "history" }>;
        const expanded = () => props.historyOpen(group().id);
        const sessions = () => group().sessions;
        const inline = () => sessions().slice(0, INLINE_SESSIONS);
        return <View accessibilityLabel={historyRow().first ? t("navigation.byTime") : undefined} class={historyRow().first ? "mt-4" : ""}>
          <Collapsible open={expanded()} reveal revealSpring={COLLAPSIBLE_SPRING} class={!historyRow().first ? "w-full pt-2.5" : "w-full"}
            content={<View class="gap-0.5"><Each of={inline()} key={(session) => session.id}>{(session) => props.renderSession(session, "history")}</Each></View>}>
            {props.historyHeading(group, expanded)}
          </Collapsible>
        </View>;
      }}</Each>;
    }}
  </List>;
}

function updateLabel(update: NonNullable<NavigationSidebarProps["updateHint"]>) {
  if (update.status === "checking") return t("navigation.update.checking");
  if (update.status === "downloading") return t("navigation.update.downloading");
  if (update.status === "installing") return t("navigation.update.installing");
  if (update.status === "readyOnQuit") return t("navigation.update.restart");
  if (update.status === "error") return t("navigation.update.retry");
  return t("navigation.update.available", { version: update.version });
}

function NavigationSessionRow(props: SessionActions & {
  session: () => Session;
  active: () => boolean;
  selected: () => boolean;
  notice: () => SessionNotice | undefined;
  sideNotice: () => SessionNotice | undefined;
  projectName: () => string | undefined;
  location: "project" | "history";
}) {
  const menuOpen = signal(false);
  const session = () => props.session();
  const active = () => props.active();
  const notice = () => props.selected() ? undefined : props.notice();
  const sideNotice = () => props.sideNotice();
  const indicator = () => sessionIndicator(session().status, notice(), props.selected());
  const description = () => [props.projectName(), sessionStatus(session().status), notice() ? sessionNoticeLabel(notice()!) : undefined].filter(Boolean).join(" · ");
  const rowId = () => `navigation-${props.location}-session-${session().id}`;
  return (
    <ActionMenu open={menuOpen()} onOpenChange={menuOpen.set} contextTrigger={(menu) => (
      <View testID={`${rowId()}-row`} class={`group h-[30px] shrink-0 flex-row items-center rounded-[10px] ${props.selected() ? "bg-accent" : NAV_ROW_HOVER}`}>
        <Button testID={rowId()} class={`h-full min-w-0 flex-1 flex-row items-center gap-1.5 rounded-[10px] pl-2 pr-1 text-left text-xs ${FOCUS} ${props.selected() ? "text-accent-foreground" : "text-muted-foreground group-hover:text-foreground group-focus-within:text-foreground"}`} selected={props.selected()} accessibilityState={{ current: props.selected() ? "page" : false }} accessibilityLabel={session().title} accessibilityDescription={description()} tooltip={<Hint text={[props.projectName(), session().title].filter(Boolean).join(" · ")} />} onPress={() => { props.onSelectSession(session().id); props.onAcknowledgeSession?.(session().id); }}>
          <AgentIcon backend={session().backend} size={15} />
          <Text class="min-w-0 flex-1 line-clamp-1">{session().title}</Text>
        </Button>
        {sideNotice() && props.onOpenSideConversation && (
          <Button
            testID={rowId() + "-side-notice"}
            class={ICON_BUTTON + " relative h-[25px] w-[25px]"}
            accessibilityLabel={t("projectBoardShell.sideConversation")}
            accessibilityDescription={sessionNoticeLabel(sideNotice()!)}
            tooltip={<Hint text={t("projectBoardShell.sideConversation")} />}
            onPress={() => props.onOpenSideConversation?.(session().id)}
          >
            <Icon name="messageSquare" size={14} />
            <StatusDot status={sideNotice()!} size={6} class="absolute right-0.5 top-0.5" />
          </Button>
        )}
        {menu}
      </View>
    )} trigger={
      <Button testID={`${rowId()}-menu`} class={`${ICON_BUTTON} h-[25px] w-[25px] mr-1 ${indicator() || menuOpen() ? "" : ROW_ACTION}`} accessibilityLabel={t("navigation.sessionActions", { title: session().title })} accessibilityDescription={description()} tooltip={<Hint text={t("navigation.sessionActionsShort")} />}>
        {indicator() && !menuOpen() && <View testID={`${rowId()}-indicator`} class="h-[15px] w-[15px] items-center justify-center group-hover:hidden group-focus-within:hidden">
          {indicator() === "loading" ? <View testID={`${rowId()}-loading`}><Icon name="loader" size={15} class="animate-spin motion-reduce:animate-none" /></View> : <StatusDot testID={`${rowId()}-notice`} status={indicator()!} size={7} />}
        </View>}
        <Icon name="more" size={15} class={indicator() && !menuOpen() ? "hidden group-hover:flex group-focus-within:flex" : ""} />
      </Button>
    } items={[
      { testID: `${rowId()}-rename`, label: t("navigation.renameSession"), icon: "squarePen", onSelect: () => props.onRenameSession(session()) },
      { testID: `${rowId()}-archive`, label: session().archived ? t("navigation.restoreSession") : t("navigation.archiveSession"), icon: session().archived ? "restore" : "archive", disabled: active(), tooltip: active() ? t("navigation.stopFirst") : undefined, onSelect: () => props.onArchiveSession(session()) },
      { testID: `${rowId()}-delete`, label: t("navigation.deleteSession"), icon: "trash", destructive: true, disabled: active(), onSelect: () => props.onDeleteSession(session()) },
    ]} />
  );
}
