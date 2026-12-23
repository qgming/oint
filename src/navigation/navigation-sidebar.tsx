import { computed, effect, Scroll, signal, Text, View } from "nsh";
import { Button, Collapsible, Input, TitleBar } from "nsh/base";
import { AgentIcon, Icon, ProjectIcon } from "../design/icons";
import { COLLAPSIBLE_SPRING } from "../design/motion";
import { groupSortedHistory, isActive, sessionStatus, visibleSessions } from "./navigation";
import type { Project, Session } from "../workbench";

import { IconButton, ICON_BUTTON } from "../design/controls";
import { ActionMenu } from "../design/action-menu";
import { Hint } from "../design/hint";
import { StatusDot } from "../design/status-dot";
import { sessionIndicator, sessionNoticeLabel, type SessionNotice, type SessionNotices } from "./notices";
import { t } from "../i18n";

const ROW_ACTION = "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100";
const EMPTY_TEXT = "text-[11px] text-muted-foreground";

interface SessionActions {
  onSelectSession(sessionId: string): void;
  onAcknowledgeSession?(sessionId: string): void;
  /** Open the host's rename dialog; this component does not write the title. */
  onRenameSession(session: Session): void;
  onDeleteSession(session: Session): void;
  onArchiveSession(session: Session): void;
}

export interface NavigationSidebarProps extends SessionActions {
  open?: boolean;
  projects: readonly Project[];
  sessions: readonly Session[];
  selectedProjectId?: string | null;
  selectedSessionId?: string | null;
  sessionNotices?: SessionNotices;
  updateHint?: { version: string; status?: "idle" | "current" | "available" | "checking" | "downloading" | "installing" | "readyOnQuit" | "error" };
  onUpdatePress?(): void;
  searchQuery?: string;
  searchOpen?: boolean;
  expandedProjectIds?: ReadonlySet<string>;
  settingsOpen?: boolean;
  archivedView?: boolean;
  onSearchQueryChange?(query: string): void;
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
  /** Worker sessions (e.g., Kanban module sessions) hidden from top-level session lists. */
  hiddenSessionIds?: ReadonlySet<string>;
}

export function NavigationSidebar(props: NavigationSidebarProps) {
  const localQuery = signal("");
  const localSearchOpen = signal(false);
  const localExpanded = signal<ReadonlySet<string>>(new Set());
  const localProjectsOpen = signal(true);
  const localCollapsedHistory = signal<ReadonlySet<string>>(new Set());
  const today = signal(new Date().setHours(0, 0, 0, 0));
  const searchOpen = () => props.searchOpen ?? localSearchOpen();
  const query = () => props.searchQuery ?? localQuery();
  const effectiveQuery = () => searchOpen() ? query() : "";
  const normalizedQuery = computed(() => effectiveQuery().trim().toLocaleLowerCase());
  const expandedIds = () => props.expandedProjectIds ?? localExpanded();
  const sessions = computed(() => visibleSessions(props.sessions, effectiveQuery(), props.archivedView ?? false, props.projects, props.hiddenSessionIds));
  const byProject = computed(() => {
    const index = new Map<string, Session[]>();
    for (const session of sessions()) {
      const rows = index.get(session.projectId);
      if (rows) rows.push(session);
      else index.set(session.projectId, [session]);
    }
    return index;
  });
  const projects = computed(() => props.projects.filter((project) => !normalizedQuery()
    || project.name.toLocaleLowerCase().includes(normalizedQuery())
    || byProject().has(project.id)));
  const projectNames = computed(() => new Map(props.projects.map((project) => [project.id, project.name])));
  const history = computed(() => groupSortedHistory(sessions(), today()));
  const activeProjects = computed(() => new Set(props.sessions.filter((session) => isActive(session.status)).map((session) => session.projectId)));
  const projectsOpen = () => !!normalizedQuery() || localProjectsOpen();
  const historyOpen = (id: string) => !!normalizedQuery() || !localCollapsedHistory().has(id);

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

  const changeQuery = (value: string) => {
    localQuery.set(value);
    props.onSearchQueryChange?.(value);
  };
  const toggleSearch = () => {
    const open = !searchOpen();
    localSearchOpen.set(open);
    props.onSearchOpenChange?.(open);
    if (!open) changeQuery("");
  };
  const toggleProject = (projectId: string) => {
    props.onSelectProject?.(projectId);
    // Search temporarily expands matches, without overwriting saved expansion.
    if (normalizedQuery()) return;
    const next = new Set(expandedIds());
    if (next.has(projectId)) next.delete(projectId);
    else next.add(projectId);
    localExpanded.set(next);
    props.onExpandedProjectsChange?.(next);
  };
  const toggleProjects = () => {
    if (!normalizedQuery()) localProjectsOpen.set(!localProjectsOpen());
  };
  const toggleHistory = (id: string) => {
    if (normalizedQuery()) return;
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
        <IconButton testID={visible() ? "navigation-search-toggle" : ""} label={t("navigation.searchSessions")} icon="search" expanded={searchOpen()} onPress={toggleSearch} />
        <IconButton testID={visible() ? "navigation-add-project" : ""} label={t("navigation.addProject")} icon="folderPlus" onPress={props.onAddProject} />
      </View><View class="absolute left-2 top-2"><IconButton testID={visible() ? "navigation-collapse" : ""} label={t("navigation.collapseSidebar")} icon="panelLeftClose" onPress={props.onCollapse} /></View></TitleBar>

      {searchOpen() && (
        <View testID="navigation-search-surface" class="mx-2 mb-1 h-8 shrink-0 flex-row items-center gap-1 rounded-lg border border-border bg-background px-2 focus-within:border-ring/60">
          <Icon name="search" size={14} class="text-muted-foreground" />
          <Input testID="navigation-search-input" autoFocus autoCorrect={false} autoCapitalize="none" class="h-full min-w-0 flex-1 bg-transparent px-1 text-xs text-foreground placeholder:text-muted-foreground" accessibilityLabel={t("navigation.searchPlaceholder")} placeholder={t("navigation.searchPlaceholder")} value={query()} onChange={({ value }) => changeQuery(value)} />
          {query().length > 0 && (
            <Button class={`${ICON_BUTTON} h-6 w-6`} accessibilityLabel={t("navigation.clearSearch")} tooltip={<Hint text={t("navigation.clearSearch")} />} onPress={() => changeQuery("")}>
              <Icon name="close" size={12} />
            </Button>
          )}
        </View>
      )}

      <Scroll testID="navigation-scroll" class="min-h-0 flex-1" contentClass="px-2 pt-0 pb-6">
        <Button testID="navigation-new-session" class="mb-1 h-[30px] w-full flex-row items-center gap-2 rounded-[10px] bg-transparent pl-2 pr-1 text-left text-[13px] text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground" accessibilityLabel={t("navigation.newSession")} onPress={() => props.onNewSession("")}>
          <Icon name="squarePen" size={17} /><Text>{t("navigation.newSession")}</Text>
        </Button>
        <View class="shrink-0 gap-0.5">
          <Collapsible open={projectsOpen()} reveal revealSpring={COLLAPSIBLE_SPRING} class="w-full" content={<View testID="navigation-projects-content" class="gap-0.5">
          <Each of={projects()} key={(project) => project.id}>
            {(project) => {
              const expanded = () => !!normalizedQuery() || expandedIds().has(project().id);
              const projectSessions = () => byProject().get(project().id) ?? [];
              return (
                <Collapsible
                  open={expanded()}
                  reveal
                  revealSpring={COLLAPSIBLE_SPRING}
                  class="w-full"
                  content={
                    <View testID={`navigation-project-sessions-${project().id}`} class="ml-4 gap-0.5 pt-0.5 pb-1">
                      <Each of={projectSessions()} key={(session) => session.id}>
                        {(session) => <NavigationSessionRow session={session()} selected={props.selectedSessionId === session().id} notice={props.sessionNotices?.[session().id]} location="project" onSelectSession={props.onSelectSession} onAcknowledgeSession={props.onAcknowledgeSession} onRenameSession={props.onRenameSession} onArchiveSession={props.onArchiveSession} onDeleteSession={props.onDeleteSession} />}
                      </Each>
                      {projectSessions().length === 0 && <Text class={`${EMPTY_TEXT} ml-7 mt-1 mb-2`}>{normalizedQuery() ? t("navigation.noMatchingSessions") : t("navigation.noSessions")}</Text>}
                    </View>
                  }
                >
                  <ActionMenu contextTrigger={(menu) => (
                    <View class="group h-[30px] shrink-0 flex-row items-center gap-px rounded-[10px] pr-1 hover:bg-accent focus-within:bg-accent">
                      <Button testID={`navigation-project-${project().id}`} class={`h-full min-w-0 flex-1 flex-row items-center rounded-[10px] text-left text-[13px] font-medium focus-visible:bg-accent ${props.selectedProjectId === project().id ? "text-foreground" : "text-muted-foreground"}`} accessibilityLabel={project().name} accessibilityDescription={project().path} tooltip={<Hint text={project().path} />} expanded={expanded()} onPress={() => toggleProject(project().id)}>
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
                    { testID: "project-remove", label: t("navigation.removeProject"), icon: "trash", destructive: true, disabled: activeProjects().has(project().id), onSelect: () => props.onRemoveProject(project()) },
                  ]} />
                </Collapsible>
              );
            }}
          </Each>
          </View>}>
            <Button testID="navigation-projects-toggle" class="flex h-7 w-full flex-row items-center justify-between rounded-md px-1.5 text-left text-[11px] leading-[18px] text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground" accessibilityLabel={t("navigation.projectsLabel")} expanded={projectsOpen()} onPress={toggleProjects}>
              <Text>{t("navigation.projects")}</Text><Icon name={projectsOpen() ? "chevronDown" : "chevronRight"} size={13} />
            </Button>
          </Collapsible>
        </View>

        <View accessibilityLabel={t("navigation.byTime")} class="mt-4 shrink-0 gap-3">
          <Each of={history()} key={(group) => group.id}>
            {(group) => (
              <Collapsible open={historyOpen(group().id)} reveal revealSpring={COLLAPSIBLE_SPRING} class="w-full" content={<View class="gap-0.5">
                  <Each of={group().sessions} key={(session) => session.id}>
                    {(session) => <NavigationSessionRow session={session()} selected={props.selectedSessionId === session().id} notice={props.sessionNotices?.[session().id]} projectName={projectNames().get(session().projectId)} location="history" onSelectSession={props.onSelectSession} onAcknowledgeSession={props.onAcknowledgeSession} onRenameSession={props.onRenameSession} onArchiveSession={props.onArchiveSession} onDeleteSession={props.onDeleteSession} />}
                  </Each>
                </View>}>
                <Button testID={`navigation-history-${group().id}-toggle`} class="flex h-7 w-full flex-row items-center justify-between rounded-md px-1.5 text-left text-[11px] leading-[18px] text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground" accessibilityLabel={group().label} expanded={historyOpen(group().id)} onPress={() => toggleHistory(group().id)}>
                  <Text>{group().label}</Text><Icon name={historyOpen(group().id) ? "chevronDown" : "chevronRight"} size={13} />
                </Button>
              </Collapsible>
            )}
          </Each>
          {history().length === 0 && <Text testID="navigation-history-empty" class={`${EMPTY_TEXT} mx-1.5 mt-1 mb-2`}>{normalizedQuery() ? t("navigation.noMatchingSessions") : t("navigation.noSessions")}</Text>}
        </View>
      </Scroll>

      <View testID="navigation-footer" class="shrink-0 flex-row items-center gap-1 p-2">
        <Button testID="navigation-settings" class="h-8 min-w-0 flex-1 flex-row items-center gap-2 rounded-lg px-2 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:bg-accent selected:bg-accent selected:text-foreground" selected={props.settingsOpen ?? false} accessibilityLabel={t("navigation.settings")} tooltip={<Hint text={t("navigation.settings")} />} onPress={props.onOpenSettings}>
          <Icon name="settings" size={16} /><Text>{t("navigation.settings")}</Text>
        </Button>
        {props.updateHint && <Button testID="navigation-update-hint" class="h-7 max-w-[150px] shrink-0 flex-row items-center justify-center gap-1.5 rounded-lg bg-primary/10 px-2 text-[11px] text-primary hover:bg-primary/15 focus-visible:bg-primary/15 disabled:opacity-70" accessibilityLabel={updateLabel(props.updateHint)} disabled={props.updateHint.status === "checking" || props.updateHint.status === "downloading" || props.updateHint.status === "installing"} onPress={props.onUpdatePress}>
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

function NavigationSessionRow(props: SessionActions & {
  session: Session;
  selected: boolean;
  notice?: SessionNotice;
  projectName?: string;
  location: "project" | "history";
}) {
  const menuOpen = signal(false);
  const active = () => isActive(props.session.status);
  const notice = () => props.selected ? undefined : props.notice;
  const indicator = () => sessionIndicator(props.session.status, notice(), props.selected);
  const description = () => [props.projectName, sessionStatus(props.session.status), notice() ? sessionNoticeLabel(notice()!) : undefined].filter(Boolean).join(" · ");
  const rowId = () => `navigation-${props.location}-session-${props.session.id}`;
  return (
    <ActionMenu open={menuOpen()} onOpenChange={menuOpen.set} contextTrigger={(menu) => (
      <View class={`group h-[30px] shrink-0 flex-row items-center rounded-[10px] hover:bg-accent focus-within:bg-accent ${props.selected ? "bg-accent" : ""}`}>
        <Button testID={rowId()} class={`h-full min-w-0 flex-1 flex-row items-center gap-1.5 rounded-[10px] pl-2 pr-1 text-left text-xs focus-visible:bg-accent group-hover:text-foreground group-focus-within:text-foreground ${props.selected ? "text-accent-foreground" : "text-muted-foreground"}`} selected={props.selected} accessibilityState={{ current: props.selected ? "page" : false }} accessibilityLabel={props.session.title} accessibilityDescription={description()} tooltip={<Hint text={[props.projectName, props.session.title].filter(Boolean).join(" · ")} />} onPress={() => { props.onSelectSession(props.session.id); props.onAcknowledgeSession?.(props.session.id); }}>
          <AgentIcon backend={props.session.backend} size={15} />
          <Text class="min-w-0 flex-1 line-clamp-1">{props.session.title}</Text>
        </Button>
        {menu}
      </View>
    )} trigger={
      <Button testID={`${rowId()}-menu`} class={`${ICON_BUTTON} h-[25px] w-[25px] mr-1 ${indicator() || menuOpen() ? "" : ROW_ACTION}`} accessibilityLabel={t("navigation.sessionActions", { title: props.session.title })} accessibilityDescription={description()} tooltip={<Hint text={t("navigation.sessionActionsShort")} />}>
        {indicator() && !menuOpen() && <View testID={`${rowId()}-indicator`} class="h-[15px] w-[15px] items-center justify-center group-hover:hidden group-focus-within:hidden">
          {indicator() === "loading" ? <View testID={`${rowId()}-loading`}><Icon name="loader" size={15} class="animate-spin motion-reduce:animate-none" /></View> : <StatusDot testID={`${rowId()}-notice`} status={indicator()!} size={7} />}
        </View>}
        <Icon name="more" size={15} class={indicator() && !menuOpen() ? "hidden group-hover:flex group-focus-within:flex" : ""} />
      </Button>
    } items={[
      { testID: `${rowId()}-rename`, label: t("navigation.renameSession"), icon: "squarePen", onSelect: () => props.onRenameSession(props.session) },
      { testID: `${rowId()}-archive`, label: props.session.archived ? t("navigation.restoreSession") : t("navigation.archiveSession"), icon: props.session.archived ? "restore" : "archive", disabled: active(), tooltip: active() ? t("navigation.stopFirst") : undefined, onSelect: () => props.onArchiveSession(props.session) },
      { testID: `${rowId()}-delete`, label: t("navigation.deleteSession"), icon: "trash", destructive: true, disabled: active(), onSelect: () => props.onDeleteSession(props.session) },
    ]} />
  );
}
