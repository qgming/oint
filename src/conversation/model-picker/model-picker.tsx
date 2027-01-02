import { Scroll, Text, View, windowSize } from "nsh";
import { Button, Input, Popover } from "nsh/base";
import { backendLabel } from "../../configuration";
import { AgentIcon, Icon } from "../../design/icons";
import { ReasoningOptions } from "./reasoning-options";
import { reasoningEffortLabel, useModelPicker, type ModelPickerProps } from "./use-model-picker";
import { Hint } from "../../design/hint";
import { createPopupMotion, interactionMotion, spinnerClass } from "../../design/motion";
import { t } from "../../i18n";

export function ModelPicker(props: ModelPickerProps) {
  const picker = useModelPicker(props);
  const popupMotion = createPopupMotion(picker.open);
  const height = () => Math.min(416, Math.max(256, windowSize().height - 150));
  const triggerTooltip = () => {
    const parts = [
      backendLabel(props.session.backend),
      picker.triggerFullLabel(),
      picker.triggerEffort() ? reasoningEffortLabel(picker.triggerEffort()) : "",
    ].filter(Boolean);
    return parts.join(" · ");
  };

  return (
    <Popover
      open={picker.open()}
      onOpenChange={({ open, reason }) => {
        if (!open && reason === "focus") return;
        picker.setOpen(open);
      }}
      placement="top"
      align="end"
      offset={10}
      margin={12}
      popupClass={`overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-xl ${popupMotion.popupClass()}`}
      popupStartingClass={popupMotion.popupStartingClass()}
      popupEndingClass={popupMotion.popupEndingClass()}
      popupStyle={{ width: Math.min(620, Math.max(300, windowSize().width - 24)), height: height() }}
      trigger={
        <Button
          testID="session-model"
          class={`h-7 max-w-[232px] flex-row items-center gap-1.5 rounded-md px-2 text-xs ${interactionMotion()} hover:bg-hover focus-visible:bg-hover disabled:opacity-40`}
          accessibilityLabel={t("conversation.model.select")}
          tooltip={<Hint text={triggerTooltip()} />}
          disabled={props.disabled || props.saving}
        >
          <AgentIcon backend={props.session.backend} size={16} />
          <Text testID="session-model-label" class="min-w-0 shrink truncate text-xs text-foreground">
            {picker.triggerLabel()}
          </Text>
          {!!picker.triggerEffort() && (
            <Text testID="session-model-effort" class="shrink-0 text-[11px] text-muted-foreground">
              {reasoningEffortLabel(picker.triggerEffort())}
            </Text>
          )}
          {props.saving && <Icon name="loader" size={12} class={`${spinnerClass()} text-muted-foreground`} />}
        </Button>
      }
    >
      <View class="min-h-0 flex-1 flex-row">
        <Scroll testID="model-backend-rail" class="w-12 min-h-0 shrink-0 border-r border-border" contentClass="items-center gap-2 px-1.5 py-2.5">
          {props.catalog.backends.filter((item) => item.enabled && item.available).map((item) => {
            const active = picker.browsing() === item.id;
            return (
              <View class="items-center justify-center">
                <Button
                  testID={`session-backend-choice-${item.id}`}
                  class={`h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[7px] hover:bg-hover focus-visible:bg-hover disabled:opacity-30 ${active ? "bg-accent" : ""}`}
                  selected={active}
                  disabled={!item.enabled || !item.available || props.disabled || props.saving}
                  accessibilityLabel={backendLabel(item.id)}
                  tooltip={<Hint text={`${backendLabel(item.id)}${!item.enabled || !item.available ? t("conversation.model.unavailableSuffix") : ""}`} />}
                  onPress={() => picker.browse(item.id)}
                >
                  <AgentIcon backend={item.id} size={20} />
                </Button>
              </View>
            );
          })}
        </Scroll>
        <View class="min-w-0 min-h-0 flex-1">
          <View class="h-10 shrink-0 flex-row items-center gap-2 border-b border-border bg-composer px-2.5">
            <Icon name="search" size={14} class="text-muted-foreground" />
            <Input
              testID="model-search"
              autoCorrect={false}
              class="min-w-0 flex-1 text-xs"
              accessibilityLabel={t("conversation.model.search")}
              placeholder={t("conversation.model.searchPlaceholder")}
              value={picker.query()}
              onChange={({ value }) => picker.query.set(value)}
            />
          </View>
          {picker.native.pending() && !picker.ready() && (
            <Text class="shrink-0 px-4 py-2 text-[11px] text-muted-foreground" accessibilityLiveRegion="polite">
              {t("conversation.model.loading")}
            </Text>
          )}
          {!!picker.native.error() && (
            <View class="shrink-0 gap-1 px-3 py-2">
              <Text class="text-[11px] leading-4 text-destructive">{picker.native.error()}</Text>
              <Button
                testID="model-retry"
                class="h-7 flex-row items-center gap-1.5 self-start rounded-md px-2 text-xs hover:bg-hover focus-visible:bg-hover"
                disabled={picker.native.pending()}
                onPress={() => { void picker.native.refresh(); }}
              >
                <Icon name="refresh" size={12} />
                <Text>{t("conversation.model.retry")}</Text>
              </Button>
            </View>
          )}
          <Scroll testID="model-choices" class="min-h-0 flex-1" contentClass="gap-0.5 px-2.5 pt-1.5 pb-2.5">
            <Each of={picker.items()} key={(item) => item.id}>
              {(item) => (
                <Button
                  testID={`model-choice-${item().id}`}
                  class={`min-h-8 flex-row items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-xs ${interactionMotion()} hover:bg-hover focus-visible:bg-hover disabled:opacity-40`}
                  selected={picker.chosen(item().id)}
                  disabled={picker.blocked() || item().disabled}
                  tooltip={<Hint text={item().description || item().label} />}
                  onPress={() => { void picker.choose({ model: item().id }); }}
                >
                  <AgentIcon backend={picker.browsing()} size={14} />
                  <Text class="min-w-0 flex-1 line-clamp-1">{item().label}</Text>
                  {picker.chosen(item().id) && <Icon name="check" size={14} />}
                </Button>
              )}
            </Each>
            {picker.items().length === 0 && !picker.native.pending() && (
              <Text class="px-1.5 py-3 text-xs text-muted-foreground">{t("conversation.model.noMatches")}</Text>
            )}
          </Scroll>
        </View>
        <ReasoningOptions
          value={picker.currentEffort()}
          choices={picker.efforts()}
          defaultValue={picker.defaultEffort()}
          disabled={picker.blocked() || picker.magpie()}
          onChange={(effort) => { void picker.choose({ effort }); }}
        />
      </View>
      <View testID="model-picker-footer" class="min-h-[44px] shrink-0 flex-row items-center gap-2 border-t border-border px-3 py-1.5">
        <Button
          testID="model-refresh"
          class="h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-hover focus-visible:bg-hover disabled:opacity-40"
          accessibilityLabel={t("conversation.model.refresh")}
          tooltip={<Hint text={t("conversation.model.refresh")} />}
          disabled={picker.native.pending() || !picker.available()}
          onPress={() => { void picker.native.refresh(); }}
        >
          <Icon name="refresh" size={13} class={picker.native.pending() ? spinnerClass() : ""} />
        </Button>
        <View class="min-w-0 flex-1" />
        <Button
          testID="model-dismiss"
          class="h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-hover focus-visible:bg-hover"
          accessibilityLabel={t("conversation.model.close")}
          tooltip={<Hint text={t("conversation.model.closeHint")} />}
          onPress={() => picker.setOpen(false)}
        >
          <Icon name="close" size={13} />
        </Button>
      </View>
      {!!props.error && <Text class="shrink-0 border-t border-border px-3 py-2 text-xs text-destructive">{props.error}</Text>}
    </Popover>
  );
}
