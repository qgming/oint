import { ErrorBoundary, Text, View, type JSX } from "nsh";
import { Button } from "nsh/base";
import { FOCUS, OUTLINE_BUTTON } from "./controls";
import { t } from "../i18n";

export function AppErrorBoundary(props: { children: JSX.Element }) {
  return <ErrorBoundary fallback={(reason, reset) => (
    <View testID="app-error-boundary" role="alert" class="min-h-0 flex-1 items-center justify-center gap-3 bg-background px-6 py-8">
      <Text class="text-base font-semibold">{t("design.renderError")}</Text>
      <Text class="max-w-2xl text-center text-sm text-muted-foreground">{reason instanceof Error ? reason.message : String(reason)}</Text>
      <Button testID="app-error-boundary-reset" class={`${OUTLINE_BUTTON} ${FOCUS}`} onPress={reset}>{t("design.reloadWorkspace")}</Button>
    </View>
  )}>{props.children}</ErrorBoundary>;
}
