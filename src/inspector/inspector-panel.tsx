import { cleanup, computed, effect, linkedSignal, Scroll, signal, Text, untracked, View, type ViewRef } from "nsh";
import { Button, Menu, Tab, Tabs, TitleBar } from "nsh/base";
import { Icon, type IconName } from "../design/icons";
import { StatusDot } from "../design/status-dot";
import { sessionNoticeLabel, type SessionNotice } from "../navigation/notices";
import { FOCUS, IconButton, ICON_BUTTON, MENU as MENU_POPUP, OUTLINE_BUTTON } from "../design/controls";
import { ActionMenuItem } from "../design/action-menu";
import { createTabOverflow, createTabReveal, TabOverflowMenu } from "../design/tab-overflow-menu";
import type { CollaborationAgent } from "../collaboration/types";
import type { NativeAgent } from "../collaboration/native/types";
import { SideConversation } from "../conversation/side-conversation";
import { t } from "../i18n";
import type { AgentCatalog, Project, Session } from "../workbench";
import { GitSurface } from "./git/git-surface";
import { FilesSurface, type InspectorFilesProps } from "./files-surface";
import { CodeIndexSurface } from "./code-index-surface";
import { AgentsSurface } from "./agents-surface";
import { TeamSurface } from "./team/team-surface";
import { TerminalSurface } from "./terminal-surface";
import { Hint } from "../design/hint";
import { InspectorEmptyState } from "./empty-state";
import { canOpenSideSession } from "./side-session";

export const INSPECTOR_SURFACES = ["files", "git", "index", "side-session", "agents", "team"] as const;
export type InspectorSurface = typeof INSPECTOR_SURFACES[number];
export type InspectorPanelSurface = InspectorSurface;
export type InspectorView = InspectorSurface;
export type InspectorPanelId = InspectorView | "menu";
export type InspectorLanguage = "zh" | "en";

interface TerminalTab {
  id: string;
  index: number;
  cwd: string;
}

export interface InspectorPanelProps extends InspectorFilesProps {
  open: () => boolean;
  panel: () => InspectorPanelId;
  surfaces: () => readonly InspectorView[];
  onOpenChange: (open: boolean) => void;
  onPanelChange: (panel: InspectorPanelId) => void;
  onSurfacesChange: (surfaces: InspectorView[]) => void;
  language?: () => InspectorLanguage;

  projects?: () => readonly Project[];
  session: () => Session | null | undefined;
  catalog?: () => AgentCatalog | null | undefined;
  sessions?: () => readonly Session[];
  selectedAgentId?: () => string;
  agentSelectionVersion?: () => number;
  onSelectSession?: (id: string) => void;
  onOpenAgentTab?: (agent: CollaborationAgent) => void;
  onOpenNativeAgentTab?: (agent: NativeAgent) => void;
  sideSession?: () => Session | null | undefined;
  sideNotice?: () => SessionNotice | undefined;
  sideBusy?: () => boolean;
  sideError?: () => string;
  onOpenSideConversation?: () => void;
  onViewedSideSession?: (id: string | undefined) => void;
  onOpenSideFiles?: (projectId: string) => void;
  onOpenSideGit?: (projectId: string) => void;
  onInspectSideAgent?: (id: string) => void;
}

export default InspectorPanel;

const COPY = {
  zh: {
    openSurface: "打开侧栏内容", addSurface: "选择侧栏内容", openSurfaces: "已打开的内容", allTabs: "所有标签页",
    files: "文件", git: "Git", index: "代码索引", agents: "子智能体", team: "蜂群", terminal: "终端",
    close: "关闭", inspector: "右侧栏", collapse: "收起右侧栏", unavailable: "当前版本尚未接入此功能",
  },
  en: {
    openSurface: "Open a surface", addSurface: "Choose sidebar content", openSurfaces: "Open surfaces", allTabs: "All tabs",
    files: "Files", git: "Git", index: "Code Index", agents: "Subagents", team: "Swarm", terminal: "Terminal",
    close: "Close", inspector: "Right sidebar", collapse: "Collapse right sidebar", unavailable: "This feature is not connected in the current version.",
  },
};

const SURFACE_ICON_NAMES: Record<InspectorView, IconName> = {
  files: "inspectorFiles", git: "git", index: "inspectorIndex", "side-session": "messageSquare", agents: "inspectorAgents",
  team: "inspectorTeam",
};

function SurfaceIcon(props: { surface: InspectorView; size: number }) {
  return <Icon name={SURFACE_ICON_NAMES[props.surface]} size={props.size} />;
}

/**
 * Electron-matched right-sidebar tab item:
 * - On hover or focus-within, the leading surface icon fades out and a close (X) button overlays the exact left icon slot.
 * - Keeps tab width completely stable with zero layout shift.
 */
function InspectorTabItem(props: {
  id: string;
  label: string;
  notice?: SessionNotice;
  closeLabel: string;
  icon: IconName;
  active: boolean;
  onRef(node: ViewRef): void;
  onLayoutWidth(width: number): void;
  onCleanup(): void;
  onSelect(): void;
  onClose(): void;
}) {
  cleanup(props.onCleanup);
  return (
    <View
      ref={props.onRef}
      testID={`inspector-tab-item-${props.id}`}
      onLayout={({ bounds }) => props.onLayoutWidth(bounds.size.width)}
      class={`group relative h-7 max-w-[168px] min-w-0 shrink-0 flex-row items-center rounded-[7px] border border-transparent transition-colors ${props.active ? "border-border bg-accent text-accent-foreground" : "text-muted-foreground hover:border-border hover:bg-hover hover:text-foreground focus-within:border-border focus-within:bg-hover focus-within:text-foreground"}`}
    >
      <Tab
        testID={`inspector-tab-${props.id}`}
        selected={props.active}
        accessibilityLabel={props.label}
        accessibilityDescription={props.notice ? sessionNoticeLabel(props.notice) : undefined}
        tooltip={<Hint text={props.label} />}
        class={"h-full min-w-0 flex-row items-center gap-1.5 rounded-[7px] px-2 text-xs " + FOCUS}
        onPress={props.onSelect}
      >
        <View class="h-4 w-4 shrink-0 items-center justify-center opacity-100 group-hover:opacity-0 group-focus-within:opacity-0">
          <Icon name={props.icon} size={14} />
        </View>
        <Text class="min-w-0 truncate text-xs">{props.label}</Text>
        {props.notice && <StatusDot testID={"inspector-tab-" + props.id + "-notice"} status={props.notice} />}
      </Tab>
      <Button
        testID={`inspector-close-${props.id}`}
        class={"absolute top-1 left-1.5 h-5 w-5 items-center justify-center rounded text-muted-foreground opacity-0 hover:bg-hover hover:text-foreground focus-visible:bg-hover focus-visible:text-foreground focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 " + FOCUS}
        accessibilityLabel={props.closeLabel}
        tooltip={<Hint text={props.closeLabel} />}
        onPress={props.onClose}
      >
        <Icon name="close" size={12} />
      </Button>
    </View>
  );
}

export function InspectorPanel(props: InspectorPanelProps) {
  const text = () => COPY[props.language?.() ?? "zh"];
  const surfaceLabel = (surface: InspectorView) => surface === "side-session" ? t("projectBoardShell.side.title") : text()[surface];
  const surfaceNotice = (surface: InspectorView) => surface === "side-session" ? props.sideNotice?.() : undefined;
  const terminals = signal<TerminalTab[]>([]);
  const activeTerminal = linkedSignal<string | null>(() => {
    props.panel();
    return null;
  });
  let terminalSequence = 0;

  const opened = (): InspectorView[] => {
    const result = [...new Set(props.surfaces())];
    const active = props.panel();
    if (active !== "menu" && !result.includes(active)) result.push(active);
    return result;
  };
  const totalTabCount = () => opened().length + terminals().length;
  const supported = (surface: InspectorView) => INSPECTOR_SURFACES.includes(surface);

  const choose = (surface: InspectorView) => {
    if (!supported(surface)) return;
    const next = opened();
    if (!next.includes(surface)) next.push(surface);
    props.onSurfacesChange(next);
    props.onPanelChange(surface);
    props.onOpenChange(true);
    if (surface === "side-session" && canOpenSideSession(props.session()) && !props.sideSession?.() && !props.sideBusy?.()) {
      props.onOpenSideConversation?.();
    }
  };

  const openTerminal = () => {
    terminalSequence += 1;
    const id = `t-${terminalSequence}`;
    const cwd = props.project()?.path ?? "";
    terminals.update((items) => [...items, { id, index: terminalSequence, cwd }]);
    activeTerminal.set(id);
    props.onOpenChange(true);
  };

  const closeSurface = (surface: InspectorView) => {
    const remainingCount = totalTabCount() - 1;
    const next = opened().filter((item) => item !== surface);
    props.onSurfacesChange(next);
    if (activeTerminal() === null && props.panel() === surface) {
      if (next.length > 0) {
        props.onPanelChange(next[next.length - 1]);
      } else if (terminals().length > 0) {
        props.onPanelChange("menu");
        activeTerminal.set(terminals()[terminals().length - 1].id);
      } else {
        props.onPanelChange("menu");
      }
    }
    if (remainingCount <= 0) {
      props.onOpenChange(false);
    }
  };

  const closeTerminal = (id: string) => {
    const list = terminals();
    const index = list.findIndex((item) => item.id === id);
    const nextTerminals = list.filter((item) => item.id !== id);
    terminals.set(nextTerminals);
    if (activeTerminal() === id) {
      const replacement = nextTerminals[Math.min(Math.max(index, 0), Math.max(nextTerminals.length - 1, 0))];
      if (replacement) {
        activeTerminal.set(replacement.id);
      } else {
        activeTerminal.set(null);
        const surfaces = opened();
        if (props.panel() === "menu" && surfaces.length > 0) {
          props.onPanelChange(surfaces[surfaces.length - 1]);
        }
      }
    }
    if (opened().length + nextTerminals.length <= 0) {
      props.onOpenChange(false);
    }
  };

  const viewingTerminal = () => activeTerminal() !== null && terminals().some((item) => item.id === activeTerminal());
  const viewedSideSession = computed(() => props.open() && props.panel() === "side-session" && !viewingTerminal() && props.catalog?.()
    ? props.sideSession?.()?.id : undefined);
  effect(() => {
    const id = viewedSideSession();
    untracked(() => props.onViewedSideSession?.(id));
  });
  cleanup(() => props.onViewedSideSession?.(undefined));
  const sessionProject = () => props.projects?.().find((p) => p.id === props.session()?.projectId) ?? props.project();
  const overflow = createTabOverflow({ buttonFootprint: 32, reservedWidth: 32 });
  const tabReveal = createTabReveal(() => props.open() && overflow.overflowing());

  const activeInspectorTabId = (): string | null => {
    const term = activeTerminal();
    if (term !== null && terminals().some((item) => item.id === term)) return `terminal-${term}`;
    const current = props.panel();
    return current !== "menu" ? current : null;
  };

  const overflowTabs = () => [
    ...opened().map((surface) => ({
      id: surface as string,
      title: surfaceLabel(surface),
      icon: SURFACE_ICON_NAMES[surface],
      active: !viewingTerminal() && props.panel() === surface,
    })),
    ...terminals().map((item) => ({
      id: `terminal-${item.id}`,
      title: `${text().terminal} ${item.index}`,
      icon: "inspectorTerminal" as IconName,
      active: activeTerminal() === item.id,
    })),
  ];

  effect(() => {
    if (totalTabCount() === 0) overflow.clearContent();
  });

  effect(() => {
    if (!props.open()) return;
    tabReveal.revealActive(activeInspectorTabId());
  });

  return (
    <View
      testID={props.open() ? "inspector-panel" : undefined}
      role="region"
      accessibilityLabel={text().inspector}
      class="min-h-0 min-w-0 flex-1 flex-col bg-sidebar text-foreground"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !viewingTerminal()) {
          props.onOpenChange(false);
        }
      }}
    >
      <TitleBar testID={props.open() ? "inspector-tab-strip" : undefined} class="h-11 min-w-0 shrink-0 bg-sidebar">
        <View testID={props.open() ? "inspector-header" : undefined} class="min-w-0 flex-1 flex-row items-center gap-1 px-2">
          <View
            class="min-w-0 flex-1 flex-row items-center gap-1"
            onLayout={({ bounds }) => overflow.onViewportLayout(bounds.size.width)}
          >
            {totalTabCount() > 0 && (
              <Scroll horizontal scrollbar={false} class="min-w-0 shrink" contentClass="flex-row items-center">
                <Tabs
                  testID="inspector-tabs"
                  orientation="horizontal"
                  accessibilityLabel={text().openSurfaces}
                  class="flex-row items-center gap-1"
                  onLayout={({ bounds }) => overflow.onContentLayout(bounds.size.width)}
                >
                  <Each of={opened()} key={(surface) => surface}>
                    {(surface) => (
                      <InspectorTabItem
                        id={surface()}
                        label={surfaceLabel(surface())}
                        notice={surfaceNotice(surface())}
                        closeLabel={`${text().close}: ${surfaceLabel(surface())}`}
                        icon={SURFACE_ICON_NAMES[surface()]}
                        active={!viewingTerminal() && props.panel() === surface()}
                        onRef={(node) => tabReveal.register(surface(), node)}
                        onLayoutWidth={(width) => tabReveal.onTabLayout(surface(), width)}
                        onCleanup={() => tabReveal.unregister(surface())}
                        onSelect={() => choose(surface())}
                        onClose={() => closeSurface(surface())}
                      />
                    )}
                  </Each>
                  <Each of={terminals()} key={(item) => item.id}>
                    {(item) => {
                      const label = `${text().terminal} ${item().index}`;
                      const tabId = `terminal-${item().id}`;
                      return (
                        <InspectorTabItem
                          id={tabId}
                          label={label}
                          closeLabel={`${text().close}: ${label}`}
                          icon="inspectorTerminal"
                          active={activeTerminal() === item().id}
                          onRef={(node) => tabReveal.register(tabId, node)}
                          onLayoutWidth={(width) => tabReveal.onTabLayout(tabId, width)}
                          onCleanup={() => tabReveal.unregister(tabId)}
                          onSelect={() => { activeTerminal.set(item().id); }}
                          onClose={() => closeTerminal(item().id)}
                        />
                      );
                    }}
                  </Each>
                </Tabs>
              </Scroll>
            )}
            <Menu
              presentation="popover"
              placement="bottom"
              align="start"
              offset={8}
              defaultOpen={false}
              popupClass={MENU_POPUP}
              trigger={
                <Button testID="inspector-add-surface" class={ICON_BUTTON} accessibilityLabel={text().addSurface} tooltip={<Hint text={text().addSurface} />}>
                  <Icon name="plus" size={16} />
                </Button>
              }
            >
              <Each of={INSPECTOR_SURFACES} key={(surface) => surface}>
                {(surface) => (
                  <ActionMenuItem
                    testID={`inspector-add-${surface()}`}
                    disabled={!supported(surface())}
                    presentation={{
                      label: surfaceLabel(surface()),
                      icon: SURFACE_ICON_NAMES[surface()],
                      trailing: surfaceNotice(surface())
                        ? <StatusDot testID="inspector-add-side-notice" status={surfaceNotice(surface())!} />
                        : opened().includes(surface()) ? <Icon name="check" size={13} class="shrink-0 text-muted-foreground" /> : undefined,
                    }}
                    onSelect={() => choose(surface())}
                  />
                )}
              </Each>
              <ActionMenuItem
                testID="inspector-add-terminal"
                presentation={{ label: text().terminal, icon: "inspectorTerminal" }}
                onSelect={openTerminal}
              />
            </Menu>
          </View>
          <If when={totalTabCount() > 0 && overflow.overflowing()}>
            <TabOverflowMenu
              testID={props.open() ? "inspector-tabs-overflow" : undefined}
              itemTestID={(id) => `inspector-tab-overflow-item-${id}`}
              label={text().allTabs}
              items={overflowTabs()}
              renderIcon={(item) => <Icon name={item.icon} size={14} />}
              onSelect={(id) => {
                tabReveal.select(id, () => {
                  if (id.startsWith("terminal-")) {
                    activeTerminal.set(id.slice("terminal-".length));
                  } else {
                    choose(id as InspectorView);
                  }
                }, "center");
              }}
            />
          </If>
          <IconButton
            testID={props.open() ? "toggle-inspector" : ""}
            icon="panelRightClose"
            expanded
            label={text().collapse}
            onPress={() => props.onOpenChange(false)}
          />
        </View>
      </TitleBar>
      <View testID={props.open() ? "inspector-surface" : undefined} class="ml-[2.5px] mr-[5px] mt-0 mb-[5px] min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-background">

      {!viewingTerminal() && props.panel() === "menu" ? (
        <Scroll testID="inspector-chooser" class="min-h-0 min-w-0 flex-1" contentClass="grow items-center justify-start px-6 pt-6 pb-2">
          <View class="mx-auto w-full max-w-[440px] gap-3">
            <Each of={INSPECTOR_SURFACES} key={(surface) => surface}>
              {(surface) => (
                <Button
                  testID={`inspector-choose-${surface()}`}
                  disabled={!supported(surface())}
                  accessibilityDescription={surfaceNotice(surface()) ? sessionNoticeLabel(surfaceNotice(surface())!) : undefined}
                  tooltip={<Hint text={supported(surface()) ? undefined : text().unavailable} />}
                  class={"min-h-10 w-full flex-row items-center gap-3 rounded-xl border border-border bg-panel-surface px-[9px] py-[9px] text-left text-foreground hover:bg-hover focus-visible:bg-hover disabled:opacity-50 " + FOCUS}
                  onPress={() => choose(surface())}
                >
                  <SurfaceIcon surface={surface()} size={18} />
                  <Text class="flex-1 text-[13px]">{surfaceLabel(surface())}</Text>
                  <If when={surfaceNotice(surface())}>{(notice) => <StatusDot testID="inspector-choose-side-notice" status={notice()} />}</If>
                  <Icon name="chevronRight" size={14} class="text-muted-foreground" />
                </Button>
              )}
            </Each>
            <Button
              testID="inspector-choose-terminal"
              class={"min-h-10 w-full flex-row items-center gap-3 rounded-xl border border-border bg-panel-surface px-[9px] py-[9px] text-left text-foreground hover:bg-hover focus-visible:bg-hover " + FOCUS}
              onPress={openTerminal}
            >
              <Icon name="inspectorTerminal" size={18} />
              <Text class="flex-1 text-[13px]">{text().terminal}</Text>
              <Icon name="chevronRight" size={14} class="text-muted-foreground" />
            </Button>
          </View>
        </Scroll>
      ) : null}

      {!viewingTerminal() && props.panel() !== "menu" ? (
        <View role="tabpanel" accessibilityLabel={surfaceLabel(props.panel() as InspectorView)} class="min-h-0 min-w-0 flex-1">
          {props.panel() === "files" ? <FilesSurface inspector={props} language={props.language} />
            : props.panel() === "git" ? <GitSurface project={sessionProject()} />
            : props.panel() === "index" ? <CodeIndexSurface project={sessionProject()} />
            : props.panel() === "side-session" ? <SideSurface inspector={props} />
            : props.panel() === "agents" ? <AgentsSurface session={props.session()} projects={props.projects?.()} language={props.language?.()} selectedAgentId={props.selectedAgentId?.()} selectionVersion={props.agentSelectionVersion?.()} onOpenAgentTab={props.onOpenAgentTab} onOpenNativeAgentTab={props.onOpenNativeAgentTab} />
            : props.panel() === "team" ? <TeamSurface session={props.session()} catalog={props.catalog?.()} sessions={props.sessions?.()} projects={props.projects?.()} language={props.language?.()} onSelectSession={props.onSelectSession} onOpenAgentTab={props.onOpenAgentTab} />
            : <Scroll class="min-h-0 flex-1" contentClass="grow items-center justify-center p-6"><Text class="text-xs text-muted-foreground">{text().unavailable}</Text></Scroll>}
        </View>
      ) : null}

      <Each of={terminals()} key={(item) => item.id}>
        {(item) => (
          <View
            role="tabpanel"
            accessibilityLabel={`${text().terminal} ${item().index}`}
            class={activeTerminal() === item().id ? "min-h-0 min-w-0 flex-1" : "hidden"}
          >
            <TerminalSurface
              id={item().id}
              cwd={item().cwd}
              visible={props.open() && activeTerminal() === item().id}
            />
          </View>
        )}
      </Each>
      </View>
    </View>
  );
}

function SideSurface(props: { inspector: InspectorPanelProps }) {
  const inspector = props.inspector;
  const session = () => inspector.sideSession?.();
  const catalog = () => inspector.catalog?.();
  const opening = () => inspector.sideBusy?.() || (session() && !catalog());
  const message = () => {
    if (!canOpenSideSession(inspector.session())) return t("projectBoardShell.side.chooseSession");
    if (opening()) return t("projectBoardShell.side.opening");
    return inspector.sideError?.() || t("projectBoardShell.side.title");
  };
  return (
    <If when={!!session() && !!catalog()} else={
      <InspectorEmptyState testID="inspector-side-empty" icon="messageSquare" message={message()} liveRegion="polite">
        {canOpenSideSession(inspector.session()) && !opening() && (
          <Button testID="inspector-side-open" class={OUTLINE_BUTTON} onPress={inspector.onOpenSideConversation}>
            {t("projectBoardShell.side.open")}
          </Button>
        )}
      </InspectorEmptyState>
    }>
      <SideConversation session={session()!} catalog={catalog()!} readonlyPermission onEscape={() => inspector.onOpenChange(false)}
        project={inspector.projects?.().find((project) => project.id === session()?.projectId)}
        onOpenFiles={(id) => inspector.onOpenSideFiles?.(id)} onOpenGit={(id) => inspector.onOpenSideGit?.(id)}
        onInspectAgent={inspector.onInspectSideAgent} />
    </If>
  );
}
