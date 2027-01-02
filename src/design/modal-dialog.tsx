import { platform, Scroll, Text, View, windowSize, type JSX, type ViewRef } from "nsh";
import { currentWindow } from "nsh/desktop";
import { Button, Dialog } from "nsh/base";
import { DANGER_BUTTON, ICON_BUTTON, OUTLINE_BUTTON, PRIMARY_BUTTON } from "./controls";
import { Icon } from "./icons";
import { dialogMotion } from "./motion";
import { t } from "../i18n";

export function ModalDialog(props: {
  open: () => boolean;
  title: () => string;
  state: { saving: () => boolean; error: () => string };
  testID: string;
  onClose(): void;
  onOpen?(): void;
  confirmLabel: () => string;
  onConfirm(): void;
  confirmDisabled?: () => boolean;
  cancelRef?: (value: ViewRef) => void;
  description?: () => string;
  destructive?: boolean;
  cancelLabel?: string;
  cancelTestID?: string;
  confirmTestID?: string;
  page?: boolean;
  onBack?: () => void;
  onWindowClose?: () => void;
  pageBackLabel?: string;
  windowControls?: boolean;
  children?: JSX.Element;
}) {
  const close = () => { if (!props.state.saving()) props.onClose(); };
  if (props.page) return <WindowPage title={props.title()} onClose={props.onWindowClose} windowControls={props.windowControls}>
    <Scroll testID={`${props.testID}-page-content`} class="min-h-0 min-w-0 flex-1" contentClass="mx-auto w-full max-w-[1040px] gap-4 px-5 py-4">
      {props.children}
      {!!props.state.error() && <Text testID={`${props.testID}-error`} role="alert" accessibilityLiveRegion="assertive" class="text-xs leading-5 text-destructive">{props.state.error()}</Text>}
    </Scroll>
  </WindowPage>;
  return <Dialog testID={props.testID} backdropTestID={`${props.testID}-backdrop`} open={props.open()}
    role={props.destructive ? "alertdialog" : "dialog"} accessibilityLabel={props.title()} accessibilityDescription={props.description?.()}
    animation={dialogMotion()} autoFocus={false} closeOnEscape={!props.state.saving()} closeOnBackdropPress={!props.state.saving()}
    closeOnSwipe={!props.state.saving()} onOpen={props.onOpen} onOpenChange={({ open }) => { if (!open) close(); }}
    class="m-auto w-[92%] max-w-[460px] gap-4 rounded-xl border border-border bg-background p-5 text-foreground shadow-xl" backdropClass="bg-black/30">
    <View class="flex-row items-center gap-3">
      <Text role="header" class="min-w-0 flex-1 text-sm font-semibold">{props.title()}</Text>
      <Button testID={`${props.testID}-close`} class={ICON_BUTTON} accessibilityLabel={t("common.close")} disabled={props.state.saving()} onPress={close}><Icon name="close" size={16} /></Button>
    </View>
    <Scroll class="min-h-0" style={{ maxHeight: Math.max(160, windowSize().height * 0.65) }} contentClass="gap-3">
      {props.children}
      {!!props.state.error() && <Text testID={`${props.testID}-error`} role="alert" accessibilityLiveRegion="assertive" class="text-xs leading-5 text-destructive">{props.state.error()}</Text>}
    </Scroll>
    <View class="mt-1 flex-row items-center justify-end gap-2">
      <Button ref={props.cancelRef} testID={props.cancelTestID ?? `${props.testID}-cancel`} class={OUTLINE_BUTTON} disabled={props.state.saving()} onPress={close}>{props.cancelLabel ?? t("common.cancel")}</Button>
      <Button testID={props.confirmTestID ?? `${props.testID}-confirm`} class={props.destructive ? DANGER_BUTTON : PRIMARY_BUTTON}
        disabled={props.state.saving() || (props.confirmDisabled?.() ?? false)} busy={props.state.saving()} onPress={props.onConfirm}>
        {props.state.saving() ? t("common.processing") : props.confirmLabel()}
      </Button>
    </View>
  </Dialog>;
}

export function WindowPage(props: {
  testID?: string;
  title: string;
  description?: string;
  onBack?: () => void;
  onClose?: () => void;
  backLabel?: string;
  windowControls?: boolean;
  children?: JSX.Element;
}) {
  return <View testID={props.testID} class="h-full min-h-0 min-w-0 w-full flex-1 flex-col overflow-hidden bg-sidebar text-foreground">
    <View desktop={{ windowDrag: true }} class="h-11 shrink-0 flex-row items-center border-b border-border pl-4 pr-2">
      <Text role="header" class="min-w-0 flex-1 text-[15px] font-semibold line-clamp-1">{props.title}</Text>
      {props.windowControls && <WindowChromeControls testIDPrefix="window-page" />}
      {props.onClose && !props.windowControls && <Button testID="window-page-close" class={ICON_BUTTON} accessibilityLabel={t("common.close")} onPress={props.onClose}><Icon name="close" size={16} /></Button>}
    </View>
    <View testID={props.testID ? `${props.testID}-surface` : undefined} class="mx-2.5 mb-2.5 min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-background">
      {props.children}
    </View>
  </View>;
}

export function WindowChromeControls(props: { testIDPrefix?: string }) {
  const prefix = props.testIDPrefix ?? "window-page";
  const win = currentWindow();
  const isMaximized = () => win?.state()?.mode === "maximized";
  // NSH's main-window caption uses these same Windows glyphs and size.
  const glyph = (value: string, fallback: "minus" | "maximize" | "restoreWindow" | "close") => platform.os === "windows"
    ? <Text accessibilityElementsHidden style={{ fontFamily: "'Segoe Fluent Icons', 'Segoe MDL2 Assets'", fontSize: 10, fontWeight: 400 }}>{value}</Text>
    : <Icon name={fallback} size={12} />;
  const buttonClass = "w-[46px] items-center justify-center text-foreground focus-visible:bg-hover";

  return <View class="ml-2 h-[38px] shrink-0 flex-row items-stretch">
    <Button testID={`${prefix}-minimize`} desktop={{ windowControl: "minimize" }} accessibilityLabel={t("common.minimize")} class={buttonClass + " hover:bg-hover"}>{glyph("\uE921", "minus")}</Button>
    <Button testID={`${prefix}-maximize`} desktop={{ windowControl: "maximize" }} accessibilityLabel={t("common.maximize")} class={buttonClass + " hover:bg-hover"}>
      {platform.os === "windows"
        ? <Text accessibilityElementsHidden style={{ fontFamily: "'Segoe Fluent Icons', 'Segoe MDL2 Assets'", fontSize: 10, fontWeight: 400 }}>{isMaximized() ? "\uE923" : "\uE922"}</Text>
        : <Icon name={isMaximized() ? "restoreWindow" : "maximize"} size={12} />}
    </Button>
    <Button testID={`${prefix}-close`} desktop={{ windowControl: "close" }} accessibilityLabel={t("common.close")} class={buttonClass + " hover:bg-destructive hover:text-destructive-foreground"}>{glyph("\uE8BB", "close")}</Button>
  </View>;
}
