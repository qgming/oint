import { computed, Text, View } from "nsh";
import { Button, Command, type CommandRef } from "nsh/base";
import { backendLabel } from "../../configuration";
import { FOCUS } from "../../design/controls";
import { AgentIcon, Icon } from "../../design/icons";
import type { useSlashCommands } from "./use-slash-commands";
import { Hint } from "../../design/hint";
import { spinnerClass } from "../../design/motion";
import { t } from "../../i18n";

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
        <Text class="min-w-0 flex-1 text-xs font-medium">{t("conversation.slash.title", { backend: backendLabel(props.backend) })}</Text>
        <Button testID="slash-command-refresh" class={`h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hover disabled:opacity-40 ${FOCUS}`}
          accessibilityLabel={t("conversation.slash.refreshLabel")} tooltip={<Hint text={t("conversation.slash.refreshHint")} />} disabled={props.picker.pending()} onPress={() => { void props.picker.refresh(); }}>
          <Icon name="refresh" size={13} class={props.picker.pending() ? spinnerClass() : ""} />
        </Button>
        <Button testID="slash-command-close" class={`h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hover ${FOCUS}`}
          accessibilityLabel={t("conversation.slash.closeLabel")} tooltip={<Hint text={t("conversation.slash.closeHint")} />} onPress={props.onDismiss}>
          <Icon name="close" size={13} />
        </Button>
      </View>
      {props.picker.pending() && <Text testID="slash-command-loading" class="px-3 py-2 text-xs text-muted-foreground" accessibilityLiveRegion="polite">{t("conversation.slash.loading")}</Text>}
      {!!props.picker.error() && <Text testID="slash-command-error" class="px-3 py-2 text-xs text-destructive" accessibilityLiveRegion="polite">{props.picker.error()}</Text>}
      <Command
        testID="slash-command-list"
        ref={props.onRef}
        items={items()}
        searchable={false}
        filterable={false}
        loading={props.picker.pending()}
        accessibilityLabel={t("conversation.slash.listLabel")}
        listClass="max-h-60"
        itemClass="group mx-1 rounded-md px-2 py-2 focus:bg-accent hover:bg-hover disabled:opacity-40"
        renderItem={(entry) => {
          const command = () => byName().get(entry.id);
          const skill = () => command()?.source === "oint-skill";
          return <View testID={"slash-command-" + entry.id} class="min-w-0 gap-0.5">
            <View class="min-w-0 flex-row items-center gap-2">
              {skill() && <Icon name="sparkles" size={12} class="text-primary" />}
              <Text class="shrink-0 text-xs font-medium">{entry.label}</Text>
              {skill() && <Text class="rounded bg-primary/10 px-1.5 py-0.5 text-[9px] text-primary">{t("conversation.slash.skill")}</Text>}
              {!!command()?.argumentHint && <Text class="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">{command()?.argumentHint}</Text>}
            </View>
            {!!command()?.description && <Text class="line-clamp-2 text-[11px] leading-4 text-muted-foreground">{command()?.description}</Text>}
          </View>;
        }}
        onSelect={({ id }) => props.onSelect(id)}
        onHighlightChange={({ highlighted }) => props.picker.highlighted.set(highlighted)}
        onCancel={props.onDismiss}
        empty={<Text class="px-3 py-3 text-xs text-muted-foreground">{props.picker.error() ? t("conversation.slash.error") : !props.picker.ready() ? t("conversation.slash.notReady") : props.picker.catalog().supported ? t("conversation.slash.noMatches") : t("conversation.slash.unsupported")}</Text>}
      />
      {props.picker.ready() && !!props.picker.catalog().notice && <Text testID="slash-command-notice" class="px-3 py-2 text-[11px] leading-4 text-muted-foreground">{props.picker.catalog().notice}</Text>}
      <View class="min-h-9 flex-row items-center gap-2 border-t border-border px-3 py-1.5">
        <Text class="min-w-0 flex-1 text-[11px] text-muted-foreground">{t("conversation.slash.hint")}</Text>
        <Button testID="slash-command-execute" class={`h-7 shrink-0 flex-row items-center gap-1 rounded-md px-2 text-xs text-primary hover:bg-hover disabled:opacity-40 ${FOCUS}`}
          disabled={props.executingDisabled || !props.picker.canExecute()} accessibilityLabel={t("conversation.slash.executeLabel")} tooltip={<Hint text={t("conversation.slash.executeHint")} />}
          onPress={() => { const command = props.picker.chosen(); if (command) props.onSelect(command.name, true); }}>
          <Icon name="send" size={12} /><Text>{t("conversation.slash.execute")}</Text>
        </Button>
      </View>
    </View>
  );
}
