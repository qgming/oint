import { Download, LoaderCircle, RefreshCw, RotateCw } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/renderer/components/ui/button";
import type { UpdateState } from "@/shared/updates";
import type { WorkbenchApi } from "@/shared/workbench";
import { version } from "../../../package.json";
import { ReleaseNotesDialog } from "./ReleaseNotesDialog";
import type { UIStrings } from "./strings";

// Keep the installed version's notes available before a check and while offline.
const bundledReleaseNotes = import.meta.glob<string>("../../../changelogs/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
});
const currentReleaseNotes = bundledReleaseNotes[`../../../changelogs/${version}.md`] ?? "";

export function useAppUpdates(api: WorkbenchApi): UpdateState {
  const [state, setState] = useState<UpdateState>({
    status: "idle",
    currentVersion: version,
  });
  useEffect(() => {
    let active = true;
    let received = false;
    const unsubscribe = api.subscribeUpdates((next) => {
      received = true;
      if (active) setState(next);
    });
    void api.updateState().then(
      (next) => {
        if (active && !received) setState(next);
      },
      (error: unknown) => {
        if (active && !received)
          setState((current) => ({ ...current, status: "error", error: String(error) }));
      },
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, [api]);
  return state;
}

function updateLabel(state: UpdateState, text: UIStrings): string {
  if (state.status === "checking") return text.checkingUpdates;
  if (state.status === "downloading")
    return `${text.downloadingUpdate} ${Math.floor(state.progress ?? 0)}%`;
  if (state.status === "installing") return text.installingUpdate;
  if (state.status === "downloaded") return text.installUpdate;
  if (state.status === "error") return text.retry;
  if (state.status === "available") return `${text.newUpdate} ${state.version}`;
  return text.checkForUpdates;
}

function UpdateButton({
  api,
  state,
  text,
  sidebar = false,
}: {
  api: WorkbenchApi;
  state: UpdateState;
  text: UIStrings;
  sidebar?: boolean;
}) {
  const busy = ["checking", "downloading", "installing"].includes(state.status);
  const Icon = busy
    ? LoaderCircle
    : state.status === "downloaded"
      ? RotateCw
      : state.version
        ? Download
        : RefreshCw;
  const label = updateLabel(state, text);
  async function activate() {
    try {
      if (state.status === "downloaded") await api.installUpdate();
      else if (state.version && ["available", "error"].includes(state.status))
        await api.downloadUpdate();
      else await api.checkForUpdates();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }
  return (
    <Button
      variant="unstyled"
      size="unstyled"
      type="button"
      className={sidebar ? "wb-sidebar-update" : "wb-button wb-button-small"}
      disabled={busy || state.status === "disabled"}
      title={label}
      aria-label={label}
      onClick={() => void activate()}
    >
      <Icon size={14} aria-hidden="true" className={busy ? "wb-spinning" : undefined} />
      <span>{label}</span>
    </Button>
  );
}

export function SidebarUpdate(props: { api: WorkbenchApi; state: UpdateState; text: UIStrings }) {
  if (
    !["available", "downloading", "downloaded", "installing"].includes(props.state.status) &&
    !(props.state.status === "error" && props.state.version)
  )
    return null;
  return <UpdateButton {...props} sidebar />;
}

export function UpdatePanel(props: {
  api: WorkbenchApi;
  state: UpdateState;
  text: UIStrings;
  language: "zh-CN" | "en-US";
}) {
  const { state, text } = props;
  const status =
    state.status === "disabled"
      ? text.updatesDevelopment
      : state.status === "up-to-date"
        ? text.upToDate
        : state.status === "error"
          ? text.updateFailed
          : state.status === "idle"
            ? text.dailyUpdateCheck
            : updateLabel(state, text);
  return (
    <section className="wb-settings-card wb-about-updates" aria-label={text.appUpdates}>
      <div className="wb-settings-row">
        <div className="wb-settings-row-label">
          <span>{text.appUpdates}</span>
          <p role="status">{status}</p>
        </div>
        <UpdateButton {...props} />
      </div>
      {state.checkedAt && (
        <p className="wb-settings-description">
          {text.lastUpdateCheck} {new Date(state.checkedAt).toLocaleString(props.language)}
        </p>
      )}
      {state.status === "downloading" && (
        <div
          className="wb-update-progress"
          role="progressbar"
          aria-label={text.downloadingUpdate}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.floor(state.progress ?? 0)}
        >
          <div style={{ width: `${state.progress ?? 0}%` }} />
        </div>
      )}
      {state.error && (
        <p className="wb-error" role="alert">
          {state.error}
        </p>
      )}
      <div className="wb-settings-row">
        <div className="wb-settings-row-label">
          <span>{text.releaseNotes}</span>
        </div>
        <ReleaseNotesDialog
          markdown={state.releaseNotes?.trim() || currentReleaseNotes}
          text={text}
        />
      </div>
    </section>
  );
}
