import { Text, View } from "nsh";
import { Button } from "nsh/base";
import { FOCUS } from "../design/controls";
import { Icon, type IconName } from "../design/icons";
import { t } from "../i18n";

export interface EmptyWorkspaceAction {
  id: string;
  icon: IconName;
  label: string;
  shortcut: string;
  onPress(): void;
}

export function EmptyWorkspaceScreen(props: {
  onNewSession(): void;
  onAddProject(): void;
  onSearchSessions(): void;
  onToggleSidebar(): void;
  onToggleInspector(): void;
  onOpenSettings(): void;
}) {
  const actions = (): EmptyWorkspaceAction[] => [
    { id: "new-session", icon: "squarePen", label: t("workspace.empty.newSession"), shortcut: "Ctrl+N", onPress: props.onNewSession },
    { id: "add-project", icon: "folderPlus", label: t("workspace.empty.addProject"), shortcut: "Ctrl+O", onPress: props.onAddProject },
    { id: "search-sessions", icon: "search", label: t("workspace.empty.searchSessions"), shortcut: "Ctrl+Shift+F", onPress: props.onSearchSessions },
    { id: "toggle-sidebar", icon: "panelLeft", label: t("workspace.empty.toggleSidebar"), shortcut: "Ctrl+B", onPress: props.onToggleSidebar },
    { id: "toggle-inspector", icon: "panelRight", label: t("workspace.empty.toggleInspector"), shortcut: "Ctrl+Shift+B", onPress: props.onToggleInspector },
    { id: "open-settings", icon: "settings", label: t("workspace.empty.openSettings"), shortcut: "Ctrl+,", onPress: props.onOpenSettings },
  ];

  return (
    <View testID="empty-state" class="min-h-0 min-w-0 flex-1 items-center justify-center bg-background px-6">
      <View testID="empty-workspace-actions" class="w-full max-w-[330px] gap-1">
        {actions().map((item) => (
          <Button
            testID={`empty-action-${item.id}`}
            class={`group h-9 w-full flex-row items-center gap-3 rounded-lg px-3 text-left transition-colors hover:bg-accent/70 focus-visible:bg-accent ${FOCUS}`}
            onPress={item.onPress}
          >
            <Icon name={item.icon} size={15} class="text-muted-foreground/80 group-hover:text-foreground" />
            <Text class="min-w-0 flex-1 truncate text-[13px] text-muted-foreground group-hover:text-foreground">
              {item.label}
            </Text>
            <View class="shrink-0 rounded-[5px] border border-border/70 bg-muted/90 px-1.5 py-0.5">
              <Text class="font-mono text-[11px] leading-none text-muted-foreground">
                {item.shortcut}
              </Text>
            </View>
          </Button>
        ))}
      </View>
    </View>
  );
}
