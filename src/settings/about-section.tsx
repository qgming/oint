import { appInfo, cleanup, Image, openUrl, Scroll, signal, Text, View } from "nsh";
import { Button, Dialog, TextView } from "nsh/base";
import { checkForUpdate, downloadUpdate, installAndRestart, type AppUpdate, type UpdateProgress } from "nsh/updater";
import logo from "../../assets/branding/oint.png";
import { Icon } from "../design/icons";
import { ICON_BUTTON, OUTLINE_BUTTON, PRIMARY_BUTTON, QUIET_BUTTON } from "../design/controls";

interface AboutSectionProps {
  version?: string;
}

type UpdateStatus = "idle" | "checking" | "current" | "available" | "downloading" | "installing" | "error";
const AUTHOR_URL = "https://github.com/qgming";
const REPOSITORY_URL = "https://github.com/qgming/oint";

export function AboutSection(props: AboutSectionProps) {
  const application = appInfo();
  const updateStatus = signal<UpdateStatus>("idle");
  const update = signal<AppUpdate | null>(null);
  const updateError = signal("");
  const downloadProgress = signal<UpdateProgress | null>(null);
  const notesOpen = signal(false);
  let disposed = false;
  let downloadController: AbortController | undefined;
  let startupCheck: number | undefined;

  cleanup(() => {
    disposed = true;
    downloadController?.abort();
    clearTimeout(startupCheck);
  });

  const updateBusy = () => updateStatus() === "checking" || updateStatus() === "downloading" || updateStatus() === "installing";
  const checkUpdates = async () => {
    if (disposed || updateBusy()) return;
    updateStatus.set("checking");
    updateError.set("");
    update.set(null);
    downloadProgress.set(null);
    try {
      const available = await checkForUpdate({ locale: "zh-CN" });
      if (disposed) return;
      update.set(available);
      updateStatus.set(available ? "available" : "current");
    } catch (reason) {
      if (disposed) return;
      updateError.set(errorMessage(reason));
      updateStatus.set("error");
    }
  };

  const openUrlSafely = async (url: string) => {
    if (disposed) return;
    updateError.set("");
    try {
      const result = await openUrl(url);
      if (!result.opened) throw new Error("无法打开浏览器，请手动访问 GitHub。");
    } catch (reason) {
      if (!disposed) updateError.set(errorMessage(reason));
    }
  };

  const downloadAvailableUpdate = async () => {
    const available = update();
    if (disposed || !available || (updateStatus() !== "available" && updateStatus() !== "error")) return;
    if (!available.canInstall) {
      await openUrlSafely(available.url);
      return;
    }
    updateStatus.set("downloading");
    updateError.set("");
    downloadProgress.set(null);
    downloadController = new AbortController();
    try {
      await downloadUpdate((progress) => { if (!disposed) downloadProgress.set(progress); }, { signal: downloadController.signal });
      if (disposed) return;
      updateStatus.set("installing");
      await installAndRestart();
    } catch (reason) {
      if (disposed) return;
      updateError.set(errorMessage(reason));
      updateStatus.set("error");
    } finally {
      downloadController = undefined;
    }
  };

  startupCheck = setTimeout(() => { void checkUpdates(); }, 0);

  const currentVersion = () => {
    const version = application.version ?? props.version;
    return (version ? `版本 ${version}` : "版本信息不可用")
      + (application.build != null ? ` (${application.build})` : "")
      + (application.development ? " · 开发版本" : "");
  };
  const versionText = () => (updateStatus() === "available" || updateStatus() === "error") && update()
    ? `发现新版本！${update()!.version}`
    : updateStatus() === "downloading" ? "正在下载更新"
      : updateStatus() === "installing" ? "下载完成，正在准备重启安装…"
        : currentVersion();
  const actionText = () => updateStatus() === "checking" ? "检查中…"
    : updateStatus() === "downloading" ? "下载中…"
      : updateStatus() === "installing" ? "安装中…"
        : update() ? "下载更新" : "检查更新";
  const statusText = () => {
    switch (updateStatus()) {
      case "checking": return "正在后台检查更新…";
      case "current": return application.development ? "开发运行不执行自动更新检查，请前往 GitHub 查看。" : "当前已是最新版本。";
      case "downloading": {
        const progress = downloadProgress();
        if (!progress) return "正在下载更新…";
        const received = formatBytes(progress.received);
        return progress.total ? `正在下载更新… ${received} / ${formatBytes(progress.total)}` : `正在下载更新… ${received}`;
      }
      case "installing": return "更新已下载，正在重启并安装…";
      default: return "";
    }
  };
  const progressValue = () => {
    const progress = downloadProgress();
    return progress?.total ? Math.min(100, Math.round(progress.received / progress.total * 100)) : 0;
  };

  return <View class="gap-3">
    <View testID="settings-update-card" class="flex-row items-center gap-4 rounded-xl bg-muted/30 p-4">
      <Image src={logo} accessibilityLabel="Oint 图标" class="h-14 w-14 shrink-0 rounded-xl" />
      <View class="min-w-0 flex-1 gap-1">
        <Text class="text-base font-semibold">Oint</Text>
        {update() && updateStatus() !== "downloading" && updateStatus() !== "installing" ? <View testID="settings-app-version" class="self-start"><Button testID="settings-update-version" class="text-left text-xs text-primary hover:underline" accessibilityHint="查看此版本的更新说明" onPress={() => notesOpen.set(true)}>{versionText()}</Button></View>
          : updateStatus() === "downloading" ? <View testID="settings-update-progress" role="progressbar" accessibilityLabel="更新下载进度" accessibilityValue={{ min: 0, max: 100, now: progressValue(), text: progressValue() ? `${progressValue()}%` : "下载中" }} class="h-2 w-full max-w-64 overflow-hidden rounded-full bg-muted">
            <View class="h-full rounded-full bg-primary" style={progressValue() ? { width: `${progressValue()}%` } : { width: "35%" }} />
          </View>
            : <Text testID="settings-app-version" class="text-xs text-muted-foreground">{versionText()}</Text>}
        {!!statusText() && <Text testID="settings-update-status" accessibilityLiveRegion="polite" class="text-[11px] leading-4 text-muted-foreground">{statusText()}</Text>}
        {!!updateError() && <Text role="alert" testID="settings-update-error" class="text-[11px] leading-4 text-destructive">{updateError()}</Text>}
      </View>
      <Button testID="settings-update-action" class={update() ? PRIMARY_BUTTON + " shrink-0" : OUTLINE_BUTTON + " shrink-0"} disabled={updateBusy()} busy={updateStatus() === "checking" || updateStatus() === "downloading" || updateStatus() === "installing"} onPress={() => { if (update()) void downloadAvailableUpdate(); else void checkUpdates(); }}>
        <Icon name={update() ? "download" : updateStatus() === "checking" ? "loader" : "refresh"} size={14} />
        <Text>{actionText()}</Text>
      </Button>
    </View>

    <Button testID="settings-author-link" class="min-h-12 flex-row items-center gap-3 rounded-xl bg-muted/30 px-4 text-left hover:bg-muted/50" onPress={() => { void openUrlSafely(AUTHOR_URL); }}>
        <Text class="flex-1 text-[13px] text-muted-foreground">作者</Text>
        <Text class="text-[13px] font-medium">qgming</Text>
        <Icon name="external" size={14} class="text-muted-foreground" />
    </Button>
    <Button testID="settings-repository-link" class="min-h-12 flex-row items-center gap-3 rounded-xl bg-muted/30 px-4 text-left hover:bg-muted/50" onPress={() => { void openUrlSafely(REPOSITORY_URL); }}>
        <Text class="flex-1 text-[13px] text-muted-foreground">开源地址</Text>
        <Text class="text-[13px] font-medium">qgming/oint</Text>
        <Icon name="external" size={14} class="text-muted-foreground" />
    </Button>

    {update() && <Dialog testID="settings-update-notes-modal" open={notesOpen()} accessibilityLabel={`Oint ${update()!.version} 更新日志`} onOpenChange={({ open }) => notesOpen.set(open)} class="m-auto w-[92%] max-w-[560px] gap-4 rounded-xl border border-border bg-background p-5 text-foreground shadow-xl" backdropClass="bg-black/30">
      <View class="flex-row items-center gap-3">
        <View class="min-w-0 flex-1 gap-1"><Text role="header" class="text-sm font-semibold">发现新版本 {update()!.version}</Text><Text class="text-[11px] text-muted-foreground">GitHub Release 更新日志</Text></View>
        <Button testID="settings-update-notes-close" class={ICON_BUTTON} accessibilityLabel="关闭更新日志" onPress={() => notesOpen.set(false)}><Icon name="close" size={16} /></Button>
      </View>
      {update()!.notes ? <Scroll testID="settings-update-notes-content" class="h-[320px] min-h-0 rounded-lg bg-muted/20" contentClass="p-3"><TextView markdown={update()!.notes!} links="open" selectable class="text-xs leading-5 text-muted-foreground" classes={{ root: "gap-2", heading1: "text-base font-semibold text-foreground", heading2: "text-sm font-semibold text-foreground", heading3: "text-[13px] font-semibold text-foreground", code: "rounded bg-muted px-1 font-mono", codeBlock: "rounded-md bg-muted p-2 font-mono text-[11px]", link: "text-primary underline" }} /></Scroll> : <Text class="text-xs leading-5 text-muted-foreground">此版本没有提供更新日志。</Text>}
      <View class="flex-row items-center justify-end gap-2">
        <Button class={QUIET_BUTTON} onPress={() => notesOpen.set(false)}>关闭</Button>
        {update()!.canInstall && <Button testID="settings-install-update" class={PRIMARY_BUTTON} onPress={() => { notesOpen.set(false); void downloadAvailableUpdate(); }}><Icon name="download" size={14} /><Text>下载更新</Text></Button>}
        {!update()!.canInstall && <Button testID="settings-install-update" class={PRIMARY_BUTTON} onPress={() => { notesOpen.set(false); void downloadAvailableUpdate(); }}><Icon name="external" size={14} /><Text>前往下载</Text></Button>}
      </View>
    </Dialog>}
  </View>;
}

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

function formatBytes(bytes: number): string {
  return bytes >= 1024 * 1024 ? (bytes / 1024 / 1024).toFixed(1) + " MiB" : Math.max(0, Math.round(bytes / 1024)) + " KiB";
}
