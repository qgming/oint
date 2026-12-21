import { Scroll, Text, View, windowSize, type JSX, type ViewRef } from "nsh";
import { Button, Dialog } from "nsh/base";
import { DANGER_BUTTON, ICON_BUTTON, OUTLINE_BUTTON, PRIMARY_BUTTON } from "./controls";
import { Icon } from "./icons";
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
  children?: JSX.Element;
}) {
  const close = () => { if (!props.state.saving()) props.onClose(); };
  return <Dialog testID={props.testID} backdropTestID={`${props.testID}-backdrop`} open={props.open()}
    role={props.destructive ? "alertdialog" : "dialog"} accessibilityLabel={props.title()} accessibilityDescription={props.description?.()}
    animation="none" autoFocus={false} closeOnEscape={!props.state.saving()} closeOnBackdropPress={!props.state.saving()}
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
