import { cleanup, effect, Scroll, Text, View, type Signal, type ViewRef } from "nsh";
import { Button, Tab, Tabs, TitleBar } from "nsh/base";
import { AgentIcon, Icon, type IconName } from "../design/icons";
import { FOCUS, IconButton } from "../design/controls";
import { Hint } from "../design/hint";
import { StatusDot } from "../design/status-dot";
import { createTabOverflow, createTabReveal, TabOverflowMenu } from "../design/tab-overflow-menu";
import type { AgentCatalog, Session } from "../workbench";
import { SessionStatus, type SessionStatusProps } from "./status/session-status";
import { truncateTabTitle } from "./tabs";
import { t } from "../i18n";

export interface ResolvedWorkspaceTab {
  id: string;
  title: string;
  tooltip?: string;
  icon?: IconName;
  backend?: string;
  status?: string;
  showStatusDot?: boolean;
  active: boolean;
}

function WorkspaceTabIcon(props: {
  tab: ResolvedWorkspaceTab;
  dotBorderClass: string;
  statusTestID?: string;
}) {
  const isBusy = () => ["running", "awaitingApproval", "waiting-approval", "queued", "waiting-child", "stopping"].includes(props.tab.status ?? "");
  const showDot = () => Boolean(props.tab.showStatusDot || isBusy());
  return (
    <View class="relative h-4 w-4 shrink-0 items-center justify-center">
      {props.tab.backend
        ? <AgentIcon backend={props.tab.backend} size={14} />
        : <Icon name={props.tab.icon ?? "messageSquare"} size={14} />}
      {showDot() && (
        <View class={`absolute -right-0.5 -bottom-0.5 rounded-full border ${props.dotBorderClass}`}>
          <StatusDot testID={props.statusTestID} status={props.tab.status || "idle"} size={6} />
        </View>
      )}
    </View>
  );
}

function WorkspaceTabItem(props: {
  tab: ResolvedWorkspaceTab;
  onRef(node: ViewRef): void;
  onLayoutWidth(width: number): void;
  onCleanup(): void;
  onSelect(): void;
  onClose(): void;
}) {
  cleanup(props.onCleanup);
  const displayTitle = () => truncateTabTitle(props.tab.title);
  const closeLabel = () => t("workspace.tabs.close", { title: props.tab.title });
  return (
    <View
      ref={props.onRef}
      testID={`workspace-tab-item-${props.tab.id}`}
      onLayout={({ bounds }) => props.onLayoutWidth(bounds.size.width)}
      class={`group h-7 max-w-[180px] min-w-0 shrink-0 flex-row items-center rounded-[7px] border border-transparent pr-1 transition-colors ${props.tab.active ? "border-border bg-accent text-accent-foreground" : "text-muted-foreground hover:border-border hover:bg-hover hover:text-foreground focus-within:border-border focus-within:bg-hover focus-within:text-foreground"}`}
    >
      <Tab
        testID={`workspace-tab-${props.tab.id}`}
        selected={props.tab.active}
        accessibilityLabel={props.tab.title}
        tooltip={<Hint text={props.tab.tooltip ?? props.tab.title} />}
        class={`h-full min-w-0 flex-1 flex-row items-center gap-1.5 rounded-l-[7px] pl-2 pr-1 text-xs ${FOCUS}`}
        onPress={props.onSelect}
      >
        <WorkspaceTabIcon
          tab={props.tab}
          dotBorderClass={props.tab.active ? "border-accent" : "border-background group-hover:border-hover group-focus-within:border-hover"}
          statusTestID={`workspace-tab-status-${props.tab.id}`}
        />
        <Text class="min-w-0 flex-1 truncate text-center text-xs font-medium">{displayTitle()}</Text>
      </Tab>
      <Button
        testID={`workspace-tab-close-${props.tab.id}`}
        class={`h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-hover hover:text-foreground focus-visible:text-foreground ${props.tab.active ? "" : "opacity-70 group-hover:opacity-100 group-focus-within:opacity-100"} ${FOCUS}`}
        accessibilityLabel={closeLabel()}
        tooltip={<Hint text={closeLabel()} />}
        onPress={props.onClose}
      >
        <Icon name="close" size={12} />
      </Button>
    </View>
  );
}

export function WorkbenchHeader(props: {
  tabs: readonly ResolvedWorkspaceTab[];
  onSelectTab(id: string): void;
  onCloseTab(id: string): void;
  session?: Session;
  sidebarOpen: boolean;
  inspectorOpen: boolean;
  showSidebar(): void;
  showInspector(): void;
  statusOpen: Signal<boolean>;
  statusActions?: Omit<SessionStatusProps, "session" | "status" | "open">;
}) {
  const overflow = createTabOverflow({ buttonFootprint: 34 });
  const tabReveal = createTabReveal(overflow.overflowing);

  effect(() => {
    if (props.tabs.length === 0) overflow.clearContent();
  });

  effect(() => {
    const active = props.tabs.find((tab) => tab.active)?.id;
    tabReveal.revealActive(active);
  });

  return (
    <TitleBar testID="workspace-tab-strip" class="relative h-11 min-w-0 shrink-0 bg-transparent">
      <View class={`min-w-0 flex-1 flex-row items-center gap-1.5 pr-2 ${props.sidebarOpen ? "pl-3" : "pl-10"}`}>
        <If when={props.tabs.length > 0} else={<View class="min-w-0 flex-1" />}>
          <Scroll
            horizontal
            scrollbar={false}
            class="min-w-0 flex-1"
            contentClass="flex-row items-center gap-1 pr-2"
            onLayout={({ bounds }) => overflow.onViewportLayout(bounds.size.width)}
          >
            <Tabs
              testID="workspace-tabs"
              orientation="horizontal"
              accessibilityLabel={t("workspace.tabs.label")}
              class="flex-row items-center gap-1"
              onLayout={({ bounds }) => overflow.onContentLayout(bounds.size.width)}
            >
              <Each of={props.tabs} key={(tab) => tab.id}>
                {(tab) => (
                  <WorkspaceTabItem
                    tab={tab()}
                    onRef={(node) => tabReveal.register(tab().id, node)}
                    onLayoutWidth={(width) => tabReveal.onTabLayout(tab().id, width)}
                    onCleanup={() => tabReveal.unregister(tab().id)}
                    onSelect={() => props.onSelectTab(tab().id)}
                    onClose={() => props.onCloseTab(tab().id)}
                  />
                )}
              </Each>
            </Tabs>
          </Scroll>
        </If>
        <If when={props.tabs.length > 0 && overflow.overflowing()}>
          <TabOverflowMenu
            testID="workspace-tabs-overflow"
            itemTestID={(id) => `workspace-tab-overflow-item-${id}`}
            label={t("workspace.tabs.allTabs")}
            items={props.tabs}
            renderIcon={(tab) => <WorkspaceTabIcon tab={tab} dotBorderClass={tab.active ? "border-accent" : "border-popover"} />}
            onSelect={(id) => {
              tabReveal.select(id, () => props.onSelectTab(id), "center");
            }}
          />
        </If>
        <If when={!!props.session}>
          <If when={!!props.session?.archived}>
            <Text class="shrink-0 text-xs text-muted-foreground">{t("workspace.header.archivedReadOnly")}</Text>
          </If>
          <If when={!!props.statusActions}>
            <SessionStatus {...props.statusActions!} session={props.session!} open={props.statusOpen} />
          </If>
        </If>
        {!props.inspectorOpen && (
          <IconButton testID="toggle-inspector" label={t("workspace.header.expandInspector")} expanded={false} icon="panelRightOpen" onPress={props.showInspector} />
        )}
      </View>
      {!props.sidebarOpen && (
        <View class="absolute left-2 top-2">
          <IconButton testID="toggle-sidebar" label={t("workspace.header.expandSidebar")} icon="panelLeftOpen" onPress={props.showSidebar} />
        </View>
      )}
    </TitleBar>
  );
}

export function EmptySessionPrompt(props: { catalog: AgentCatalog; projectName?: string }) {
  return (
    <View testID="empty-state" class="flex-1 items-center justify-center px-8 py-16">
      <View class="w-full max-w-[540px] items-center gap-5">
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" class="flex-row items-center justify-center gap-3">
          {props.catalog.backends.map((backend) => (
            <View class="h-9 w-9 items-center justify-center rounded-xl border border-border bg-muted-surface">
              <AgentIcon backend={backend.id} size={19} />
            </View>
          ))}
        </View>
        <Text class="text-[26px] font-medium leading-tight text-center">
          {props.projectName ? t("workspace.header.emptyPrompt", { project: props.projectName }) : t("workspace.header.emptyPromptNoProject")}
        </Text>
      </View>
    </View>
  );
}
