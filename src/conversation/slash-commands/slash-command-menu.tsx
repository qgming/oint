import { computed, Text, View } from "nsh";
import { Button, Command, type CommandRef } from "nsh/base";
import { backendLabel } from "../../configuration";
import { FOCUS } from "../../design/controls";
import { AgentIcon, Icon } from "../../design/icons";
import type { useSlashCommands } from "./use-slash-commands";
import { Hint } from "../../design/hint";

interface SlashCommandMenuProps {
  backend: string;
  picker: ReturnType<typeof useSlashCommands>;
  executingDisabled: boolean;
  onSelect(name: string, execute?: boolean): void;
  onDismiss(): void;
  onRef(ref: CommandRef): void;
}

export function SlashCommandMenu(props: SlashCommandMenuProps) {
  const byName = computed(() => new Map(props.picker.commands().map((command) => [command.name, command])));
  const items = computed(() => props.picker.commands().map((command) => ({
    id: command.name, label: "/" + command.name, disabled: props.picker.pending(),
  })));
  return (
    <View testID="slash-command-menu" class="mb-2 overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-sm">
      <View class="min-h-9 flex-row items-center gap-2 border-b border-border px-3 py-1.5">
        <AgentIcon backend={props.backend} size={15} />
        <Text class="min-w-0 flex-1 text-xs font-medium">{backendLabel(props.backend)} 指令</Text>
        <Button testID="slash-command-refresh" class={`h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent disabled:opacity-40 ${FOCUS}`}
          accessibilityLabel="刷新 CLI 指令" tooltip={<Hint text="重新读取 CLI 指令" />} disabled={props.picker.pending()} onPress={() => { void props.picker.refresh(); }}>
          <Icon name="refresh" size={13} class={props.picker.pending() ? "animate-spin motion-reduce:animate-none" : ""} />
        </Button>
        <Button testID="slash-command-close" class={`h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent ${FOCUS}`}
          accessibilityLabel="关闭 CLI 指令" tooltip={<Hint text="关闭（Esc）" />} onPress={props.onDismiss}>
          <Icon name="close" size={13} />
        </Button>
      </View>
      {props.picker.pending() && <Text testID="slash-command-loading" class="px-3 py-2 text-xs text-muted-foreground" accessibilityLiveRegion="polite">正在读取 CLI 指令…</Text>}
      {!!props.picker.error() && <Text testID="slash-command-error" class="px-3 py-2 text-xs text-destructive" accessibilityLiveRegion="polite">{props.picker.error()}</Text>}
      <Command
        testID="slash-command-list"
        ref={props.onRef}
        items={items()}
        searchable={false}
        filterable={false}
        loading={props.picker.pending()}
        accessibilityLabel="当前 CLI 可执行的指令"
        listClass="max-h-60"
        itemClass="group mx-1 rounded-md px-2 py-2 focus:bg-accent hover:bg-accent disabled:opacity-40"
        renderItem={(entry) => {
          const command = () => byName().get(entry.id);
          return <View testID={"slash-command-" + entry.id} class="min-w-0 gap-0.5">
            <View class="min-w-0 flex-row items-center gap-2">
              <Text class="shrink-0 text-xs font-medium">{entry.label}</Text>
              {!!command()?.argumentHint && <Text class="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">{command()?.argumentHint}</Text>}
            </View>
            {!!command()?.description && <Text class="line-clamp-2 text-[11px] leading-4 text-muted-foreground">{command()?.description}</Text>}
          </View>;
        }}
        onSelect={({ id }) => props.onSelect(id)}
        onHighlightChange={({ highlighted }) => props.picker.highlighted.set(highlighted)}
        onCancel={props.onDismiss}
        empty={<Text class="px-3 py-3 text-xs text-muted-foreground">{props.picker.error() ? "点击刷新重试，或按 Esc 继续编辑。" : !props.picker.ready() ? "请先启用并配置当前 CLI。" : props.picker.catalog().supported ? "没有匹配的指令" : "当前 CLI 未提供可执行的指令目录"}</Text>}
      />
      {props.picker.ready() && !!props.picker.catalog().notice && <Text testID="slash-command-notice" class="px-3 py-2 text-[11px] leading-4 text-muted-foreground">{props.picker.catalog().notice}</Text>}
      <View class="min-h-9 flex-row items-center gap-2 border-t border-border px-3 py-1.5">
        <Text class="min-w-0 flex-1 text-[11px] text-muted-foreground">点击或 Enter 填入；↑ ↓ 选择；Esc 关闭</Text>
        <Button testID="slash-command-execute" class={`h-7 shrink-0 flex-row items-center gap-1 rounded-md px-2 text-xs text-primary hover:bg-accent disabled:opacity-40 ${FOCUS}`}
          disabled={props.executingDisabled || !props.picker.canExecute()} accessibilityLabel="立即执行所选 CLI 指令" tooltip={<Hint text="立即发送给当前 CLI（需要参数的指令请先填入）" />}
          onPress={() => { const command = props.picker.chosen(); if (command) props.onSelect(command.name, true); }}>
          <Icon name="send" size={12} /><Text>立即执行</Text>
        </Button>
      </View>
    </View>
  );
}
