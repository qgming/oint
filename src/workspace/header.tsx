import { Text, View, type Signal } from "nsh";
import { Button, TitleBar } from "nsh/base";
import { AgentIcon, Icon } from "../design/icons";
import { IconButton } from "../design/controls";
import { backendLabel } from "../configuration";
import type { AgentCatalog, Session } from "../workbench";
import { SessionStatus, type SessionStatusProps } from "./status/session-status";

export function WorkbenchHeader(props: {
  projectName?: string;
  session?: Session;
  status?: string | null;
  sidebarOpen: boolean;
  inspectorOpen: boolean;
  showSidebar(): void;
  showInspector(): void;
  statusOpen: Signal<boolean>;
  statusActions?: Omit<SessionStatusProps, "session" | "status" | "open">;
}) {
  return <TitleBar class="relative h-11 min-w-0 shrink-0"><View class={`min-w-0 flex-1 flex-row items-center gap-2 pr-2 ${props.sidebarOpen ? "pl-4" : "pl-10"}`}>
    <Text class="max-w-[38%] text-[13px] font-medium line-clamp-1">{props.projectName ?? "Oint"}</Text>
    {props.session && <>
      <Icon name="chevronRight" size={13} class="text-muted-foreground" />
      <Text class="min-w-0 flex-1 text-[13px] font-medium line-clamp-1">{props.session.title}</Text>
      {props.session.archived && <Text class="text-xs text-muted-foreground">已归档会话为只读</Text>}
      {props.statusActions && <SessionStatus {...props.statusActions} session={props.session} status={props.status} open={props.statusOpen} />}
    </>}
    {!props.session && <View class="flex-1" />}
    {!props.inspectorOpen && <IconButton testID="toggle-inspector" label="展开右侧栏" expanded={false} icon="panelRightOpen" onPress={props.showInspector} />}
  </View>{!props.sidebarOpen && <View class="absolute left-2 top-2"><IconButton testID="toggle-sidebar" label="展开侧边栏" icon="panelLeftOpen" onPress={props.showSidebar} /></View>}</TitleBar>;
}

export function Welcome(props: { catalog: AgentCatalog; onAdd(): void }) {
  return <View testID="empty-state" class="min-h-0 flex-1 items-center justify-center px-8">
    <View class="w-full max-w-[540px] items-center">
      <Icon name="brain" size={30} class="mb-7 text-foreground" />
      <Text class="mb-3 text-[30px] font-semibold leading-tight text-center">从一个项目开始</Text>
      <Text class="max-w-[420px] text-center text-sm leading-6 text-muted-foreground">打开本地文件夹，在同一处与 Claude Code、Codex、Pi、Antigravity 和 OpenCode 工作。</Text>
      <Button testID="open-project" class="mt-7 min-h-9 flex-row items-center gap-2 rounded-lg bg-primary px-4 text-sm text-primary-foreground hover:opacity-90" onPress={props.onAdd}>
        <Icon name="folderOpen" size={16} /><Text>添加项目</Text>
      </Button>
      <View class="mt-7 flex-row flex-wrap justify-center gap-x-5 gap-y-2">
        {props.catalog.backends.map((backend) => <View class="flex-row items-center gap-1.5">
          <AgentIcon backend={backend.id} size={16} /><Text class="text-[11px] text-muted-foreground">{backendLabel(backend.id)}</Text>
        </View>)}
      </View>
    </View>
  </View>;
}
