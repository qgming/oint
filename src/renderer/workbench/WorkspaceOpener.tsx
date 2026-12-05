import { Check, ChevronDown, CodeXml, FolderOpen } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/renderer/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/renderer/components/ui/dropdown-menu";
import type {
  WorkbenchApi,
  WorkspaceOpenerId,
  WorkspaceOpener as WorkspaceOpenerOption,
} from "@/shared/workbench";
import type { UIStrings } from "./strings";

const preferenceKey = "oint.workbench.workspaceOpener";
const explorer: WorkspaceOpenerOption = { id: "explorer", label: "File Explorer" };

function OpenerIcon({ opener }: { opener: WorkspaceOpenerOption }) {
  return opener.icon ? (
    <img src={opener.icon} className="wb-workspace-opener-icon" alt="" draggable={false} />
  ) : opener.id === "explorer" ? (
    <FolderOpen size={16} aria-hidden="true" />
  ) : (
    <CodeXml size={16} aria-hidden="true" />
  );
}

export function WorkspaceOpener({
  api,
  sessionId,
  text,
  reportError,
}: {
  api: WorkbenchApi;
  sessionId: string;
  text: UIStrings;
  reportError(error: unknown): void;
}) {
  const [openers, setOpeners] = useState<WorkspaceOpenerOption[]>([explorer]);
  const [selected, setSelected] = useState(() => {
    try {
      return localStorage.getItem(preferenceKey) ?? "explorer";
    } catch {
      return "explorer";
    }
  });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void api.workspaceOpeners().then(
      (items) => {
        if (active) setOpeners(items);
      },
      (error) => {
        if (active) reportError(error);
      },
    );
    return () => {
      active = false;
    };
  }, [api, reportError]);
  const current = openers.find((item) => item.id === selected) ?? explorer;
  async function open(id: WorkspaceOpenerId) {
    if (busy) return;
    setBusy(true);
    try {
      await api.openWorkspace(sessionId, id);
      setSelected(id);
      try {
        localStorage.setItem(preferenceKey, id);
      } catch {
        // The application can still open a workspace when storage is unavailable.
      }
    } catch (error) {
      reportError(error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="wb-workspace-opener" aria-busy={busy}>
      <Button
        variant="unstyled"
        size="unstyled"
        className="wb-status-row wb-workspace-open"
        disabled={busy}
        onClick={() => void open(current.id)}
      >
        <OpenerIcon opener={current} />
        <span className="wb-status-name">
          {current.id === "explorer"
            ? text.fileExplorer
            : text.openInApp.replace("{app}", current.label)}
        </span>
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="unstyled"
              size="unstyled"
              className="wb-workspace-open-menu"
              aria-label={text.openWith}
              title={text.openWith}
              disabled={busy}
            />
          }
        >
          <ChevronDown size={14} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="wb-workspace-opener-menu">
          {[...openers.filter((item) => item.id !== "explorer"), explorer].map((item) => (
            <DropdownMenuItem key={item.id} onClick={() => void open(item.id)}>
              <OpenerIcon opener={item} />
              <span>{item.id === "explorer" ? text.fileExplorer : item.label}</span>
              {item.id === current.id && <Check size={13} className="wb-workspace-opener-check" />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
