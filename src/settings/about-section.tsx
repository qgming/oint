import { appInfo, cleanup, computed, Image, openUrl, Scroll, signal, Text, View } from "nsh";
import { Button, Dialog, Progress, TextView } from "nsh/base";
import logo from "../../assets/branding/oint.png";
import { Icon } from "../design/icons";
import { CARD_BUTTON, ICON_BUTTON, OUTLINE_BUTTON, PRIMARY_BUTTON, QUIET_BUTTON } from "../design/controls";
import { motionClass, spinnerClass } from "../design/motion";
import { downloadPercentage, downloadStatusText } from "./update-progress";
import { createUpdateController, type UpdateController } from "./update-controller";
import { t } from "../i18n";

interface AboutSectionProps {
  version?: string;
  updater?: UpdateController;
}

const AUTHOR_URL = "https://github.com/qgming";
const REPOSITORY_URL = "https://github.com/qgming/oint";

export function AboutSection(props: AboutSectionProps) {
  const application = appInfo();
  const updater = props.updater ?? createUpdateController({ development: application.development });
  const { status: updateStatus, update, error: updateError, progress: downloadProgress } = updater;
  const notesOpen = signal(false);
  let disposed = false;

  cleanup(() => {
    disposed = true;
    if (!props.updater) updater.dispose();
  });

  const openUrlSafely = async (url: string) => {
    if (disposed) return;
    updateError.set("");
    try {
      const result = await openUrl(url);
      if (!result.opened) throw new Error(t("settings.update.browserFailed"));
    } catch (reason) {
      if (!disposed) updateError.set(errorMessage(reason));
    }
  };

  const currentVersion = () => {
    const version = application.version ?? props.version;
    return (version ? t("settings.update.version", { version }) : t("settings.update.versionUnavailable"))
      + (application.build != null ? ` (${application.build})` : "")
      + (application.development ? " · " + t("settings.update.development") : "");
  };
  const versionText = () => (updateStatus() === "available" || updateStatus() === "error") && update()
    ? t("settings.update.available", { version: update()!.version })
    : updateStatus() === "downloading" ? t("settings.update.downloading")
      : updateStatus() === "installing" ? t("settings.update.preparing")
        : updateStatus() === "readyOnQuit" ? t("settings.update.ready", { version: update()!.version })
        : currentVersion();
  const actionText = () => updateStatus() === "checking" ? t("settings.update.checking")
    : updateStatus() === "downloading" ? t("settings.update.downloadingShort") + "…"
      : updateStatus() === "installing" ? t("settings.update.installingAction")
        : updateStatus() === "readyOnQuit" ? t("settings.update.restartInstall")
          : update() ? t("settings.update.download") : t("settings.update.check");
  const statusText = () => {
    switch (updateStatus()) {
      case "checking": return t("settings.update.checkingBackground");
      case "current": return application.development ? t("settings.update.developmentCheck") : t("settings.update.current");
      case "downloading": return downloadStatusText(downloadProgress());
      case "installing": return t("settings.update.installing");
      case "readyOnQuit": return updater.canRestart() ? t("settings.update.readyRestart") : t("settings.update.readyBusy");
      default: return "";
    }
  };
  const progressValue = computed(() => downloadPercentage(downloadProgress()));
  const progressIndicatorClass = computed(() => progressValue() === undefined
    ? "h-full w-[35%] self-center rounded-full bg-primary/70 " + motionClass("animate-pulse")
    : "h-full rounded-full bg-primary");

  return <View class="gap-3">
    <View testID="settings-update-card" class="flex-row items-center gap-4 rounded-xl border border-border bg-panel-surface p-4">
      <Image src={logo} accessibilityLabel={t("settings.update.icon")} class="h-14 w-14 shrink-0 rounded-xl" />
      <View class="min-w-0 flex-1 gap-1">
        <Text class="text-base font-semibold">Oint</Text>
        {update() && updateStatus() !== "downloading" && updateStatus() !== "installing" ? <View testID="settings-app-version" class="self-start"><Button testID="settings-update-version" class="text-left text-xs text-link hover:underline" accessibilityHint={t("settings.update.notesHint")} onPress={() => notesOpen.set(true)}>{versionText()}</Button></View>
          : updateStatus() === "downloading" ? <Progress testID="settings-update-progress" accessibilityLabel={t("settings.update.progress")}
            value={progressValue()} indeterminate={progressValue() === undefined} class="w-full max-w-64 flex-row items-center gap-2"
            trackClass="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-muted" indicatorClass={progressIndicatorClass()}
            children={<Text testID="settings-update-progress-value" class="shrink-0 text-[11px] tabular-nums text-muted-foreground">
              {progressValue() === undefined ? t("settings.update.downloadingShort") : String(progressValue()) + "%"}
            </Text>} />
            : <Text testID="settings-app-version" class="text-xs text-muted-foreground">{versionText()}</Text>}
        {!!statusText() && <Text testID="settings-update-status" accessibilityLiveRegion="polite" class="text-[11px] leading-4 text-muted-foreground">{statusText()}</Text>}
        {!!updateError() && <Text role="alert" testID="settings-update-error" class="text-[11px] leading-4 text-destructive">{updateError()}</Text>}
      </View>
      {updateStatus() === "downloading" && <Button testID="settings-update-cancel" class={QUIET_BUTTON + " shrink-0"} onPress={updater.cancel}>{t("settings.update.cancel")}</Button>}
      <Button testID="settings-update-action" class={(update() ? PRIMARY_BUTTON : OUTLINE_BUTTON) + " shrink-0 flex-row gap-2"} busy={updater.busy()} disabled={updater.busy() || (updateStatus() === "readyOnQuit" && !updater.canRestart())} onPress={() => { if (updateStatus() === "readyOnQuit") void updater.restart(); else if (update()) void updater.download(); else void updater.check(); }}>
        <View testID="settings-update-action-icon"><Icon name={updater.busy() ? "loader" : updateStatus() === "readyOnQuit" ? "refresh" : update() ? "download" : "refresh"} size={14} class={updater.busy() ? spinnerClass() : ""} /></View>
        <Text testID="settings-update-action-label">{actionText()}</Text>
      </Button>
    </View>

    <View class="flex-row gap-2">
      <Button testID="settings-author-link" class={CARD_BUTTON + " min-w-0 flex-1 border border-border bg-panel-surface px-3"} onPress={() => { void openUrlSafely(AUTHOR_URL); }}>
        <Text class="min-w-0 flex-1 truncate text-[13px] text-muted-foreground">{t("settings.update.author")}</Text>
        <Text class="text-[11px] font-medium">qgming</Text>
        <Icon name="external" size={13} class="text-muted-foreground" />
      </Button>
      <Button testID="settings-repository-link" class={CARD_BUTTON + " min-w-0 flex-1 border border-border bg-panel-surface px-3"} onPress={() => { void openUrlSafely(REPOSITORY_URL); }}>
        <Text class="min-w-0 flex-1 truncate text-[12px] text-muted-foreground">{t("settings.update.source")}</Text>
        <Text class="min-w-0 truncate text-[11px] font-medium">qgming/oint</Text>
        <Icon name="external" size={13} class="text-muted-foreground" />
      </Button>
    </View>

    {update() && <Dialog testID="settings-update-notes-modal" open={notesOpen()} accessibilityLabel={t("settings.update.notesLabel", { version: update()!.version })} onOpenChange={({ open }) => notesOpen.set(open)} class="m-auto w-[92%] max-w-[560px] gap-4 rounded-xl border border-border bg-popover p-5 text-popover-foreground shadow-xl" backdropClass="bg-black/30">
      <View class="flex-row items-center gap-3">
        <View class="min-w-0 flex-1 gap-1"><Text role="header" class="text-sm font-semibold">{t("settings.update.availableTitle", { version: update()!.version })}</Text><Text class="text-[11px] text-muted-foreground">{t("settings.update.releaseNotes")}</Text></View>
        <Button testID="settings-update-notes-close" class={ICON_BUTTON} accessibilityLabel={t("settings.update.closeNotes")} onPress={() => notesOpen.set(false)}><Icon name="close" size={16} /></Button>
      </View>
      {update()!.notes ? <Scroll testID="settings-update-notes-content" class="h-[320px] min-h-0 rounded-lg bg-muted-surface" contentClass="p-3"><TextView markdown={update()!.notes!} links="open" selectable class="text-xs leading-5 text-muted-foreground" classes={{ root: "gap-2", heading1: "text-base font-semibold text-foreground", heading2: "text-sm font-semibold text-foreground", heading3: "text-[13px] font-semibold text-foreground", code: "rounded bg-muted px-1 font-mono", codeBlock: "rounded-md bg-muted p-2 font-mono text-[11px]", link: "text-link underline" }} /></Scroll> : <Text class="text-xs leading-5 text-muted-foreground">{t("settings.update.noNotes")}</Text>}
      <View class="flex-row items-center justify-end gap-2">
        <Button class={QUIET_BUTTON} onPress={() => notesOpen.set(false)}>{t("settings.update.close")}</Button>
        {updateStatus() === "readyOnQuit" ? <Button testID="settings-install-update" class={PRIMARY_BUTTON + " flex-row gap-2"} disabled={!updater.canRestart()} onPress={() => { notesOpen.set(false); void updater.restart(); }}><Icon name="refresh" size={14} /><Text>{t("settings.update.restartInstall")}</Text></Button>
          : <Button testID="settings-install-update" class={PRIMARY_BUTTON + " flex-row gap-2"} disabled={updater.busy()} onPress={() => { notesOpen.set(false); void updater.download(); }}><Icon name={update()!.canInstall ? "download" : "external"} size={14} /><Text>{update()!.canInstall ? t("settings.update.download") : t("settings.update.goDownload")}</Text></Button>}
      </View>
    </Dialog>}
  </View>;
}

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}
