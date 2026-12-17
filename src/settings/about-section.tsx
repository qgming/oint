import { appInfo, cleanup, Clipboard, Scroll, openUrl, signal, Text, View } from "nsh";
import { Button, TextView } from "nsh/base";
import { checkForUpdate, downloadUpdate, installAndRestart, type AppUpdate, type UpdateProgress } from "nsh/updater";
import { Icon } from "../design/icons";
import { OUTLINE_BUTTON, QUIET_BUTTON } from "../design/controls";
import type { ApplicationLog } from "./application-log";

interface AboutSectionProps {
  version?: string;
  readLog: () => Promise<ApplicationLog>;
}

type UpdateStatus = "idle" | "checking" | "current" | "available" | "downloading" | "installing" | "error";
const RELEASES_URL = "https://github.com/qgming/oint/releases/latest";

export function AboutSection(props: AboutSectionProps) {
  const application = appInfo();
  const updateStatus = signal<UpdateStatus>("idle");
  const update = signal<AppUpdate | null>(null);
  const updateError = signal("");
  const downloadProgress = signal<UpdateProgress | null>(null);
  const logOpen = signal(false);
  const logLoading = signal(false);
  const logContent = signal("");
  const logPath = signal("");
  const logTruncated = signal(false);
  const logError = signal("");
  const logCopied = signal(false);
  let disposed = false;
  let downloadController: AbortController | undefined;
  let copyTimer: number | undefined;

  cleanup(() => {
    disposed = true;
    downloadController?.abort();
    clearTimeout(copyTimer);
  });

  const updateBusy = () => updateStatus() === "checking" || updateStatus() === "downloading" || updateStatus() === "installing";
  const openRelease = async (url: string) => {
    if (disposed) return;
    updateError.set("");
    try {
      const result = await openUrl(url);
      if (!result.opened) throw new Error("无法打开浏览器，请手动前往 GitHub Releases 下载更新。");
    } catch (reason) {
      if (!disposed) updateError.set(errorMessage(reason));
    }
  };

  const checkUpdates = async () => {
    if (disposed || updateBusy()) return;
    updateStatus.set("checking");
    updateError.set("");
    update.set(null);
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

  const applyUpdate = async () => {
    const available = update();
    if (disposed || !available || updateStatus() !== "available") return;
    if (!available.canInstall) {
      await openRelease(available.url);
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

  const loadLog = async () => {
    if (disposed || logLoading()) return;
    logLoading.set(true);
    logError.set("");
    logCopied.set(false);
    try {
      const log = await props.readLog();
      if (disposed) return;
      logPath.set(log.path);
      logContent.set(log.content);
      logTruncated.set(log.truncated);
      logOpen.set(true);
    } catch (reason) {
      if (!disposed) logError.set(errorMessage(reason));
    } finally {
      if (!disposed) logLoading.set(false);
    }
  };
  const toggleLog = () => {
    if (logOpen()) logOpen.set(false);
    else void loadLog();
  };
  const copyLog = async () => {
    if (disposed || !logContent()) return;
    logError.set("");
    logCopied.set(false);
    try {
      const result = await Clipboard.writeText(logContent());
      if (result === "failed") throw new Error("复制日志失败，请重试或手动选择日志内容复制。");
      if (disposed) return;
      logCopied.set(true);
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => logCopied.set(false), 2000);
    } catch (reason) {
      if (!disposed) logError.set(errorMessage(reason));
    }
  };

  const statusText = () => {
    switch (updateStatus()) {
      case "checking": return "正在检查 GitHub Releases…";
      case "current": return application.development ? "当前为开发运行，NSH 不执行自动更新检查；请前往 GitHub Releases 查看最新版本。" : "检查完成，当前已是最新版本。";
      case "downloading": {
        const progress = downloadProgress();
        if (!progress) return "正在下载更新…";
        const received = formatBytes(progress.received);
        return progress.total ? "正在下载更新… " + received + " / " + formatBytes(progress.total) : "正在下载更新… " + received;
      }
      case "installing": return "更新已下载，正在重启并安装…";
      default: return "";
    }
  };

  return <View class="gap-5">
    <View class="items-center rounded-xl bg-muted/30 px-5 py-7">
      <Text class="text-[22px] font-semibold">Oint</Text>
      <Text testID="settings-app-version" class="mt-2 text-xs text-muted-foreground">Oint 原生工作台{application.version ? " · " + application.version : props.version ? " · " + props.version : ""}{application.build != null ? " (" + application.build + ")" : ""}{application.development ? " · 开发版本" : ""}</Text>
    </View>
    <View class="gap-3 rounded-xl border border-border p-4">
      <View class="flex-row items-center gap-2">
        <Icon name="refresh" size={15} class="text-muted-foreground" />
        <Text class="flex-1 text-[13px] font-medium">软件更新</Text>
        <Button testID="settings-check-updates" class={OUTLINE_BUTTON} disabled={updateBusy()} onPress={() => { void checkUpdates(); }}>
          <Icon name={updateStatus() === "checking" ? "loader" : "refresh"} size={14} />
          <Text>{updateStatus() === "checking" ? "检查中…" : "检查更新"}</Text>
        </Button>
      </View>
      {!!statusText() && <Text testID="settings-update-status" accessibilityLiveRegion="polite" class="text-xs leading-5 text-muted-foreground">{statusText()}</Text>}
      {updateStatus() === "available" && update() && <View class="gap-2 rounded-lg bg-muted/40 p-3">
        <Text class="text-[13px] font-medium">发现新版本 {update()!.version}</Text>
        {update()!.notes && <TextView markdown={update()!.notes!} selectable class="text-xs leading-5 text-muted-foreground" />}
        <Text class="text-[11px] leading-5 text-muted-foreground">{update()!.canInstall ? "安装会重启应用，请先等待当前会话任务结束。" : "此安装位置不支持自动安装，请下载 Windows ZIP 并关闭应用后手动替换。"}</Text>
        <Button testID="settings-install-update" class={QUIET_BUTTON + " self-start"} onPress={() => { void applyUpdate(); }}><Icon name="download" size={14} /><Text>{update()!.canInstall ? "下载并重启安装" : "下载更新包"}</Text></Button>
      </View>}
      {!!updateError() && <Text role="alert" testID="settings-update-error" class="text-xs leading-5 text-destructive">{updateError()}</Text>}
      <Button testID="settings-open-releases" class={QUIET_BUTTON + " self-start"} onPress={() => { void openRelease(RELEASES_URL); }}><Icon name="external" size={14} /><Text>查看 GitHub Releases</Text></Button>
    </View>
    <View class="gap-3 rounded-xl border border-border p-4">
      <View class="flex-row items-center gap-2">
        <Icon name="fileText" size={15} class="text-muted-foreground" />
        <Text class="flex-1 text-[13px] font-medium">运行日志</Text>
        <Button testID="settings-toggle-log" class={QUIET_BUTTON} disabled={logLoading()} onPress={toggleLog}><Icon name={logOpen() ? "close" : "fileText"} size={14} /><Text>{logLoading() ? "读取中…" : logOpen() ? "收起日志" : "查看日志"}</Text></Button>
      </View>
      <Text class="text-xs leading-5 text-muted-foreground">查看最近的应用运行日志；分享前请检查其中的本机路径和会话信息。</Text>
      {!!logError() && <Text role="alert" testID="settings-log-error" class="text-xs leading-5 text-destructive">{logError()}</Text>}
      {logOpen() && <View class="min-w-0 gap-2">
        <View class="flex-row gap-2">
          <Button testID="settings-refresh-log" class={QUIET_BUTTON} disabled={logLoading()} onPress={() => { void loadLog(); }}><Icon name="refresh" size={14} /><Text>{logLoading() ? "读取中…" : "刷新日志"}</Text></Button>
          <Button testID="settings-copy-log" class={QUIET_BUTTON} disabled={logLoading() || !logContent()} onPress={() => { void copyLog(); }}><Icon name="copy" size={14} /><Text>{logCopied() ? "已复制" : "复制日志"}</Text></Button>
        </View>
        <Text class="text-[10px] text-muted-foreground">{logPath()}</Text>
        {logTruncated() && <Text class="text-[11px] text-muted-foreground">日志较长，以下仅显示末尾 512 KiB。</Text>}
        <Scroll testID="settings-log-content" class="h-[320px] min-h-0 rounded-lg bg-muted/40" contentClass="p-3"><TextView document={{ blocks: [{ type: "codeBlock", code: logContent() || "日志文件为空。", wrap: true }] }} selectable codeBlockActions={[]} classes={{ root: "gap-0 font-mono text-[10px] leading-4 text-muted-foreground" }} /></Scroll>
      </View>}
    </View>
  </View>;
}

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

function formatBytes(bytes: number): string {
  return bytes >= 1024 * 1024 ? (bytes / 1024 / 1024).toFixed(1) + " MiB" : Math.max(0, Math.round(bytes / 1024)) + " KiB";
}
