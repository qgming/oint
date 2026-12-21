import { Text, View, type Signal } from "nsh";
import { TitleBar } from "nsh/base";
import { AgentIcon, Icon } from "../design/icons";
import { IconButton } from "../design/controls";
import type { AgentCatalog, Session } from "../workbench";
import { SessionStatus, type SessionStatusProps } from "./status/session-status";
import { t } from "../i18n";

export function WorkbenchHeader(props: {
  projectName?: string;
  session?: Session;
  sidebarOpen: boolean;
  inspectorOpen: boolean;
  showSidebar(): void;
  showInspector(): void;
  statusOpen: Signal<boolean>;
  statusActions?: Omit<SessionStatusProps, "session" | "status" | "open">;
}) {
  return <TitleBar class="relative h-11 min-w-0 shrink-0"><View class={`min-w-0 flex-1 flex-row items-center gap-2 pr-2 ${props.sidebarOpen ? "pl-4" : "pl-10"}`}>
    <Text class="max-w-[38%] text-[13px] font-medium line-clamp-1">{props.projectName ?? "Oint"}</Text>
    <If when={!!props.session}>
      <Icon name="chevronRight" size={13} class="text-muted-foreground" />
      <Text class="min-w-0 flex-1 text-[13px] font-medium line-clamp-1">{props.session!.title}</Text>
      <If when={!!props.session?.archived}><Text class="text-xs text-muted-foreground">{t("workspace.header.archivedReadOnly")}</Text></If>
      <If when={!!props.statusActions}><SessionStatus {...props.statusActions!} session={props.session!} open={props.statusOpen} /></If>
    </If>
    <If when={!props.session}><View class="flex-1" /></If>
    {!props.inspectorOpen && <IconButton testID="toggle-inspector" label={t("workspace.header.expandInspector")} expanded={false} icon="panelRightOpen" onPress={props.showInspector} />}
  </View>{!props.sidebarOpen && <View class="absolute left-2 top-2"><IconButton testID="toggle-sidebar" label={t("workspace.header.expandSidebar")} icon="panelLeftOpen" onPress={props.showSidebar} /></View>}</TitleBar>;
}

export function EmptySessionPrompt(props: { catalog: AgentCatalog; projectName?: string }) {
  return <View testID="empty-state" class="flex-1 items-center justify-center px-8 py-16">
    <View class="w-full max-w-[540px] items-center gap-5">
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" class="flex-row items-center justify-center gap-3">
        {props.catalog.backends.map((backend) => <View class="h-9 w-9 items-center justify-center rounded-xl border border-border bg-muted/50">
          <AgentIcon backend={backend.id} size={19} />
        </View>)}
      </View>
      <Text class="text-[26px] font-medium leading-tight text-center">{props.projectName ? t("workspace.header.emptyPrompt", { project: props.projectName }) : t("workspace.header.emptyPromptNoProject")}</Text>
    </View>
  </View>;
}
